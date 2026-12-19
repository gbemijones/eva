import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  net,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent
} from 'electron'
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import type { Auth } from 'googleapis'
import { gmail as gmailApi } from 'googleapis/build/src/apis/gmail'
import { calendar as calendarApi } from 'googleapis/build/src/apis/calendar'
import { drive as driveApi } from 'googleapis/build/src/apis/drive'
import { docs as docsApi } from 'googleapis/build/src/apis/docs'
import { sheets as sheetsApi } from 'googleapis/build/src/apis/sheets'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  Channels,
  Events,
  MAX_AUDIO_FRAME_SAMPLES,
  Sends,
  type Line,
  type SpeechCommand,
  type Status,
  type SubmitResult
} from '../shared/ipc'
import { ApprovalAnswerArg, DeleteMemoryArg, ListMemoriesArg, SubmitTextArg, UpdateMemoryArg } from '../shared/schemas'
import { Assistant, NOT_CONNECTED, memoryNote, nowNote } from './ai/assistant'
import { detectCue } from './ai/mood'
import { loadPersona, newSession, renderStaticPrompt, replyNote } from './ai/persona'
import { ElevenLabsVoice, checkElevenLabsKey } from './voice/elevenlabs'
import { z } from 'zod'

import { BlocklistConfig, BrowserConfig, EvaConfig, FilesConfig, LauncherConfig, NewsConfig, Pricing, RoutinesConfig, VoiceConfig, loadJsonConfig, loadVoiceConfig } from './config'
import { Credentials, UNENCRYPTED_DISK_WARNING, promptHidden } from './credentials'
import { GoogleAuth, realClient, type OAuthClient } from './google/auth'
import { gmailTools, unreadDigest, vipUnread } from './google/gmail'
import { calendarTools, upcomingEvents } from './google/calendar'
import { HeadsUp } from './google/headsup'
import { driveTools } from './google/drive'
import { docsTools } from './google/docs'
import { sheetsTools } from './google/sheets'
import { Backups } from './backups'
import { openDb, type Db } from './memory/db'
import { HistoryStore, MemoryStore } from './memory/store'
import { forgetMemoryTool, saveMemoryTool, updateMemoryTool } from './memory/tool'
import { fileTools, mdfind, openFile } from './files/tools'
import { saveDocumentTool } from './files/documents'
import { manageTools } from './files/manage'
import { appleTools, claudeCodeTool, clipboardTools, osascript, spotifyTool } from './apple/tools'
import { AuditLog, Gateway, type ToolDef } from './security/gateway'
import { UsageStore } from './usage'
import OpenAI from 'openai'
import Anthropic from '@anthropic-ai/sdk'
import { chatgptTool } from './ai/chatgpt'
import { SpotifyAuth, spotifyWebTools } from './media/spotifyWeb'
import { ChatHistory, chatHistoryTools, importFolder } from './memory/chats'
import { chromium } from 'playwright-core'
import { EvaBrowser, browserTools } from './computer/browser'
import { HelperClient } from './computer/helper'
import { CrashLog, guardProcess, guardWindow } from './resilience'
import { computerTools } from './computer/computer'
import { APP_SCHEME, APP_URL, WEB_PREFERENCES, isTrustedSenderUrl, resolveAppPath } from './security'
import { Voice } from './voice'

// Settings voice picker: ElevenLabs voice ids and the sample line.
const VOICE_ID = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/)
const VOICE_SAMPLE = "Hey, it's Eva. This is how I'd sound. Not bad, right?"

// ponytail: shortcuts are constants until a settings file exists (Milestone 3+).
const SHORTCUTS = {
  toggleWindow: 'Command+Shift+E',
  toggleMute: 'Command+Shift+M',
  stop: 'Command+Shift+Escape'
}
const ORB_SIZE = { width: 112, height: 112 }
const PANEL_SIZE = { width: 380, height: 540 }

const RENDERER_DIR = join(__dirname, '../renderer')
/**
 * Config the owner edits. In development: the repo's config folder. In the installed app the
 * bundle is read-only, so config lives in ~/Eva/config, seeded once from the bundled defaults
 * (files that already exist are never overwritten).
 */
function configDir(): string {
  if (!app.isPackaged) return join(app.getAppPath(), 'config')
  const dir = join(app.getPath('home'), 'Eva', 'config')
  cpSync(join(process.resourcesPath, 'config'), dir, { recursive: true, force: false, errorOnExist: false })
  return dir
}
const CONFIG_DIR = configDir()
const rendererUrl = process.env.ELECTRON_RENDERER_URL ?? APP_URL

// Must run before app ready. Standard + secure gives eva://app a real origin for CSP 'self'.
protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true } }])

let win: BrowserWindow | null = null
let voice: Voice | null = null
let assistant: Assistant | null = null
let memories: MemoryStore | null = null
let backups: Backups | null = null
let dbRef: Db | null = null
let history: HistoryStore | null = null
let google: GoogleAuth | null = null
let spotify: SpotifyAuth | null = null
let helper: HelperClient | null = null
let crashLogRef: CrashLog | null = null
const crashLog = (): CrashLog => (crashLogRef ??= new CrashLog(join(app.getPath('userData'), 'crash.log')))
let connectOpenAI: (() => Promise<string>) | null = null
let connectElevenLabs: (() => Promise<string>) | null = null
/** ElevenLabs renderer for Eva's replies, or null for Ava. Applied to the voice when either is ready. */
let elevenRef: ElevenLabsVoice | null = null
let cloudRender: ((text: string, signal: AbortSignal) => Promise<{ samples: Float32Array; sampleRate: number }>) | null = null
let confirmMs = 60_000
let quitting = false
let status: Status = {
  state: 'muted',
  muted: true,
  micOpen: false,
  panelOpen: false,
  voice: { ready: false, enrolled: false, wakeWordEnabled: true, enrolling: null },
  claude: { connected: false, disk: 'unknown' },
  google: { connected: false },
  services: { openai: false, spotify: false, elevenlabs: false },
  approval: null,
  acting: false,
  online: true,
  locked: false,
  usage: { anthropicUsd: 0, totalUsd: 0, testUsd: 0, rundownUsd: 0, warn: false, capReached: false, anthropicCapUsd: 0, totalCapUsd: 0 },
  message: 'Starting voice…'
}

