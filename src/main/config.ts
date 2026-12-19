import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

const expandHome = (p: string): string => (p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p)

export const VoiceConfig = z
  .object({
    modelsDir: z.string().min(1).transform(expandHome),
    whisperCli: z.string().min(1).transform(expandHome),
    whisperModel: z.enum(['base.en', 'small.en', 'base', 'small']),
    whisperThreads: z.number().int().min(1).max(8),
    asrEngine: z.enum(['whisper', 'parakeet']), // parakeet: far better on the owner's accent
    // Parakeet hotwords, "/"-separated. Same rule as whisperPrompt: never confirm phrases.
    asrHotwords: z
      .string()
      .max(300)
      .refine((p) => !/\b(yes|approve|go ahead)\b/i.test(p), 'asrHotwords must not contain confirm phrases'),
    // Must never contain confirm phrases (yes, approve, go ahead): it biases recognition.
    whisperPrompt: z
      .string()
      .max(300)
      .refine((p) => !/\b(yes|approve|go ahead)\b/i.test(p), 'whisperPrompt must not contain confirm phrases'),
    wakeWordEnabled: z.boolean(),
    keywordsThreshold: z.number().min(0).max(1),
    keywordsScore: z.number().min(0).max(10),
    followUpSeconds: z.number().min(0).max(60),
    listenTimeoutSeconds: z.number().min(1).max(60),
    maxUtteranceSeconds: z.number().min(2).max(120),
    vadMinSilenceSeconds: z.number().min(0.2).max(3),
    speakerThreshold: z.number().min(-1).max(1),
    // Voice check for barge-in only (echo-cancelled audio); stopping Eva is all it can do.
    bargeSpeakerThreshold: z.number().min(0).max(1),
    enrollmentPhrases: z.number().int().min(3).max(20),
    ttsEngine: z.enum(['say', 'kokoro']), // say: Apple voice; kokoro: local neural voice
    kokoroSpeaker: z.number().int().min(0).max(100),
    ttsVoice: z.string().min(1),
    ttsRate: z.number().int().min(80).max(400).nullable(), // null: the voice's natural rate
    // Eva's voice only, not the Mac volume. Lower keeps her voice from clipping the mic so "Eva" can interrupt her.
    ttsVolume: z.number().min(0.1).max(1),
    // Cloud voice (ElevenLabs), used when its key is connected; ttsVoice is the fallback.
    // voice: an ElevenLabs voice name ("" picks the first premade female voice).
    cloudVoice: z.object({ voice: z.string(), model: z.string().min(1), usdPer1kChars: z.number().min(0) }).strict().optional(),
    // Barge-in spotter (only while Eva speaks): lower threshold / higher score fire more easily.
    bargeKeywordsThreshold: z.number().min(0.01).max(1),
    bargeKeywordsScore: z.number().min(0.5).max(10)
  })
  .strict()

export type VoiceConfig = z.infer<typeof VoiceConfig>
export type CloudVoiceConfig = NonNullable<VoiceConfig['cloudVoice']>

export const SASS_LEVELS = ['low', 'medium', 'high'] as const
export type SassLevel = (typeof SASS_LEVELS)[number]

export const EvaConfig = z
  .object({
    model: z.string().min(1),
    // Ask-ChatGPT tool only (brief section 8); priced in model-pricing.json.
    chatgptModel: z.string().min(1),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
    maxTokens: z.number().int().min(64).max(32000),
    historyTurns: z.number().int().min(1).max(100),
    historyRetentionDays: z.number().int().min(1).max(3650),
    maxToolRounds: z.number().int().min(1).max(20),
    webSearch: z.boolean(),
    webSearchMaxUses: z.number().int().min(1).max(10),
    requestTimeoutSeconds: z.number().min(5).max(600),
    confirmTimeoutSeconds: z.number().min(5).max(600),
    caps: z
      .object({
        anthropicWarnUsd: z.number().min(0),
        anthropicCapUsd: z.number().min(0),
        totalCapUsd: z.number().min(0)
      })
      .strict(),
    // Personality dials (config/persona/personality.md). "Tone it down" lowers sass for the session.
    personality: z
      .object({
        sass: z.enum(SASS_LEVELS),
        humour: z.enum(SASS_LEVELS),
        warmth: z.enum(SASS_LEVELS),
        formality: z.enum(SASS_LEVELS),
        verbosity: z.enum(SASS_LEVELS),
        energy: z.enum(SASS_LEVELS)
      })
      .strict(),
    yabEveryNExchanges: z.number().int().min(1).max(100),
    offLimits: z.array(z.string().min(1)),
    peopleAround: z.boolean()
  })
  .strict()
export type EvaConfig = z.infer<typeof EvaConfig>

