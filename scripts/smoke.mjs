import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { fromMarkdown } from "mdast-util-from-markdown"

import {
  applyArtifactUploadFilenames,
  artifactTargetPath,
  artifactUploadFilename,
  formatArtifactUploadHelp,
  handleArtifactUploadMessage,
  parseArtifactUploadCaption,
  resolveUploadTarget,
} from "../src/artifact-uploads.mjs"
import { AttachmentBuffer, cleanupFiles, downloadTelegramFiles, extractTelegramFiles, prepareInlineFiles } from "../src/attachments.mjs"
import { artifactFileCaptionHtml, startArtifactGateway } from "../src/artifacts-gateway.mjs"
import { createTelegramCommandHandlers, telegramBotCommands } from "../src/commands.mjs"
import { reminderPayload } from "../src/compaction-reminders.mjs"
import { assertRuntimeConfig, loadConfig } from "../src/config.mjs"
import { normalizeFinalVoiceConfig } from "../src/config/final-voice.mjs"
import { normalizeUpdatesConfig } from "../src/config/updates.mjs"
import { createFinalNotifier, finalNotificationMarkdown, finalNotificationTopicSource, formatDebugDiagnosticsText, formatDuration, formatTokenCount, runDiagnosticsBeforeAssistant, toolSummaryBeforeAssistant, turnMetadataBeforeAssistant, turnTokenUsageBeforeAssistant } from "../src/final-notifications.mjs"
import { FinalVoiceModule, speakableVoiceMetadata } from "../src/final-voice.mjs"
import { catalogKeys, configureI18n, getLanguage, setLanguage, t, tFor } from "../src/i18n/index.mjs"
import { OPENCODE_REQUEST_TIMEOUT_MS, OpenCodeClient, visibleTextFromParts } from "../src/opencode.mjs"
import { bindPendingTopicSession, createPromptRouter } from "../src/prompt-routing.mjs"
import { safeFilename, transferFile } from "../src/upload-transfer.mjs"
import { PromptQueue } from "../src/prompt-queue.mjs"
import { createQuestionManager } from "../src/questions.mjs"
import { MirrorRenderer, richWebPromptMessages, webPromptMessages } from "../src/render.mjs"
import { prepareRichMarkdown, withFinalAnswerMarker } from "../src/rich-markdown.mjs"
import { createRunAlerter } from "../src/run-alerts.mjs"
import { normalizeNestedRichLists } from "../src/rich-list-normalization.mjs"
import { bindingSessionReconcileRefresh, createSessionReconciler, isManualCompactionPart, normalizeSessionError, shouldSkipAssistantForCatchup, shouldSyncManagedTopicTitle } from "../src/session-reconcile.mjs"
import { normalizeSpeechConfig } from "../src/config/speech.mjs"
import { deliverTranscriptMessages, SpeechModule, transcriptMessages } from "../src/speech/index.mjs"
import { GroqSpeechClient } from "../src/speech/groq-client.mjs"
import { OpenRouterSpeechClient, audioFormat } from "../src/speech/openrouter-client.mjs"
import { StateStore } from "../src/state.mjs"
import { escapeHtml, TelegramClient } from "../src/telegram.mjs"
import { normalizeTelegramRichMessage } from "../src/telegram-rich-message.mjs"
import { createTelegramPolling, parseCommand } from "../src/telegram-polling.mjs"
import { createTopicLifecycle } from "../src/topic-lifecycle.mjs"
import { createUpdateManager } from "../src/update-manager.mjs"
import { classifyChangedPaths, scheduledCheckDue, summarizeUpdateCommits, zonedScheduleParts } from "../src/update-shared.mjs"
import { nextPeerAddress } from "../src/wireguard-address.mjs"
import { OpencodebotArtifactsPlugin } from "../plugins/opencodebot-artifacts/src/index.js"
import { validateUpdateRequest } from "./apply-update.mjs"
import { UserSettings } from "../src/user-settings.mjs"
import { LaunchMenu } from "../src/launch-menu.mjs"
import { Setup } from "../src/setup.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, "..")
const explicitConfigPath = process.argv[2]
const config = loadConfig(explicitConfigPath || path.join(projectRoot, "config.example.json"))

await smokeLocalInvariants()
await smokeRuntimeHealth(config, { explicit: Boolean(explicitConfigPath) })

async function smokeLocalInvariants() {
  await smokeI18n()
  await smokeWorkspacePreferences()
  await smokeDeliveryBounds()
  await smokeAuthenticatedBackend()
  smokeConfigExample()
  smokeWireguardAddresses()
  smokeUpdateSubsystem()
  await smokeUpdateManager()
  smokeSyntheticTextFilter()
  smokeNestedRichListNormalization()
  await smokeFinalBlockFormatting()
  smokeIncomingRichMessages()
  await smokeIncomingRichPolling()
  await smokePollingHostIsolation()
  await smokeArtifactDropbox()
  await smokeArtifactPluginBatchCaptions()
  await smokeArtifactTextLimit()
  await smokeSpeechOpenRouterRequest()
  await smokeSpeechGroqRequest()
  await smokeSpeechTopicRouting()
  await smokeSpeechModelMenu()
  await smokeSpeechTranscriptMessages()
  await smokeFinalVoiceFlow()
  await smokeOpenCodeAbortClient()
  await smokeQueuedAttachmentPayload()
  await smokeQueuedMediaGroupAttachmentPayload()
  await smokeAttachmentTextChunksWaitForIdle()
  smokeExpiredBindingReconcileRefresh()
  smokeCatchupAssistantGate()
  smokeManagedTopicTitleGate()
  smokeManualCompactionDetection()
  smokeSessionErrorNormalization()
  await smokeCanonicalTopicMetadata()
  await smokeActiveBindingLeavesUsersOnlyCatchup()
  await smokeTopicCreationSingleFlight()
  await smokePendingTopicBindingPrecedesProfileSetup()
  await smokeReconcileTopicRetry()
  await smokeReconcileSingleFlight()
  await smokeMirrorModeCommands()
  await smokeMirrorModeRendering()
  smokeFinalToolSummary()
  await smokeFinalNotificationDelivery()
  await smokeCoreFailureInvariants()
  await smokeDeferredStatePersistence()
  await smokeQuestionRecovery()
  await smokeRunAlerts()
  await smokeChunkedWebPromptMirror()
  await smokeKillCommand()
  await smokeRepeatCommand()
  await smokeCompactCommand()
  await smokeContextCommands()
  await smokeResetCommand()
  await smokeKillCommandAbortFailure()
  await smokeKillSuppressesAbortFallout()
  await smokeManualCompactionSuppression()
  await smokeCompactionMarker()
  await smokeOpenCodeSummarizeClient()
  await smokeQueueDrainsOnSessionIdle()
  await smokeIncompleteRunNotice()
  await smokeConcurrentFinalRecovery()
  await smokePeriodicIncompleteRunGrace()
  await smokePeriodicReconcileDoesNotPostponeIncompleteWarning()
}

async function smokeWorkspacePreferences() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-workspace-"))
  try {
    const c = loadConfig(path.join(projectRoot, "config.example.json"))
    c.telegram.allowedUserIds = [42]
    const state = new StateStore(path.join(root, "state.json"))
    await state.load()
    configureI18n({ state, defaultLanguage: "en" })
    const catalog = { entries: [{ id: "builtin:codex_gpt_6_2_sol", name: "Codex · GPT-6.2 Sol" }], models: [{ providerID: "openai", id: "gpt-6.2-sol", name: "GPT-6.2 Sol", family: "Sol", variants: ["low", "medium", "high", "xhigh", "max"] }] }
    const backend = { server: () => ({}), request: async () => catalog, defaultNewSessionDirectory: () => "/workspace" }
    const settings = new UserSettings({ config: c, state, opencode: backend })
    await settings.initialize()
    assert.deepEqual(Object.keys(c.promptProfiles).sort(), ["d4flash", "gpt6", "gpt6m", "gpt6x", "sol", "solm", "solx"])
    await state.bindTopic({ serverID: "local", sessionID: "ses_workspace", topicId: 12, chatId: -1001, promptProfileName: "sol", promptProfile: structuredClone(c.promptProfiles.sol) })
    const snapshot = structuredClone(state.data.bindings)
    await settings.saveProfile("review", c.promptProfiles.sol)
    await settings.setDefault("review")
    await settings.deleteProfile("review")
    await settings.restoreProfile("review")
    assert.deepEqual(state.data.bindings, snapshot)
    const reloaded = new StateStore(state.filePath)
    await reloaded.load()
    const second = new UserSettings({ config: c, state: reloaded, opencode: backend })
    await second.initialize()
    assert.ok(second.data.profiles.review)
    await state.disableFinalNotificationsFor(42)
    assert.equal(state.data.preferences.notificationChoices[42], false)
    const messages = []
    let cardMessageId = 9
    const forceReplyCards = new Set()
    let acceptedKey = ""
    const telegram = {
      sendRichMessage: async (payload) => {
        assert.equal(payload.ephemeral, undefined)
        messages.push(payload)
        const message_id = ++cardMessageId
        if (payload.replyMarkup?.force_reply) forceReplyCards.add(message_id)
        return { message_id }
      },
      editRichMessage: async (payload) => {
        if (forceReplyCards.has(payload.messageId)) throw new Error("Telegram editMessageText failed: Bad Request: message can't be edited")
        messages.push(payload)
      },
      sendMessage: async (payload) => { messages.push(payload); return { message_id: 11 } },
      answerCallbackQuery: async (payload) => { messages.push(payload) },
      deleteMessage: async () => {}, request: async () => {},
    }
    const launch = new LaunchMenu({ config: c, state, opencode: backend, settings, telegram, createSession: async (_message, value) => {
      assert.equal(value.promptProfile.model.modelID, "gpt-6.2-sol")
      assert.equal(value.promptProfile.opencodezSystem, "builtin:codex_gpt_6_2_sol")
      return { message_thread_id: 90 }
    } })
    for (const profileName of ["sol", "solm", "solx"]) {
      const preview = { serverID: "local", directory: "C:\\Users\\Example User", profileName }
      await launch.prepareLaunch(preview)
      assert.equal(preview.launchReady, true, "Shipped short System names resolve against the real builtin catalog shape")
      assert.equal(preview.launchProfile.opencodezSystem, "builtin:codex_gpt_6_2_sol")
      assert.equal(settings.data.profiles[profileName].opencodezSystem, "codex_gpt_6_2_sol", "Preparing a launch preserves the saved profile")
    }
    const draft = await launch.open({ from: { id: 42 }, message: { chat: { id: -1001 } } }, "profiles")
    const count = messages.length
    await launch.handleCallback({ id: "foreign", from: { id: 43 }, message: { chat: { id: -1001 }, message_id: 10 }, data: `launch:${draft.id}:${draft.rev}:default` })
    assert.equal(messages.length, count + 1)
    assert.ok(messages.at(-1).showAlert)
    draft.page = "new"; draft.name = "Example"; draft.profileName = "sol"
    await launch.render(draft)
    await launch.act(draft, "create")
    assert.equal(draft.page, "created")
    await launch.draw(draft)
    const confirmation = launch.cards().find((card) => card.messageId === draft.messageId)
    assert.ok(Math.abs(confirmation.deleteAt - Date.now() - 120_000) < 1000, "Confirmation deletion is saved with a two-minute deadline")
    await launch.close(draft)
    await state.setRandomTopicNamesEnabled(false) // Exercise the manual-title Force Reply flow.
    const beforeInput = messages.length
    const personal = await launch.open({ from: { id: 42 }, message: { chat: { id: -1001 } } })
    assert.equal(messages.length, beforeInput + 1, "Creation opens one ordinary card with the input question")
    assert.equal(messages.at(-1).replyMarkup.force_reply, true)
    const answer = { from: { id: 42 }, chat: { id: -1001 }, message_id: 500, text: "First title", reply_to_message: { message_id: personal.messageId } }
    assert.equal(await launch.handleMessage(answer), true)
    assert.equal(personal.name, "First title")
    assert.equal(launch.inputs.has(42), false, "Accepted input replaces the uneditable Force Reply card and completes the field")
    const oldCardId = personal.messageId
    await launch.ask(personal, "title", "Topic title")
    await launch.draw(personal)
    assert.notEqual(personal.messageId, oldCardId)
    assert.equal(await launch.handleMessage({ ...answer, text: "Stale title" }), true, "Stale menu replies are consumed without becoming prompts")
    assert.equal(await launch.handleMessage({ ...answer, from: { id: 43 } }), true)
    assert.equal(personal.name, "First title", "Stale and foreign replies cannot edit the draft")
    assert.equal(await launch.handleMessage({ ...answer, reply_to_message: undefined }), false)
    assert.equal(await launch.handleMessage({ ...answer, reply_to_message: { message_id: personal.messageId }, text: "Second title" }), true)
    assert.equal(personal.name, "Second title", "Ordinary inputs require a reply to the active card")
    await launch.ask(personal, "title", "Topic title")
    await launch.draw(personal)
    assert.equal(await launch.handleMessage({ ...answer, reply_to_message: { message_id: personal.messageId }, text: "x".repeat(101) }), true)
    assert.ok(messages.at(-1).html.includes("100 characters"), "Invalid input stays on the card")
    assert.equal(await launch.handleMessage({ ...answer, reply_to_message: undefined, text: "/cancel" }), true)
    assert.equal(launch.inputs.has(42), false)
    await launch.close(personal)
    launch.stop()
    const setup = new Setup({ config: c, state, settings: { storeGroqKey: async (key) => { acceptedKey = key } }, telegram, speech: {} })
    await state.update((data) => { data.preferences.audioInputs = { 42: { chatId: -1001, topicId: 9, promptId: 77, expires: Date.now() + 10000 } } })
    const safe = await setup.prepareUpdate({ update_id: 1, message: { chat: { id: -1001 }, from: { id: 42 }, message_thread_id: 9, message_id: 80, text: "gsk_disposable_key" } })
    assert.equal(acceptedKey, "gsk_disposable_key")
    assert.equal(safe.message.setupKeyResult, "connected")
    assert.doesNotMatch(JSON.stringify(safe), /gsk_disposable_key/)
    const foreign = await setup.prepareUpdate({ update_id: 2, message: { chat: { id: -1001 }, from: { id: 43 }, message_thread_id: 9, message_id: 81, text: "gsk_other_key" } })
    assert.equal(foreign.message.setupKeyResult, "unexpected")
    assert.equal(acceptedKey, "gsk_disposable_key")
    assert.doesNotMatch(JSON.stringify(foreign), /gsk_other_key/)
    // An existing installation imports its former built-ins once; no legacy catalog remains active.
    const old = new StateStore(path.join(root, "old.json"))
    await old.load()
    await old.bindTopic({ serverID: "local", sessionID: "ses_old", chatId: -1001, topicId: 20, promptProfileName: "luna" })
    const oldConfig = loadConfig(path.join(projectRoot, "config.example.json"))
    const migrated = new UserSettings({ config: oldConfig, state: old, opencode: backend })
    await migrated.initialize()
    assert.ok(migrated.data.profiles.luna)
    assert.equal(migrated.data.profiles.solmax.model.modelID, "gpt-6.2-sol")
    assert.equal(migrated.data.profiles.gpt6.model.modelID, "gpt-6.3-astra")
    assert.equal(migrated.data.profiles.terra.model.modelID, "gpt-6.1-terra")
    assert.equal(old.data.bindings[0].promptProfile.model.modelID, "gpt-6-luna")
    await migrated.deleteProfile("luna")
    await migrated.initialize()
    assert.equal(migrated.data.profiles.luna, undefined)
    console.log("workspace: profile migration, snapshot isolation, stale/foreign UI and pre-journal key handling verified")
  } finally { await rm(root, { recursive: true, force: true }) }
}

async function smokeDeliveryBounds() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-delivery-"))
  try {
    const c = loadConfig(path.join(projectRoot, "config.example.json"))
    const state = new StateStore(path.join(root, "state.json"))
    await state.load()
    configureI18n({ state, defaultLanguage: "en" })
    const settings = new UserSettings({ config: c, state, opencode: {} })
    await settings.initialize()
    await settings.saveProfile("constructor", c.promptProfiles.sol)
    assert.equal(c.promptProfiles.constructor.model.modelID, c.promptProfiles.sol.model.modelID)

    let saves = 0
    const save = state.save.bind(state)
    state.save = async () => { saves++; await save() }
    await state.markSeenSession("local", "seen")
    saves = 0
    await state.markSeenSession("local", "seen")
    await state.consumePendingPrompt("local", "seen", "web prompt")
    assert.equal(saves, 0)
    await state.markAssistantMirroredMany("local", "history", Array.from({ length: 10_000 }, (_, i) => `msg-${i}`))
    assert.equal(state.isAssistantMirrored("local", "history", "msg-9999"), true)
    await writeFile(state.markerPath, '["a","local","history","torn', { flag: "a" })
    const reloaded = new StateStore(state.filePath)
    await reloaded.load()
    assert.equal(reloaded.isAssistantMirrored("local", "history", "msg-9999"), true)

    let downloaded = 0
    const downloader = { downloadFile: async ({ destination, maxBytes }) => {
      downloaded++
      assert.equal(maxBytes, downloaded === 1 ? 1500 : 500)
      await writeFile(destination, Buffer.alloc(1000))
      return { file: {} }
    } }
    const descriptors = [{ filename: "one", fileID: "1" }, { filename: "two", fileID: "2" }]
    await assert.rejects(downloadTelegramFiles(downloader, descriptors, root, { maxFiles: 1 }), /Too many/)
    assert.equal(downloaded, 0)
    await assert.rejects(downloadTelegramFiles(downloader, descriptors, root, { maxFileBytes: 2000, maxTotalBytes: 1500 }, { inline: false }), /exceeded/)
    const deferred = await downloadTelegramFiles({ downloadFile: async ({ destination }) => {
      await writeFile(destination, "bytes")
      return { file: {} }
    } }, [{ filename: "файл.txt", fileID: "deferred", size: 5 }], root, {}, { deferInline: true })
    assert.equal(deferred[0].inlinePending, true)
    assert.equal(deferred[0].url, undefined)
    assert.equal((await prepareInlineFiles(deferred))[0].url, "data:application/octet-stream;base64,Ynl0ZXM=")
    await cleanupFiles(deferred)

    const localPath = path.join(root, "source.txt"), targetPath = path.join(root, "saved.txt")
    await writeFile(localPath, "first")
    await transferFile({ localPath, targetPath, server: { transfer: { type: "local" } }, overwrite: false })
    await writeFile(localPath, "second")
    await assert.rejects(transferFile({ localPath, targetPath, server: {}, overwrite: false }), /already exists/)
    assert.equal(await readFile(targetPath, "utf8"), "first")
    assert.ok(Buffer.byteLength(safeFilename("файл".repeat(80))) <= 160)
    assert.equal(safeFilename(".."), "file")
    const longCaption = artifactFileCaptionHtml("<&>".repeat(400), ["/workspace/" + "<&>".repeat(400)])
    assert.ok(longCaption.length <= 950)
    assert.match(longCaption, /<blockquote>[\s\S]*<\/blockquote>$/)
    assert.equal((longCaption.match(/<blockquote>/g) || []).length, 1)
    assert.equal((longCaption.match(/<\/blockquote>/g) || []).length, 1)

    for (const C of [GroqSpeechClient, OpenRouterSpeechClient]) {
      const client = new C({ apiKey: "test", url: "http://provider.invalid", timeoutMs: 1000 }, {},
        async () => new Response("private provider payload must not appear", { status: 500 }))
      await assert.rejects(client.transcribeFile({ localPath, filename: "audio.ogg" }, { apiModel: "test" }), (error) => {
        assert.match(error.message, /HTTP 500/)
        assert.doesNotMatch(error.message, /private provider payload/)
        return true
      })
    }

    let entered = 0, unlock, ready
    const held = new Promise((resolve) => { unlock = resolve })
    const admitted = new Promise((resolve) => { ready = resolve })
    const gateway = startArtifactGateway({ config: { artifacts: { enabled: true, token: "test", port: 0, listenHost: "127.0.0.1", maxPayloadBytes: 65536, maxTextChars: 3400, maxCaptionChars: 900 }, telegram: { botApi: { mode: "cloud" } } },
      state: { artifactsTopic: () => ({ chatId: -1001, topicId: 1 }) }, telegram: { sendMessage: async () => { if (++entered === 4) ready(); await held; return { message_id: entered } } } })
    await new Promise((resolve) => gateway.once("listening", resolve))
    const url = `http://127.0.0.1:${gateway.address().port}/artifacts/send`
    const send = () => fetch(url, { method: "POST", headers: { authorization: "Bearer test", "content-type": "application/json" }, body: JSON.stringify({ mode: "text", text: "audit" }) })
    const active = Array.from({ length: 4 }, send)
    try {
      await admitted
      const overflow = await send()
      assert.equal(overflow.status, 503)
      assert.equal(overflow.headers.get("retry-after"), "5")
      assert.equal((await overflow.json()).error, "gateway_busy")
      unlock()
      for (const response of await Promise.all(active)) assert.equal((await response.json()).ok, true)
    } finally { unlock(); gateway.closeAllConnections(); await new Promise((resolve) => gateway.close(resolve)) }

    let photoFailure = Object.assign(new Error("PHOTO_INVALID_DIMENSIONS"), { status: 400 }), documents = 0
    const filesGateway = startArtifactGateway({ config: { artifacts: { enabled: true, token: "test", port: 0, listenHost: "127.0.0.1", maxFileBytes: 1024, maxTextChars: 3400, maxCaptionChars: 900 },
      telegram: { botApi: { mode: "local", spoolDir: path.join(root, "spool") } } }, state: { artifactsTopic: () => ({ chatId: -1001, topicId: 1 }) },
      telegram: { local: true, sendPhoto: async () => { throw photoFailure }, sendDocument: async ({ file }) => {
        documents++
        assert.equal(await readFile(file.localPath, "utf8"), "bytes")
        return { message_id: documents }
      } } })
    await new Promise((resolve) => filesGateway.once("listening", resolve))
    const fileSend = () => fetch(`http://127.0.0.1:${filesGateway.address().port}/artifacts/send-file`, {
      method: "POST", headers: { authorization: "Bearer test", "content-type": "image/png",
        "x-opencodebot-artifact-meta": Buffer.from(JSON.stringify({ file: { filename: "photo.png", contentType: "image/png" } })).toString("base64url") }, body: "bytes" })
    try {
      const rejected = await fileSend()
      assert.equal((await rejected.json()).messages[0].method, "sendDocument")
      photoFailure = new Error("uncertain network failure")
      const uncertain = await fileSend()
      assert.equal(uncertain.status, 500)
      await uncertain.json()
      assert.equal(documents, 1)
    } finally { filesGateway.closeAllConnections(); await new Promise((resolve) => filesGateway.close(resolve)) }

    const queue = new PromptQueue(async () => {}, { onDrop: async (files) => { assert.equal(files.length, 0) } })
    const binding = { serverID: "local", sessionID: "bounded" }
    queue.markBusy(binding)
    for (let i = 0; i < 20; i++) assert.equal((await queue.enqueue(binding, "queued")).status, "queued")
    assert.equal((await queue.enqueue(binding, "overflow")).status, "full")
    queue.delete(binding, 1)
    assert.equal((await queue.enqueue(binding, "replacement")).status, "queued")
    const byteBound = new PromptQueue(async () => {})
    byteBound.markBusy(binding)
    assert.equal((await byteBound.enqueue(binding, "large inline file", [{ inlinePending: true, size: 50 * 1024 * 1024 }])).status, "full")

    const tg = new TelegramClient("test")
    const calls = []
    tg.request = async (method, payload) => { calls.push({ method, payload }); return { message_id: 42 } }
    assert.equal(await tg.forumTopicExists({ chatId: -1001, topicId: 1 }), true)
    assert.deepEqual(calls.map((call) => call.method), ["sendRichMessage", "deleteMessage"])
    assert.equal(calls[0].payload.ephemeral_message_parameters, undefined)
    assert.ok(!calls.some((call) => Object.hasOwn(call.payload, "name")))

    const snapshot = structuredClone(c.promptProfiles.sol)
    snapshot.model.variant = "medium"
    const pending = { chatId: -1001, topicId: 1, serverID: "local", promptProfileName: "sol", promptProfile: snapshot }
    await state.addPendingTopic(1, pending)
    let created = 0, model, payload
    const backend = {
      createSession: async () => { created++; await new Promise((resolve) => setTimeout(resolve, 5)); return { id: "launch" } },
      defaultNewSessionDirectory: () => undefined,
      switchSessionModel: async (_server, _session, value) => { model = value },
      selectSystemPrompt: async () => {},
      server: () => ({}),
      promptAsync: async (_server, _session, value) => { payload = value },
    }
    const message = { chat: { id: -1001 }, from: { id: 42 }, message_thread_id: 1, message_id: 2 }
    const currentPending = state.pendingTopic(1, -1001)
    const pair = await Promise.all([1, 2].map(() => bindPendingTopicSession({ state, opencode: backend, pending: currentPending, message })))
    assert.equal(created, 1)
    assert.equal(pair[0].sessionID, pair[1].sessionID)
    const router = createPromptRouter({ config: c, state, telegram: { sendMessage: async () => ({ message_id: 3 }), editMessageText: async () => {}, deleteMessage: async () => {} },
      opencode: backend, renderer: { shouldPinUserPrompts: () => false }, scheduleReconcile: () => {}, logError: () => {} })
    await router.queueTelegramPrompt("launch", "first prompt", { message, binding: pair[0] })
    assert.equal(model.variant, "medium")
    assert.equal(payload.variant, "medium")
    assert.equal(c.promptProfiles.sol.model.variant, "high")
    for (const actor of [42, 43]) {
      const waitingMessage = { ...message, from: { id: actor } }
      await router.queueTelegramPrompt(`-1001:1:${actor}`, "buffered ".repeat(500), { message: waitingMessage, binding: pair[0] })
    }
    assert.equal(router.multipartPrompts.pending.size, 2)
    const disposed = await router.discardTopicBuffers(-1001, 1)
    assert.equal(disposed.multipart, true)
    assert.equal(router.multipartPrompts.pending.size, 0)
    await state.enableFinalNotificationsFor(42)
    await state.enableFinalNotificationsFor(43)
    c.finalNotifications.userIds = [42, 43]
    const notifyCommands = createTelegramCommandHandlers({ config: c, state, telegram: { sendMessage: async () => ({ message_id: 4 }) },
      multipartPrompts: { flushKey: async () => {} } })
    await notifyCommands.handle(message, { name: "notify_off", args: "" }, "unused")
    assert.equal(state.finalNotificationsEnabledFor(42), false)
    assert.equal(state.finalNotificationsEnabledFor(43), true)
    console.log("delivery: launch snapshot, queue/download/gateway bounds, provider privacy, collision protection, marker recovery and non-mutating topic checks verified")
  } finally { await rm(root, { recursive: true, force: true }) }
}