function setStatus(patch: Partial<Status>): void {
  status = { ...status, ...patch }
  win?.webContents.send(Events.status, status)
}

function sendLine(line: Line): void {
  win?.webContents.send(Events.line, line)
}

function serveRenderer(): void {
  protocol.handle(APP_SCHEME, (request) => {
    const file = resolveAppPath(request.url, RENDERER_DIR)
    if (!file) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(file).href)
  })
}

function createWindow(): void {
  win = new BrowserWindow({
    ...ORB_SIZE,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    hasShadow: false,
    fullscreenable: false,
    maximizable: false,
    show: false,
    // macOS 'panel' is Electron's documented way to float over full-screen apps and appear
    // on all Spaces. setVisibleOnAllWorkspaces({ visibleOnFullScreen }) was tested on Ventura
    // and did not show the orb when re-entering an existing full-screen Space (e.g. Chrome).
    type: 'panel',
    webPreferences: { ...WEB_PREFERENCES, preload: join(__dirname, '../preload/index.js') }
  })
  const saved = loadOrbCorner()
  if (saved) win.setBounds(onScreen({ x: saved.right - ORB_SIZE.width, y: saved.top, ...ORB_SIZE }))
  guardWindow(win, crashLog(), () => setStatus({}))
  win.once('ready-to-show', () => {
    if (!win) return
    win.show()
    win.setAlwaysOnTop(true, 'floating')
  })
  // Closing only hides the orb (Cmd+Shift+E brings it back). Eva quits from the panel's
  // Quit button, or when macOS logs out or shuts down (both set `quitting` via before-quit).
  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    win?.hide()
  })
  win.on('closed', () => {
    win = null
    voice?.mute() // no window means no mic stream; keep state honest
  })
  void win.loadURL(rendererUrl)
}

/** The Claude Code launcher, only when config/launcher.json names the binary and at least one project. */
function launcherTools(): ReturnType<typeof claudeCodeTool>[] {
  const c = loadJsonConfig(join(CONFIG_DIR, 'launcher.json'), LauncherConfig)
  return c.claudeBinary && Object.keys(c.projects).length > 0 ? [claudeCodeTool(osascript, app.getPath('home'), c)] : []
}

function toggleWindow(): void {
  if (!win) return createWindow()
  if (win.isVisible()) win.hide()
  else win.show()
}

/** Keeps a window rectangle inside the work area of the display it is mostly on. */
function onScreen(b: Electron.Rectangle): Electron.Rectangle {
  const area = screen.getDisplayMatching(b).workArea
  return {
    ...b,
    x: Math.min(Math.max(b.x, area.x), area.x + area.width - b.width),
    y: Math.min(Math.max(b.y, area.y), area.y + area.height - b.height)
  }
}

// Where the owner put the orb (its top-right corner), remembered across launches.
const placeFile = (): string => join(app.getPath('userData'), 'orb-position.json')
let orbCorner: { right: number; top: number } | null = null
function saveOrbCorner(): void {
  if (!win || status.panelOpen) return
  const b = win.getBounds()
  orbCorner = { right: b.x + b.width, top: b.y }
  try {
    writeFileSync(placeFile(), JSON.stringify(orbCorner), { mode: 0o600 })
  } catch {
    // position is a convenience; never fail on it
  }
}
function loadOrbCorner(): { right: number; top: number } | null {
  try {
    const p = JSON.parse(readFileSync(placeFile(), 'utf8')) as { right?: unknown; top?: unknown }
    return typeof p.right === 'number' && typeof p.top === 'number' ? { right: p.right, top: p.top } : null
  } catch {
    return null
  }
}

/** Opens or closes the panel without moving the orb: the window grows left and down from it. */
function togglePanel(): void {
  if (!win) return
  const panelOpen = !status.panelOpen
  const b = win.getBounds()
  if (panelOpen) orbCorner = { right: b.x + b.width, top: b.y }
  const corner = orbCorner ?? { right: b.x + b.width, top: b.y }
  const { width, height } = panelOpen ? PANEL_SIZE : ORB_SIZE
  win.setBounds(onScreen({ x: corner.right - width, y: corner.top, width, height }), false)
  setStatus({ panelOpen })
}

async function setMuted(muted: boolean): Promise<void> {
  if (!voice?.isReady) return
  if (!muted && status.locked) return // unmuting waits for unlock
  if (muted) voice.mute()
  else await voice.unmute()
  setStatus({ muted: voice.isMuted })
}

function toggleMute(): void {
  void setMuted(!status.muted)
}

function isTrusted(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame
  return (
    win !== null &&
    event.sender === win.webContents &&
    frame !== null &&
    frame.parent === null &&
    isTrustedSenderUrl(frame.url, rendererUrl)
  )
}