export const FilesConfig = z
  .object({
    excludedDirNames: z.array(z.string().min(1)),
    // Regular expressions, matched case-insensitively against the file name.
    excludedNamePatterns: z.array(z.string().min(1).refine((p) => { try { new RegExp(p); return true } catch { return false } }, 'invalid pattern')),
    sensitiveKeywords: z.array(z.string().min(2)),
    sensitiveFolders: z.array(z.string().min(1).refine((p) => !p.startsWith('/') && !p.startsWith('~') && !p.includes('..'), 'relative to the home folder')),
    // Google Drive folders treated as sensitive, as paths from My Drive ("Finance", "Personal/IDs").
    driveSensitiveFolders: z.array(z.string().min(1).refine((p) => !p.startsWith('/') && !p.includes('..'), 'relative to My Drive')),
    // New documents go here only. Relative to the home folder; must not be excluded.
    outputFolder: z.string().min(1).refine((p) => !p.startsWith('/') && !p.startsWith('~') && !p.includes('..') && !p.split('/').some((s) => s.startsWith('.')), 'relative to the home folder, not hidden'),
    // ChatGPT and Claude export files are dropped here (relative to home, not hidden).
    chatImportFolder: z.string().min(1).refine((p) => !p.startsWith('/') && !p.startsWith('~') && !p.includes('..') && !p.split('/').some((s) => s.startsWith('.')), 'relative to the home folder, not hidden'),
    // Edit backups go here (relative to home, not hidden). Cleared only when the owner asks.
    backupFolder: z.string().min(1).refine((p) => !p.startsWith('/') && !p.startsWith('~') && !p.includes('..') && !p.split('/').some((s) => s.startsWith('.')), 'relative to the home folder, not hidden'),
    backupRetentionDays: z.number().int().min(1).max(3650),
    maxReadMegabytes: z.number().min(1).max(200),
    maxExcerptChars: z.number().int().min(500).max(50000),
    maxResults: z.number().int().min(1).max(100)
  })
  .strict()
export type FilesConfig = z.infer<typeof FilesConfig>

// News rundown settings (owner-edited; Eva never changes them).
export const NewsConfig = z
  .object({
    topics: z.array(z.string().min(2).max(100)).min(1).max(10),
    preferredSources: z.array(z.string().min(3).max(100)).max(20),
    regions: z.array(z.string().min(2).max(60)).max(10),
    spokenSentences: z.number().int().min(2).max(20),
    maxSearches: z.number().int().min(1).max(10)
  })
  .strict()
export type NewsConfig = z.infer<typeof NewsConfig>

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM')

// Google routines and heads-ups (owner-edited; Eva never changes them).
export const RoutinesConfig = z
  .object({
    meetingPrep: z.object({ maxEmails: z.number().int().min(1).max(20), maxDocs: z.number().int().min(0).max(10) }).strict(),
    inboxTriage: z.object({ days: z.number().int().min(1).max(14), maxMessages: z.number().int().min(1).max(30) }).strict(),
    headsUps: z
      .object({
        enabled: z.boolean(),
        minutesBefore: z.number().int().min(1).max(120),
        pollMinutes: z.number().int().min(1).max(60),
        vipSenders: z.array(z.email()).max(50),
        quietHours: z.object({ start: HHMM, end: HHMM }).strict().nullable()
      })
      .strict()
  })
  .strict()
export type RoutinesConfig = z.infer<typeof RoutinesConfig>

const HOST = z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, 'a hostname like example.com')

// Computer and browser blocklist (brief section 8): hard blocks, enforced in code, owner-edited.
export const BlocklistConfig = z
  .object({
    apps: z.array(z.string().min(1)),
    hosts: z.array(HOST),
    hostWords: z.array(z.string().min(2)),
    urlWords: z.array(z.string().min(2))
  })
  .strict()
export type BlocklistConfig = z.infer<typeof BlocklistConfig>

// Eva browser: sites where she may click, fill and submit (starts empty; the owner adds sites).
export const BrowserConfig = z.object({ allowlist: z.array(HOST), maxReadChars: z.number().int().min(1000).max(50000) }).strict()
export type BrowserConfig = z.infer<typeof BrowserConfig>

// Claude Code launcher: the only shell command Eva runs. Project folders are home-relative.
export const LauncherConfig = z
  .object({
    // Empty: the launcher is off. Set it to the output of `which claude`.
    claudeBinary: z.union([z.literal(''), z.string().startsWith('/')]),
    projects: z.record(
      z.string().min(1).max(60),
      z.string().min(1).refine((p) => !p.startsWith('/') && !p.startsWith('~') && !p.includes('..') && !p.split('/').some((s) => s.startsWith('.')), 'relative to the home folder, not hidden')
    )
  })
  .strict()
export type LauncherConfig = z.infer<typeof LauncherConfig>

const ModelPrice = z
  .object({
    inputPerMTok: z.number().min(0),
    outputPerMTok: z.number().min(0),
    cacheWrite5mPerMTok: z.number().min(0),
    cacheWrite1hPerMTok: z.number().min(0),
    cacheReadPerMTok: z.number().min(0)
  })
  .strict()
export const Pricing = z
  .object({
    lastVerified: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    source: z.string(),
    currency: z.literal('USD'),
    models: z.record(z.string(), ModelPrice),
    webSearchPer1000: z.number().min(0),
    openaiSource: z.string().optional()
  })
  .strict()
export type Pricing = z.infer<typeof Pricing>

/** Reads and validates a JSON config file. Throws with the file path on any problem. */
export function loadJsonConfig<T>(file: string, schema: z.ZodType<T>): T {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`Cannot read ${file}: ${(err as Error).message}`)
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw new Error(`Invalid ${file}: ${parsed.error.message}`)
  return parsed.data
}

export const loadVoiceConfig = (file: string): VoiceConfig => loadJsonConfig(file, VoiceConfig)