async function smokeAuthenticatedBackend() {
  for (const username of [undefined, "operator"]) {
    const required = `Basic ${Buffer.from(`${username ?? "opencode"}:test-password`).toString("base64")}`
    let admitted = 0, observed = false
    const server = createServer((request, response) => {
      if (request.headers.authorization !== required) { response.writeHead(401); response.end(); return }
      admitted++
      if (request.url === "/global/event") {
        response.writeHead(200, { "content-type": "text/event-stream" })
        response.write('data: {"type":"audit.connected"}\r\n\r\n')
      } else { response.writeHead(200, { "content-type": "application/json" }); response.end("[]") }
    })
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const signal = new AbortController()
    const timer = setTimeout(() => signal.abort(), 3000)
    try {
      const client = new OpenCodeClient({ opencode: { username, password: "test-password", mirrorScope: "global",
        servers: [{ id: "local", url: `http://127.0.0.1:${server.address().port}` }] } })
      assert.deepEqual(await client.listSessions("local"), [])
      await client.subscribeEvents("local", async (_server, event) => {
        assert.equal(event.type, "audit.connected")
        observed = true
        signal.abort()
      }, signal.signal)
      assert.equal(observed, true)
      assert.equal(admitted, 2)
    } finally { clearTimeout(timer); signal.abort(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)) }
  }
  console.log("backend: default/custom Basic Auth and CRLF SSE verified over real local HTTP")
}

async function smokeI18n() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-i18n-smoke-"))
  try {
    const state = new StateStore(path.join(root, "state.json"))
    await state.load()
    configureI18n({ state, defaultLanguage: "en" })
    assert.equal(getLanguage(), "en")
    assert.equal(telegramBotCommands().length, 13)
    assert.equal(telegramBotCommands().some((item) => item.command === "help"), false)
    assert.ok(telegramBotCommands().some((item) => item.command === "reminder"))
    assert.ok(telegramBotCommands().some((item) => item.command === "export"))
    assert.match(telegramBotCommands().find((item) => item.command === "menu").description, /control center/)
    assert.equal(telegramBotCommands().some((item) => item.command === "lang"), false)
    assert.ok(catalogKeys().length > 150)
    assert.match(tFor("ru", "polling.unknownCommand"), /Неизвестная команда/)
    assert.match(tFor("ru", "questions.doneTitle"), /Ответы отправлены/)
    assert.match(tFor("ru", "updates.failureTitle"), /Не удалось обновить/)
    assert.equal(tFor("ru", "speech.transcribing"), "🎙️ Распознаю аудио…")
    assert.match(tFor("ru", "artifacts.saved", { serverHtml: "nuc", body: "file.txt" }), /Сохранено/)
    assert.match(tFor("ru", "sessionError.message.ContextOverflowError"), /Контекст сессии слишком велик/)
    await setLanguage("ru")
    assert.equal(state.data.ui.language, "ru")
    assert.equal(getLanguage(), "ru")
    assert.match(telegramBotCommands().find((item) => item.command === "menu").description, /центр управления/)
    assert.match(t("controlMenu.title"), /Центр управления/)
    assert.match(t("finalVoice.automaticEnabled"), /включена глобально/)
    const russianFinal = finalNotificationMarkdown({ topicSource: { title: "KFR101 (dima)", iconCustomEmojiId: "123", iconEmoji: "⚡️" }, serverID: "dima", promptText: "" })
    assert.ok(russianFinal.startsWith("💬 *Топик:* ![⚡️](tg://emoji?id=123) KFR101 \\(dima\\)"))
    assert.doesNotMatch(russianFinal, /Финальный ответ готов/)
    configureI18n({ state, defaultLanguage: "en" })
    assert.equal(getLanguage(), "ru")
    await setLanguage("en")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeFinalVoiceFlow() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-final-voice-smoke-"))
  const requests = []
  const opus = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(24), Buffer.from("OpusHead"), Buffer.alloc(8)])
  let speechFailure = null
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    requests.push({ url: request.url, body: JSON.parse(body), headers: request.headers })
    if (request.url === "/chat/completions") {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ choices: [{ message: { content: "Короткое итоговое сообщение." } }] }))
      return
    }
    if (request.url === "/audio/speech") {
      const failure = speechFailure
      speechFailure = null
      if (failure === "body") {
        response.writeHead(200, { "content-type": "audio/ogg", "content-length": opus.length })
        response.flushHeaders()
        response.write(opus.subarray(0, 3))
        setTimeout(() => response.destroy(), 10)
        return
      }
      response.writeHead(200, { "content-type": "audio/ogg", ...(failure === "checksum" ? { "x-content-sha256": "0".repeat(64) } : {}) })
      response.end(opus)
      return
    }
    response.writeHead(404).end()
  })
  const { url, close } = await listen(server)
  try {
    const state = new StateStore(path.join(root, "state.json"))
    await state.load()
    await state.update((data) => {
      data.finalVoice = {
        settings: { enabled: true, prompt: "Глобальный общий промпт." },
        sent: [],
      }
      data.bindings.push(
        { chatId: -1001, topicId: 77, topicTitle: "Старый топик", title: "Старый", serverID: "old", sessionID: "old-session", disabled: true },
        { chatId: -1001, topicId: 77, topicTitle: null, title: "Ручной топик", serverID: "dima", sessionID: "active-session" },
      )
    })
    let resolveVoice
    let voiceSent = new Promise((resolve) => { resolveVoice = resolve })
    let nextVoiceMessageId = 901
    const replies = []
    const telegram = {
      sendVoice: async (payload) => {
        resolveVoice(payload)
        return { message_id: nextVoiceMessageId++ }
      },
      deleteMessage: async () => {},
      editMessageText: async () => {},
      replyMessage: async (payload) => {
        replies.push(payload.text)
        return { message_id: 902 }
      },
    }
    const finalVoice = new FinalVoiceModule({
      config: normalizeFinalVoiceConfig({
        enabled: true,
        summary: {
          baseURL: url,
          apiKeyEnv: "DEEPSEEK_API_KEY",
          model: "deepseek-flash",
          defaultPrompt: "Сделай короткое суммари.",
          requestBody: { max_tokens: 393216, thinking: { type: "enabled" }, reasoning_effort: "max" },
        },
        tts: {
          defaultProfile: "silero",
          profiles: {
            silero: {
              baseURL: url,
              model: "silero-ru-v5.6",
              voices: ["xenia", "eugene"],
              defaultVoice: "xenia",
              responseFormat: "opus",
              idempotentRequests: true,
            },
          },
        },
        defaults: {
          enabled: true,
          minFinalChars: 0,
          introTemplate: "Пришло новое сообщение из топика, {topicname}, на сервере, {server}.",
        },
      }, { DEEPSEEK_API_KEY: "temporary-test-key" }),
      state,
      telegram,
    })
    await finalVoice.start()
    assert.equal(state.data.finalVoice.settings.enabled, true)
    assert.equal(state.data.finalVoice.settings.prompt, "Глобальный общий промпт.")
    assert.equal(finalVoice.enqueueAutomatic({
      serverID: "nuc",
      sessionID: "session-1",
      assistantMessageID: "assistant-1",
      finalText: "Полный финальный ответ.",
      telegramChatID: -1001,
      telegramTopicID: 77,
      telegramTopicTitle: "TTS-opencode (nuc)",
      telegramFinalMessageID: 88,
    }), true)
    const sent = await Promise.race([voiceSent, wait(2_000).then(() => { throw new Error("Final Voice smoke timed out") })])
    assert.equal(sent.replyToMessageId, 88)
    assert.equal(sent.topicId, 77)
    assert.deepEqual(sent.bytes, opus)
    assert.equal(requests[0].url, "/chat/completions")
    assert.equal(requests[0].body.model, "deepseek-flash")
    assert.equal(requests[0].body.reasoning_effort, "max")
    assert.equal(requests[0].body.messages[0].content, "Глобальный общий промпт.")
    assert.equal(requests[0].body.messages[1].content, "Полный финальный ответ.")
    assert.equal(requests[1].url, "/audio/speech")
    assert.equal(requests[1].body.voice, "xenia")
    assert.equal(requests[1].body.response_format, "opus")
    assert.match(requests[1].headers["idempotency-key"], /^opencodebot-[a-f0-9]{64}$/)
    assert.equal(requests[1].body.input, "Пришло новое сообщение из топика, ти ти эс опенкод, на сервере, нюк.\n\nКороткое итоговое сообщение.")
    assert.equal(speakableVoiceMetadata("KFR101"), "кей эф эр 101")
    await wait(25)
    assert.equal(state.data.finalVoice.sent[0].telegramMessageId, 901)
    const commandMessage = { chat: { id: -1001 }, message_id: 100, message_thread_id: 77 }
    const handlers = finalVoice.commandHandlers()
    voiceSent = new Promise((resolve) => { resolveVoice = resolve })
    await handlers.speak({
      chat: { id: -1001, title: "Fallback chat" },
      message_id: 601,
      message_thread_id: 77,
      reply_to_message: {
        message_id: 600,
        rich_message: {
          blocks: [{ type: "paragraph", text: { type: "plain", text: "Ручной Rich Message" } }],
        },
      },
    })
    const manualSent = await Promise.race([voiceSent, wait(2_000).then(() => { throw new Error("Manual Final Voice smoke timed out") })])
    assert.equal(manualSent.replyToMessageId, 600)
    assert.equal(requests[2].body.messages[1].content, "Ручной Rich Message")
    assert.equal(requests[3].body.input, "Пришло новое сообщение из топика, Ручной топик, на сервере, дима.\n\nКороткое итоговое сообщение.")
    assert.doesNotMatch(requests[2].body.messages[1].content, /Пришло новое сообщение/)
    voiceSent = new Promise((resolve) => { resolveVoice = resolve })
    await handlers.speak({
      chat: { id: -1001, title: "Fallback chat" },
      message_id: 602,
      message_thread_id: 77,
      quote: { text: "Текст внешней цитаты" },
    })
    const quotedSent = await Promise.race([voiceSent, wait(2_000).then(() => { throw new Error("Quoted Final Voice smoke timed out") })])
    assert.equal(quotedSent.replyToMessageId, 602)
    assert.equal(requests[4].body.messages[1].content, "Текст внешней цитаты")
    assert.equal(requests[5].body.input, "Пришло новое сообщение из топика, Ручной топик, на сервере, дима.\n\nКороткое итоговое сообщение.")
    await handlers.tts(commandMessage, "off")
    assert.equal(finalVoice.settings().enabled, false)
    const anotherTopic = { chat: { id: -1001 }, message_id: 101, message_thread_id: 999 }
    assert.deepEqual(Object.keys(handlers).sort(), ["speak", "tts"])
    await handlers.tts(anotherTopic, "")
    assert.equal(finalVoice.settings().enabled, false)
    await handlers.tts(anotherTopic, "on")
    assert.equal(finalVoice.settings().enabled, true)
    await handlers.tts(commandMessage, "status")
    assert.match(replies.at(-1), /Reasoning: max/)
    const profile = finalVoice.config.tts.profiles.silero
    const beforeRetry = requests.length
    speechFailure = "body"
    assert.deepEqual((await finalVoice.createSpeech("Число 42 и Python.", profile, "xenia")).bytes, opus)
    assert.equal(requests.length, beforeRetry + 2)
    assert.equal(requests[beforeRetry].headers["idempotency-key"], requests[beforeRetry + 1].headers["idempotency-key"])
    speechFailure = "checksum"
    await assert.rejects(finalVoice.createSpeech("Проверка целостности.", profile, "xenia"), /SHA-256/)
    finalVoice.stop()
  } finally {
    await close()
    await rm(root, { recursive: true, force: true })
  }
}

function smokeIncomingRichMessages() {
  const richMessage = {
    blocks: [
      { type: "section_heading", size: 2, text: "Plan" },
      {
        type: "paragraph",
        text: [
          "Read ",
          { type: "bold", text: "the docs" },
          " at ",
          { type: "url", text: "this link", url: "https://example.com/docs" },
          " ",
          { type: "custom_emoji", custom_emoji_id: "emoji-1", alternative_text: "✅" },
          " ",
          { type: "mathematical_expression", expression: "x + y" },
        ],
      },
      {
        type: "list",
        items: [
          { label: "-", blocks: [{ type: "paragraph", text: "first" }] },
          { label: "-", has_checkbox: true, is_checked: true, blocks: [{ type: "paragraph", text: "second" }] },
        ],
        caption: { text: "List caption", credit: "List credit" },
      },
      { type: "preformatted", language: "js", text: "console.log('ok')", caption: { text: "Code caption" } },
      {
        type: "details",
        header: "More",
        blocks: [{ type: "paragraph", text: "details body" }],
      },
      {
        type: "table",
        caption: { text: "Values", credit: "Table credit" },
        rows: [
          [{ text: "A" }, { text: "B" }],
          [{ text: "1" }, { text: "2" }],
        ],
      },
      {
        type: "blockquote",
        blocks: [{ type: "paragraph", text: "Quoted sentence" }],
        credit: "Quote credit",
        caption: { text: "Quote caption" },
      },
      { type: "pullquote", text: "Pull sentence", credit: "Pull credit", caption: { text: "Pull caption" } },
      {
        type: "collage",
        blocks: [
          {
            type: "photo",
            photo: [
              { file_id: "small-1", file_unique_id: "photo-1-small", width: 100, height: 100 },
              { file_id: "large-1", file_unique_id: "photo-1", width: 1200, height: 800, file_size: 1000 },
            ],
            caption: { text: "first image", credit: "Image credit" },
          },
          {
            type: "photo",
            photo: [{ file_id: "large-2", file_unique_id: "photo-2", width: 900, height: 900, file_size: 2000 }],
          },
        ],
      },
    ],
  }
  const normalized = normalizeTelegramRichMessage(richMessage)
  assert.match(normalized.text, /^## Plan/)
  assert.match(normalized.text, /the docs/)
  assert.match(normalized.text, /this link \(https:\/\/example\.com\/docs\)/)
  assert.match(normalized.text, /✅ x \+ y/)
  assert.match(normalized.text, /- \[x\] second/)
  assert.match(normalized.text, /List caption\n\n— List credit/)
  assert.match(normalized.text, /```js\nconsole\.log\('ok'\)\n```/)
  assert.match(normalized.text, /Code caption/)
  assert.match(normalized.text, /More\n\ndetails body/)
  assert.match(normalized.text, /A \| B\n1 \| 2\n\nValues\n\n— Table credit/)
  assert.match(normalized.text, /> Quoted sentence\n\n— Quote credit\n\nQuote caption/)
  assert.match(normalized.text, /> Pull sentence\n\n— Pull credit\n\nPull caption/)
  assert.match(normalized.text, /first image\n\n— Image credit/)
  assert.deepEqual(normalized.media.map((item) => item.file.file_id), ["large-1", "large-2"])
  assert.deepEqual(normalized.unsupportedTypes, [])

  const descriptors = extractTelegramFiles({ message_id: 42, rich_message: richMessage }, normalized)
  assert.deepEqual(descriptors.map((item) => item.fileID), ["large-1", "large-2"])
  assert.deepEqual(descriptors.map((item) => item.filename), ["rich-photo-42-1.jpg", "rich-photo-42-2.jpg"])

  const unsupported = normalizeTelegramRichMessage({
    blocks: [{ type: "video", caption: { text: { type: "plain", text: "video caption" } } }],
  })
  assert.equal(unsupported.text, "video caption")
  assert.deepEqual(unsupported.unsupportedTypes, ["video"])
}

async function smokeIncomingRichPolling() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencodebot-rich-polling-"))
  const handled = []
  let stopped = false
  let delivered = false
  const privateCommands = []
  const richMessage = {
    message_id: 77,
    message_thread_id: 88,
    chat: { id: -1001 },
    from: { id: 7 },
    rich_message: {
      blocks: [
        { type: "paragraph", text: { type: "plain", text: "inspect this image" } },
        {
          type: "photo",
          photo: [{ file_id: "rich-image", file_unique_id: "rich-image-unique", width: 1280, height: 720 }],
        },
      ],
    },
  }
  const state = {
    chatId: -1001,
    data: { runtime: {} },
    isArtifactsTopic: () => false,
    isSoundsTopic: () => false,
    async update(mutator) { mutator(this.data) },
  }
  const polling = createTelegramPolling({
    config: { paths: { statePath: path.join(directory, "state.json") }, telegram: { allowedUserIds: [7], chatId: -1001 }, mirror: {} },
    commands: [],
    state,
    telegram: {
      async getUpdates() {
        if (delivered) { await wait(5); return [] }
        delivered = true
        return [
          { update_id: 1, message: { ...richMessage, rich_message: undefined, text: "Stale personal input", ephemeral_message_id: 501 } },
          { update_id: 2, message: { ...richMessage, ephemeral_message_id: 502 } },
          { update_id: 3, message: { ...richMessage, rich_message: undefined, voice: { file_id: "private-voice" }, ephemeral_message_id: 503 } },
          { update_id: 4, message: { ...richMessage, rich_message: undefined, text: "/new", ephemeral_message_id: 504 } },
          { update_id: 5, message: richMessage },
        ]
      },
      async sendMessage() {},
    },
    commandHandlers: { async handle(_message, command) { privateCommands.push(command.name); return true } },
    handleVoiceMessage: async () => { throw new Error("Private menu voice must not be transcribed") },
    handleTopicLifecycleMessage: async () => false,
    handleAttachmentMessage: async (_message, promptKey, files, caption) => {
      handled.push({ caption, files, promptKey })
      stopped = true
    },
    extractTelegramFiles,
    hasPendingAttachmentBatch: () => false,
    queueTelegramPrompt: async () => { throw new Error("Private menu input must not become an agent prompt") },
    flushAttachmentText: async () => {},
    promptContext: () => ({}),
    multipartPromptKey: () => "-1001:88:7",
    flushPromptKey: async () => {},
    logError: (error) => { throw error },
  })
  try { await polling.poll({ shouldStop: () => stopped }) }
  finally { await rm(directory, { recursive: true, force: true }) }
  assert.equal(handled.length, 1)
  assert.deepEqual(privateCommands, ["new"])
  assert.equal(handled[0].caption, "inspect this image")
  assert.equal(handled[0].files[0].fileID, "rich-image")
  assert.equal(handled[0].promptKey, "-1001:88:7")
}

async function smokePollingHostIsolation() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opencodebot-host-polling-"))
  const startedAt = Date.now()
  const starts = new Map()
  let stopped = false
  let fetched = 0
  let requestedOffset
  let completed = 0
  let offsetWhileSlow
  const updates = [
    { update_id: 1, message: { message_id: 1, message_thread_id: 11, chat: { id: -1001 }, from: { id: 7 }, text: "slow one" } },
    { update_id: 2, message: { message_id: 2, message_thread_id: 12, chat: { id: -1001 }, from: { id: 7 }, text: "slow two" } },
    { update_id: 3, message: { message_id: 3, message_thread_id: 13, chat: { id: -1001 }, from: { id: 7 }, text: "fast one" } },
    { update_id: 4, message: { message_id: 4, message_thread_id: 13, chat: { id: -1001 }, from: { id: 7 }, text: "fast two" } },
  ]
  const state = {
    chatId: -1001,
    data: { runtime: {} },
    isArtifactsTopic: () => false,
    isSoundsTopic: () => false,
    findBindingByTopic: (_chatId, topic) => ({ serverID: Number(topic) === 13 ? "fast" : "slow" }),
    async update(mutator) { mutator(this.data) },
  }
  const polling = createTelegramPolling({
    config: { paths: { statePath: path.join(directory, "state.json") }, telegram: { allowedUserIds: [7], chatId: -1001 }, mirror: {} },
    commands: [],
    state,
    telegram: {
      async getUpdates(offset) {
        requestedOffset = offset
        fetched += 1
        if (fetched === 1) return updates.slice(0, 2)
        if (fetched === 2) return updates.slice(2)
        await wait(5)
        return []
      },
      async sendMessage() {},
    },
    commandHandlers: { async handle() { return false } },
    handleTopicLifecycleMessage: async () => false,
    extractTelegramFiles: () => [],
    hasPendingAttachmentBatch: () => false,
    queueTelegramPrompt: async (key, text) => {
      starts.set(text, Date.now() - startedAt)
      if (key === "11") await wait(250)
      if (text === "fast one") await wait(100)
      completed += 1
      if (completed === updates.length) stopped = true
    },
    flushAttachmentText: async () => {},
    promptContext: () => ({}),
    multipartPromptKey: (message) => String(message.message_thread_id),
    flushPromptKey: async () => {},
    logError: (error) => { throw error },
    maxConcurrentUpdatesPerGroup: 1,
  })
  const observeWatermark = wait(150).then(() => {
    offsetWhileSlow = requestedOffset
  })
  try { await polling.poll({ shouldStop: () => stopped }) }
  finally { await rm(directory, { recursive: true, force: true }) }
  await observeWatermark
  await wait(0)
  assert.ok(starts.get("fast one") < 100, JSON.stringify(Object.fromEntries(starts)))
  assert.ok(starts.get("fast two") - starts.get("fast one") >= 90, JSON.stringify(Object.fromEntries(starts)))
  assert.ok(starts.get("slow two") >= 200, JSON.stringify(Object.fromEntries(starts)))
  assert.equal(offsetWhileSlow, 5)
  assert.equal(requestedOffset, 5)
}

function smokeNestedRichListNormalization() {
  const simple = "1. one\n2. two\n"
  const fenced = "```md\n1. parent\n   - child\n```"
  assert.equal(normalizeNestedRichLists(simple), simple)
  assert.equal(normalizeNestedRichLists(fenced), fenced)

  const screenshotCase = [
    "## Nested list",
    "",
    "1. First top-level item.",
    "2. Item with **bold**, `code`, and [link](https://example.com).",
    "3. Third top-level item.",
    "4. Atomic transition:",
    "",
    "   - disable the old binding;",
    "   - create pending state.",
    "",
    "5. Preserve settings:",
    "",
    "   - server and directory;",
    "   - profile and title.",
    "",
    "6. Final top-level item.",
  ].join("\n")
  const normalized = normalizeNestedRichLists(screenshotCase)
  assert.match(normalized, /1⁠\. First top-level item\.  \n/)
  assert.match(normalized, /2⁠\. Item with \*\*bold\*\*, `code`, and \[link\]\(https:\/\/example\.com\)\.  \n/)
  assert.match(normalized, /4⁠\. Atomic transition:  \n • disable the old binding;  \n • create pending state\.  \n5⁠\. Preserve settings:/)
  assert.match(normalized, / • profile and title\.  \n6⁠\. Final top-level item\./)
  assert.doesNotMatch(normalized, /\n\s+5⁠\./)

  const deepMixed = [
    "7. outer",
    "   - nested unordered",
    "     1. deeply nested ordered",
    "   - nested sibling",
    "8. outer sibling",
  ].join("\n")
  assert.equal(
    normalizeNestedRichLists(deepMixed),
    ["7⁠. outer  ", " • nested unordered  ", "  1⁠. deeply nested ordered  ", " • nested sibling  ", "8⁠. outer sibling"].join("\n"),
  )

  const quoted = ["> 1. parent", ">    - child", "> 2. back"].join("\n")
  assert.equal(normalizeNestedRichLists(quoted), ["> 1⁠. parent  ", ">  • child  ", "> 2⁠. back"].join("\n"))

  const taskAndCode = [
    "1. [ ] task with code:",
    "",
    "   ```js",
    "   const value = 1",
    "   ```",
    "",
    "   - nested follow-up",
    "2. back to top",
  ].join("\n")
  const codeNormalized = normalizeNestedRichLists(taskAndCode)
  assert.match(codeNormalized, /1⁠\. \\\[ ] task with code:/)
  assert.match(codeNormalized, /```js\nconst value = 1\n```/)
  assert.match(codeNormalized, / • nested follow-up/)
  assert.match(codeNormalized, /2⁠\. back to top/)
}