/** Every invoke handler goes through this: only Eva's own window, main frame, own page. */
const WHILE_LOCKED = new Set<string>([Channels.getStatus, Channels.unlock, Channels.togglePanel, Channels.quit])

/** Brief section 6: Eva locks with the Mac. The mic closes, the turn and approvals stop, the panel hides its contents. */
function lockEva(): void {
  void setMuted(true)
  assistant?.stop()
  setStatus({ locked: true, approval: null })
}

let revokeAllRef: (() => Promise<void>) | null = null

function handle(channel: string, fn: (arg: unknown) => unknown): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, arg: unknown) => {
    if (!isTrusted(event)) {
      console.error(`[ipc] rejected ${channel} from ${event.senderFrame?.url ?? 'unknown frame'}`)
      throw new Error('Rejected IPC sender')
    }
    // Locked: only status, unlock, the panel toggle and quit work until macOS authentication.
    if (status.locked && !WHILE_LOCKED.has(channel)) throw new Error('Eva is locked')
    return fn(arg)
  })
}

/** Same checks for fire-and-forget channels. Untrusted or malformed messages are dropped. */
function on(channel: string, fn: (arg: unknown) => void): void {
  ipcMain.on(channel, (event: IpcMainEvent, arg: unknown) => {
    if (!isTrusted(event)) {
      console.error(`[ipc] rejected ${channel} from ${event.senderFrame?.url ?? 'unknown frame'}`)
      return
    }
    fn(arg)
  })
}

let badFrames = 0

