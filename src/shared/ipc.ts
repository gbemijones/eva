// IPC contract shared by main, preload and renderer. No runtime dependencies,
// so the sandboxed preload stays small.

export const ORB_STATES = [
  'muted',
  'waiting',
  'listening',
  'transcribing',
  'thinking',
  'speaking',
  'executing',
  'awaiting_approval',
  'error'
] as const

export type OrbState = (typeof ORB_STATES)[number]

export const STATE_LABELS: Record<OrbState, string> = {
  muted: 'Muted',
  waiting: 'Waiting for "Eva"',
  listening: 'Listening',
  transcribing: 'Transcribing',
  thinking: 'Thinking',
  speaking: 'Speaking',
  executing: 'Running a tool',
  awaiting_approval: 'Awaiting your approval',
  error: 'Error'
}

/** Renderer to main, request/response (ipcRenderer.invoke). */
export const Channels = {
  getStatus: 'eva:get-status',
  submitText: 'eva:submit-text',
  toggleMute: 'eva:toggle-mute',
  togglePanel: 'eva:toggle-panel',
  startEnrollment: 'eva:start-enrollment',
  cancelEnrollment: 'eva:cancel-enrollment',
  quit: 'eva:quit',
  connectClaude: 'eva:connect-claude',
  connectGoogle: 'eva:connect-google',
  connectOpenAI: 'eva:connect-openai',
  connectElevenLabs: 'eva:connect-elevenlabs',
  listVoices: 'eva:list-voices',
  sampleVoice: 'eva:sample-voice',
  chooseVoice: 'eva:choose-voice',
  connectSpotify: 'eva:connect-spotify',
  answerApproval: 'eva:answer-approval',
  listMemories: 'eva:list-memories',
  updateMemory: 'eva:update-memory',
  deleteMemory: 'eva:delete-memory',
  deleteAllMemories: 'eva:delete-all-memories',
  memoryEnabled: 'eva:memory-enabled',
  setMemoryEnabled: 'eva:set-memory-enabled',
  health: 'eva:health',
  unlock: 'eva:unlock',
  revokeAll: 'eva:revoke-all',
  exportData: 'eva:export',
  loginItem: 'eva:login-item',
  setLoginItem: 'eva:set-login-item',
  backupInfo: 'eva:backup-info',
  backupChooseFolder: 'eva:backup-choose-folder',
  backupSetPassphrase: 'eva:backup-set-passphrase',
  backupNow: 'eva:backup-now',
  backupRestore: 'eva:backup-restore'
} as const

export type BackupInfo = { folder: string | null; lastAt: string | null; hasPassphrase: boolean }

export type MemoryItem = { id: number; content: string; createdAt: string; updatedAt: string; source: string; category: string | null }

/** Renderer to main, fire-and-forget (ipcRenderer.send). */
export const Sends = {
  audioFrame: 'eva:audio-frame',
  /** Echo-cancelled mic, used only to hear "Eva" while she speaks (barge-in). */
  echoFrame: 'eva:echo-frame',
  micError: 'eva:mic-error',
  playDone: 'eva:play-done',
  /** Dragging the orb moves the window by this many pixels (owner, 2026-11-24). */
  moveWindow: 'eva:move-window',
  moveEnd: 'eva:move-end'
} as const

/** Main to renderer, push only. */
export const Events = {
  status: 'eva:status',
  line: 'eva:line',
  speech: 'eva:speech'
} as const

/** Synthesized speech streamed to the renderer for playback (Kokoro). Never written to disk. */
export type SpeechCommand =
  | { kind: 'chunk'; id: string; samples: Float32Array; sampleRate: number }
  | { kind: 'end'; id: string }
  | { kind: 'stop'; id: string }

/** 16 kHz mono float frames from the renderer. 100 ms each; anything over 1 s is rejected. */
export const AUDIO_SAMPLE_RATE = 16000
export const MAX_AUDIO_FRAME_SAMPLES = 16000

export type VoiceInfo = {
  ready: boolean
  enrolled: boolean
  wakeWordEnabled: boolean
  enrolling: { done: number; total: number; prompt: string } | null
}

export type UsageSummary = {
  anthropicUsd: number
  totalUsd: number
  testUsd: number
  rundownUsd: number
  warn: boolean
  capReached: boolean
  anthropicCapUsd: number
  totalCapUsd: number
}

/** disk: FileVault status. keysWithoutFileVault: the user chose "Store anyway" while FileVault is off. */
export type ClaudeInfo = { connected: boolean; disk: 'on' | 'encrypting' | 'off' | 'unknown'; keysWithoutFileVault?: boolean }

/** Google connection; expiresAt: testing-mode refresh tokens last 7 days. */
export type GoogleInfo = { connected: boolean; email?: string; expiresAt?: string; expired?: boolean; missingScopes?: string[] }

export type Status = {
  state: OrbState
  muted: boolean
  /** True while the microphone stream should be open. Drives the recording indicator. */
  micOpen: boolean
  panelOpen: boolean
  voice: VoiceInfo
  claude: ClaudeInfo
  google: GoogleInfo
  /** Optional services: the ask-ChatGPT key, Spotify search and the ElevenLabs voice. */
  services: { openai: boolean; spotify: boolean; elevenlabs: boolean }
  /** The one action waiting for the user's approval, shown exactly as it will run. */
  approval: { id: string; summary: string; preview?: string } | null
  /** True while Eva is controlling the Mac (on-screen acting indicator). */
  acting: boolean
  /** Internet reachable (checked every 15 s and after network errors). */
  online: boolean
  /** Locked with the Mac (brief section 6): contents hidden until macOS device authentication. */
  locked: boolean
  usage: UsageSummary
  message?: string
}

/** One conversation line. verified: speaker check result, null when no voiceprint exists. */
export type Line = { role: 'you' | 'eva'; text: string; verified?: boolean | null; score?: number }

export type SubmitResult = { ok: boolean; reply: string }

/** Settings voice picker (ElevenLabs). */
export type CloudVoice = { id: string; name: string; category: string }
export type VoiceList = { current: string | null; voices: CloudVoice[] } | { error: string }