async function smokeFinalBlockFormatting() {
  const source = "> **Да, уведомление после компакта возможно.** Топик получит `🗜️ session compacted`.\n> Продолжение цитаты.\n\nТекст после цитаты."
  const expected = "> 🏁 **Да, уведомление после компакта возможно.** Топик получит `🗜️ session compacted`.\n> Продолжение цитаты.\n\nТекст после цитаты."
  const markdown = prepareRichMarkdown(withFinalAnswerMarker(source))
  assert.equal(markdown, expected)
  assert.deepEqual(fromMarkdown(markdown).children.map((node) => node.type), ["blockquote", "paragraph"])
  assert.equal(withFinalAnswerMarker(">> **Nested**"), ">> 🏁 **Nested**")
  assert.equal(withFinalAnswerMarker("Обычный ответ"), "🏁 Обычный ответ")
  const heading = "# Что на самом деле значит «уничтожить dotmd»\n\n> **Главный результат.** Содержимое цитаты.\n\n## Три разных dotmd"
  const markedHeading = prepareRichMarkdown(withFinalAnswerMarker(heading))
  assert.equal(markedHeading, "# 🏁 Что на самом деле значит «уничтожить dotmd»\n\n> **Главный результат.** Содержимое цитаты.\n\n## Три разных dotmd")
  assert.deepEqual(fromMarkdown(markedHeading).children.map((node) => node.type), ["heading", "blockquote", "heading"])
  assert.equal(withFinalAnswerMarker("### Подзаголовок"), "### 🏁 Подзаголовок")
  assert.equal(withFinalAnswerMarker("```js\nconst x = 1\n```"), "🏁\n\n```js\nconst x = 1\n```")
  assert.equal(withFinalAnswerMarker("- первый\n- второй"), "🏁\n\n- первый\n- второй")
  assert.deepEqual(fromMarkdown(withFinalAnswerMarker("```js\nconst x = 1\n```")).children.map((node) => node.type), ["paragraph", "code"])
  assert.deepEqual(fromMarkdown(withFinalAnswerMarker("- первый\n- второй")).children.map((node) => node.type), ["paragraph", "list"])

  const sent = []
  const renderer = new MirrorRenderer({
    telegram: { async sendRichMessage(payload) { sent.push(payload); return { message_id: 1 } } },
    state: {},
    config: { mirror: { maxTelegramChars: 4096 } },
  })
  await renderer.assistantMessage({ chatId: 123, topicId: 456, serverID: "test", sessionID: "quote" }, source)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].markdown, expected)
  assert.equal(sent[0].skipEntityDetection, true)
  await renderer.assistantMessage({ chatId: 123, topicId: 456, serverID: "test", sessionID: "heading" }, heading)
  assert.equal(sent[1].markdown, markedHeading)
}

async function smokeMirrorModeCommands() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-mode-smoke-"))
  const statePath = path.join(root, "state.json")
  const sent = []
  try {
    const state = new StateStore(statePath)
    await state.load()
    configureI18n({ state, defaultLanguage: "en" })
    assert.equal(state.mirrorMode(), "economy")
    let menuRefreshes = 0
    const handlers = createTelegramCommandHandlers({
      config: { promptProfiles: {} },
      state,
      telegram: { async sendMessage(message) { sent.push(message) } },
      opencode: {},
      promptQueue: {},
      multipartPrompts: { async flushKey() {} },
      createPendingTopic: async () => {},
      refreshCommandMenu: async () => { menuRefreshes += 1 },
    })
    const message = { chat: { id: 123 }, message_thread_id: 456 }
    assert.equal(await handlers.handle(message, { name: "mode", args: "economy" }, "123:456"), true)
    assert.equal(state.mirrorMode(), "economy")
    assert.match(sent.at(-1).text, /Mode: <b>ECONOMY<\/b>/)
    const reloaded = new StateStore(statePath)
    await reloaded.load()
    assert.equal(reloaded.mirrorMode(), "economy")
    assert.equal(await handlers.handle(message, { name: "mode", args: "full" }, "123:456"), true)
    assert.equal(state.mirrorMode(), "full")
    assert.equal(await handlers.handle(message, { name: "lang", args: "ru" }, "123:456"), true)
    assert.equal(state.data.ui.language, "ru")
    assert.equal(menuRefreshes, 1)
    assert.match(sent.at(-1).text, /переключён на русский/)
    assert.equal(await handlers.handle(message, { name: "mode", args: "" }, "123:456"), true)
    assert.match(sent.at(-1).text, /Режим зеркала/)
    assert.equal(await handlers.handle(message, { name: "lang", args: "eng" }, "123:456"), true)
    assert.equal(state.data.ui.language, "en")
    assert.equal(menuRefreshes, 2)
    assert.match(sent.at(-1).text, /switched to English/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeMirrorModeRendering() {
  let mode = "full"
  const sent = []
  const renderer = new MirrorRenderer({
    config: {
      mirror: { hiddenTools: ["todowrite"], toolBatchMaxLines: 50, toolBatchMaxChars: 3000, maxTelegramChars: 3900 },
      telegram: { pinUserPrompts: false },
    },
    state: { mirrorMode: () => mode },
    telegram: {
      async sendMessage(message) {
        sent.push(message)
        return { message_id: sent.length }
      },
      async editMessageText() {},
    },
  })
  const binding = { serverID: "nuc", sessionID: "ses_mode", chatId: "123", topicId: 456 }
  await renderer.toolCalled(binding, { callID: "read-full", tool: "read", input: { filePath: "/tmp/a" } })
  await renderer.toolResult(binding, { callID: "read-full", tool: "read", output: "ok", ok: true })
  assert.equal(sent.length, 1)
  await renderer.toolCalled(binding, { callID: "task-full", tool: "task", input: { subagent_type: "explore", prompt: "inspect" } })
  await renderer.toolResult(binding, { callID: "task-full", tool: "task", output: "done", ok: true })
  assert.equal(sent.length, 2)
  assert.equal(sent.at(-1).text, "🤖 Subagent spawned: <code>explore</code>")
  await renderer.toolCalled(binding, { callID: "task-title-late", tool: "task", input: {} })
  assert.equal(sent.length, 2)
  await renderer.toolCalled(binding, { callID: "task-title-late", tool: "task", input: { subagent_type: "explore", description: "Deep harness exploration" } })
  await renderer.toolResult(binding, { callID: "task-title-late", tool: "task", output: "done", ok: true })
  assert.equal(sent.length, 3)
  assert.equal(sent.at(-1).text, "🤖 Subagent spawned: <code>Deep harness exploration</code>")
  await renderer.toolCalled(binding, { callID: "prompt-tool-full", tool: "image", input: { prompt: "draw" } })
  await renderer.toolResult(binding, { callID: "prompt-tool-full", tool: "image", output: "ok", ok: true })
  assert.equal(sent.length, 4)
  assert.doesNotMatch(sent.at(-1).text, /Subagent spawned/)
  mode = "economy"
  await renderer.toolCalled(binding, { callID: "read-economy", tool: "read", input: { filePath: "/tmp/b" } })
  await renderer.toolResult(binding, { callID: "read-economy", tool: "read", output: "ok", ok: true })
  assert.equal(sent.length, 4)
  await renderer.toolCalled(binding, { callID: "task-economy", tool: "task", input: { subagent_type: "general", prompt: "inspect" } })
  await renderer.toolResult(binding, { callID: "task-economy", tool: "task", output: "done", ok: true })
  assert.equal(sent.length, 5)
  assert.equal(sent.at(-1).text, "🤖 Subagent spawned: <code>general</code>")
  await renderer.compactTools(binding, ["📄 Read /tmp/c"])
  assert.equal(sent.length, 5)
}

function smokeFinalToolSummary() {
  const messages = [
    { info: { id: "old-user", role: "user" }, parts: [{ type: "text", text: "old" }] },
    { info: { id: "old-assistant", role: "assistant" }, parts: [{ id: "old-read", type: "tool", tool: "read", state: { status: "completed", input: { filePath: "old.txt" } } }] },
    { info: { id: "user", role: "user" }, parts: [{ type: "text", text: "change files" }] },
    { info: { id: "assistant", role: "assistant" }, parts: [
      { id: "read-1", type: "tool", tool: "read", state: { status: "completed", input: { filePath: "src/a.mjs" } } },
      { id: "read-2", type: "tool", tool: "read", state: { status: "completed", input: { filePath: "src/b.mjs" } } },
      { id: "patch-1", type: "tool", tool: "apply_patch", state: { status: "completed", input: { patchText: "*** Begin Patch\n*** Update File: /home/bloob/repo/src/a.mjs\n*** Move to: /home/bloob/repo/src/moved.mjs\n*** Add File: /home/bloob/repo/src/new.mjs\n*** End Patch" } } },
      { id: "edit-1", type: "tool", tool: "edit", state: { status: "completed", input: { filePath: "C:\\repo\\src\\edit.mjs" } } },
      { id: "write-1", type: "tool", tool: "write", state: { status: "error", input: { filePath: "src/failed.mjs" } } },
      { id: "task-1", type: "tool", tool: "task", state: { status: "completed", input: { subagent_type: "explore", prompt: "inspect" } } },
      { id: "todo-1", type: "tool", tool: "todowrite", state: { status: "completed", input: {} } },
    ] },
  ]
  const summary = toolSummaryBeforeAssistant(messages, "assistant", ["todowrite"])
  assert.deepEqual(summary.tools, [
    { name: "Read", count: 2, failed: 0 },
    { name: "Patch", count: 1, failed: 0 },
    { name: "Edit", count: 1, failed: 0 },
    { name: "Write", count: 1, failed: 1 },
  ])
  assert.deepEqual(summary.patchedFiles, ["/home/bloob/repo/src/a.mjs", "/home/bloob/repo/src/moved.mjs", "/home/bloob/repo/src/new.mjs", "C:\\repo\\src\\edit.mjs"])
  const turnMessages = [
    { info: { id: "user-meta", role: "user", time: { created: 1000 }, model: { providerID: "openai", modelID: "gpt-5.6-sol-fast" }, variant: "max" } },
    { info: { id: "assistant-tool", role: "assistant", time: { created: 2000, completed: 4000 }, modelID: "gpt-5.6-sol-fast", tokens: { input: 12_000_000, output: 40_000, reasoning: 20_000, cache: { read: 18_000_000, write: 0 } } }, parts: [
      { type: "tool", tool: "bash", state: { status: "completed", time: { start: 2200, end: 4700 } } },
      { type: "tool", tool: "figma_metadata", state: { status: "error", time: { start: 2300, end: 3800 } } },
    ] },
    { info: { id: "assistant-meta", role: "assistant", time: { created: 5000, completed: 8_295_000 }, modelID: "gpt-5.6-sol-fast", tokens: { input: 12_000_000, output: 33_300, reasoning: 27_200, cache: { read: 18_500_000, write: 0 } } }, parts: [
      { type: "tool", tool: "crw_search", state: { status: "completed", time: { start: 6000, end: 9000 } } },
    ] },
  ]
  const turnMetadata = turnMetadataBeforeAssistant(turnMessages, "assistant-meta")
  const tokenUsage = turnTokenUsageBeforeAssistant(turnMessages, "assistant-meta")
  const debugMessages = [
    { info: { id: "debug-user", role: "user", time: { created: 0 } } },
    { info: { id: "debug-tool", role: "assistant", time: { created: 1000, completed: 11_000 }, tokens: { output: 400, reasoning: 100 } }, parts: [
      { type: "tool", tool: "bash", state: { status: "completed", time: { start: 3000, end: 5000 } } },
    ] },
    { info: { id: "debug-final", role: "assistant", time: { created: 12_000, completed: 22_000 }, tokens: { output: 300, reasoning: 100 } }, parts: [] },
  ]
  const debugDiagnostics = runDiagnosticsBeforeAssistant(debugMessages, "debug-final")
  assert.deepEqual(turnMetadata, { durationMs: 8_294_000, modelID: "gpt-5.6-sol-fast", variant: "max" })
  assert.deepEqual(tokenUsage, { input: 24_000_000, output: 73_300, reasoning: 47_200, cacheRead: 36_500_000, cacheWrite: 0, total: 60_620_500, calls: 2 })
  assert.equal(formatDuration(turnMetadata.durationMs), "2h 18m 14s")
  assert.equal(formatTokenCount(tokenUsage.total), "60.6M")
  assert.deepEqual(debugDiagnostics.tools, { count: 1, totalMs: 2000, failed: 0 })
  assert.match(formatDebugDiagnosticsText(debugDiagnostics), /Tools\/MCP: 1 · Σ2\.0s · 0 failed/)
  assert.match(formatDebugDiagnosticsText(debugDiagnostics), /⚡ TPS: 50\.0 avg · p50 40\.0 · p95 62\.5/)
  assert.doesNotMatch(formatDebugDiagnosticsText(debugDiagnostics), /Wall:/)
  const notification = finalNotificationMarkdown({ topicSource: { title: "topic" }, serverID: "nuc", promptText: "change files", ...summary, ...turnMetadata, tokenUsage, debugDiagnostics })
  assert.match(notification, /^💬 \*Topic:\* topic/)
  assert.doesNotMatch(notification, /Final answer is ready/)
  assert.ok(notification.includes(">🔧 Tools: Read × 2; Patch × 1; Edit × 1; Write × 1 \\(1 failed\\)"))
  assert.ok(notification.includes(">🩹 Patched: a\\.mjs; moved\\.mjs; new\\.mjs; edit\\.mjs||"))
  assert.ok(notification.includes("⏱️ 2h 18m 14s · 🤖 gpt\\-5\\.6\\-sol\\-fast \\(max\\)"))
  assert.ok(notification.includes("🪙 Tokens: 60\\.6M · in 24\\.0M · out 120\\.5K · cache 36\\.5M"))
  assert.ok(notification.lastIndexOf("🐛 Run diagnostics") > notification.lastIndexOf("🩹 Patched"))
  assert.ok(notification.endsWith("||"))
  assert.doesNotMatch(notification, /\/home\/bloob|C:\\repo|old\.txt|failed\.mjs|Explore|Todo/)
}

async function smokeFinalNotificationDelivery() {
  const marked = new Set()
  const attempts = []
  let failingUserAttempts = 1
  const state = {
    finalNotificationUserIds: () => ["user-1", "user-2"],
    finalNotificationSent: (userID, serverID, sessionID, assistantMessageID) => marked.has(`${userID}:${serverID}:${sessionID}:${assistantMessageID}`),
    markFinalNotificationSent: async (userID, serverID, sessionID, assistantMessageID) => marked.add(`${userID}:${serverID}:${sessionID}:${assistantMessageID}`),
    debugEnabled: () => false,
  }
  const telegram = {
    async sendMessage(message) {
      attempts.push(message)
      if (message.chatId === "user-2" && failingUserAttempts > 0) {
        failingUserAttempts -= 1
        throw new Error("temporary Telegram failure")
      }
      return { message_id: attempts.length }
    },
  }
  const opencode = {
    async getSession() {
      return { id: "ses_retry", title: "Retry final notification" }
    },
    async messages() {
      return [
        { info: { id: "msg_user", role: "user", time: { created: 1000 } }, parts: [{ type: "text", text: "finish the work" }] },
        { info: { id: "msg_final", role: "assistant", parentID: "msg_user", finish: "stop", time: { created: 2000, completed: 3000 }, modelID: "gpt-5.6-sol", tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } } }, parts: [{ type: "text", text: "done" }] },
      ]
    },
  }
  const notifier = createFinalNotifier({
    config: { finalNotifications: { enabled: true, userIds: ["user-1", "user-2"], maxSentMarkers: 1000 } },
    state,
    telegram,
    opencode,
  })
  const binding = { chatId: -1001234567890, topicId: 456, serverID: "nuc", sessionID: "ses_retry", directory: "/tmp/work" }

  await notifier.notifyFinalAnswerReady(binding, { assistantMessageID: "msg_final", messageId: null })
  assert.equal(attempts.length, 0)
  assert.equal(marked.size, 0)

  await notifier.notifyFinalAnswerReady(binding, { assistantMessageID: "msg_final", messageId: 789 })
  assert.equal(marked.has("user-1:nuc:ses_retry:msg_final"), true)
  assert.equal(marked.has("user-2:nuc:ses_retry:msg_final"), false)
  assert.match(attempts[0].replyMarkup.inline_keyboard[0][0].url, /\/789$/)

  await notifier.notifyFinalAnswerReady(binding, { assistantMessageID: "msg_final", messageId: 789 })
  assert.equal(marked.has("user-2:nuc:ses_retry:msg_final"), true)
  const attemptsAfterRetry = attempts.length
  await notifier.notifyFinalAnswerReady(binding, { assistantMessageID: "msg_final", messageId: 789 })
  assert.equal(attempts.length, attemptsAfterRetry)

  const raceMarked = new Set()
  let raceAttempts = 0
  const raceNotifier = createFinalNotifier({
    config: { finalNotifications: { enabled: true, userIds: ["user-1"], maxSentMarkers: 1000 } },
    state: {
      finalNotificationUserIds: () => ["user-1"],
      finalNotificationSent: (userID, serverID, sessionID, assistantMessageID) => raceMarked.has(`${userID}:${serverID}:${sessionID}:${assistantMessageID}`),
      markFinalNotificationSent: async (userID, serverID, sessionID, assistantMessageID) => raceMarked.add(`${userID}:${serverID}:${sessionID}:${assistantMessageID}`),
      debugEnabled: () => false,
    },
    telegram: {
      async sendMessage() {
        raceAttempts += 1
        await new Promise((resolve) => setTimeout(resolve, 10))
        return { message_id: raceAttempts }
      },
    },
    opencode: {
      async getSession() { return { id: "ses_race", title: "Concurrent final notification" } },
      async messages() {
        return [
          { info: { id: "msg_race_user", role: "user", time: { created: 1000 } }, parts: [{ type: "text", text: "finish once" }] },
          { info: { id: "msg_race", role: "assistant", parentID: "msg_race_user", finish: "stop", time: { created: 2000, completed: 3000 } }, parts: [{ type: "text", text: "done once" }] },
        ]
      },
    },
  })
  const raceBinding = { ...binding, sessionID: "ses_race" }
  await Promise.all([
    raceNotifier.notifyFinalAnswerReady(raceBinding, { assistantMessageID: "msg_race", messageId: 901 }),
    raceNotifier.notifyFinalAnswerReady(raceBinding, { assistantMessageID: "msg_race", messageId: 902 }),
  ])
  assert.equal(raceAttempts, 1)
  assert.equal(raceMarked.size, 1)

  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-final-notification-state-"))
  try {
    const store = new StateStore(path.join(root, "state.json"))
    await store.load()
    await store.markFinalNotificationSent("user-1", "nuc", "ses_state", "msg_state")
    assert.equal(store.finalNotificationSent("user-1", "nuc", "ses_state", "msg_state"), true)
    assert.equal(store.finalNotificationSent("user-2", "nuc", "ses_state", "msg_state"), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeCoreFailureInvariants() {
  await smokeOpenCodeEventOrdering()
  await smokeOpenCodeRequestTimeout()
  await smokeOpenCodeMessagePaging()
  await smokeOpenCodeSessionModelSwitch()
  await smokeStatePruning()
  await smokeStateMarkerBatching()
  await smokeStateWriteRecovery()
  await smokeStrictConfigLoading()
  await smokeTelegramDownloadLimit()
}

async function smokeDeferredStatePersistence() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-state-deferred-"))
  const statePath = path.join(root, "state.json")
  try {
    const state = new StateStore(statePath)
    await state.load()
    assert.equal(state.contextTurnsForUser(42, 3), 3)
    await state.setContextTurnsForUser(42, 6)
    assert.equal(state.contextTurnsForUser(42, 3), 6)
    assert.equal(state.runAlertSent(42, "dima:session:user-1"), false)
    await state.markRunAlertSent(42, "dima:session:user-1")
    assert.equal(state.runAlertSent(42, "dima:session:user-1"), true)
    await state.recordPromptOrigin({
      chatID: 123,
      topicID: 456,
      telegramMessageID: 789,
      serverID: "dima",
      sessionID: "session",
      opencodeMessageID: "user-1",
    })
    await state.recordPromptOrigin({
      chatID: 123,
      topicID: 456,
      telegramMessageID: 790,
      serverID: "dima",
      sessionID: "session",
      opencodeMessageID: "user-2",
    })
    assert.equal(state.activePromptOrigin("dima", "session")?.opencodeMessageID, "user-2")
    assert.equal(state.activePromptOrigin("dima", "other-session"), null)
    const reloaded = new StateStore(statePath)
    await reloaded.load()
    assert.equal(reloaded.contextTurnsForUser(42, 3), 6)
    assert.equal(reloaded.runAlertSent(42, "dima:session:user-1"), true)
    assert.equal(reloaded.activePromptOrigin("dima", "session")?.opencodeMessageID, "user-2")

    let saves = 0
    const save = state.save.bind(state)
    state.save = async () => {
      saves += 1
      return save()
    }
    const seeded = await state.seedSeenSessions([])
    assert.equal(seeded, false)
    assert.equal(saves, 0)

    await state.updateDeferred((data) => {
      data.runtime.deferredSmoke = "saved"
      return true
    }, 20)
    const beforeFlush = JSON.parse(await readFile(statePath, "utf8"))
    assert.equal(beforeFlush.runtime.deferredSmoke, undefined)
    await new Promise((resolve) => setTimeout(resolve, 40))
    await state.flushDeferred()
    const afterFlush = JSON.parse(await readFile(statePath, "utf8"))
    assert.equal(afterFlush.runtime.deferredSmoke, "saved")
    assert.equal(saves, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeQuestionRecovery() {
  const server = { id: "dima", home: "/workspace" }
  const binding = { serverID: "dima", sessionID: "session-1", directory: "/workspace", chatId: 123, topicId: 456, topicTitle: "Questions" }
  const request = {
    id: "question-1",
    sessionID: binding.sessionID,
    questions: [{ header: "Choice", question: "Pick one", options: [{ label: "A", description: "First" }] }],
  }
  const records = new Map()
  let questionCalls = 0
  let sendCalls = 0
  let releaseSend
  const sendGate = new Promise((resolve) => {
    releaseSend = resolve
  })
  const state = {
    bindings: () => [binding],
    findBinding: () => binding,
    questionRecord: (requestID) => records.get(requestID),
    questionRecords: () => [...records.values()],
    async upsertQuestion(record) { records.set(record.requestID, structuredClone(record)) },
    async resolveQuestion(requestID, status, answers) {
      const record = records.get(requestID)
      records.set(requestID, { ...record, status, answers })
    },
    hasPendingQuestion: () => false,
  }
  const telegram = {
    async sendRichMessage() {
      sendCalls += 1
      await sendGate
      return { message_id: 999 }
    },
    async editRichMessage() {},
  }
  const opencode = {
    servers: new Map([[server.id, server]]),
    async questions() {
      questionCalls += 1
      return [request]
    },
  }
  const manager = createQuestionManager({
    config: { telegram: {}, finalNotifications: { userIds: [] } },
    state,
    telegram,
    opencode,
  })

  const eventSend = manager.handleEvent(server, binding, { type: "question.asked", properties: request })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const reconcileSend = manager.reconcileServer(server.id)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(questionCalls, 1)
  assert.equal(sendCalls, 1)
  releaseSend()
  await Promise.all([eventSend, reconcileSend])
  assert.equal(records.get(request.id).messageId, 999)

  await manager.handleEvent(server, binding, {
    type: "question.replied",
    properties: { requestID: request.id, sessionID: binding.sessionID, answers: [["A"]] },
  })
  assert.equal(records.get(request.id).status, "answered")
}

async function smokeRunAlerts() {
  const sent = []
  const markers = new Set()
  const state = {
    runAlertSent: (userID, alertKey) => markers.has(`${userID}:${alertKey}`),
    async markRunAlertSent(userID, alertKey) { markers.add(`${userID}:${alertKey}`) },
  }
  const alerter = createRunAlerter({
    config: { finalNotifications: { userIds: [11, 22] } },
    state,
    telegram: { async sendMessage(message) { sent.push(message); return { message_id: sent.length } } },
  })
  const binding = { serverID: "dima", sessionID: "session-1", chatId: -100123, topicId: 456, topicTitle: "Run topic" }

  assert.equal(await alerter.notify({
    binding,
    alertKey: "dima:session-1:user-1",
    kind: "error",
    detail: "Provider failed",
    topicMessageId: 789,
    sessionUrl: "https://example.test/session/1",
  }), 2)
  assert.equal(sent.length, 2)
  assert.ok(sent.every((message) => /OpenCodez run error/.test(message.text)))
  assert.ok(sent.every((message) => message.replyMarkup.inline_keyboard[0].length === 2))

  assert.equal(await alerter.notify({
    binding,
    alertKey: "dima:session-1:user-1",
    kind: "interrupted",
    detail: "No final response",
  }), 0)
  assert.equal(sent.length, 2)

  assert.equal(await alerter.notify({
    binding,
    alertKey: "dima:session-1:user-2",
    kind: "interrupted",
    detail: "No final response",
  }), 2)
  assert.equal(sent.length, 4)
  assert.ok(sent.slice(2).every((message) => /Run interrupted/.test(message.text)))
}

async function smokeOpenCodeMessagePaging() {
  const requests = []
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost")
    requests.push(url)
    if (url.pathname === "/session") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ id: "ses" }]))
      return
    }
    if (url.pathname === "/session/ses/message/msg-target") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ info: { id: "msg-target", role: "assistant" }, parts: [] }))
      return
    }
    const before = url.searchParams.get("before")
    const body = before
      ? [{ info: { id: "older", role: "assistant" }, parts: [] }]
      : [{ info: { id: "newer", role: "assistant" }, parts: [] }]
    const headers = { "content-type": "application/json" }
    if (!before) headers.link = `<http://localhost/session/ses/message?before=cursor-1>; rel="next"`
    response.writeHead(200, headers).end(JSON.stringify(body))
  })
  const { url, close } = await listen(server)
  try {
    const client = new OpenCodeClient({ opencode: { password: "", servers: [{ id: "local", url }] } })
    const sessions = await client.listSessions("local", { directory: "/tmp/work", start: 1234, limit: 50, search: "active" })
    const target = await client.message("local", "ses", "msg-target", { directory: "/tmp/work" })
    const first = await client.messagePage("local", "ses", { directory: "/tmp/work", limit: 20 })
    const second = await client.messagePage("local", "ses", { before: first.before, directory: "/tmp/work", limit: 20 })
    assert.equal(sessions[0].id, "ses")
    assert.equal(target.info.id, "msg-target")
    assert.equal(first.messages[0].info.id, "newer")
    assert.equal(first.before, "cursor-1")
    assert.equal(second.messages[0].info.id, "older")
    assert.equal(requests[0].searchParams.get("directory"), "/tmp/work")
    assert.equal(requests[0].searchParams.get("start"), "1234")
    assert.equal(requests[0].searchParams.get("limit"), "50")
    assert.equal(requests[0].searchParams.get("search"), "active")
    assert.equal(requests[1].pathname, "/session/ses/message/msg-target")
    assert.equal(requests[2].searchParams.get("limit"), "20")
    assert.equal(requests[3].searchParams.get("before"), "cursor-1")
  } finally {
    await close()
  }
}