function registerIpc(): void {
  handle(Channels.getStatus, () => status)
  handle(Channels.toggleMute, () => toggleMute())
  handle(Channels.togglePanel, () => togglePanel())
  handle(Channels.startEnrollment, () => voice?.startEnrollment())
  handle(Channels.cancelEnrollment, () => voice?.cancelEnrollment())
  handle(Channels.quit, () => app.quit())
  handle(Channels.submitText, async (arg): Promise<SubmitResult> => {
    const parsed = SubmitTextArg.safeParse(arg)
    if (!parsed.success) throw new Error('Invalid text input')
    if (!assistant) return { ok: false, reply: 'Eva could not start her assistant. See the message above.' }
    return { ok: true, reply: await assistant.respond(parsed.data, { channel: 'text', verified: null }) }
  })
  handle(Channels.answerApproval, (arg) => {
    const parsed = ApprovalAnswerArg.safeParse(arg)
    if (!parsed.success) throw new Error('Invalid approval answer')
    assistant?.answerClick(parsed.data.id, parsed.data.approved)
  })
  handle(Channels.connectClaude, () => assistant?.connect())
  handle(Channels.connectGoogle, async () => {
    if (google) sendLine({ role: 'eva', text: await google.connect() })
  })
  // Settings voice picker. Samples cost a fraction of a cent; the choice is saved to voice.json.
  handle(Channels.listVoices, async () => {
    if (!elevenRef) return { error: 'Connect ElevenLabs first.' }
    try {
      const voices = await elevenRef.listVoices()
      await elevenRef.resolveVoice().catch(() => null)
      return { current: elevenRef.current, voices }
    } catch (err) {
      return { error: (err as Error).message }
    }
  })
  handle(Channels.sampleVoice, async (arg) => {
    const id = VOICE_ID.parse(arg)
    const v = elevenRef
    if (!v || !voice) return false
    return voice.sample(VOICE_SAMPLE, (text, signal) => v.render(text, signal, id))
  })
  handle(Channels.chooseVoice, async (arg) => {
    const chosen = z.object({ id: VOICE_ID, name: z.string().min(1).max(100), category: z.string().max(40) }).strict().parse(arg)
    if (!elevenRef) return 'Connect ElevenLabs first.'
    const file = join(CONFIG_DIR, 'voice.json')
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const prev = (raw.cloudVoice ?? { voice: '', model: 'eleven_v4_turbo', usdPer1kChars: 0.04 }) as Record<string, unknown>
    const next = { ...raw, cloudVoice: { ...prev, voice: chosen.name } }
    VoiceConfig.parse(next) // never write a config Eva can't load
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`)
    elevenRef.useVoice({ voice_id: chosen.id, name: chosen.name })
    return null
  })
  handle(Channels.connectElevenLabs, async () => {
    if (connectElevenLabs) sendLine({ role: 'eva', text: await connectElevenLabs() })
  })
  handle(Channels.connectOpenAI, async () => {
    if (connectOpenAI) sendLine({ role: 'eva', text: await connectOpenAI() })
  })
  handle(Channels.connectSpotify, async () => {
    if (spotify) sendLine({ role: 'eva', text: await spotify.connect() })
  })
  // Memory panel: the owner's direct edits. Search empty = most recent first.
  handle(Channels.listMemories, (arg) => {
    const q = ListMemoriesArg.parse(arg).trim()
    return q ? (memories?.search(q, 50) ?? []) : (memories?.list(200) ?? [])
  })
  handle(Channels.updateMemory, (arg) => {
    const a = UpdateMemoryArg.parse(arg)
    return memories?.update(a.id, a.content, a.category || null) ?? null
  })
  handle(Channels.deleteMemory, (arg) => memories?.delete(DeleteMemoryArg.parse(arg)) ?? false)
  handle(Channels.deleteAllMemories, () => memories?.deleteAll() ?? 0)
  // Health panel: EvaHelper's permissions are asked only when the owner opens Settings.
  // Unlock needs macOS device authentication through EvaHelper (decision 6: LocalAuthentication).
  handle(Channels.unlock, async () => {
    if (!status.locked) return
    try {
      await helper!.call('authenticate', { reason: 'unlock Eva' }, 180_000)
      setStatus({ locked: false })
    } catch (e) {
      sendLine({ role: 'eva', text: `Still locked: ${(e as Error).message}` })
    }
  })
  handle(Channels.revokeAll, async () => revokeAllRef?.())
  // Launch at login (brief section 11): only for the installed app; a dev build would register Electron itself.
  const loginItem = (): { available: boolean; on: boolean } => ({ available: app.isPackaged, on: app.isPackaged && app.getLoginItemSettings().openAtLogin })
  handle(Channels.loginItem, () => loginItem())
  handle(Channels.setLoginItem, (arg) => {
    if (typeof arg !== 'boolean') throw new Error('Invalid setting')
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: arg })
    return loginItem()
  })
  handle(Channels.exportData, () => backups?.exportBundle().catch((e: Error) => sendLine({ role: 'eva', text: `Export failed: ${e.message}` })))
  handle(Channels.health, async () => {
    try {
      return { helper: (await helper?.call<{ accessibility: boolean; screenRecording: boolean }>('status', {}, 8000)) ?? null }
    } catch (e) {
      return { helper: null, helperError: (e as Error).message }
    }
  })
  handle(Channels.memoryEnabled, () => memories?.enabled ?? true)
  handle(Channels.setMemoryEnabled, (arg) => {
    if (typeof arg !== 'boolean') throw new Error('Invalid memory setting')
    if (memories) memories.enabled = arg
    return memories?.enabled ?? arg
  })
  handle(Channels.backupInfo, () => backups?.info() ?? null)
  handle(Channels.backupChooseFolder, () => backups?.chooseFolder())
  handle(Channels.backupSetPassphrase, () => backups?.setPassphrase())
  handle(Channels.backupNow, () => backups?.backupNow().catch((e: Error) => sendLine({ role: 'eva', text: `Backup failed: ${e.message}` })))
  handle(Channels.backupRestore, async () => {
    if (await backups?.stageRestore()) {
      app.relaunch() // applied at the next start, before the database opens
      app.quit()
    }
  })
  on(Sends.audioFrame, (arg) => {
    const ok = arg instanceof Float32Array && arg.length > 0 && arg.length <= MAX_AUDIO_FRAME_SAMPLES
    if (!ok) {
      if (badFrames++ === 0) console.error('[ipc] dropped malformed audio frame')
      return
    }
    if (status.micOpen) voice?.frame(arg)
  })
  on(Sends.echoFrame, (arg) => {
    if (arg instanceof Float32Array && arg.length > 0 && arg.length <= MAX_AUDIO_FRAME_SAMPLES && status.micOpen) voice?.echoFrame(arg)
  })
  // Dragging the orb: the renderer reports pointer movement; main moves the window, kept on screen.
  on(Sends.moveWindow, (arg) => {
    const d = arg as { dx?: unknown; dy?: unknown }
    if (!win || typeof d?.dx !== 'number' || typeof d?.dy !== 'number' || Math.abs(d.dx) > 2000 || Math.abs(d.dy) > 2000) return
    const b = win.getBounds()
    win.setBounds(onScreen({ ...b, x: Math.round(b.x + d.dx), y: Math.round(b.y + d.dy) }), false)
    if (status.panelOpen) orbCorner = { right: b.x + d.dx + b.width, top: b.y + d.dy }
  })
  on(Sends.moveEnd, () => {
    if (!win) return
    if (status.panelOpen) {
      const b = win.getBounds()
      orbCorner = { right: b.x + b.width, top: b.y }
      try {
        writeFileSync(placeFile(), JSON.stringify(orbCorner), { mode: 0o600 })
      } catch {
        // convenience only
      }
    } else saveOrbCorner()
  })
  on(Sends.playDone, (arg) => {
    if (typeof arg === 'string' && /^[0-9a-f-]{36}$/.test(arg)) voice?.playDone(arg)
  })
  on(Sends.micError, (arg) => {
    const reason = typeof arg === 'string' ? arg.slice(0, 200) : 'unknown error'
    voice?.micFailed(reason)
    setStatus({ muted: true })
  })
}

function registerShortcuts(): void {
  const bindings: Array<[string, () => void]> = [
    [SHORTCUTS.toggleWindow, toggleWindow],
    [SHORTCUTS.toggleMute, toggleMute],
    [
      SHORTCUTS.stop,
      () => {
        voice?.stop()
        assistant?.stop() // emergency stop: turn, running tools and pending approvals
      }
    ]
  ]
  const failed = bindings.filter(([accel, fn]) => !globalShortcut.register(accel, fn)).map(([a]) => a)
  if (failed.length > 0) {
    setStatus({ state: 'error', message: `Shortcut already in use: ${failed.join(', ')}` })
  }
}

async function startAssistant(): Promise<void> {
  try {
    const dataDir = app.getPath('userData')
    const credentials = new Credentials(join(dataDir, 'secrets'), {
      ackFile: join(dataDir, 'keys-without-filevault.json'),
      confirmUnencrypted: async () => {
        app.focus({ steal: true }) // the panel never takes focus; without this the box can open behind other windows
        const { response } = await dialog.showMessageBox({
          type: 'warning',
          message: 'Store keys without FileVault?',
          detail: UNENCRYPTED_DISK_WARNING,
          buttons: ['Cancel', 'Store anyway'],
          defaultId: 0,
          cancelId: 0
        })
        return response === 1
      }
    })
    backups = new Backups({
      db: () => dbRef,
      dataDir,
      configDir: CONFIG_DIR,
      voiceprintFile: join(dataDir, 'voiceprint.bin'),
      credentials,
      notify: (text) => sendLine({ role: 'eva', text })
    })
    // A restore chosen last session is applied now, before config loads and the database opens.
    if (await backups.applyPendingRestore()) setTimeout(() => sendLine({ role: 'eva', text: 'Backup restored.' }), 3000)
    const cfg = loadJsonConfig(join(CONFIG_DIR, 'eva.json'), EvaConfig)
    const pricing = loadJsonConfig(join(CONFIG_DIR, 'model-pricing.json'), Pricing)
    const voiceGuideFile = join(CONFIG_DIR, 'voice-guide.md')
    const staticPrompt = renderStaticPrompt(
      loadPersona(join(CONFIG_DIR, 'persona')),
      cfg,
      existsSync(voiceGuideFile) ? readFileSync(voiceGuideFile, 'utf8') : undefined
    )
    const data = app.getPath('userData')
    const db = openDb(join(data, 'eva.db'))
    dbRef = db
    memories = new MemoryStore(db)
    history = new HistoryStore(db)
    const usage = new UsageStore(join(data, 'usage.jsonl'))
    // Optional services: ask ChatGPT (OpenAI key) and Spotify search. Keys are stored like Claude's (Credentials.mayStore).
    let openaiKey = await credentials.load('openai').catch(() => null)
    let elevenKey = await credentials.load('elevenlabs').catch(() => null)
    const setServices = (): void => setStatus({ services: { openai: Boolean(openaiKey), spotify: Boolean(spotify?.connected), elevenlabs: Boolean(elevenKey) } })
    // Cloud voice (owner decision 2026-11-24): ElevenLabs speaks every reply; Ava is the fallback.
    const cloudCfg = loadVoiceConfig(join(CONFIG_DIR, 'voice.json')).cloudVoice ?? { voice: '', model: 'eleven_v4_turbo', usdPer1kChars: 0.04 }
    const useCloud = (key: string | null): ElevenLabsVoice | null => {
      const v = key ? new ElevenLabsVoice({ key, cfg: cloudCfg, caps: cfg.caps, usage, now: () => new Date() }) : null
      elevenRef = v
      cloudRender = v ? (text, signal) => v.render(text, signal) : null
      voice?.setCloudVoice(cloudRender)
      return v
    }
    useCloud(elevenKey)
    connectElevenLabs = async () => {
      if (!(await credentials.mayStore())) return 'ElevenLabs not connected: FileVault is off and you chose Cancel.'
      app.focus({ steal: true })
      const key = (await promptHidden('Connect ElevenLabs', "Paste your ElevenLabs API key. Eva's reply text is sent to ElevenLabs to be spoken. The key is stored encrypted with a key kept in your Mac's Keychain."))?.trim()
      if (!key) return 'ElevenLabs not connected.'
      try {
        const plan = await checkElevenLabsKey(key)
        const v = new ElevenLabsVoice({ key, cfg: cloudCfg, caps: cfg.caps, usage, now: () => new Date() })
        const chosen = await v.resolveVoice()
        await credentials.save('elevenlabs', key)
        elevenKey = key
        useCloud(key)
        setServices()
        return `ElevenLabs connected (${plan} plan, voice ${chosen.name}). Eva speaks with it from her next reply; Ava takes over if it fails.`
      } catch (err) {
        return `ElevenLabs not connected: ${(err as Error).message}`
      }
    }
    connectOpenAI = async () => {
      if (!(await credentials.mayStore())) return 'OpenAI not connected: FileVault is off and you chose Cancel.'
      app.focus({ steal: true })
      const key = (await promptHidden('Connect OpenAI', 'Paste your OpenAI API key (for the ask-ChatGPT tool only). It is stored encrypted with a key kept in your Keychain.'))?.trim()
      if (!key) return 'OpenAI not connected.'
      if (!/^sk-[A-Za-z0-9_-]{20,}$/.test(key)) return 'That does not look like an OpenAI API key.'
      await credentials.save('openai', key)
      openaiKey = key
      setServices()
      return 'OpenAI connected. Ask ChatGPT works now.'
    }
    spotify = new SpotifyAuth({
      secrets: credentials,
      mayStore: () => credentials.mayStore(),
      askClientId: () => (app.focus({ steal: true }), promptHidden('Connect Spotify', 'Paste the Client ID of your Spotify developer app (its redirect URI must be http://127.0.0.1:8888/callback).')),
      openExternal: (url) => shell.openExternal(url),
      fetch: (...a) => fetch(...a),
      now: Date.now,
      changed: () => setServices()
    })
    await spotify.start()
    // Imported ChatGPT and Claude history: new export files are picked up at startup and before each search.
    const chats = new ChatHistory(db)
    const importDir = join(app.getPath('home'), loadJsonConfig(join(CONFIG_DIR, 'files.json'), FilesConfig).chatImportFolder)
    mkdirSync(importDir, { recursive: true })
    const refreshChats = async (): Promise<void> => {
      for (const line of await importFolder(importDir, chats)) sendLine({ role: 'eva', text: line })
    }
    void refreshChats()
    const filesCfg = loadJsonConfig(join(CONFIG_DIR, 'files.json'), FilesConfig)
    const gmailFor = (c: OAuthClient) => gmailApi({ version: 'v1', auth: c as Auth.OAuth2Client })
    const g = new GoogleAuth({
      secrets: credentials,
      mayStore: () => credentials.mayStore(),
      askClient: chooseGoogleClientFile,
      confirmScopes: async (text) => {
        app.focus({ steal: true }) // Eva's panel never takes focus; without this the box can open behind other windows
        return (
          await dialog.showMessageBox({
            type: 'info',
            title: 'Connect Google',
            message: 'Eva will ask Google for these permissions:',
            detail: `${text}\n\nYour browser opens Google's sign-in page next.`,
            buttons: ['Continue', 'Cancel'],
            defaultId: 0,
            cancelId: 1
          })
        ).response === 0
      },
      openExternal: (url) => {
        // Dev only: macOS sometimes drops the open request; the link has no secret (the PKCE verifier stays here).
        if (!app.isPackaged) console.error(`[google] sign-in page: ${url}`)
        return shell.openExternal(url)
      },
      makeClient: realClient,
      accountEmail: async (c) => (await gmailFor(c).users.getProfile({ userId: 'me' })).data.emailAddress ?? undefined,
      now: () => new Date(),
      changed: (info) => setStatus({ google: info })
    })
    google = g
    await g.start()
    const gdocs = docsTools({ docs: () => docsApi({ version: 'v1', auth: g.api() as Auth.OAuth2Client }), guard: (fn) => g.guard(fn) })
    const gdrive = driveTools({ drive: () => driveApi({ version: 'v3', auth: g.api() as Auth.OAuth2Client }), guard: (fn) => g.guard(fn), cfg: filesCfg, onDocRead: gdocs.snapshot })
    const gmailDeps = { gmail: () => gmailFor(g.api()), guard: <T>(fn: () => Promise<T>) => g.guard(fn) }
    const routines = loadJsonConfig(join(CONFIG_DIR, 'routines.json'), RoutinesConfig)
    // Eva browser: a dedicated Chrome profile, opened on first use (Milestone 7).
    const browserDeps = {
      cfg: loadJsonConfig(join(CONFIG_DIR, 'browser.json'), BrowserConfig),
      blocklist: loadJsonConfig(join(CONFIG_DIR, 'blocklist.json'), BlocklistConfig),
      launch: () => chromium.launchPersistentContext(join(app.getPath('home'), 'Eva', 'chrome-profile'), { channel: 'chrome', headless: false })
    }
    const browser = new EvaBrowser(browserDeps)
    app.on('before-quit', () => void browser.close())
    // Revoke all (brief section 6): every stored key and token goes, the Eva browser profile goes to
    // the Trash (signed out of every site), and Eva restarts so nothing stays in memory.
    revokeAllRef = async () => {
      const ok = await dialog.showMessageBox({
        type: 'warning',
        buttons: ['Cancel', 'Revoke all and restart'],
        defaultId: 0,
        cancelId: 0,
        message: 'Delete every key and token Eva holds?',
        detail:
          "Claude, Google, OpenAI, Spotify and ElevenLabs access and the backup passphrase are deleted, and Eva's browser profile is moved to the Trash, which signs it out of every site. Eva restarts; you connect each service again. To cut access from the services' side too, follow docs/REVOCATION.md."
      })
      if (ok.response !== 1) return
      await browser.close()
      await credentials.deleteAll()
      const profile = join(app.getPath('home'), 'Eva', 'chrome-profile')
      if (existsSync(profile)) await shell.trashItem(profile).catch(() => {})
      app.relaunch()
      app.quit()
    }
    // Computer control through EvaHelper.app, started on first use; it exits when Eva does.
    helper = new HelperClient({ appPath: app.isPackaged ? join(process.resourcesPath, 'EvaHelper.app') : join(app.getAppPath(), 'helper', 'build', 'EvaHelper.app'), dataDir: data, blockedApps: browserDeps.blocklist.apps })
    app.on('before-quit', () => void helper?.stop())
    const tools = [
      saveMemoryTool(memories),
      updateMemoryTool(memories),
      forgetMemoryTool(memories),
      ...fileTools({ home: app.getPath('home'), cfg: filesCfg, mdfind, open: openFile }),
      saveDocumentTool(join(app.getPath('home'), filesCfg.outputFolder), `~/${filesCfg.outputFolder}`),
      ...manageTools({ home: app.getPath('home'), cfg: filesCfg, trash: (f) => shell.trashItem(f), now: () => new Date(), protectedDirs: [realpathSync(app.getAppPath())] }),
      ...appleTools(osascript),
      spotifyTool(osascript),
      ...launcherTools(),
      ...clipboardTools({ read: () => clipboard.readText(), write: (t) => clipboard.writeText(t) }),
      ...gmailTools(gmailDeps),
      ...calendarTools({
        calendar: () => calendarApi({ version: 'v3', auth: g.api() as Auth.OAuth2Client }),
        guard: (fn) => g.guard(fn),
        now: () => new Date()
      }),
      ...gdrive,
      ...gdocs.tools,
      chatgptTool({
        cfg,
        pricing,
        usage,
        now: () => new Date(),
        test: Boolean(process.env.EVA_TEST_RUN),
        ask: async (model, question, signal) => {
          if (!openaiKey) return null
          const r = await new OpenAI({ apiKey: openaiKey, timeout: cfg.requestTimeoutSeconds * 1000 }).responses.create({ model, input: question, reasoning: { effort: 'low' } }, { signal })
          return { text: r.output_text, usage: { input_tokens: r.usage?.input_tokens ?? 0, output_tokens: r.usage?.output_tokens ?? 0, input_tokens_details: r.usage?.input_tokens_details } }
        }
      }),
      ...spotifyWebTools(spotify),
      ...browserTools(browser, browserDeps),
      ...computerTools({ helper, blockedApps: browserDeps.blocklist.apps, acting: (on) => setStatus({ acting: on }) }),
      ...chatHistoryTools(chats, refreshChats, `~/${filesCfg.chatImportFolder}`),
      ...sheetsTools({ sheets: () => sheetsApi({ version: 'v4', auth: g.api() as Auth.OAuth2Client }), guard: (fn) => g.guard(fn), access: gdrive.access })
    ] as ToolDef<never>[]
    const gateway = new Gateway(tools, new AuditLog(join(data, 'audit.jsonl')), Date.now, cfg.confirmTimeoutSeconds * 1000)
    confirmMs = cfg.confirmTimeoutSeconds * 1000
    assistant = new Assistant({
      cfg,
      pricing,
      staticPrompt,
      usage,
      gateway,
      credentials,
      memories,
      history,
      news: loadJsonConfig(join(CONFIG_DIR, 'news.json'), NewsConfig),
      calendarConnected: () => Boolean(g.info().connected && !g.info().expired),
      routines,
      unreadDigest: (days, max) => unreadDigest(gmailDeps, days, max),
      // Dictation: the focused field must not be a password field; Enter is never pressed.
      dictate: async (text) => {
        try {
          setStatus({ acting: true })
          const f = await helper!.call<{ secure: boolean }>('focusedField')
          if (f.secure) return 'that is a password field'
          await helper!.call('typeText', { text: `${text.trim()} ` })
          return null
        } catch (e) {
          return (e as Error).message
        } finally {
          setStatus({ acting: false })
        }
      },
      voice: () => voice,
      online: () => status.online,
      trace: process.env.EVA_VOICE_DEBUG ? (l) => console.error(l) : undefined,
      ui: {
        state: (state) => setStatus({ state }),
        line: sendLine,
        approval: (approval) => setStatus({ approval }),
        usage: (usage) => setStatus({ usage }),
        claude: (claude) => setStatus({ claude })
      }
    })
    await assistant.start()
    if (process.env.EVA_BENCH === 'effort') {
      // Debug-only effort benchmark: reads first responses, runs no tool, records test usage, then quits.
      const key = await credentials.load('anthropic')
      if (key) {
        const { runEffortBench } = await import('./bench')
        await runEffortBench({
          client: new Anthropic({ apiKey: key, maxRetries: 2 }),
          cfg,
          pricing,
          staticPrompt,
          note: `${nowNote(new Date())}\nSass level: ${cfg.personality.sass}.\nYab allowed in this reply: no.`,
          tools: gateway.offered as ToolDef<never>[],
          usage,
          out: process.env.EVA_BENCH_OUT ?? join(data, 'bench-effort.json'),
          efforts: ['low', 'medium'],
          runs: Number(process.env.EVA_BENCH_RUNS ?? 2)
        }).catch((e: Error) => console.error(`[bench] ${e.message}`))
      }
      app.quit()
      return
    }
    if (process.env.EVA_BENCH === 'behaviour') {
      // Debug-only behaviour evaluation: same rules as the effort benchmark (first responses only, no tool runs, test usage).
      const key = await credentials.load('anthropic')
      if (key) {
        const { runBehaviourBench } = await import('./bench')
        await runBehaviourBench({
          client: new Anthropic({ apiKey: key, maxRetries: 2 }),
          cfg,
          pricing,
          staticPrompt,
          note: (s) => {
            const session = newSession(cfg)
            session.exchanges = s.yab ? cfg.yabEveryNExchanges : 1
            const mems = (s.memories ?? []).map((m, i) => ({ id: i + 1, content: m.content, category: m.category, createdAt: '2026-11-01', updatedAt: '2026-11-01', source: 'eval', importance: 1 }))
            return `${nowNote(new Date())}\n${replyNote(session, cfg, { channel: 'voice', verified: true }, detectCue(s.text))}${memoryNote(mems)}`
          },
          tools: gateway.offered as ToolDef<never>[],
          usage,
          out: process.env.EVA_BENCH_OUT ?? join(data, 'bench-behaviour.json'),
          runs: Number(process.env.EVA_BENCH_RUNS ?? 2)
        })
          .then((r) => console.error(`[bench] behaviour ${r.passed}/${r.total} passed`))
          .catch((e: Error) => console.error(`[bench] ${e.message}`))
      }
      app.quit()
      return
    }
    // Heads-ups: read-only, polled from Google with no Claude calls. Announcing is all they can do.
    new HeadsUp({
      cfg: routines.headsUps,
      connected: () => Boolean(g.info().connected && !g.info().expired),
      upcoming: (from, to) => g.guard(() => upcomingEvents(calendarApi({ version: 'v3', auth: g.api() as Auth.OAuth2Client }), from, to)),
      vipUnread: () => vipUnread(gmailDeps, routines.headsUps.vipSenders),
      announce: (text) => {
        sendLine({ role: 'eva', text })
        void voice?.announce(text)
      },
      silenced: () => Boolean(assistant?.doNotDisturb || voice?.isMuted),
      now: Date.now,
      timeText: (ms) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(ms),
      trace: process.env.EVA_VOICE_DEBUG ? (l) => console.error(l) : undefined
    }).start()
    // History retention: at startup, then daily. Old conversations wait if Claude is unavailable.
    const retention = (): void => void assistant?.runRetention().catch((e: Error) => console.error(`[retention] ${e.message}`))
    retention()
    setInterval(retention, 24 * 60 * 60 * 1000).unref()
    // Daily encrypted backup, checked at startup and hourly.
    const daily = (): void => void backups?.maybeDaily().catch((e: Error) => sendLine({ role: 'eva', text: `Backup failed: ${e.message}` }))
    daily()
    setInterval(daily, 60 * 60 * 1000).unref()
  } catch (err) {
    console.error(`[assistant] ${(err as Error).message}`)
    assistant = null
    setStatus({ state: 'error', message: `Assistant is off: ${(err as Error).message}` })
  }
}