async function smokeStateMarkerBatching() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-state-marker-batch-"))
  try {
    const state = new StateStore(path.join(root, "state.json"))
    await state.load()
    let saves = 0
    const save = state.save.bind(state)
    state.save = async () => {
      saves += 1
      return save()
    }
    await state.markAssistantMirrored("nuc", "ses", "msg-1")
    await state.markAssistantMirrored("nuc", "ses", "msg-1")
    await state.markAssistantMirroredMany("nuc", "ses", ["msg-1", "msg-2", "msg-3"])
    assert.equal(saves, 0)
    assert.equal(state.isAssistantMirrored("nuc", "ses", "msg-3"), true)
    const persisted = JSON.parse(await readFile(path.join(root, "state.json"), "utf8"))
    assert.equal(Object.hasOwn(persisted, "mirroredAssistantBySession"), false)
    assert.equal(Object.hasOwn(persisted, "mirroredUserBySession"), false)
    const reloaded = new StateStore(path.join(root, "state.json"))
    await reloaded.load()
    assert.equal(reloaded.isAssistantMirrored("nuc", "ses", "msg-3"), true)
    await rm(path.join(root, "state.json"), { force: true })
    const journalOnly = new StateStore(path.join(root, "state.json"))
    await journalOnly.load()
    assert.equal(journalOnly.isAssistantMirrored("nuc", "ses", "msg-3"), true)

  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeOpenCodeEventOrdering() {
  const events = []
  const connections = []
  const server = createServer((request, response) => {
    if (request.url !== "/global/event") {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.write("data: {\"directory\":\"/tmp/work\",\"payload\":{\"type\":\"first\",\"properties\":{}}}\n\n")
    response.write("data: {\"directory\":\"/tmp/work\",\"payload\":{\"type\":\"second\",\"properties\":{}}}\n\n")
    response.end()
  })
  const { url, close } = await listen(server)
  const controller = new AbortController()
  try {
    const client = new OpenCodeClient({ opencode: { password: "", mirrorScope: "global", servers: [{ id: "local", url }] } })
    await client.subscribeEvents("local", async (_server, event) => {
      assert.equal(event.directory, "/tmp/work")
      events.push(`start:${event.type}`)
      if (event.type === "first") await wait(25)
      events.push(`end:${event.type}`)
      if (event.type === "second") controller.abort()
    }, controller.signal, {
      onConnected: (connectedServer, details) => connections.push({ serverID: connectedServer.id, reconnected: details.reconnected }),
    })
    assert.deepEqual(events, ["start:first", "end:first", "start:second", "end:second"])
    assert.deepEqual(connections, [{ serverID: "local", reconnected: false }])
  } finally {
    controller.abort()
    await close()
  }
}

async function smokeOpenCodeRequestTimeout() {
  assert.equal(OPENCODE_REQUEST_TIMEOUT_MS, 120_000)
  const server = createServer((_request, _response) => {})
  const { url, close } = await listen(server)
  try {
    const client = new OpenCodeClient({ opencode: { password: "", mirrorScope: "global", servers: [{ id: "local", url }] } })
    await assert.rejects(() => client.listSessions("local", { timeoutMs: 20 }), /timed out after/)
  } finally {
    await close()
  }
}

async function smokeOpenCodeSessionModelSwitch() {
  let captured = null
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    captured = { method: request.method, url: request.url, body: JSON.parse(body) }
    response.writeHead(204).end()
  })
  const { url, close } = await listen(server)
  try {
    const client = new OpenCodeClient({ opencode: { password: "", mirrorScope: "global", servers: [{ id: "local", url }] } })
    await client.switchSessionModel("local", "ses_model", {
      providerID: "openai",
      modelID: "gpt-5.6-sol-fast",
      variant: "max",
    }, { directory: "/tmp/work" })
    assert.equal(captured.method, "POST")
    assert.equal(captured.url, "/api/session/ses_model/model?directory=%2Ftmp%2Fwork")
    assert.deepEqual(captured.body, {
      model: { providerID: "openai", id: "gpt-5.6-sol-fast", variant: "max" },
    })
  } finally {
    await close()
  }
}

async function smokeOpenCodeSummarizeClient() {
  let captured = null
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    captured = { method: request.method, url: request.url, body: JSON.parse(body) }
    response.writeHead(200, { "content-type": "application/json" }).end("true")
  })
  const { url, close } = await listen(server)
  try {
    const client = new OpenCodeClient({ opencode: { password: "", mirrorScope: "global", servers: [{ id: "local", url }] } })
    const result = await client.summarizeSession("local", "ses compact", {
      directory: "/tmp/work",
      model: { providerID: "openai", modelID: "gpt-5.6-sol" },
    })
    assert.equal(result, true)
    assert.equal(captured.method, "POST")
    assert.equal(captured.url, "/session/ses%20compact/summarize?directory=%2Ftmp%2Fwork")
    assert.deepEqual(captured.body, { providerID: "openai", modelID: "gpt-5.6-sol", auto: false })
  } finally {
    await close()
  }
}

async function smokeStatePruning() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-state-prune-smoke-"))
  const statePath = path.join(root, "state.json")
  try {
    const oversizedMessages = Array.from({ length: 300 }, (_, index) => `msg-${index}`)
    const oversizedBuckets = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`nuc:ses-${index}`, [String(index)]]))
    oversizedBuckets["nuc:big"] = oversizedMessages
    await writeFile(statePath, JSON.stringify({ version: 1, telegram: {}, mirroredAssistantBySession: oversizedBuckets, mirroredUserBySession: oversizedBuckets }))
    const state = new StateStore(statePath)
    await state.load()
    assert.ok(Object.keys(state.data.mirroredAssistantBySession).length <= 250)
    assert.equal(state.data.mirroredAssistantBySession["nuc:big"].length, 300)
    assert.equal(state.data.mirroredUserBySession["nuc:big"].length, 300)
    assert.equal(oversizedMessages.every((messageID) => state.isAssistantMirrored("nuc", "big", messageID)), true)
    await state.markAssistantMirrored("nuc", "big", "msg-300")
    assert.equal(state.data.mirroredAssistantBySession["nuc:big"].length, 301)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeStateWriteRecovery() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-state-recovery-smoke-"))
  const blockedParent = path.join(root, "blocked")
  const statePath = path.join(blockedParent, "state.json")
  try {
    await writeFile(blockedParent, "not a directory")
    const state = new StateStore(statePath)
    await assert.rejects(() => state.setMirrorMode("full"))

    await rm(blockedParent)
    await mkdir(blockedParent)
    await state.setMirrorMode("economy")

    const reloaded = new StateStore(statePath)
    await reloaded.load()
    assert.equal(reloaded.data.telegram.mirrorMode, "economy")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeStrictConfigLoading() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-config-smoke-"))
  const configPath = path.join(root, "config.json")
  const missingPath = path.join(root, "missing.json")
  const oldToken = process.env.OPENCODEBOT_SMOKE_TOKEN
  const oldAllowed = process.env.OPENCODEBOT_SMOKE_ALLOWED
  const oldNoiseToken = process.env.TOKEN
  try {
    assert.throws(() => loadConfig(missingPath), /Config file not found/)
    process.env.OPENCODEBOT_SMOKE_TOKEN = "123456:abcdefghijklmnopqrstuvwxyz"
    process.env.OPENCODEBOT_SMOKE_ALLOWED = "42,43"
    process.env.TOKEN = "999999:wrongwrongwrongwrongwrongwrong"
    await writeFile(path.join(root, "servers.example.json"), JSON.stringify([{ id: "nuc", url: "http://127.0.0.1:40999" }]))
    await writeFile(configPath, JSON.stringify({
      telegram: { token: { env: "OPENCODEBOT_SMOKE_TOKEN" }, allowedUserIds: { env: "OPENCODEBOT_SMOKE_ALLOWED" } },
      artifacts: { enabled: false },
    }))
    const strict = loadConfig(configPath)
    assert.equal(strict.telegram.token, process.env.OPENCODEBOT_SMOKE_TOKEN)
    assert.deepEqual(strict.telegram.allowedUserIds, [42, 43])
    assert.equal(strict.opencode.servers[0].transfer.type, "local")

    await writeFile(path.join(root, "servers.example.json"), JSON.stringify([
      { id: "nuc", url: "http://127.0.0.1:40999" },
      { id: "nuc", url: "ftp://invalid", pathStyle: "plan9", offline_ok: "false", transfer: { type: "shh" } },
      { id: "ssh", url: "https://example.test", transfer: { type: "ssh", user: "", port: 70000 } },
      null,
      { id: "", url: "" },
    ]))
    assert.throws(() => loadConfig(configPath), (error) => {
      assert.match(error.message, /Invalid servers config:/)
      assert.match(error.message, /servers\[1\]\.id duplicates servers\[0\]\.id \("nuc"\)/)
      assert.match(error.message, /servers\[1\]\.url must be an absolute HTTP\(S\) URL/)
      assert.match(error.message, /servers\[1\]\.transfer\.type must be "local" or "ssh"/)
      assert.match(error.message, /servers\[1\]\.pathStyle must be "posix" or "windows"/)
      assert.match(error.message, /servers\[1\]\.offline_ok must be a boolean/)
      assert.match(error.message, /servers\[2\]\.transfer\.host is required for SSH transfer/)
      assert.match(error.message, /servers\[2\]\.transfer\.port must be an integer from 1 to 65535/)
      assert.match(error.message, /servers\[3\] must be an object/)
      assert.match(error.message, /servers\[4\]\.id must be a non-empty string/)
      return true
    })
  } finally {
    restoreEnv("OPENCODEBOT_SMOKE_TOKEN", oldToken)
    restoreEnv("OPENCODEBOT_SMOKE_ALLOWED", oldAllowed)
    restoreEnv("TOKEN", oldNoiseToken)
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeTelegramDownloadLimit() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-download-smoke-"))
  const destination = path.join(root, "too-big.bin")
  const server = createServer((request, response) => {
    if (request.url.includes("/getFile")) {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ ok: true, result: { file_path: "files/too-big.bin" } }))
      return
    }
    response.writeHead(200, { "content-type": "application/octet-stream" })
    response.end(Buffer.alloc(16))
  })
  const { url, close } = await listen(server)
  try {
    const telegram = new TelegramClient("123:test", { rootUrl: url, fileRootUrl: url })
    await assert.rejects(() => telegram.downloadFile({ fileId: "file", destination, maxBytes: 8 }), /exceeded limit/)
  } finally {
    await close()
    await rm(root, { recursive: true, force: true })
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      const address = server.address()
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((closeResolve, closeReject) => server.close((error) => (error ? closeReject(error) : closeResolve()))),
      })
    })
  })
}

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

function smokeUpdateSubsystem() {
  const baseSha = "1".repeat(40)
  const targetSha = "2".repeat(40)
  const updates = normalizeUpdatesConfig({
    enabled: true,
    checkAt: "07:00",
    timeZone: "Europe/London",
  }, {
    statePath: path.join(projectRoot, "state", "state.json"),
    env: { OPENCODEBOT_BUILD_SHA: baseSha },
  })
  assert.equal(updates.currentRevision, baseSha)
  assert.equal(updates.checkAt, "07:00")
  assert.equal(updates.timeZone, "Europe/London")
  assert.equal(normalizeUpdatesConfig({}, {
    statePath: path.join(projectRoot, "state", "state.json"),
    env: { OPENCODEBOT_BUILD_SHA: baseSha },
  }).enabled, false)
  assert.equal(normalizeUpdatesConfig({ currentRevision: targetSha }, {
    statePath: path.join(projectRoot, "state", "state.json"),
    env: {},
  }).currentRevision, "unknown")

  const summer = zonedScheduleParts(new Date("2026-07-24T06:00:00.000Z"), "Europe/London")
  const winter = zonedScheduleParts(new Date("2026-01-24T07:00:00.000Z"), "Europe/London")
  assert.equal(summer.minuteOfDay, 7 * 60)
  assert.equal(winter.minuteOfDay, 7 * 60)
  assert.equal(scheduledCheckDue({
    now: new Date("2026-07-24T05:59:00.000Z"),
    timeZone: "Europe/London",
    hour: 7,
    minute: 0,
    lastScheduledDate: "2026-07-23",
  }).due, false)
  assert.equal(scheduledCheckDue({
    now: new Date("2026-07-24T06:00:00.000Z"),
    timeZone: "Europe/London",
    hour: 7,
    minute: 0,
    lastScheduledDate: "2026-07-23",
  }).due, true)
  assert.equal(scheduledCheckDue({
    now: new Date("2026-07-24T06:00:00.000Z"),
    timeZone: "Europe/London",
    hour: 7,
    minute: 0,
    lastScheduledDate: "2026-07-24",
  }).due, false)

  const components = classifyChangedPaths([
    "plugins\\opencodebot-artifacts\\src\\index.js",
    "skills/telegram-artifact-send/SKILL.md",
    "src/main.mjs",
  ])
  assert.deepEqual(components, { plugin: true, skill: true, controlPlane: [] })
  assert.deepEqual(classifyChangedPaths([
    "docker-compose.yml",
    "scripts\\apply-update.mjs",
    "scripts/install-update-runner.mjs",
  ]).controlPlane, [
    "docker-compose.yml",
    "scripts/apply-update.mjs",
    "scripts/install-update-runner.mjs",
  ])
  const summary = summarizeUpdateCommits([
    { commit: { message: "feat: add daily update checks" } },
    { commit: { message: "fix(ui): keep update status after restart" } },
    { commit: { message: "perf: reduce duplicate GitHub calls" } },
    { commit: { message: "docs: explain the update runner" } },
  ])
  assert.deepEqual(summary.sections.map((section) => section.title), ["New", "Fixed", "Performance"])
  assert.equal(summary.maintenanceCount, 1)
  assert.equal(`upd:apply:${targetSha}`.length <= 64, true)
  assert.deepEqual(validateUpdateRequest({ id: "12345678-1234-1234-1234-123456789abc", baseSha, targetSha }), {
    id: "12345678-1234-1234-1234-123456789abc",
    baseSha,
    targetSha,
    requestedAt: null,
  })
  assert.throws(() => validateUpdateRequest({ id: "bad;command", baseSha, targetSha }))
  assert.throws(() => normalizeUpdatesConfig({ enabled: true, timeZone: "Europe/London" }, { statePath: path.join(projectRoot, "state.json"), env: {} }), /checkAt is required/)
  assert.throws(() => normalizeUpdatesConfig({ enabled: true, checkAt: "07:00" }, { statePath: path.join(projectRoot, "state.json"), env: {} }), /timeZone is required/)
  assert.throws(() => normalizeUpdatesConfig({ enabled: true, checkAt: "07:00", timeZone: "Not\/AZone" }, { statePath: path.join(projectRoot, "state.json"), env: {} }))
}

async function smokeUpdateManager() {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "opencodebot-update-smoke-"))
  const baseSha = "1".repeat(40)
  const targetSha = "2".repeat(40)
  const updates = normalizeUpdatesConfig({
    enabled: true,
    checkAt: "07:00",
    timeZone: "Europe/London",
    runtimeDir: tempRoot,
  }, {
    statePath: path.join(tempRoot, "state.json"),
    env: { OPENCODEBOT_BUILD_SHA: baseSha },
  })
  const data = {
    updates: {
      lastScheduledDate: null,
      lastCheckedAt: null,
      lastCheckKind: null,
      lastNotifiedSha: null,
      lastNotifiedDate: null,
      dismissedSha: null,
      dismissedDate: null,
      offers: [],
      activeRun: null,
    },
  }
  const state = {
    data,
    chatId: -100,
    async update(mutator) { await mutator(data) },
  }
  const calls = []
  const telegram = {
    async sendMessage(payload) {
      calls.push(["send", payload])
      return { message_id: 77 }
    },
    async editMessageText(payload) {
      calls.push(["edit", payload])
      return { message_id: payload.messageId }
    },
    async answerCallbackQuery(payload) {
      calls.push(["answer", payload])
      return true
    },
  }
  let changedFiles = [{ filename: "skills/telegram-artifact-send/SKILL.md" }]
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    async json() {
      return {
        status: "ahead",
        ahead_by: 2,
        head_commit: { sha: targetSha },
        commits: [
          { commit: { message: "feat: add a polished update menu" } },
          { commit: { message: "fix: preserve update progress across restarts" } },
        ],
        files: changedFiles,
      }
    },
  })
  const manager = createUpdateManager({
    config: { updates, telegram: { chatId: -100 } },
    state,
    telegram,
    fetchImpl,
    now: () => new Date("2026-07-24T06:00:00.000Z"),
  })
  try {
    await manager.checkNow({ chatId: -100, topicId: 5 })
    const offerEdit = calls.find(([kind, payload]) => kind === "edit" && payload.replyMarkup?.inline_keyboard?.length)
    assert.ok(offerEdit)
    assert.match(offerEdit[1].text, /polished update menu/)
    assert.match(offerEdit[1].text, /telegram-artifact-send skill/)
    assert.equal(data.updates.offers.length, 1)

    await mkdir(tempRoot, { recursive: true })
    await writeFile(path.join(tempRoot, "runner.json"), "{}\n")
    await manager.handleCallback({
      id: "callback-1",
      data: `upd:apply:${targetSha}`,
      message: { message_id: 77, chat: { id: -100 } },
    })
    const request = JSON.parse(await readFile(path.join(tempRoot, "request.json"), "utf8"))
    assert.equal(request.baseSha, baseSha)
    assert.equal(request.targetSha, targetSha)
    assert.equal(data.updates.activeRun.targetSha, targetSha)

    data.updates.activeRun.requestedAt = "2026-07-24T05:00:00.000Z"
    await manager.reconcileStatus()
    assert.equal(data.updates.activeRun, null)
    await assert.rejects(() => readFile(path.join(tempRoot, "request.json"), "utf8"), { code: "ENOENT" })

    changedFiles = [
      { filename: "docker-compose.yml" },
      { filename: "scripts/install-update-runner.mjs" },
    ]
    const manualCallsStart = calls.length
    await manager.checkNow({ chatId: -100, topicId: 5 })
    const manualEdit = calls.slice(manualCallsStart).find(([kind, payload]) => kind === "edit" && payload.replyMarkup?.inline_keyboard?.length)
    assert.ok(manualEdit)
    assert.match(manualEdit[1].text, /Manual update required/)
    assert.match(manualEdit[1].text, /npm run update-runner:install.*npm run deploy:all/)
    assert.equal(JSON.stringify(manualEdit[1].replyMarkup).includes("upd:apply:"), false)
    await manager.handleCallback({
      id: "callback-2",
      data: `upd:apply:${targetSha}`,
      message: { message_id: 77, chat: { id: -100 } },
    })
    assert.match(calls.at(-1)[1].text, /must be installed manually/)

    changedFiles = []
    const manualRuntimeDir = path.join(tempRoot, "manual")
    const manualUpdates = normalizeUpdatesConfig({
      enabled: false,
      runtimeDir: manualRuntimeDir,
    }, {
      statePath: path.join(tempRoot, "manual-state.json"),
      env: { OPENCODEBOT_BUILD_SHA: baseSha },
    })
    const manualData = {
      updates: {
        lastScheduledDate: null,
        lastCheckedAt: null,
        lastCheckKind: null,
        lastNotifiedSha: null,
        lastNotifiedDate: null,
        dismissedSha: null,
        dismissedDate: null,
        offers: [],
        activeRun: null,
      },
    }
    const manualCalls = []
    const manualManager = createUpdateManager({
      config: { updates: manualUpdates, telegram: { chatId: -100 } },
      state: {
        data: manualData,
        chatId: -100,
        async update(mutator) { await mutator(manualData) },
      },
      telegram: {
        async sendMessage(payload) {
          manualCalls.push(["send", payload])
          return { message_id: 88 }
        },
        async editMessageText(payload) {
          manualCalls.push(["edit", payload])
          return { message_id: payload.messageId }
        },
        async answerCallbackQuery(payload) {
          manualCalls.push(["answer", payload])
          return true
        },
      },
      fetchImpl,
      now: () => new Date("2026-07-24T06:00:00.000Z"),
    })
    try {
      await manualManager.start()
      assert.equal(manualManager.scheduleTimer, null)
      await manualManager.checkNow({ chatId: -100, topicId: 5 })
      assert.ok(manualCalls.some(([kind, payload]) => kind === "edit" && payload.replyMarkup?.inline_keyboard?.length))
      assert.equal(manualData.updates.offers.length, 1)
      await manualManager.handleCallback({
        id: "manual-callback",
        data: `upd:later:${targetSha}`,
        message: { message_id: 88, chat: { id: -100 } },
      })
      assert.match(manualCalls.at(-1)[1].text, /Run \/update/)
      assert.equal(manualData.updates.dismissedDate, null)
      assert.equal(manualData.updates.offers.length, 0)
    } finally {
      manualManager.stop()
    }
  } finally {
    manager.stop()
    await rm(tempRoot, { recursive: true, force: true })
  }
}

function smokeConfigExample() {
  const example = loadConfig(path.join(projectRoot, "config.example.json"))
  assert.equal(example.artifactUploads.enabled, true)
  assert.equal(example.artifactUploads.root, "~/trash")
  assert.equal(example.attachments.maxFileBytes, 20000000)
  assert.equal(example.attachments.maxTotalBytes, 60000000)
    assert.equal(example.speech.enabled, false)
    assert.equal(example.speech.statusMessage, undefined)
  assert.equal(example.speech.defaultModel, "openai/whisper-large-v3-turbo")
  assert.equal(example.speech.models.length, 3)
  assert.equal(example.speech.models[1].apiProvider, "groq")
  assert.equal(example.speech.models[1].apiModel, "whisper-large-v3")
  assert.ok(example.opencode.servers.length > 0)
  assert.equal(example.updates.enabled, false)
  assert.equal(example.finalVoice.enabled, false)
  assert.deepEqual(example.finalVoice.tts.profiles, {})
  assert.equal(example.finalVoice.summary.baseURL, "")
  assert.deepEqual(example.finalVoice.summary.requestBody, {})
}

function smokeWireguardAddresses() {
  assert.equal(nextPeerAddress([], "10.89.4.0/24", "10.89.4.1/24"), "10.89.4.2")
  assert.equal(nextPeerAddress([{ address: "10.89.4.1" }, { address: "10.89.4.2" }], "10.89.4.0/24", "10.89.4.3/24"), "10.89.4.4")
  assert.equal(nextPeerAddress([], "192.0.2.4/30", "192.0.2.6/30"), "192.0.2.5")
  assert.throws(() => nextPeerAddress([{ address: "192.0.2.5" }], "192.0.2.4/30", "192.0.2.6/30"), /subnet is full/)
  assert.throws(() => nextPeerAddress([], "10.89.4.0/24", "10.89.5.1/24"), /must be inside/)
  assert.throws(() => nextPeerAddress([], "not-an-ip/24", "10.89.4.1/24"), /Invalid WireGuard IPv4/)
}

async function smokeSpeechOpenRouterRequest() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-speech-smoke-"))
  const audioPath = path.join(root, "voice.oga")
  await writeFile(audioPath, "fake audio bytes")
  const requests = []
  const normalized = normalizeSpeechConfig({
    enabled: true,
    language: "ru",
    prompt: "short prompt",
    openrouter: { apiKeyEnv: "OPENROUTER_API_KEY" },
    groq: { apiKeyEnv: "GROQ_API_KEY" },
    models: [
      { id: "openai/whisper-large-v3-turbo", apiProvider: "openrouter", label: "Whisper V3 Turbo", upstreamProvider: "Groq" },
      { id: "groq/whisper-large-v3", apiProvider: "groq", apiModel: "whisper-large-v3", label: "Whisper V3" },
    ],
  }, { OPENROUTER_API_KEY: "test-key", GROQ_API_KEY: "groq-key" })
  assert.equal(normalized.providers.openrouter.apiKey, "test-key")
  assert.equal(normalized.providers.groq.apiKey, "groq-key")
  assert.equal(normalized.models[0].language, "ru")
  assert.equal(normalized.models[0].provider, "OpenRouter")
  assert.equal(normalized.models[0].upstreamProvider, "Groq")
  assert.equal(normalized.models[1].provider, "Groq")
  assert.equal(normalizeSpeechConfig({ enabled: true, language: "EN" }).models[0].language, "en")
  assert.equal(normalizeSpeechConfig({ enabled: true, language: null }).models[0].language, null)
  assert.equal(normalizeSpeechConfig({ enabled: true, language: "auto" }).models[0].language, null)
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options, body: JSON.parse(options.body) })
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ text: "готовый transcript" })
      },
    }
  }
  try {
    const client = new OpenRouterSpeechClient(normalized.providers.openrouter, {}, fetchImpl)
    const result = await client.transcribeFile({ localPath: audioPath, filename: "voice.oga", mime: "audio/ogg" }, normalized.models[0])
    assert.equal(result.text, "готовый transcript")
    assert.equal(audioFormat({ filename: "voice.oga" }), "ogg")
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, "https://openrouter.ai/api/v1/audio/transcriptions")
    assert.equal(requests[0].options.method, "POST")
    assert.match(requests[0].options.headers.Authorization, /^Bearer /)
    assert.equal(requests[0].body.model, "openai/whisper-large-v3-turbo")
    assert.equal(requests[0].body.input_audio.format, "ogg")
    assert.equal(requests[0].body.language, "ru")
    assert.equal(requests[0].body.temperature, 0)
    assert.equal(requests[0].body.provider.options.groq.prompt, "short prompt")
    const autoBody = client.requestBody(Buffer.from("audio"), "ogg", { ...normalized.models[0], language: null })
    assert.equal(Object.hasOwn(autoBody, "language"), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeSpeechGroqRequest() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-groq-smoke-"))
  const audioPath = path.join(root, "voice.oga")
  await writeFile(audioPath, "fake audio bytes")
  const normalized = normalizeSpeechConfig({
    enabled: true,
    language: "auto",
    prompt: "Проверка терминов.",
    groq: { apiKeyEnv: "GROQ_API_KEY" },
    models: [{ id: "groq/whisper-large-v3", apiProvider: "groq", apiModel: "whisper-large-v3", label: "Whisper V3" }],
  }, { GROQ_API_KEY: "groq-key" })
  let request = null
  const fetchImpl = async (url, options) => {
    request = { url: String(url), options }
    return new Response(JSON.stringify({ text: "Прямой ответ Groq." }), { status: 200, headers: { "content-type": "application/json" } })
  }
  try {
    const client = new GroqSpeechClient(normalized.providers.groq, {}, fetchImpl)
    const result = await client.transcribeFile({ localPath: audioPath, filename: "voice.oga", mime: "audio/ogg" }, normalized.models[0])
    assert.equal(request.url, "https://api.groq.com/openai/v1/audio/transcriptions")
    assert.equal(request.options.headers.Authorization, "Bearer groq-key")
    assert.equal(request.options.body.get("model"), "whisper-large-v3")
    assert.equal(request.options.body.get("language"), null)
    assert.equal(request.options.body.get("prompt"), "Проверка терминов.")
    assert.equal(request.options.body.get("response_format"), "json")
    assert.equal(request.options.body.get("file").name, "voice.ogg")
    assert.equal(result.text, "Прямой ответ Groq.")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeSpeechTopicRouting() {
  const jobs = []
  const speech = new SpeechModule({
    config: normalizeSpeechConfig({
      enabled: true,
      maxFileBytes: 25_000_000,
      queueConcurrency: 1,
      openrouter: { apiKeyEnv: "OPENROUTER_API_KEY", timeoutMs: 5000 },
    }, { OPENROUTER_API_KEY: "test-key" }),
    telegram: {},
    state: {
      isSoundsTopic: (chatId, topicID) => String(chatId) === "100" && Number(topicID || 0) === 7,
      soundsTopic: () => ({ chatId: 100, topicId: 7 }),
    },
    uploadDir: "/tmp",
    attachmentSettings: {},
  })
  speech.drain = () => jobs.push(speech.queue.shift())
  assert.equal(await speech.handleMessage({ chat: { id: 100 }, message_thread_id: 7, text: "hello" }), false)
  assert.equal(await speech.handleMessage({ chat: { id: 100 }, message_thread_id: 7, photo: [{ file_id: "p1" }] }), false)
  assert.equal(await speech.handleMessage({ chat: { id: 100 }, message_thread_id: 7, voice: { file_id: "v1", file_unique_id: "uv1" } }), true)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].descriptors[0].kind, "voice")
  const regularTopicVoice = { chat: { id: 100 }, message_id: 44, message_thread_id: 8, voice: { file_id: "v2", file_unique_id: "uv2" } }
  assert.equal(await speech.handleMessage(regularTopicVoice), false)
  assert.equal(await speech.handleVoiceMessage(regularTopicVoice), true)
  assert.equal(jobs.length, 2)
  assert.equal(jobs[1].message.message_thread_id, 8)
  assert.equal(await speech.handleVoiceMessage({ ...regularTopicVoice, voice: undefined, audio: regularTopicVoice.voice }), false)
  assert.equal(speech.status().language, "auto")
  speech.config.models[0].language = "ru"
  assert.equal(speech.status().language, "ru")
}