/**
 * First Google connect: the owner picks the OAuth client JSON downloaded from Google Cloud
 * Console (Desktop app). Read once in main; Eva stores only the ID and secret, encrypted.
 */
async function chooseGoogleClientFile(): Promise<{ clientId: string; clientSecret: string } | null> {
  app.focus({ steal: true }) // see confirmScopes: bring the picker to the front
  const pick = await dialog.showOpenDialog({
    title: 'Choose the Google OAuth client file (client_secret_….json)',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (pick.canceled || !pick.filePaths[0]) return null
  try {
    const json = JSON.parse(readFileSync(pick.filePaths[0], 'utf8')) as { installed?: { client_id?: string; client_secret?: string } }
    const c = json.installed
    if (!c?.client_id || !c.client_secret) throw new Error('not a Desktop app client')
    return { clientId: c.client_id, clientSecret: c.client_secret }
  } catch {
    sendLine({ role: 'eva', text: 'That file is not a Google OAuth Desktop app client file. In Google Cloud Console, create an OAuth client of type "Desktop app" and download its JSON.' })
    return null
  }
}

async function startVoice(): Promise<void> {
  try {
    const cfg = loadVoiceConfig(join(CONFIG_DIR, 'voice.json'))
    const respond = async (
      text: string,
      verified: boolean | null,
      onSentence: (sentence: string) => void
    ): Promise<string | null> => {
      const t = Date.now()
      const reply = assistant ? await assistant.respond(text, { channel: 'voice', verified }, onSentence) : NOT_CONNECTED
      if (process.env.EVA_VOICE_DEBUG) console.error(`[voice-trace] respond took ${Date.now() - t}ms (assistant=${assistant !== null})`)
      return reply
    }
    const ui = {
      speech: (cmd: SpeechCommand) => win?.webContents.send(Events.speech, cmd),
      state: (state: Status['state']) => setStatus({ state }),
      mic: (micOpen: boolean) => setStatus({ micOpen }),
      line: sendLine,
      notice: (message: string | undefined) => setStatus({ message }),
      info: (info: Status['voice']) => setStatus({ voice: info })
    }
    voice = new Voice(cfg, join(CONFIG_DIR, 'keywords.txt'), ui, respond, confirmMs)
    voice.setCloudVoice(cloudRender)
    setStatus({ message: undefined })
    await voice.init()
    await setMuted(false) // listening is the default while Eva runs
  } catch (err) {
    console.error(`[voice] ${(err as Error).message}`)
    voice = null
    setStatus({ state: 'error', muted: true, micOpen: false, message: `Voice is off: ${(err as Error).message}` })
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.enableSandbox()

  app.on('second-instance', () => win?.show())

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedSenderUrl(url, rendererUrl)) event.preventDefault()
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })

  // One app name in dev and in Eva.app: the Keychain item that encrypts Eva's keys ("eva Safe
  // Storage") and the data folder follow it, so keys saved in one still open in the other.
  if (app.getName() !== 'eva') app.setName('eva')
  // One Eva at a time (the dev build and Eva.app share the same data).
  if (!app.requestSingleInstanceLock()) app.exit(0)
  guardProcess(crashLog())
  void app.whenReady().then(() => {
    // Deny every permission except microphone audio for Eva's own page.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const mediaTypes = 'mediaTypes' in details ? (details.mediaTypes ?? []) : []
      const audioOnly = mediaTypes.length > 0 && mediaTypes.every((t) => t === 'audio')
      callback(permission === 'media' && audioOnly && isTrustedSenderUrl(details.requestingUrl, rendererUrl))
    })
    session.defaultSession.setPermissionCheckHandler(
      (_wc, permission, origin, details) =>
        permission === 'media' && details.mediaType === 'audio' && isTrustedSenderUrl(origin, rendererUrl)
    )
    // Edit menu only: keeps copy/paste/select-all working in the text box, but there is no
    // Close (Cmd+W) or Quit (Cmd+Q). The panel's Quit button is the way to quit.
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'editMenu' }]))
    serveRenderer()
    registerIpc()
    createWindow()
    registerShortcuts()
    void startAssistant().then(startVoice) // voice needs the confirm timeout and the assistant

    // Online check: requests that need the internet fail fast with a clear message when offline.
    // Every 2 s, so a request in flight when Wi-Fi drops ends at once instead of after its 60 s timeout (live test 1).
    const checkOnline = (): void => {
      const online = net.isOnline()
      if (online === status.online) return
      setStatus({ online })
      if (!online) assistant?.connectionLost()
    }
    checkOnline()
    setInterval(checkOnline, 2_000).unref()

    // Mute automatically when the screen locks or the Mac sleeps. Unmuting is manual.
    powerMonitor.on('lock-screen', lockEva)
    powerMonitor.on('suspend', lockEva)
  })

  app.on('activate', () => {
    if (!win) createWindow()
  })
  app.on('before-quit', () => {
    quitting = true
  })
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    voice?.mute()
  })
  app.on('window-all-closed', () => app.quit())
}