async function smokeSpeechModelMenu() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-speech-menu-smoke-"))
  const state = new StateStore(path.join(root, "state.json"))
  const sent = []
  const edited = []
  const pinned = []
  const answered = []
  let rejectNextEditAsUnchanged = false
  try {
    await state.load()
    await state.setSoundsTopic({ chatId: 100, topicId: 7, title: "AUDIO", setBy: 42 })
    const speech = new SpeechModule({
      config: normalizeSpeechConfig({
        enabled: true,
        openrouter: { apiKeyEnv: "OPENROUTER_API_KEY" },
        groq: { apiKeyEnv: "GROQ_API_KEY" },
        models: [
          { id: "openai/whisper-large-v3-turbo", apiProvider: "openrouter", label: "Whisper V3 Turbo", upstreamProvider: "Groq", price: "$0.04/hour" },
          { id: "groq/whisper-large-v3", apiProvider: "groq", apiModel: "whisper-large-v3", label: "Whisper V3", price: "Free tier" },
          { id: "groq/whisper-large-v3-turbo", apiProvider: "groq", apiModel: "whisper-large-v3-turbo", label: "Whisper V3 Turbo", price: "Free tier" },
        ],
      }, { OPENROUTER_API_KEY: "test-key", GROQ_API_KEY: "groq-key" }),
      telegram: {
        async sendRichMessage(message) { sent.push(message); return { message_id: sent.length + 10 } },
        async editRichMessage(message) {
          if (rejectNextEditAsUnchanged) {
            rejectNextEditAsUnchanged = false
            throw new Error("Bad Request: message is not modified")
          }
          edited.push(message)
          return true
        },
        async pinChatMessage(message) { pinned.push(message); return true },
        async answerCallbackQuery(message) { answered.push(message); return true },
      },
      state,
      uploadDir: "/tmp",
      attachmentSettings: {},
    })
    await speech.createOrRefreshMenu()
    assert.equal(sent.length, 1)
    assert.equal(sent[0].topicId, 7)
    assert.match(sent[0].html, /Whisper V3 Turbo/)
    assert.equal((sent[0].html.match(/<tg-button-row>/g) || []).length, 4)
    assert.deepEqual(pinned, [{ chatId: 100, messageId: 11, disableNotification: true }])
    assert.equal(state.soundsMenuMessageId(), 11)
    await speech.handleCallbackQuery({ id: "cb1", data: "sounds:model:groq%2Fwhisper-large-v3", message: { chat: { id: 100 }, message_thread_id: 7, message_id: 11 } })
    assert.equal(state.speechModelId(), "groq/whisper-large-v3")
    assert.match(edited.at(-1).html, /Whisper V3<\/code> · Groq/)
    assert.match(edited.at(-1).html, />✓ Whisper V3 · Groq<\/tg-button>/)
    assert.match(answered.at(-1).text, /Whisper V3/)
    rejectNextEditAsUnchanged = true
    await speech.handleCallbackQuery({ id: "cb2", data: "sounds:refresh", message: { chat: { id: 100 }, message_thread_id: 7, message_id: 11 } })
    assert.match(answered.at(-1).text, /refreshed/)
    assert.equal(sent.length, 1)
    assert.equal(state.soundsMenuMessageId(), 11)
    const groqKey = speech.clients.groq.config.apiKey
    speech.clients.groq.config.apiKey = null
    assert.deepEqual(speech.models().map((model) => model.id), ["openai/whisper-large-v3-turbo"])
    speech.clients.groq.config.apiKey = groqKey
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeSpeechTranscriptMessages() {
  const small = transcriptMessages("строка <admin> & /q", "model/test", 1234)
  assert.equal(small.length, 1)
  const message = small[0]
  assert.match(message, /^<code>[\s\S]+<\/code>\n\nmodel\/test · 1234ms$/)
  assert.equal(message.includes("<pre>"), false)
  const transcriptBlock = /^<code>([\s\S]+)<\/code>\n\n/.exec(message)?.[1]
  assert.equal(transcriptBlock, "строка &lt;admin&gt; &amp; /q")
  assert.equal(transcriptBlock.includes("model/test"), false)

  const raw = `${"x".repeat(10_000)}\nlast line`
  const messages = transcriptMessages(raw, "Whisper V3 Turbo", 4707)
  assert.ok(messages.length > 2)
  assert.ok(messages.every((part) => part.length <= 4096))
  assert.equal(messages.some((part) => part.includes("truncated in Telegram mirror")), false)
  assert.ok(messages.slice(0, -1).every((part) => !part.includes("Whisper V3 Turbo")))
  assert.match(messages.at(-1), /Whisper V3 Turbo · 4707ms$/)
  assert.equal(messages.map((part) => /^<code>([\s\S]*?)<\/code>/.exec(part)?.[1] || "").join(""), raw)

  const edited = []
  const replied = []
  const delivered = await deliverTranscriptMessages({
    telegram: {
      async editMessageText(payload) { edited.push(payload) },
      async replyMessage(payload) { replied.push(payload) },
    },
    chatId: 100,
    topicId: 7,
    replyToMessageId: 55,
    statusMessageId: 56,
    messages,
  })
  assert.equal(delivered, messages.length)
  assert.equal(edited[0].text, messages[0])
  assert.deepEqual(replied.map((item) => item.text), messages.slice(1))
  assert.ok(replied.every((item) => item.replyToMessageId === 55 && item.topicId === 7))

  let replyCalls = 0
  await assert.rejects(() => deliverTranscriptMessages({
    telegram: {
      async editMessageText() {},
      async replyMessage() {
        replyCalls += 1
        if (replyCalls === 2) throw new Error("delivery failed")
      },
    },
    chatId: 100,
    topicId: 7,
    replyToMessageId: 55,
    statusMessageId: 56,
    messages,
  }), (error) => error.message === "delivery failed" && error.deliveredParts === 2)
}

function smokeSyntheticTextFilter() {
  const text = visibleTextFromParts([
    { type: "text", text: "Caption from Telegram." },
    { type: "text", text: "Synthetic file body must not mirror.", synthetic: true },
  ])
  assert.equal(text, "Caption from Telegram.")
}

async function smokeArtifactDropbox() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-dropbox-smoke-"))
  try {
    const posixServer = { id: "local", home: root, pathStyle: "posix", transfer: { type: "local" } }
    const windowsServer = { id: "winbox", home: "C:\\Users\\winbox", pathStyle: "windows", transfer: { type: "ssh", host: "winbox" } }
    const servers = new Map([[posixServer.id, posixServer], [windowsServer.id, windowsServer]])
    const opencode = {
      config: { opencode: { defaultServerId: "local" } },
      servers,
      server(id) {
        const server = servers.get(id)
        if (!server) throw new Error(`Unknown server: ${id}`)
        return server
      },
    }
    const artifactUploads = { enabled: true, root: "~/trash", defaultServerId: "local", dateFolders: true }
    const dropboxConfig = {
      paths: { uploadsDir: path.join(root, "uploads") },
      attachments: { enabled: true, maxFiles: 10, maxFileBytes: 20000000, maxTotalBytes: 60000000, maxInlineBytes: 20000000 },
      artifactUploads,
    }

    assert.equal(resolveUploadTarget({ caption: "", uploadConfig: artifactUploads, opencode }).server.id, "local")
    assert.equal(resolveUploadTarget({ caption: "winbox", uploadConfig: artifactUploads, opencode }).server.id, "winbox")
    assert.equal(resolveUploadTarget({ caption: "missing", uploadConfig: artifactUploads, opencode }).error, "unknown_server")

    assert.deepEqual(parseArtifactUploadCaption("nuc photo1.png, photo2, , photo4.png"), {
      serverId: "nuc",
      requestedFilenames: ["photo1.png", "photo2", "", "photo4.png"],
    })
    assert.deepEqual(parseArtifactUploadCaption("nuc"), { serverId: "nuc", requestedFilenames: [] })
    assert.equal(artifactUploadFilename({ originalFilename: "filephoto.png", requestedFilename: "photo" }), "photo.png")
    assert.equal(artifactUploadFilename({ originalFilename: "filephoto.png", requestedFilename: "photo.png" }), "photo.png")
    assert.equal(artifactUploadFilename({ originalFilename: "archive.tar.gz", requestedFilename: "backup" }), "backup.tar.gz")
    assert.equal(artifactUploadFilename({ originalFilename: "archive.tar.gz", requestedFilename: "backup.zip" }), "backup.zip")
    assert.deepEqual(
      applyArtifactUploadFilenames(
        [
          { filename: "filephoto.png" },
          { filename: "scan.jpg" },
          { filename: "document.pdf" },
          { filename: "image.webp" },
          { filename: "last.gif" },
        ],
        ["photo1.png", "photo2", "photo3", "photo4.png"],
      ).map((file) => file.filename),
      ["photo1.png", "photo2.jpg", "photo3.pdf", "photo4.png", "last.gif"],
    )
    assert.deepEqual(
      applyArtifactUploadFilenames(
        [{ filename: "one.png" }, { filename: "two.jpg" }, { filename: "three.webp" }],
        ["first", "", "third", "ignored"],
      ).map((file) => file.filename),
      ["first.png", "two.jpg", "third.webp"],
    )
    assert.deepEqual(
      resolveUploadTarget({ caption: "winbox photo1, photo2.png", uploadConfig: artifactUploads, opencode }).requestedFilenames,
      ["photo1", "photo2.png"],
    )
    assert.match(formatArtifactUploadHelp({ defaultServerId: "nuc", availableServerIds: ["nuc", "ser"] }), /nuc photo1, photo2\.png/)

    const day = new Date(2026, 6, 2)
    assert.equal(
      artifactTargetPath({ config: dropboxConfig, server: posixServer, filename: "notes.txt", now: day }),
      path.join(root, "trash", "2026-07-02", "notes.txt"),
    )
    assert.equal(
      artifactTargetPath({ config: dropboxConfig, server: windowsServer, filename: "notes.txt", now: day }),
      "C:\\Users\\winbox\\trash\\2026-07-02\\notes.txt",
    )

    let downloadCalls = 0
    const sent = []
    const telegram = {
      async sendMessage(payload) {
        sent.push(payload)
      },
      async downloadFile() {
        downloadCalls += 1
        throw new Error("download should not run for unknown host")
      },
    }
    const unknown = await handleArtifactUploadMessage({
      telegram,
      config: dropboxConfig,
      opencode,
      message: { chat: { id: 1 }, message_thread_id: 2, caption: "missing" },
      files: [{ kind: "document", fileID: "file-1", filename: "skip.txt", size: 5 }],
    })
    assert.equal(unknown.status, "unknown_server")
    assert.equal(downloadCalls, 0)
    assert.match(sent.at(-1).text, /Unknown artifact upload server/)

    telegram.downloadFile = async ({ fileId, destination }) => {
      downloadCalls += 1
      await writeFile(destination, fileId)
      return { file: { file_size: fileId.length } }
    }
    const saved = await handleArtifactUploadMessage({
      telegram,
      config: dropboxConfig,
      opencode,
      message: { chat: { id: 1 }, message_thread_id: 2, caption: "local photo, backup" },
      files: [
        { kind: "document", fileID: "image-body", filename: "filephoto.png", size: 10 },
        { kind: "document", fileID: "archive-body", filename: "archive.tar.gz", size: 12 },
        { kind: "document", fileID: "last-body", filename: "unchanged.txt", size: 9 },
      ],
    })
    assert.equal(saved.status, "saved")
    assert.equal(downloadCalls, 3)
    const savedPaths = saved.files.map((file) => file.targetPath)
    assert.deepEqual(savedPaths.map((filePath) => path.basename(filePath)), ["photo.png", "backup.tar.gz", "unchanged.txt"])
    assert.equal(await readFile(savedPaths[0], "utf8"), "image-body")
    assert.match(sent.at(-1).text, /photo\.png/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeArtifactPluginBatchCaptions() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-plugin-smoke-"))
  const originalFetch = globalThis.fetch
  try {
    const first = path.join(root, "first.txt")
    const second = path.join(root, "second.txt")
    await writeFile(first, "first\n")
    await writeFile(second, "second\n")
    const metadata = []
    globalThis.fetch = async (url, options = {}) => {
      assert.match(String(url), /\/artifacts\/send-file$/)
      const encoded = options.headers?.["x-opencodebot-artifact-meta"]
      metadata.push(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")))
      for await (const _chunk of options.body) {}
      return { ok: true, status: 200, async json() { return { ok: true, messages: [{ method: "sendDocument", messageId: metadata.length }] } } }
    }
    const plugin = await OpencodebotArtifactsPlugin({}, { gatewayUrl: "http://opencodebot.local:8788", token: "test-token" })
    await plugin.tool.opencodebot_send_artifact.execute({ paths: [first, second], caption: "local/test/upload", mode: "document" }, { directory: root })
    assert.deepEqual(metadata.map((item) => item.captionPaths), [[first], [second]])
    assert.deepEqual(metadata.map((item) => item.file.filename), ["first.txt", "second.txt"])
    const oversized = path.join(root, "oversized.txt")
    await writeFile(oversized, "x".repeat(13_601))
    await assert.rejects(
      plugin.tool.opencodebot_send_artifact.execute({ path: oversized, caption: "local/test/upload", mode: "text" }, { directory: root }),
      /use mode=document/,
    )
    assert.equal(metadata.length, 2)
  } finally {
    globalThis.fetch = originalFetch
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeArtifactTextLimit() {
  let sent = 0
  const server = startArtifactGateway({
    config: {
      artifacts: { enabled: true, token: "test-token", port: 0, listenHost: "127.0.0.1", maxTextChars: 10, maxCaptionChars: 100, maxPayloadBytes: 1024 },
      telegram: { botApi: { mode: "cloud" } },
    },
    state: { artifactsTopic: () => ({ chatId: 1, topicId: 2, title: "Artifacts" }) },
    telegram: { async sendMessage() { sent++; return { message_id: sent } } },
  })
  try {
    if (!server.listening) await new Promise((resolve) => server.once("listening", resolve))
    const url = `http://127.0.0.1:${server.address().port}/artifacts/send`
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: JSON.stringify({ text: "a".repeat(11), caption: "test" }),
    })
    assert.equal(response.status, 413)
    assert.equal((await response.json()).error, "text_too_large")
    assert.equal(sent, 0)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

async function smokeKillCommand() {
  assert.ok(telegramBotCommands().some((command) => command.command === "kill"))
  assert.equal(telegramBotCommands().some((command) => command.command === "debug_on"), false)

  const binding = { serverID: "nuc", sessionID: "ses_kill", directory: "/home/bloob/politia/projects/tg/opencodebot" }
  const sent = []
  const aborted = []
  const discarded = []
  let debugEnabled = false
  const promptQueue = new PromptQueue({
    onPrompt: async () => {},
    onQueued: async () => {},
    onQueueCleared: async () => {},
  })
  promptQueue.markBusy(binding)
  await promptQueue.enqueue(binding, "queued prompt")
  const handlers = createTelegramCommandHandlers({
    config: { promptProfiles: {} },
    state: {
      findBindingByTopic(chatId, threadId) {
        assert.equal(chatId, 123)
        assert.equal(threadId, 456)
        return binding
      },
      async setDebugEnabled(enabled) {
        debugEnabled = enabled
      },
      debugEnabled() {
        return debugEnabled
      },
    },
    telegram: {
      async sendMessage(message) {
        sent.push(message)
      },
    },
    opencode: {
      async abortSession(serverID, sessionID, options) {
        aborted.push({ serverID, sessionID, options })
      },
    },
    promptQueue,
    multipartPrompts: {
      discardKey(promptKey) {
        discarded.push(promptKey)
      },
      async flushKey() {},
    },
    createPendingTopic: async () => {},
  })

  const handled = await handlers.handle({ chat: { id: 123 }, message_thread_id: 456, message_id: 789 }, { name: "kill", args: "" }, "123:456")
  assert.equal(handled, true)
  assert.deepEqual(discarded, ["123:456"])
  assert.deepEqual(aborted, [{ serverID: "nuc", sessionID: "ses_kill", options: { directory: binding.directory } }])
  assert.equal(promptQueue.status(binding).length, 0)
  assert.equal(promptQueue.isBusy(binding), false)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].chatId, 123)
  assert.equal(sent[0].topicId, 456)
  assert.match(sent[0].text, /Stop signal sent/)
  assert.match(sent[0].text, /Cleared 1 queued prompt/)
  await handlers.handle({ chat: { id: 123 }, message_thread_id: 456 }, { name: "debug_on", args: "" }, "123:456")
  assert.equal(debugEnabled, true)
  assert.match(sent.at(-1).text, /Global debug diagnostics enabled/)
  await handlers.handle({ chat: { id: 123 }, message_thread_id: 456 }, { name: "debug_status", args: "" }, "123:456")
  assert.match(sent.at(-1).text, /enabled/)
  await handlers.handle({ chat: { id: 123 }, message_thread_id: 456 }, { name: "debug_off", args: "" }, "123:456")
  assert.equal(debugEnabled, false)
}

async function smokeRepeatCommand() {
  assert.ok(telegramBotCommands().some((command) => command.command === "repeat"))
  const binding = { chatId: 123, topicId: 456, serverID: "local", sessionID: "ses_repeat", directory: "/tmp/work" }
  const source = { info: { id: "msg_001", role: "user", agent: "build", model: { providerID: "example", modelID: "example-model" },
    variant: "high", system: "Original system", tools: { bash: false }, format: { type: "text" } }, parts: [
    { type: "file", mime: "image/png", filename: "photo.png", url: "data:image/png;base64,YQ==" },
    { type: "text", text: "  Original prompt\n\n    Keep whitespace.  \n" },
    { type: "file", mime: "text/plain", filename: "notes.txt", url: "file:///tmp/notes.txt" },
    { type: "text", text: "Captured file contents\n", synthetic: true },
    { type: "text", text: "Ignored text", ignored: true },
  ] }
  const marker = { info: { id: "msg_002", role: "user" }, parts: [{ type: "compaction", auto: true, turn_id: source.info.id, replay_id: "msg_004" }] }
  const summary = { info: { id: "msg_003", role: "assistant", summary: true }, parts: [] }
  const replay = { info: { ...source.info, id: "msg_004" }, parts: source.parts }
  const reminder = { info: { ...source.info, id: "msg_005" }, parts: reminderPayload(source, marker.info.id).parts }
  const expected = { agent: "build", model: source.info.model, variant: "high", system: source.info.system, tools: source.info.tools,
    format: source.info.format, parts: [source.parts[0], source.parts[1], source.parts[3]] }
  const calls = [], sent = [], submitted = [], receipts = []
  let mode = "busy", failure = "", hasBinding = true, empty = false
  const state = {
    findBindingByTopic: () => hasBinding ? binding : undefined,
    findBinding: () => binding,
    addPendingPrompt: async (receipt) => receipts.push(receipt),
    removePendingPrompt: async () => {},
  }
  const telegram = { sendMessage: async (message) => { sent.push(message); return { message_id: sent.length } } }
  let queue
  const opencode = {
    async getSession() { return { id: binding.sessionID, revert: { messageID: "msg_006" } } },
    async messagePage(_server, _session, options) {
      calls.push("history")
      assert.equal(options.limit, 20)
      assert.equal(options.directory, binding.directory)
      if (failure === "history") throw new Error("unavailable")
      if (empty) return { messages: [] }
      // The original and native replay marker lie on different pages.
      return options.before === summary.info.id ? { messages: [source, marker] }
        : { messages: [summary, replay, reminder, { info: { ...source.info, id: "msg_006" }, parts: [{ type: "text", text: "Reverted tail" }] }], before: summary.info.id }
    },
    async sessionStatus() { return { type: mode } },
    async abortSession() {
      calls.push("abort")
      if (failure === "abort") throw new Error("unavailable")
      // Stop events must not release old queued tasks while abort is pending.
      await queue.markTerminalMirrored(binding)
      await queue.markBackendIdle(binding)
      queue.clearExpectedStop(binding)
      await queue.markBackendIdle(binding) // The paired idle event arrives before abort resolves.
    },
    async waitForSessionIdle() {
      calls.push("idle")
      if (failure === "idle") throw new Error("timeout")
    },
    async promptAsync(serverID, sessionID, payload, options) {
      calls.push("submit")
      assert.equal(serverID, binding.serverID)
      assert.equal(sessionID, binding.sessionID)
      assert.equal(options.directory, binding.directory)
      if (failure === "submit") throw new Error("rejected")
      submitted.push(payload)
    },
    server() { throw new Error("Repeat must reuse persisted attachments") },
  }
  const c = loadConfig(path.join(projectRoot, "config.example.json"))
  c.reconcile.enabled = false
  c.promptFeedback.enabled = false
  const router = createPromptRouter({ config: c, state, telegram, opencode, renderer: { shouldPinUserPrompts: () => false },
    scheduleReconcile: () => {}, logError: (error) => { throw error } })
  queue = router.createPendingPromptQueue()
  const handlers = createTelegramCommandHandlers({ config: c, state, telegram, opencode, promptQueue: queue,
    repeatPrompt: router.repeatPrompt, discardTopicBuffers: async () => calls.push("discard"),
    multipartPrompts: { flushKey: async () => { throw new Error("Repeat must not flush buffered input") } } })
  const message = { chat: { id: 123 }, message_thread_id: 456, message_id: 789 }
  const run = (args = "") => handlers.handle(message, { name: "repeat", args }, "123:456:42")
  queue.markBusy(binding, source.info.id)
  await queue.enqueue(binding, "Old queued task")
  await run()
  assert.deepEqual(calls, ["history", "history", "discard", "abort", "idle", "submit"])
  assert.deepEqual(submitted, [expected])
  assert.equal(queue.status(binding).length, 0)
  assert.equal(queue.isBusy(binding), true)
  assert.equal(queue.hasExpectedStop(binding), false)
  assert.equal(receipts[0].messageId, undefined) // /repeat is not a rewind origin for the prompt.
  assert.match(sent.at(-1).text, /Last prompt resent verbatim/)
  assert.deepEqual(reminder.parts.slice(1).filter((part) => part.type === "text").map((part) => part.text),
    expected.parts.filter((part) => part.type === "text").map((part) => part.text))

  mode = "idle"
  await run()
  assert.deepEqual(submitted[1], expected)
  for (const scenario of ["arguments", "unbound", "empty", "history", "abort", "idle", "submit"]) {
    calls.length = 0
    const count = submitted.length
    hasBinding = scenario !== "unbound"
    empty = scenario === "empty"
    failure = scenario
    if (scenario === "abort") {
      queue.markBusy(binding)
      await queue.enqueue(binding, "Keep queued work if abort fails")
    }
    await run(scenario === "arguments" ? "unexpected" : "")
    assert.equal(submitted.length, count)
    assert.doesNotMatch(sent.at(-1).text, /Last prompt resent/)
    if (["arguments", "unbound", "empty", "history"].includes(scenario)) {
      assert.equal(calls.includes("abort"), false)
      assert.equal(calls.includes("discard"), false)
    }
    if (["abort", "idle"].includes(scenario)) assert.equal(calls.includes("submit"), false)
    if (scenario === "abort") assert.equal(queue.status(binding).length, 1)
  }
}

async function smokeCompactCommand() {
  assert.ok(telegramBotCommands().some((command) => command.command === "compact"))

  const binding = { serverID: "nuc", sessionID: "ses_compact", directory: "/tmp/work", topicId: 456 }
  const sent = []
  const edited = []
  const deleted = []
  const summarized = []
  let compactDeferred = null
  let deliverNotice = true
  let abortCalls = 0
  const promptQueue = new PromptQueue({
    onPrompt: async () => {},
    onQueued: async () => {},
    onQueueCleared: async () => {},
  })
  const handlers = createTelegramCommandHandlers({
    config: { promptProfiles: {}, defaultPrompt: { agent: "build" } },
    state: {
      findBindingByTopic() {
        return binding
      },
    },
    telegram: {
      async sendMessage(message) {
        sent.push(message)
        return { message_id: sent.length }
      },
      async editMessageText(message) {
        edited.push(message)
      },
      async deleteMessage(message) {
        deleted.push(message.messageId)
      },
    },
    opencode: {
      async messages() {
        return [{ info: { id: "msg_user", role: "user" }, parts: [{ type: "text", text: "Long conversation" }] }]
      },
      async sessionStatus() {
        return { type: "idle" }
      },
      async getSession() {
        return { id: binding.sessionID, model: { providerID: "openai", modelID: "gpt-5.6-sol" } }
      },
      async summarizeSession(serverID, sessionID, options) {
        summarized.push({ serverID, sessionID, options })
        return compactDeferred || true
      },
      async abortSession() {
        abortCalls += 1
        return true
      },
    },
    promptQueue,
    notifyLatestManualCompaction: async () => {
      if (!deliverNotice) return false
      sent.push({ chatId: 123, topicId: 456, text: "🗜️ session compacted", format: "plain" })
      return true
    },
    multipartPrompts: { async flushKey() {} },
    createPendingTopic: async () => {},
  })

  const message = { chat: { id: 123 }, message_thread_id: 456, message_id: 789 }
  let resolveInitialCompact
  compactDeferred = new Promise((resolve) => {
    resolveInitialCompact = resolve
  })
  promptQueue.markBusy(binding)
  assert.equal(await handlers.handle(message, { name: "compact", args: "" }, "123:456"), true)
  await wait(0)
  assert.equal(promptQueue.isBusy(binding), true)
  assert.deepEqual(summarized, [{
    serverID: "nuc",
    sessionID: "ses_compact",
    options: { directory: "/tmp/work", model: { providerID: "openai", modelID: "gpt-5.6-sol", variant: undefined } },
  }])
  assert.match(sent[0].text, /Compacting context/)

  await handlers.handle(message, { name: "compact", args: "" }, "123:456")
  assert.match(sent.at(-1).text, /already running/)
  assert.equal(summarized.length, 1)
  resolveInitialCompact(true)
  await wait(0)
  assert.deepEqual(deleted, [1])
  assert.equal(sent.filter((item) => item.text === "🗜️ session compacted").length, 1)
  assert.deepEqual(edited, [])
  assert.equal(promptQueue.isBusy(binding), false)

  promptQueue.clear(binding)
  deliverNotice = false
  compactDeferred = null
  await handlers.handle(message, { name: "compact", args: "" }, "123:456")
  await wait(0)
  assert.match(edited.at(-1).text, /Context compacted/)
  assert.deepEqual(deleted, [1])

  let resolveCompact
  compactDeferred = new Promise((resolve) => {
    resolveCompact = resolve
  })
  await handlers.handle(message, { name: "compact", args: "" }, "123:456")
  await handlers.handle(message, { name: "kill", args: "" }, "123:456")
  resolveCompact(true)
  await wait(0)
  assert.equal(abortCalls, 1)
  assert.match(edited.at(-1).text, /compaction stopped/)
}

async function smokeContextCommands() {
  assert.ok(telegramBotCommands().some((command) => command.command === "context"))
  assert.equal(telegramBotCommands().some((command) => command.command === "set_context"), false)

  const binding = { serverID: "nuc", sessionID: "ses_context", directory: "/tmp/work", topicId: 456 }
  const sent = []
  const rich = []
  const deleted = []
  let defaultTurns = 3
  let richAttempts = 0
  let failRichAt = Infinity
  let contextMessages = [
    { info: { id: "u1", role: "user" }, parts: [{ type: "text", text: "First private prompt" }] },
    { info: { id: "a1", role: "assistant", finish: "stop" }, parts: [{ type: "text", text: "First final answer" }] },
    { info: { id: "u2", role: "user" }, parts: [{ type: "text", text: "Second private prompt" }] },
    { info: { id: "a2", role: "assistant", finish: "stop" }, parts: [{ type: "text", text: "Second final answer" }] },
    { info: { id: "u3", role: "user" }, parts: [{ type: "text", text: "Interrupted private prompt" }] },
    {
      info: { id: "a3", role: "assistant", finish: "length" },
      parts: [{ type: "reasoning", text: "Private reasoning" }, { type: "text", text: "Interrupted progress note" }, { type: "tool", tool: "bash", state: { output: "Private tool output" } }],
    },
  ]
  const handlers = createTelegramCommandHandlers({
    config: { promptProfiles: {} },
    state: {
      findBindingByTopic() {
        return binding
      },
      contextTurnsForUser() {
        return defaultTurns
      },
      async setContextTurnsForUser(_userID, count) {
        defaultTurns = count
      },
      interruptedUserMessageIDs() { return new Set(["u3"]) },
    },
    telegram: {
      async sendMessage(message) {
        sent.push(message)
        return { message_id: sent.length }
      },
      async sendRichMessage(message) {
        richAttempts += 1
        if (richAttempts === failRichAt) throw new Error("rich unavailable")
        rich.push(message)
        return { message_id: 100 + rich.length }
      },
      async deleteMessage(message) { deleted.push(message.messageId) },
    },
    opencode: {
      async messagePage() {
        return { messages: contextMessages }
      },
    },
    promptQueue: {},
    multipartPrompts: { async flushKey() {} },
    createPendingTopic: async () => {},
  })
  const message = { chat: { id: 123 }, from: { id: 42 }, message_thread_id: 456 }

  await handlers.handle(message, { name: "set_context", args: "2" }, "123:456")
  assert.equal(defaultTurns, 2)
  assert.match(sent.at(-1).text, /Context default saved/)

  await handlers.handle(message, { name: "context", args: "" }, "123:456")
  assert.equal(rich.length, 1)
  assert.match(rich[0].html, /^<details><summary>/)
  assert.match(rich[0].html, /<pre><code>/)
  assert.doesNotMatch(rich[0].html, /First private prompt/)
  assert.match(rich[0].html, /Second private prompt/)
  assert.match(rich[0].html, /User — interrupted/)
  assert.match(rich[0].html, /Interrupted private prompt/)
  assert.match(rich[0].html, /Progress 1[\s\S]*Interrupted progress note/)
  assert.doesNotMatch(rich[0].html, /Private reasoning|Private tool output/)

  contextMessages = [
    { info: { id: "u-large", role: "user" }, parts: [{ type: "text", text: "Large private prompt" }] },
    { info: { id: "a-large", role: "assistant", finish: "stop" }, parts: [{ type: "text", text: "x".repeat(40_000) }] },
  ]
  failRichAt = richAttempts + 2
  await handlers.handle(message, { name: "context", args: "1" }, "123:456")
  assert.deepEqual(deleted, [102])
  assert.match(sent.at(-1).text, /No plain-text fallback was posted/)
  assert.doesNotMatch(sent.at(-1).text, /Large private prompt/)
}

async function smokeResetCommand() {
  assert.ok(telegramBotCommands().some((command) => command.command === "reset"))

  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-reset-smoke-"))
  const statePath = path.join(root, "state.json")
  const binding = {
    chatId: 123,
    topicId: 456,
    topicTitle: "Reusable topic",
    topicIconEmoji: "🧭",
    serverID: "nuc",
    sessionID: "ses_reset_old",
    directory: "/tmp/work",
    title: "Old session",
    titleSource: "opencode",
    promptProfileName: "gpt",
    promptProfile: { model: "openai/test" },
  }
  const sent = []
  const renamed = []
  const steps = []
  const preservedTopicTitle = "Current visible topic"
  const promptProfiles = {
    gpt: binding.promptProfile,
    sol: { agent: "build", model: { providerID: "openai", modelID: "gpt-5.6-sol", variant: "xhigh" } },
    terra: { agent: "build", model: { providerID: "openai", modelID: "gpt-5.6-terra", variant: "xhigh" } },
  }
  const promptQueue = new PromptQueue({
    onPrompt: async () => {},
    onQueued: async () => {},
    onQueueCleared: async () => {},
  })
  try {
    const state = new StateStore(statePath)
    await state.load()
    await state.bindTopic(binding)
    await state.updateBindingTitle(binding.serverID, binding.sessionID, preservedTopicTitle)
    assert.equal(state.findBinding(binding.serverID, binding.sessionID).topicTitle, preservedTopicTitle)
    promptQueue.markBusy(binding)
    await promptQueue.enqueue(binding, "queued prompt")
    const handlers = createTelegramCommandHandlers({
      config: { promptProfiles, opencode: { servers: [{ id: "nuc", url: "http://127.0.0.1:4098" }] } },
      state,
      telegram: {
        async sendMessage(message) { sent.push(message) },
        async sendRichMessage(message) { sent.push({ ...message, text: message.html }) },
        async editForumTopic(message) { renamed.push(message) },
      },
      opencode: {
        servers: new Map([
          ["nuc", { id: "nuc", home: "/home/bloob" }],
          ["dima", { id: "dima", home: "/home/dima" }],
        ]),
        defaultNewSessionDirectory(serverID) { return this.servers.get(serverID)?.home },
        async sessionStatus(serverID) { steps.push(`preflight:${serverID}`); return { type: "idle" } },
        async abortSession() { steps.push("abort") },
      },
      promptQueue,
      multipartPrompts: {
        async flushKey() {},
        discardKey() {
          steps.push("multipart")
          return true
        },
      },
      discardAttachmentBatch: async () => {
        steps.push("attachments")
        return 2
      },
      detachBinding: () => steps.push("detach"),
      createPendingTopic: async () => {},
    })

    await handlers.handle(
      { chat: { id: 123 }, message_thread_id: 456, message_id: 788 },
      { name: "reset", args: "unknown" },
      "123:456",
    )
    assert.deepEqual(steps, [])
    assert.equal(state.findBinding("nuc", "ses_reset_old").disabled, undefined)
    assert.match(sent.at(-1).text, /Unknown reset profile or server: unknown/)

    state.findBinding("nuc", "ses_reset_old").promptProfileName = "missing"
    delete state.findBinding("nuc", "ses_reset_old").promptProfile
    await handlers.handle(
      { chat: { id: 123 }, message_thread_id: 456, message_id: 788 },
      { name: "reset", args: "" },
      "123:456",
    )
    assert.deepEqual(steps, [])
    assert.equal(state.findBinding("nuc", "ses_reset_old").disabled, undefined)
    assert.match(sent.at(-1).text, /Reset needs a profile/)
    assert.match(sent.at(-1).text, /Current profile is no longer configured: missing/)
    state.findBinding("nuc", "ses_reset_old").promptProfileName = "gpt"
    state.findBinding("nuc", "ses_reset_old").promptProfile = binding.promptProfile

    const handled = await handlers.handle(
      { chat: { id: 123 }, message_thread_id: 456, message_id: 789 },
      { name: "reset", args: "" },
      "123:456",
    )
    assert.equal(handled, true)
    assert.deepEqual(steps, ["abort", "multipart", "attachments", "detach"])
    assert.equal(state.findBinding("nuc", "ses_reset_old"), undefined)
    assert.equal(state.findAnyBindingByTopic(123, 456).disabledReason, "topic-reset")
    assert.equal(state.pendingTopic(456, 123).directory, binding.directory)
    assert.equal(state.pendingTopic(456, 123).promptProfileName, "gpt")
    assert.deepEqual(state.pendingTopic(456, 123).promptProfile, promptProfiles.gpt)
    assert.equal(state.pendingTopic(456, 123).title, preservedTopicTitle)
    assert.equal(state.pendingTopic(456, 123).topicBaseTitle, preservedTopicTitle)
    assert.equal(state.pendingTopic(456, 123).topicTitle, `${preservedTopicTitle} (nuc)`)
    assert.equal(state.pendingTopic(456, 123).titleSource, "user")
    assert.equal(promptQueue.status(binding).length, 0)
    assert.match(sent.at(-1).text, /Fresh session ready/)
    assert.match(sent.at(-1).text, /Profile: <code>gpt<\/code>/)
    assert.match(sent.at(-1).text, /Server: <code>nuc<\/code>/)
    assert.match(sent.at(-1).text, /Directory: <code>\/tmp\/work<\/code>/)
    assert.match(sent.at(-1).text, /Topic: Current visible topic \(nuc\)/)
    assert.match(sent.at(-1).text, /Preserved: <code>ses_reset_old<\/code>/)
    assert.equal(renamed.at(-1).name, `${preservedTopicTitle} (nuc)`)

    await handlers.handle(
      { chat: { id: 123 }, message_thread_id: 456, message_id: 789 },
      { name: "session", args: "" },
      "123:456",
    )
    assert.match(sent.at(-1).text, /<td>Profile<\/td><td>gpt<\/td>/)

    steps.length = 0
    await handlers.handle(
      { chat: { id: 123 }, message_thread_id: 456, message_id: 790 },
      { name: "reset", args: "terra" },
      "123:456",
    )
    assert.deepEqual(steps, ["multipart", "attachments"])
    assert.match(sent.at(-1).text, /already waiting for its first prompt/)
    assert.match(sent.at(-1).text, /Profile: <code>terra<\/code>/)
    assert.equal(state.pendingTopic(456, 123).promptProfileName, "terra")
    assert.deepEqual(state.pendingTopic(456, 123).promptProfile, promptProfiles.terra)

    steps.length = 0
    await handlers.handle(
      { chat: { id: 123 }, message_thread_id: 456, message_id: 791 },
      { name: "reset", args: "sol dima" },
      "123:456",
    )
    assert.deepEqual(steps, ["preflight:dima", "multipart", "attachments"])
    assert.equal(state.pendingTopic(456, 123).serverID, "dima")
    assert.equal(state.pendingTopic(456, 123).directory, "/home/dima")
    assert.equal(state.pendingTopic(456, 123).topicTitle, `${preservedTopicTitle} (dima)`)
    assert.match(sent.at(-1).text, /Server: <code>nuc<\/code> → <code>dima<\/code>/)
    assert.match(sent.at(-1).text, /Directory: <code>\/home\/dima<\/code>/)

    const reloaded = new StateStore(statePath)
    await reloaded.load()
    assert.equal(reloaded.pendingTopic(456, 123).topicTitle, `${preservedTopicTitle} (dima)`)
    assert.equal(reloaded.pendingTopic(456, 123).titleSource, "user")
    assert.equal(reloaded.findAnyBindingByTopic(123, 456).disabled, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeCanonicalTopicMetadata() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-topic-metadata-smoke-"))
  const statePath = path.join(root, "state.json")
  const historical = {
    chatId: 123,
    topicId: 456,
    serverID: "nuc",
    sessionID: "ses_old",
    directory: "/tmp/work",
    title: "trash",
    titleSource: "user",
    topicBaseTitle: "trash",
    topicTitle: "trash (nuc)",
    topicServerSuffixManaged: true,
    topicTitleUpdatedAt: "2026-07-15T15:50:00.000Z",
    disabled: true,
    disabledAt: "2026-07-15T10:11:00.000Z",
  }
  const active = {
    chatId: 123,
    topicId: 456,
    serverID: "nuc",
    sessionID: "ses_active",
    directory: "/tmp/work",
    title: "Audit architecture",
    titleSource: "opencode",
    topicBaseTitle: "Audit architecture",
    topicTitle: "Audit architecture (nuc)",
    topicServerSuffixManaged: true,
    topicTitleUpdatedAt: "2026-07-15T16:00:00.000Z",
  }
  const staleUserOwned = {
    chatId: 123,
    topicId: 456,
    serverID: "nuc",
    sessionID: "ses_stale_user",
    directory: "/tmp/work",
    title: "Audit architecture",
    titleSource: "user",
    titleUpdatedAt: "2026-07-15T18:02:00.000Z",
    topicBaseTitle: "Audit architecture",
    topicTitle: "Audit architecture (nuc)",
    topicServerSuffixManaged: true,
    disabled: true,
  }
  try {
    await writeFile(
      statePath,
      JSON.stringify({ version: 1, telegram: {}, bindings: [historical, staleUserOwned, active], pendingTopics: {} }),
    )
    const state = new StateStore(statePath)
    await state.load()

    assert.equal(state.findBindingByTopic(123, 456).sessionID, "ses_active")
    assert.equal(state.topicRecord(123, 456).topicTitle, "trash (nuc)")
    assert.equal(state.topicRecord(123, 456).topicBaseTitle, "trash")
    assert.equal(state.topicRecord(123, 456).titleSource, "user")
    assert.ok(state.data.bindings.every((binding) => binding.topicTitle === "trash (nuc)"))
    assert.ok(state.data.bindings.every((binding) => binding.title === "trash"))

    const topicEdits = []
    const lifecycle = createTopicLifecycle({
      config: { telegram: { chatId: 123 } },
      state,
      telegram: {
        editForumTopic: async (input) => topicEdits.push(input),
      },
      opencode: { servers: [{ id: "nuc" }, { id: "dima" }] },
      activateBindingForPrompt: async () => {},
      clearPromptFeedback: async () => {},
    })
    await lifecycle.handleTopicLifecycleMessage({
      chat: { id: 123 },
      message_thread_id: 456,
      forum_topic_edited: { name: "vault", icon_custom_emoji_id: "" },
    })
    assert.deepEqual(topicEdits, [{ chatId: 123, topicId: 456, name: "vault (nuc)" }])
    assert.ok(state.data.bindings.every((binding) => binding.topicTitle === "vault (nuc)"))
    assert.ok(state.data.bindings.every((binding) => binding.titleSource === "user"))

    topicEdits.length = 0
    await lifecycle.handleTopicLifecycleMessage({
      chat: { id: 123 },
      from: { is_bot: true },
      message_thread_id: 456,
      forum_topic_edited: { name: "Web title (nuc)" },
    })
    assert.deepEqual(topicEdits, [{ chatId: 123, topicId: 456, name: "vault (nuc)" }])
    assert.equal(state.topicRecord(123, 456).topicBaseTitle, "vault")
    assert.equal(state.topicRecord(123, 456).titleSource, "user")

    await state.resetBindingToPending(state.findBinding("nuc", "ses_active"), {
      serverID: "dima",
      directory: "/home/dima",
      title: "vault",
      titleSource: "user",
      topicBaseTitle: "vault",
      topicTitle: "vault (dima)",
      topicServerSuffixManaged: true,
    })
    assert.equal(state.pendingTopic(456, 123).topicTitle, "vault (dima)")
    assert.equal(state.topicRecord(123, 456).topicTitle, "vault (dima)")
    assert.equal(finalNotificationTopicSource(state.topicRecord(123, 456)).title, "vault (dima)")
    assert.ok(state.data.bindings.every((binding) => binding.topicTitle === "vault (dima)"))

    await state.updateTopicMetadata(123, 456, { topicIconEmoji: "🗑️" })
    assert.ok(state.data.bindings.every((binding) => binding.topicIconEmoji === "🗑️"))
    await state.updateTopicMetadata(123, 456, { topicIconCustomEmojiId: "", topicIconEmoji: "" })
    assert.ok(state.data.bindings.every((binding) => !binding.topicIconEmoji && !binding.topicIconCustomEmojiId))
    assert.equal(state.topicRecord(123, 456).topicIconEmoji, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeQueuedAttachmentPayload() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-queued-attachment-"))
  const localPath = path.join(root, "queued.txt")
  await writeFile(localPath, "queued file")
  const binding = { serverID: "nuc", sessionID: "ses_queue", directory: root }
  const sent = []
  const dropped = []
  const queue = new PromptQueue(async (actualBinding, text, files, metadata) => {
    sent.push({ actualBinding, text, files, metadata })
  }, { onDrop: async (files) => dropped.push(...files.map((file) => file.filename)) })
  try {
    queue.markBusy(binding)
    await queue.enqueue(binding, "queued with attachment", [{ filename: "queued.txt", localPath }], { sourceMessageId: 123 })
    assert.equal(queue.status(binding)[0].fileCount, 1)
    assert.match(queue.status(binding)[0].summary, /\(\+1 file\)$/)
    const removed = queue.delete(binding, 1)
    assert.equal(removed.fileCount, 1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(dropped, ["queued.txt"])

    await queue.enqueue(binding, "queued again", [{ filename: "queued.txt", localPath }], { sourceMessageId: 456 })
    assert.equal((await queue.markBackendIdle(binding)).status, "waiting")
    const flushed = await queue.markTerminalMirrored(binding)
    assert.equal(flushed.status, "sent")
    assert.equal(sent.length, 1)
    assert.equal(sent[0].text, "queued again")
    assert.equal(sent[0].files.length, 1)
    assert.equal(sent[0].metadata.sourceMessageId, 456)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeQueuedMediaGroupAttachmentPayload() {
  const flushed = []
  const buffer = new AttachmentBuffer({
    settings: { mediaGroupIdleMs: 100, promptIdleMs: 1000 },
    uploadDir: "/tmp",
    flushPrompt: async () => { throw new Error("default flush should not run") },
    onExpire: async () => { throw new Error("media group should flush before prompt expiry") },
    onError: (error) => { throw error },
  })
  const context = { message: { chat: { id: 1 }, message_thread_id: 2, message_id: 10 }, binding: { serverID: "nuc", sessionID: "ses" } }
  await buffer.addFiles("1:2:3", context, [{ filename: "one.png" }], {
    text: "compare both screenshots",
    mediaGroupID: "album-1",
    flushPrompt: async (actualContext, text, files) => flushed.push({ actualContext, text, files }),
  })
  await buffer.addFiles("1:2:3", context, [{ filename: "two.png" }], { mediaGroupID: "album-1" })
  await new Promise((resolve) => setTimeout(resolve, 160))
  assert.equal(flushed.length, 1)
  assert.equal(flushed[0].text, "compare both screenshots")
  assert.deepEqual(flushed[0].files.map((file) => file.filename), ["one.png", "two.png"])
}

async function smokeAttachmentTextChunksWaitForIdle() {
  const flushed = []
  const expired = []
  const buffer = new AttachmentBuffer({
    settings: { mediaGroupIdleMs: 100, promptIdleMs: 1000 },
    uploadDir: "/tmp",
    flushPrompt: async (actualContext, text, files) => flushed.push({ actualContext, text, files }),
    onExpire: async (actualContext, files) => expired.push({ actualContext, files }),
    onError: (error) => { throw error },
  })
  const context = { message: { chat: { id: 1 }, message_thread_id: 2, message_id: 10 }, binding: { serverID: "nuc", sessionID: "ses" } }
  await buffer.addFiles("1:2:3", context, [{ filename: "screenshot.png" }])
  assert.equal(await buffer.addText("1:2:3", context, "first large prompt chunk"), true)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(flushed.length, 0)
  assert.equal(await buffer.addText("1:2:3", context, "second large prompt chunk"), true)
  await new Promise((resolve) => setTimeout(resolve, 130))
  assert.equal(expired.length, 0)
  assert.equal(flushed.length, 1)
  assert.equal(flushed[0].text, "first large prompt chunk\n\nsecond large prompt chunk")
  assert.deepEqual(flushed[0].files.map((file) => file.filename), ["screenshot.png"])
}

function smokeExpiredBindingReconcileRefresh() {
  const binding = {
    serverID: "dima",
    sessionID: "ses_expired",
    reconcileUntil: "2026-07-09T16:40:20.000Z",
  }
  const nowMs = Date.parse("2026-07-09T17:00:00.000Z")
  assert.equal(bindingSessionReconcileRefresh(binding, { time: { updated: Date.parse("2026-07-09T16:40:19.999Z") } }, nowMs, 2 * 60 * 60 * 1000), null)
  assert.equal(bindingSessionReconcileRefresh(binding, { time: { updated: Date.parse("2026-07-08T16:40:47.000Z") } }, nowMs, 2 * 60 * 60 * 1000), null)
  assert.deepEqual(bindingSessionReconcileRefresh(binding, { time: { updated: Date.parse("2026-07-09T16:40:47.000Z") } }, nowMs, 2 * 60 * 60 * 1000), {
    updatedMs: Date.parse("2026-07-09T16:40:47.000Z"),
    untilMs: Date.parse("2026-07-09T16:40:20.000Z"),
  })
}

function smokeCatchupAssistantGate() {
  assert.equal(shouldSkipAssistantForCatchup(false, false), false)
  assert.equal(shouldSkipAssistantForCatchup(true, false), true)
  assert.equal(shouldSkipAssistantForCatchup(true, true), false)
}

function smokeManagedTopicTitleGate() {
  assert.equal(shouldSyncManagedTopicTitle({ title: "managed", titleSource: "auto" }, "managed"), false)
  assert.equal(shouldSyncManagedTopicTitle({ title: "managed", titleSource: "auto" }, "renamed"), true)
  assert.equal(shouldSyncManagedTopicTitle({ title: "manual", titleSource: "user" }, "backend"), false)
  assert.equal(shouldSyncManagedTopicTitle({ title: "managed", titleSource: "user", topicBaseTitle: "managed" }, "backend"), true)
}

function smokeManualCompactionDetection() {
  assert.equal(isManualCompactionPart({ type: "compaction", auto: false }), true)
  assert.equal(isManualCompactionPart({ type: "compaction", auto: true }), false)
  assert.equal(isManualCompactionPart({ type: "text", auto: false }), false)
}

function smokeSessionErrorNormalization() {
  const apiError = normalizeSessionError({
    error: {
      name: "APIError",
      data: {
        message: "Rate limit exceeded. Retry after 30 seconds.",
        statusCode: 429,
        responseBody: "must never be shown",
        responseHeaders: { authorization: "must never be shown" },
      },
    },
  })
  assert.deepEqual(apiError, { title: "API error (429)", message: "Rate limit exceeded. Retry after 30 seconds." })
  assert.doesNotMatch(JSON.stringify(apiError), /responseBody|authorization|must never be shown/)
  assert.deepEqual(normalizeSessionError({ name: "MessageOutputLengthError", data: {} }), {
    title: "Output limit reached",
    message: "The model reached its maximum output length before completing the response.",
  })
  assert.deepEqual(normalizeSessionError({ name: "ContextOverflowError", data: {} }), {
    title: "Context overflow",
    message: "The session context is too large. Run /compact and retry the prompt.",
  })
  assert.deepEqual(normalizeSessionError("plain failure"), { title: "Session error", message: "plain failure" })
  assert.equal(normalizeSessionError({}), null)
  assert.equal(normalizeSessionError({ error: { name: "UnknownCustomError", data: { message: "custom failure" } } }).title, "Unknown Custom error")
  assert.equal(normalizeSessionError({ error: { data: { message: "x".repeat(3000) } } }).message.length, 2400)
}

async function smokeActiveBindingLeavesUsersOnlyCatchup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-active-binding-"))
  try {
    const state = new StateStore(path.join(root, "state.json"))
    await state.load()
    await state.bindTopic({ chatId: 1, topicId: 2, serverID: "dima", sessionID: "ses_active", directory: "/tmp" })
    assert.equal(state.debugEnabled(), false)
    await state.setDebugEnabled(true)
    assert.equal(state.debugEnabled(), true)
    await state.setDebugEnabled(false)
    assert.equal(state.debugEnabled(), false)
    await state.extendBindingActivity("dima", "ses_active", {
      reconcileUntil: Date.now() + 60_000,
      reconcileUsersOnlyUntil: Date.now() + 60_000,
      reason: "startup-catchup",
    })
    assert.ok(state.findBinding("dima", "ses_active").reconcileUsersOnlyUntil)
    await state.activateBinding("dima", "ses_active", {
      reconcileAfter: Date.now() - 1000,
      reconcileUntil: Date.now() + 60_000,
      reason: "telegram-prompt",
    })
    assert.equal(state.findBinding("dima", "ses_active").reconcileUsersOnlyUntil, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokePendingTopicBindingPrecedesProfileSetup() {
  const order = []
  let binding = null
  const state = {
    async bindTopic(next) {
      binding = next
      order.push("bind")
    },
    async markSeenSession(serverID, sessionID) {
      assert.equal(binding?.serverID, serverID)
      assert.equal(binding?.sessionID, sessionID)
      order.push("seen")
    },
  }
  const opencode = {
    defaultNewSessionDirectory: () => "/srv/toma",
    async createSession() {
      order.push("create")
      return { id: "ses_telegram_new", directory: "/srv/toma" }
    },
  }
  const result = await bindPendingTopicSession({
    state,
    opencode,
    pending: {
      serverID: "toma",
      title: "zikzik",
      titleSource: "user",
      promptProfileName: "sol",
      promptProfile: {
        model: { providerID: "openai", modelID: "gpt-5.6", variant: "high" },
        opencodezSystem: "full",
      },
    },
    message: { chat: { id: -100123 }, message_thread_id: 38740 },
    text: "First prompt",
  })
  assert.equal(result.topicId, 38740)
  assert.deepEqual(order, ["create", "bind", "seen"])
  assert.deepEqual(binding.setupProfile, { model: { providerID: "openai", modelID: "gpt-5.6", variant: "high" }, opencodezSystem: "full" })
}

async function smokeTopicCreationSingleFlight() {
  const bindings = new Map()
  const operations = []
  let createCalls = 0
  let releaseTopic
  const topicGate = new Promise((resolve) => {
    releaseTopic = resolve
  })
  const lifecycle = createTopicLifecycle({
    config: { telegram: { chatId: -1001, randomTopicIcon: false } },
    state: {
      chatId: -1001,
      randomTopicNamesEnabled: () => false,
      findBinding: (serverID, sessionID) => bindings.get(`${serverID}:${sessionID}`) || null,
      bindTopic: async (binding) => {
        operations.push("bind")
        bindings.set(`${binding.serverID}:${binding.sessionID}`, binding)
      },
      markSeenSession: async () => operations.push("seen"),
    },
    telegram: {
      createForumTopic: async () => {
        createCalls += 1
        if (createCalls === 1) throw new Error("temporary Telegram failure")
        await topicGate
        return { message_thread_id: 77 }
      },
    },
    opencode: { getSession: async () => assert.fail("concurrent web lookup should join the active topic creation") },
    activateBindingForPrompt: async () => operations.push("activate"),
    clearPromptFeedback: async () => {},
  })
  const session = { id: "ses_single_flight", title: "Single flight", directory: "/tmp/project" }

  await assert.rejects(lifecycle.createTopicForSession("nuc", session), /temporary Telegram failure/)
  assert.equal(bindings.size, 0)
  assert.deepEqual(operations, [])

  const fromReconcile = lifecycle.createTopicForSession("nuc", session)
  const fromEvent = lifecycle.createTopicForWebSession("nuc", session.id, "hello")
  releaseTopic()
  const [reconciledBinding, eventBinding] = await Promise.all([fromReconcile, fromEvent])

  assert.equal(createCalls, 2)
  assert.equal(reconciledBinding, eventBinding)
  assert.deepEqual(operations, ["bind", "seen", "activate"])
}

async function smokeReconcileTopicRetry() {
  const errors = []
  let listCalls = 0
  let questionCalls = 0
  let seenCalls = 0
  let stopped = false
  const session = { id: "ses_topic_retry", title: "Retry topic", directory: "/tmp/project" }
  const reconciler = createSessionReconciler({
    config: {
      opencode: { servers: [{ id: "nuc" }] },
      reconcile: { enabled: true, intervalMs: 0, activeWindowMs: 60_000 },
      telegram: { chatId: -1001, autocreateTopics: true },
    },
    state: {
      chatId: -1001,
      data: { bindings: [] },
      seedSeenSessions: async () => 0,
      mirrorEnabled: () => true,
      findBinding: () => null,
      hasSeenSession: () => false,
      markSeenSession: async () => {
        seenCalls += 1
      },
    },
    telegram: {},
    opencode: {
      listSessions: async () => {
        listCalls += 1
        return listCalls === 1 ? [] : [session]
      },
    },
    renderer: {},
    promptQueue: {},
    questionManager: { reconcile: async () => { questionCalls += 1 } },
    backendRequest: async (_serverID, _label, operation) => operation(),
    skippedBackendRequest: Symbol("skipped"),
    createTopicForSession: async () => {
      stopped = true
      throw new Error("temporary Telegram failure")
    },
    createTopicForWebSession: async () => null,
    isInternalSession: () => false,
    activateBindingForPrompt: async () => {},
    maybeExtendBindingActivity: async () => {},
    logError: (error) => errors.push(error),
    shouldStop: () => stopped,
  })

  await reconciler.reconcileLoop()
  assert.equal(questionCalls, 1)
  assert.equal(seenCalls, 0)
  assert.equal(errors.length, 1)
}

async function smokeReconcileSingleFlight() {
  const now = Date.now()
  const binding = {
    serverID: "nuc",
    sessionID: "ses_reconcile_single_flight",
    directory: "/tmp/project",
    chatId: -1001,
    topicId: 88,
    reconcileAfter: new Date(now - 1000).toISOString(),
    reconcileUntil: new Date(now + 60_000).toISOString(),
  }
  let messageCalls = 0
  let releaseMessages
  let markStarted
  const messagesGate = new Promise((resolve) => {
    releaseMessages = resolve
  })
  const messagesStarted = new Promise((resolve) => {
    markStarted = resolve
  })
  const errors = []
  const reconciler = createSessionReconciler({
    config: { reconcile: { enabled: true } },
    state: { findBinding: () => binding, mirrorEnabled: () => true },
    telegram: {},
    opencode: {
      messages: async () => {
        messageCalls += 1
        markStarted()
        await messagesGate
        return []
      },
    },
    renderer: {},
    promptQueue: {},
    questionManager: {},
    backendRequest: async (_serverID, _label, operation) => operation(),
    skippedBackendRequest: Symbol("skipped"),
    createTopicForSession: async () => null,
    createTopicForWebSession: async () => null,
    isInternalSession: () => false,
    activateBindingForPrompt: async () => {},
    maybeExtendBindingActivity: async () => {},
    logError: (error) => errors.push(error),
    shouldStop: () => false,
  })

  reconciler.scheduleReconcile(binding, 0)
  let startTimeout
  await Promise.race([
    messagesStarted,
    new Promise((_, reject) => {
      startTimeout = setTimeout(() => reject(new Error("scheduled reconcile did not start")), 1000)
    }),
  ])
  clearTimeout(startTimeout)
  reconciler.scheduleReconcile(binding, 0)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(messageCalls, 1)

  let eventHandled = false
  const event = reconciler.handleOpenCodeEvent(
    { id: "nuc" },
    { type: "session.updated", properties: { sessionID: binding.sessionID } },
  ).then(() => {
    eventHandled = true
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(eventHandled, false)

  releaseMessages()
  await event
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(messageCalls, 1)
  assert.equal(eventHandled, true)
  assert.deepEqual(errors, [])
}

async function smokeChunkedWebPromptMirror() {
  const raw = `${"alpha beta gamma \n\n  ".repeat(40)}**literal** <unsafe>& tail`
  const messages = webPromptMessages(raw, 240)
  assert.ok(messages.length > 1)
  assert.equal(messages.some((message) => message.includes("truncated in Telegram mirror")), false)
  assert.ok(messages.every((message) => message.length <= 240))
  assert.match(messages[0], /^💬 Web prompt 1\/\d+\n\n/)
  assert.match(messages.at(-1), new RegExp(`^💬 Web prompt ${messages.length}\\/${messages.length}\\n\\n`))
  assert.ok(messages.join("\n").includes("&lt;unsafe&gt;&amp; tail"))
  assert.equal(messages.map((message) => message.replace(/^💬 Web prompt \d+\/\d+\n\n/, "")).join(""), escapeHtml(raw))

  const plainSent = []
  const richSent = []
  const renderer = new MirrorRenderer({
    config: { mirror: { maxTelegramChars: 240, pinUserPrompts: false } },
    telegram: {
      async sendMessage(message) {
        const sentMessage = { ...message, message_id: plainSent.length + 1 }
        plainSent.push(sentMessage)
        return sentMessage
      },
      async sendRichMessage(message) {
        const sentMessage = { ...message, message_id: 100 + richSent.length + 1 }
        richSent.push(sentMessage)
        return sentMessage
      },
    },
  })
  const shortReturned = await renderer.userPrompt({ chatId: 1, topicId: 2, serverID: "nuc", sessionID: "ses_short" }, "short prompt\n\n  **literal** <tag>&", "web")
  assert.equal(plainSent.length, 1)
  assert.equal(plainSent[0].text, "💬 short prompt\n\n  **literal** &lt;tag&gt;&amp;")
  assert.equal(richSent.length, 0)
  assert.equal(shortReturned.message_id, 1)

  const returned = await renderer.userPrompt({ chatId: 1, topicId: 2, serverID: "nuc", sessionID: "ses_chunk" }, raw, "web")
  assert.equal(plainSent.length, 1)
  assert.equal(richSent.length, 1)
  assert.equal(richSent[0].skipEntityDetection, true)
  assert.deepEqual(richSent[0].blocks, richWebPromptMessages(raw)[0])
  assert.deepEqual(richSent[0].blocks, [
    { type: "paragraph", text: ["💬 ", { type: "bold", text: "Web prompt" }] },
    { type: "paragraph", text: raw },
  ])
  assert.equal(returned.message_id, 101)

  const huge = "alpha \n\n  beta\t**literal** <unsafe>& 😀\n".repeat(1_000)
  const richStart = richSent.length
  await renderer.userPrompt({ chatId: 1, topicId: 2, serverID: "nuc", sessionID: "ses_huge" }, huge, "web")
  const hugeParts = richSent.slice(richStart)
  assert.equal(hugeParts.length, 2)
  assert.equal(hugeParts.every((part) => part.blocks[1].text.length + `💬 ${part.blocks[0].text[1].text}`.length <= 32_000), true)
  assert.equal(hugeParts.map((part) => part.blocks[1].text).join(""), huge)
  assert.equal(hugeParts.every((part) => !/[\uD800-\uDBFF]$/.test(part.blocks[1].text)), true)

  const fallbackSent = []
  let richAttempts = 0
  const fallbackRenderer = new MirrorRenderer({
    config: { mirror: { maxTelegramChars: 240, pinUserPrompts: false } },
    telegram: {
      async sendMessage(message) {
        const sentMessage = { ...message, message_id: fallbackSent.length + 1 }
        fallbackSent.push(sentMessage)
        return sentMessage
      },
      async sendRichMessage() {
        richAttempts += 1
        throw new Error("Bad Request: RICH_MESSAGE_INVALID")
      },
    },
  })
  await fallbackRenderer.userPrompt({ chatId: 1, topicId: 2, serverID: "nuc", sessionID: "ses_fallback" }, raw, "web")
  assert.equal(richAttempts, 1)
  assert.deepEqual(fallbackSent.map((message) => message.text), messages)
}

async function smokeKillCommandAbortFailure() {
  const binding = { serverID: "nuc", sessionID: "ses_kill", directory: "/home/bloob/politia/projects/tg/opencodebot" }
  const sent = []
  const promptQueue = new PromptQueue({
    onPrompt: async () => {},
    onQueued: async () => {},
    onQueueCleared: async () => {},
  })
  promptQueue.markBusy(binding)
  await promptQueue.enqueue(binding, "queued prompt")
  const handlers = createTelegramCommandHandlers({
    config: { promptProfiles: {} },
    state: { findBindingByTopic: () => binding },
    telegram: { async sendMessage(message) { sent.push(message) } },
    opencode: { async abortSession() { throw new Error("abort failed") } },
    promptQueue,
    multipartPrompts: { discardKey() {} },
    createPendingTopic: async () => {},
  })

  const handled = await handlers.handle({ chat: { id: 123 }, message_thread_id: 456 }, { name: "kill", args: "" }, "123:456")
  assert.equal(handled, true)
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /Failed to stop/)
  assert.match(sent[0].text, /abort failed/)
  assert.equal(promptQueue.status(binding).length, 1)
  assert.equal(promptQueue.isBusy(binding), true)
}

async function smokeKillSuppressesAbortFallout() {
  const binding = { chatId: 123, topicId: 456, serverID: "nuc", sessionID: "ses_kill", directory: "/tmp/work" }
  const sent = []
  const alerts = []
  let activePromptID = "user-first"
  const promptQueue = new PromptQueue(async () => {})
  const reconciler = createSessionReconciler({
    config: { telegram: { autocreateTopics: false }, reconcile: {} },
    state: {
      mirrorEnabled: () => true,
      findBinding: (serverID, sessionID) => (serverID === binding.serverID && sessionID === binding.sessionID ? binding : null),
      activePromptOrigin: () => ({ opencodeMessageID: activePromptID }),
      markAssistantMirrored: async () => {},
    },
    telegram: { async sendMessage(message) { sent.push(message) } },
    opencode: {
      async messages() {
        return [{
          info: {
            id: "msg_error",
            role: "assistant",
            error: {
              name: "APIError",
              data: { message: "Provider <rate> limit exceeded", statusCode: 429, responseBody: "secret response" },
            },
          },
          parts: [],
        }]
      },
    },
    renderer: {},
    promptQueue,
    runAlerter: { async notify(alert) { alerts.push(alert) } },
    backendRequest: async () => {},
    skippedBackendRequest: async () => {},
    createTopicForSession: async () => null,
    createTopicForWebSession: async () => null,
    isInternalSession: () => false,
    activateBindingForPrompt: async () => {},
    maybeExtendBindingActivity: async () => {},
    logError: () => {},
    shouldStop: () => false,
  })

  promptQueue.markExpectedStop(binding)
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.error", properties: { sessionID: "ses_kill", error: "aborted" } })
  assert.equal(sent.length, 0)
  assert.equal(alerts.length, 0)
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.error", properties: { sessionID: "ses_kill", error: "abort cleanup" } })
  assert.equal(sent.length, 0)

  promptQueue.clearExpectedStop(binding)
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.error", properties: { sessionID: "ses_kill", error: "real failure" } })
  assert.equal(sent.length, 1)
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].kind, "error")
  assert.equal(alerts[0].alertKey, "nuc:ses_kill:user-first")
  assert.match(sent[0].text, /OpenCodez run failed/)
  assert.match(sent[0].text, /real failure/)

  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.error", properties: { sessionID: "ses_kill" } })
  assert.equal(sent.length, 2)
  assert.match(sent[1].text, /API error \(429\)/)
  assert.match(sent[1].text, /Provider &lt;rate&gt; limit exceeded/)
  assert.doesNotMatch(sent[1].text, /Provider <rate>/)
  assert.doesNotMatch(sent[1].text, /secret response/)

  activePromptID = "user-continued"
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, {
    type: "session.next.step.failed",
    properties: { sessionID: "ses_kill", assistantMessageID: "assistant-failed", error: { name: "StepError", message: "Tool execution failed" } },
  })
  assert.equal(alerts.length, 3)
  assert.equal(alerts[2].kind, "error")
  assert.equal(alerts[2].alertKey, "nuc:ses_kill:user-continued")
}

async function smokeManualCompactionSuppression() {
  const binding = { chatId: 123, topicId: 456, serverID: "nuc", sessionID: "ses_compact", directory: "/tmp/work" }
  const sent = []
  const rendered = []
  const mirrored = []
  const promptQueue = new PromptQueue(async (_binding, text) => sent.push(text))
  const reconciler = createSessionReconciler({
    config: { telegram: { autocreateTopics: false }, reconcile: {} },
    state: {
      mirrorEnabled: () => true,
      findBinding: (serverID, sessionID) => (serverID === binding.serverID && sessionID === binding.sessionID ? binding : null),
      isAssistantMirrored: () => false,
      markAssistantMirrored: async (_serverID, _sessionID, messageID) => mirrored.push(messageID),
    },
    telegram: { async sendMessage() {} },
    opencode: {},
    renderer: {
      textDelta: async () => rendered.push("delta"),
      textEnded: async () => rendered.push("ended"),
      finalAssistantMessageReady: async () => rendered.push("final"),
    },
    promptQueue,
    backendRequest: async () => {},
    skippedBackendRequest: async () => {},
    createTopicForSession: async () => null,
    createTopicForWebSession: async () => null,
    isInternalSession: () => false,
    activateBindingForPrompt: async () => {},
    maybeExtendBindingActivity: async () => {},
    logError: () => {},
    shouldStop: () => false,
  })

  promptQueue.markBusy(binding)
  await promptQueue.enqueue(binding, "queued after compact")
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, {
    type: "message.part.updated",
    properties: { part: { sessionID: binding.sessionID, type: "compaction", auto: false } },
  })
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, {
    type: "session.next.text.delta",
    properties: { sessionID: binding.sessionID, assistantMessageID: "msg_summary", delta: "internal summary" },
  })
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, {
    type: "session.next.step.ended",
    properties: { sessionID: binding.sessionID, assistantMessageID: "msg_summary", finish: "stop" },
  })
  assert.deepEqual(rendered, [])
  assert.deepEqual(mirrored, ["msg_summary"])
  assert.equal(promptQueue.status(binding).length, 1)

  await reconciler.handleOpenCodeEvent({ id: "nuc" }, {
    type: "session.status",
    properties: { sessionID: binding.sessionID, status: { type: "idle" } },
  })
  assert.deepEqual(sent, ["queued after compact"])
}

async function smokeCompactionMarker() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-auto-compact-smoke-"))
  try {
    const statePath = path.join(root, "state.json")
    const state = new StateStore(statePath)
    await state.load()
    await state.setReminderEnabled(false) // This probe exercises notices without sending prompts.
    const binding = { chatId: 123, topicId: 456, serverID: "nuc", sessionID: "ses_auto_compact", directory: "/tmp/work" }
    await state.bindTopic(binding)
    const sent = []
    let user = { info: { id: "user-auto" }, parts: [{ type: "compaction", auto: true, remote: { providerID: "openai" } }] }
    let summary = { info: { id: "summary-auto", role: "assistant", parentID: "user-auto", summary: true, finish: "stop", time: { completed: Date.now() } } }
    const opencode = {
      async messages() { return [user, summary] },
      async message(_serverID, _sessionID, messageID) { return messageID === user.info.id ? user : summary },
      async messagePage() { return { messages: [user, summary] } },
      async getSession() { return { time: { updated: Date.now() } } },
    }
    const makeReconciler = (current) => createSessionReconciler({
      config: { telegram: { autocreateTopics: false }, reconcile: {} },
      state: current,
      telegram: { async sendMessage(payload) { sent.push(payload) } },
      opencode,
      renderer: {},
      promptQueue: new PromptQueue(async () => {}),
      backendRequest: async (_serverID, _description, task) => task(),
      skippedBackendRequest: Symbol("skipped"),
      createTopicForSession: async () => null,
      createTopicForWebSession: async () => null,
      isInternalSession: () => false,
      activateBindingForPrompt: async () => {},
      maybeExtendBindingActivity: async () => {},
      logError: () => {},
      shouldStop: () => false,
    })
    let reconciler = makeReconciler(state)
    const event = (type, properties) => reconciler.handleOpenCodeEvent({ id: "nuc" }, { type, properties: { sessionID: binding.sessionID, ...properties } })
    await event("message.updated", { info: { ...summary.info, sessionID: binding.sessionID } })
    await event("session.compacted", {})
    assert.deepEqual(sent, [{ chatId: 123, topicId: 456, text: "🗜️ session compacted", format: "plain" }])
    assert.equal(state.isCompactionNotified(binding.serverID, binding.sessionID, user.info.id), true)

    const reloaded = new StateStore(statePath)
    await reloaded.load()
    reconciler = makeReconciler(reloaded)
    await event("session.compacted", {})
    assert.equal(sent.length, 1)

    user = { info: { id: "user-manual" }, parts: [{ type: "compaction", auto: false, remote: { providerID: "openai" } }] }
    summary = { info: { id: "summary-manual", role: "assistant", parentID: "user-manual", summary: true, finish: "stop", time: { completed: Date.now() } } }
    await event("session.compacted", {})
    assert.equal(sent.length, 2)
    await event("message.updated", { info: { ...summary.info, sessionID: binding.sessionID } })
    assert.equal(sent.length, 2)

    user = { info: { id: "user-manual-local" }, parts: [{ type: "compaction", auto: false }] }
    summary = { info: { id: "summary-manual-local", role: "assistant", parentID: "user-manual-local", summary: true, finish: "stop", time: { completed: Date.now() } } }
    await reloaded.markAssistantMirrored(binding.serverID, binding.sessionID, summary.info.id)
    await event("message.updated", { info: { ...summary.info, sessionID: binding.sessionID } })
    assert.equal(sent.length, 3)
    await event("message.updated", { info: { ...summary.info, sessionID: binding.sessionID } })
    assert.equal(sent.length, 3)

    user = { info: { id: "user-command" }, parts: [{ type: "compaction", auto: false }] }
    summary = { info: { id: "summary-command", role: "assistant", parentID: "user-command", summary: true, finish: "stop", time: { completed: Date.now() } } }
    assert.equal(await reconciler.notifyLatestManualCompaction(binding, Date.now() - 1000), true)
    assert.equal(sent.length, 4)
    await event("session.compacted", {})
    assert.equal(sent.length, 4)

    user = { info: { id: "user-failed" }, parts: [{ type: "compaction", auto: true }] }
    summary = { info: { id: "summary-failed", role: "assistant", parentID: "user-failed", summary: true, finish: "error", error: { name: "Error" }, time: { completed: Date.now() } } }
    await event("session.compacted", {})
    assert.equal(sent.length, 4)

    user = { info: { id: "user-local" }, parts: [{ type: "compaction", auto: true }] }
    summary = { info: { id: "summary-local", role: "assistant", parentID: "user-local", summary: true, finish: "stop", time: { completed: Date.now() } } }
    await event("session.compacted", {})
    assert.equal(sent.length, 5)

    const now = Date.now()
    await reloaded.bindTopic({
      ...binding,
      reconcileAfter: new Date(now - 60_000).toISOString(),
      reconcileUntil: new Date(now + 60_000).toISOString(),
    })
    user = { info: { id: "user-recovered", role: "user", time: { created: now } }, parts: [{ type: "compaction", auto: true, remote: { providerID: "openai" } }] }
    summary = { info: { id: "summary-recovered", role: "assistant", parentID: "user-recovered", summary: true, finish: "stop", time: { created: now, completed: now } } }
    await reconciler.reconcileBinding(reloaded.findBinding(binding.serverID, binding.sessionID))
    assert.equal(sent.length, 6)
    await reconciler.reconcileBinding(reloaded.findBinding(binding.serverID, binding.sessionID))
    assert.equal(sent.length, 6)

    await reloaded.disableBinding(binding.serverID, binding.sessionID, "Telegram topic closed")
    user = { info: { id: "user-closed" }, parts: [{ type: "compaction", auto: true, remote: { providerID: "openai" } }] }
    summary = { info: { id: "summary-closed", role: "assistant", parentID: "user-closed", summary: true, finish: "stop", time: { completed: Date.now() } } }
    await event("session.compacted", {})
    assert.equal(sent.length, 6)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeQueueDrainsOnSessionIdle() {
  const binding = { chatId: 123, topicId: 456, serverID: "nuc", sessionID: "ses_queue_idle", directory: "/tmp/work" }
  const sent = []
  const rendered = []
  const mirrored = []
  const promptQueue = new PromptQueue(async (actualBinding, text) => sent.push({ actualBinding, text }))
  const reconciler = createSessionReconciler({
    config: { telegram: { autocreateTopics: false }, reconcile: {} },
    state: {
      mirrorEnabled: () => true,
      findBinding: (serverID, sessionID) => (serverID === binding.serverID && sessionID === binding.sessionID ? binding : null),
      isAssistantMirrored: (serverID, sessionID, messageID) => mirrored.some((item) => item.serverID === serverID && item.sessionID === sessionID && item.messageID === messageID),
      markAssistantMirrored: async (serverID, sessionID, messageID) => mirrored.push({ serverID, sessionID, messageID }),
    },
    telegram: { async sendMessage() {} },
    opencode: {},
    renderer: {
      finalAssistantMessageReady: async (actualBinding, messageID) => {
        rendered.push({ actualBinding, messageID })
        mirrored.push({ serverID: actualBinding.serverID, sessionID: actualBinding.sessionID, messageID })
        await promptQueue.markTerminalMirrored(actualBinding)
      },
    },
    promptQueue,
    backendRequest: async () => {},
    skippedBackendRequest: async () => {},
    createTopicForSession: async () => null,
    createTopicForWebSession: async () => null,
    isInternalSession: () => false,
    activateBindingForPrompt: async () => {},
    maybeExtendBindingActivity: async () => {},
    logError: () => {},
    shouldStop: () => false,
  })

  promptQueue.markBusy(binding)
  await promptQueue.enqueue(binding, "queued until idle")
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, {
    type: "session.next.step.ended",
    properties: { sessionID: binding.sessionID, assistantMessageID: "msg_done", finish: "stop" },
  })
  assert.equal(sent.length, 0)
  assert.equal(promptQueue.status(binding).length, 1)
  assert.equal(promptQueue.isBusy(binding), true)
  assert.deepEqual(rendered.map((item) => item.messageID), ["msg_done"])
  assert.deepEqual(mirrored.map((item) => item.messageID), ["msg_done"])

  await reconciler.handleOpenCodeEvent({ id: "nuc" }, {
    type: "session.status",
    properties: { sessionID: binding.sessionID, status: { type: "idle" } },
  })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].text, "queued until idle")
  assert.equal(promptQueue.status(binding).length, 0)
  assert.equal(promptQueue.isBusy(binding), true)
}

async function smokeIncompleteRunNotice() {
  const binding = { chatId: 123, topicId: 456, serverID: "nuc", sessionID: "ses_incomplete", directory: "/tmp/work" }
  const notices = []
  const alerts = []
  const handledRuns = new Set()
  const mirroredUsers = new Set()
  const mirroredAssistants = new Set()
  const repairedNotifications = []
  const promptQueue = new PromptQueue(async () => {})
  let messages = []
  const reconciler = createSessionReconciler({
    config: { telegram: { autocreateTopics: false }, opencode: { servers: [{ id: "nuc", url: "http://127.0.0.1:4096" }] }, reconcile: {} },
    state: {
      mirrorEnabled: () => true,
      findBinding: (serverID, sessionID) => (serverID === binding.serverID && sessionID === binding.sessionID ? binding : null),
      isUserMirrored: (_serverID, _sessionID, messageID) => mirroredUsers.has(messageID),
      markUserMirrored: async (_serverID, _sessionID, messageID) => mirroredUsers.add(messageID),
      consumePendingPrompt: async () => null,
      isAssistantMirrored: (_serverID, _sessionID, messageID) => mirroredAssistants.has(messageID),
      markAssistantMirrored: async (_serverID, _sessionID, messageID) => mirroredAssistants.add(messageID),
      incompleteRunHandled: (key) => handledRuns.has(key),
      markIncompleteRunHandled: async (item) => handledRuns.add(item.key),
    },
    telegram: { async sendMessage(message) { notices.push(message); return { message_id: notices.length } } },
    opencode: {
      async request() { return {} },
      async messages() { return messages },
    },
    renderer: {
      async userPrompt() {},
      async compactTools() {},
      async assistantMessage() {},
      async notifyFinalMessage(_binding, payload) { repairedNotifications.push(payload) },
      shouldMirrorTool: () => false,
      shouldPinUserPrompts: () => false,
    },
    promptQueue,
    runAlerter: { async notify(alert) { alerts.push(alert) } },
    backendRequest: async (_serverID, _label, request) => request(),
    skippedBackendRequest: Symbol("skipped"),
    createTopicForSession: async () => null,
    createTopicForWebSession: async () => null,
    isInternalSession: () => false,
    activateBindingForPrompt: async () => {},
    maybeExtendBindingActivity: async () => {},
    logError: (error) => { throw error },
    shouldStop: () => false,
    incompleteRunGraceMs: 0,
  })

  messages = [
    { info: { id: "msg_complete_user", role: "user", sessionID: binding.sessionID }, parts: [{ type: "text", text: "complete" }] },
    { info: { id: "msg_complete_assistant", role: "assistant", sessionID: binding.sessionID, finish: "stop" }, parts: [{ type: "text", text: "done" }] },
  ]
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, {
    type: "message.updated",
    properties: { info: messages[0].info },
  })
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, {
    type: "session.idle",
    properties: { sessionID: binding.sessionID },
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(notices.length, 0)
  assert.equal(alerts.length, 0)
  assert.deepEqual(repairedNotifications, [])

  messages = [
    { info: { id: "msg_incomplete_user", role: "user", sessionID: binding.sessionID }, parts: [{ type: "text", text: "start" }] },
    { info: { id: "msg_incomplete_assistant", role: "assistant", sessionID: binding.sessionID, finish: "unknown" }, parts: [] },
  ]
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "message.updated", properties: { info: messages[0].info } })
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "message.updated", properties: { info: messages[0].info } })
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.idle", properties: { sessionID: binding.sessionID } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(notices.length, 1)
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].kind, "interrupted")
  assert.equal(alerts[0].topicMessageId, 1)
  assert.match(notices[0].text, /run was interrupted/)
  assert.equal(notices[0].replyMarkup.inline_keyboard[0][0].text, "Open session")

  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.idle", properties: { sessionID: binding.sessionID } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(notices.length, 1)
  assert.equal(alerts.length, 1)

  messages = [
    { info: { id: "msg_empty_user", role: "user", sessionID: binding.sessionID }, parts: [{ type: "text", text: "finish visibly" }] },
    { info: { id: "msg_empty_assistant", role: "assistant", sessionID: binding.sessionID, finish: "stop" }, parts: [] },
  ]
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "message.updated", properties: { info: messages[0].info } })
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.idle", properties: { sessionID: binding.sessionID } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(notices.length, 2)
  assert.equal(alerts.length, 2)
  assert.equal(alerts[1].kind, "interrupted")
  assert.match(notices[1].text, /stopped without a final response/)
  assert.match(notices[1].text, /terminal assistant message contained no visible text/)
  assert.equal(repairedNotifications.length, 0)

  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.idle", properties: { sessionID: binding.sessionID } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(notices.length, 2)
  assert.equal(alerts.length, 2)

  messages = [
    { info: { id: "msg_aborted_user", role: "user", sessionID: binding.sessionID }, parts: [{ type: "text", text: "abort" }] },
    { info: { id: "msg_aborted_assistant", role: "assistant", sessionID: binding.sessionID, finish: "unknown" }, parts: [] },
  ]
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "message.updated", properties: { info: messages[0].info } })
  promptQueue.markExpectedStop(binding)
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.idle", properties: { sessionID: binding.sessionID } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.idle", properties: { sessionID: binding.sessionID } })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(notices.length, 2)
  assert.equal(alerts.length, 2)
}

async function smokeConcurrentFinalRecovery() {
  const now = Date.now()
  const binding = {
    chatId: 123,
    topicId: 456,
    serverID: "nuc",
    sessionID: "ses_concurrent_final",
    directory: "/tmp/work",
    createdAt: new Date(now - 60_000).toISOString(),
    reconcileAfter: new Date(now - 60_000).toISOString(),
    reconcileUntil: new Date(now + 60_000).toISOString(),
  }
  const user = {
    info: { id: "msg_concurrent_user", role: "user", sessionID: binding.sessionID, time: { created: now - 2_000 } },
    parts: [{ type: "text", text: "finish once" }],
  }
  const assistant = {
    info: { id: "msg_concurrent_final", role: "assistant", sessionID: binding.sessionID, parentID: user.info.id, finish: "stop", time: { created: now - 1_000, completed: now } },
    parts: [{ type: "text", text: "done once" }],
  }
  const mirroredUsers = new Set([user.info.id])
  const mirroredAssistants = new Set()
  let renderedFinals = 0
  const promptQueue = new PromptQueue(async () => {})
  const reconciler = createSessionReconciler({
    config: { telegram: { autocreateTopics: false }, opencode: { servers: [{ id: "nuc", url: "http://127.0.0.1:4096" }] }, reconcile: {} },
    state: {
      mirrorEnabled: () => true,
      findBinding: (serverID, sessionID) => (serverID === binding.serverID && sessionID === binding.sessionID ? binding : null),
      isUserMirrored: (_serverID, _sessionID, messageID) => mirroredUsers.has(messageID),
      markUserMirrored: async (_serverID, _sessionID, messageID) => mirroredUsers.add(messageID),
      consumePendingPrompt: async () => null,
      isAssistantMirrored: (_serverID, _sessionID, messageID) => mirroredAssistants.has(messageID),
      markAssistantMirrored: async (_serverID, _sessionID, messageID) => mirroredAssistants.add(messageID),
      incompleteRunHandled: () => false,
      markIncompleteRunHandled: async () => {},
    },
    telegram: { async sendMessage() { assert.fail("complete recovery must not send an interruption notice") } },
    opencode: {
      async request() { return { [binding.sessionID]: { type: "idle" } } },
      async messages() { return [user, assistant] },
    },
    renderer: {
      async userPrompt() {},
      async compactTools() {},
      async assistantMessage() {
        renderedFinals += 1
        await new Promise((resolve) => setTimeout(resolve, 30))
        return { message_id: renderedFinals }
      },
      shouldMirrorTool: () => false,
      shouldPinUserPrompts: () => false,
    },
    promptQueue,
    backendRequest: async (_serverID, _label, request) => request(),
    skippedBackendRequest: Symbol("skipped"),
    createTopicForSession: async () => null,
    createTopicForWebSession: async () => null,
    isInternalSession: () => false,
    activateBindingForPrompt: async () => {},
    maybeExtendBindingActivity: async () => {},
    logError: (error) => { throw error },
    shouldStop: () => false,
    incompleteRunGraceMs: 5,
  })

  await reconciler.handleOpenCodeEvent({ id: "nuc" }, { type: "session.idle", properties: { sessionID: binding.sessionID } })
  await reconciler.reconcileBinding(binding)
  await new Promise((resolve) => setTimeout(resolve, 60))

  assert.equal(renderedFinals, 1)
  assert.equal(mirroredAssistants.has(assistant.info.id), true)
}

async function smokePeriodicIncompleteRunGrace() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-periodic-incomplete-"))
  try {
    const state = new StateStore(path.join(root, "state.json"))
    await state.load()
    const server = { id: "dima", url: "http://opencode.test", directory: "/work" }
    const binding = {
      serverID: server.id,
      sessionID: "session-race",
      chatId: 123,
      topicId: 456,
      directory: server.directory,
      title: "Race",
      createdAt: new Date().toISOString(),
      lastActive: new Date().toISOString(),
      reconcileAfter: new Date(Date.now() - 60_000).toISOString(),
      reconcileUntil: new Date(Date.now() + 60_000).toISOString(),
    }
    await state.bindTopic(binding)
    await state.markUserMirrored(server.id, binding.sessionID, "msg_001")
    await state.markAssistantMirrored(server.id, binding.sessionID, "msg_002")

    const user = {
      info: { id: "msg_001", role: "user", time: { created: Date.now() - 2_000 } },
      parts: [{ type: "text", text: "finish the work" }],
    }
    const staleAssistant = {
      info: { id: "msg_002", role: "assistant", parentID: user.info.id, time: { created: Date.now() - 1_000 } },
      parts: [{ type: "text", text: "Done." }],
    }
    const finalAssistant = {
      ...staleAssistant,
      info: { ...staleAssistant.info, finish: "stop", time: { ...staleAssistant.info.time, completed: Date.now() } },
    }
    let stopped = false
    const deadline = Date.now() + 500
    let messageCalls = 0
    const notices = []
    const queuedPrompts = []
    const opencode = {
      listSessions: async () => [],
      messages: async () => {
        messageCalls += 1
        if (messageCalls === 1) {
          stopped = true
          return [user, staleAssistant]
        }
        return [user, finalAssistant]
      },
      request: async () => ({ [binding.sessionID]: { type: "idle" } }),
      sessionStatus: async () => ({ type: "idle" }),
      server: () => server,
    }
    const promptQueue = new PromptQueue(async (_binding, text) => queuedPrompts.push(text))
    promptQueue.markBusy(binding)
    await promptQueue.enqueue(binding, "queued after recovered final")
    const reconciler = createSessionReconciler({
      config: {
        opencode: { servers: [server] },
        telegram: { autocreateTopics: false },
        reconcile: { enabled: true, startupSeed: false, intervalMs: 1, lookbackMs: 60_000 },
      },
      state,
      telegram: { sendMessage: async (payload) => notices.push(payload) },
      opencode,
      renderer: {},
      promptQueue,
      questionManager: null,
      backendRequest: async (_serverID, _operation, request) => request(),
      skippedBackendRequest: Symbol("skipped"),
      createTopicForSession: async () => {},
      createTopicForWebSession: async () => {},
      isInternalSession: () => false,
      activateBindingForPrompt: async () => {},
      maybeExtendBindingActivity: async () => {},
      logError: (error) => assert.fail(error),
      shouldStop: () => stopped || Date.now() >= deadline,
      incompleteRunGraceMs: 1,
    })

    await reconciler.reconcileLoop()
    await new Promise((resolve) => setTimeout(resolve, 20))

    assert.equal(messageCalls >= 2, true)
    assert.deepEqual(notices, [])
    assert.equal(state.data.incompleteRunHistory.length, 0)
    assert.deepEqual(queuedPrompts, ["queued after recovered final"])
    assert.equal(promptQueue.status(binding).length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokePeriodicReconcileDoesNotPostponeIncompleteWarning() {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencodebot-periodic-warning-"))
  try {
    const state = new StateStore(path.join(root, "state.json"))
    await state.load()
    const server = { id: "dima", url: "http://opencode.test", directory: "/work" }
    const binding = {
      serverID: server.id,
      sessionID: "session-periodic-warning",
      chatId: 123,
      topicId: 456,
      directory: server.directory,
      title: "Interrupted run",
      createdAt: new Date().toISOString(),
      lastActive: new Date().toISOString(),
      reconcileAfter: new Date(Date.now() - 60_000).toISOString(),
      reconcileUntil: new Date(Date.now() + 60_000).toISOString(),
    }
    await state.bindTopic(binding)
    const messages = [
      {
        info: { id: "user-periodic-warning", role: "user", time: { created: Date.now() - 2_000 } },
        parts: [{ type: "text", text: "finish the work" }],
      },
      {
        info: {
          id: "assistant-periodic-warning",
          role: "assistant",
          parentID: "user-periodic-warning",
          time: { created: Date.now() - 1_000 },
        },
        parts: [{ type: "text", text: "I will finish this now." }],
      },
    ]
    await state.markUserMirrored(server.id, binding.sessionID, messages[0].info.id)
    await state.markAssistantMirrored(server.id, binding.sessionID, messages[1].info.id)

    const notices = []
    const deadline = Date.now() + 100
    const reconciler = createSessionReconciler({
      config: {
        opencode: { servers: [server] },
        telegram: { autocreateTopics: false },
        reconcile: { enabled: true, startupSeed: false, intervalMs: 1, lookbackMs: 60_000 },
      },
      state,
      telegram: {
        async sendMessage(payload) {
          notices.push(payload)
          return { message_id: notices.length }
        },
      },
      opencode: {
        listSessions: async () => [],
        messages: async () => messages,
        request: async () => ({ [binding.sessionID]: { type: "idle" } }),
        server: () => server,
      },
      renderer: {},
      promptQueue: new PromptQueue(async () => {}),
      questionManager: null,
      backendRequest: async (_serverID, _operation, request) => request(),
      skippedBackendRequest: Symbol("skipped"),
      createTopicForSession: async () => {},
      createTopicForWebSession: async () => {},
      isInternalSession: () => false,
      activateBindingForPrompt: async () => {},
      maybeExtendBindingActivity: async () => {},
      logError: (error) => assert.fail(error),
      shouldStop: () => Date.now() >= deadline,
      incompleteRunGraceMs: 15,
    })

    await reconciler.reconcileLoop()

    assert.equal(notices.length, 1)
    assert.match(notices[0].text, /run was interrupted/)
    assert.equal(state.data.incompleteRunHistory.at(-1)?.userMessageID, "user-periodic-warning")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function smokeOpenCodeAbortClient() {
  const originalFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options })
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      async json() {
        return true
      },
      async text() {
        return "true"
      },
    }
  }
  try {
    const client = new OpenCodeClient({ opencode: { password: "", servers: [{ id: "nuc", url: "http://127.0.0.1:4096" }] } })
    const result = await client.abortSession("nuc", "ses kill", { directory: "/tmp/work dir" })
    assert.equal(result, true)
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.equal(requests.length, 1)
  assert.equal(requests[0].options.method, "POST")
  assert.equal(requests[0].url, "http://127.0.0.1:4096/session/ses%20kill/abort?directory=%2Ftmp%2Fwork+dir")
}

async function smokeRuntimeHealth(runtimeConfig, { explicit }) {
  try {
    assertRuntimeConfig(runtimeConfig)
  } catch (error) {
    console.log(`runtime: skipped (${compactError(error)})`)
    if (explicit) throw error
    return
  }

  console.log(`config: ${runtimeConfig.sourcePath}`)
  console.log(`servers: ${runtimeConfig.opencode.servers.map((server) => server.id).join(", ")}`)
  console.log(`prompt profiles: ${Object.keys(runtimeConfig.promptProfiles || {}).join(", ") || "none"}`)

  const telegram = new TelegramClient(runtimeConfig.telegram.token, runtimeConfig.telegram.botApi)
  const opencode = new OpenCodeClient(runtimeConfig)
  const me = await telegram.getMe()
  console.log(`telegram: @${me.username || me.first_name || me.id}`)

  for (const server of runtimeConfig.opencode.servers) {
    try {
      const sessions = await opencode.listSessions(server.id)
      const count = Array.isArray(sessions) ? sessions.length : "ok"
      console.log(`${server.id}: reachable (${count})`)
    } catch (error) {
      console.log(`${server.id}: offline (${compactError(error)})`)
    }
  }
  if (explicit) await smokeArtifactRootWritable(runtimeConfig, opencode)
}

async function smokeArtifactRootWritable(runtimeConfig, opencode) {
  if (!runtimeConfig.artifactUploads?.enabled) return
  const serverID = runtimeConfig.artifactUploads.defaultServerId || runtimeConfig.defaultPrompt?.serverID
  if (!serverID) return
  let server
  try {
    server = opencode.server(serverID)
  } catch {
    return
  }
  if (server.transfer?.type !== "local") return
  const filename = `.opencodebot-smoke-${Date.now()}.txt`
  const targetPath = artifactTargetPath({ config: runtimeConfig, server, filename })
  const targetDir = server.pathStyle === "windows" ? path.win32.dirname(targetPath) : path.posix.dirname(targetPath)
  await mkdir(targetDir, { recursive: true })
  await writeFile(targetPath, "opencodebot smoke\n")
  await rm(targetPath, { force: true })
  console.log(`artifact uploads: writable (${targetDir})`)
}

function compactError(error) {
  return (error?.message || String(error)).replace(/\s+/g, " ").slice(0, 220)
}
