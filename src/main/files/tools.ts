// File tools for Claude, all through the gateway: find (Spotlight), read (excerpt), open.
// Exclusions are checked when the call is reviewed and again on the real path when it runs.
// Sensitive files: a search reports only a count unless the owner named them or approves;
// reading or opening one needs its own approval unless the owner named that file directly.
import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { z } from 'zod'
import type { FilesConfig } from '../config'
import type { Origin, ToolDef } from '../security/gateway'
import { READABLE_EXTS, excerpt, extractText } from './extract'
import { checkPath, display, isSensitive, nameScore, namedDirectly } from './policy'

const KINDS: Record<string, string[]> = {
  pdf: ['.pdf'],
  word: ['.doc', '.docx', '.rtf', '.odt', '.pages'],
  text: ['.txt', '.md', '.markdown', '.log'],
  spreadsheet: ['.xls', '.xlsx', '.csv', '.numbers'],
  presentation: ['.ppt', '.pptx', '.key'],
  image: ['.png', '.jpg', '.jpeg', '.heic', '.gif', '.webp'],
  audio: ['.mp3', '.m4a', '.wav', '.aac'],
  video: ['.mp4', '.mov', '.m4v']
}

// Opening these runs code (scripts, apps, installers), so open_file refuses them.
const NEVER_OPEN = new Set(
  '.app .command .sh .bash .zsh .tool .terminal .workflow .action .scpt .scptd .applescript .pkg .mpkg .dmg .jar .py .rb .pl .js .exe .bin .prefpane .webloc .inetloc .fileloc'.split(' ')
)

export type FileDeps = {
  home: string
  cfg: FilesConfig
  /** Runs /usr/bin/mdfind with fixed flags; returns result paths. */
  mdfind(args: string[], signal: AbortSignal): Promise<string[]>
  /** Opens a checked file in its default app. */
  open(file: string): Promise<void>
}

export function mdfind(args: string[], signal: AbortSignal): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/mdfind', args, { signal, timeout: 15_000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(new Error('Spotlight search failed')) : resolve(stdout.split('\n').filter(Boolean).slice(0, 5000))
    )
  })
}

export function openFile(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/open', [file], { timeout: 15_000 }, (err) => (err ? reject(new Error('Could not open the file')) : resolve()))
  })
}

const FindArgs = z
  .object({
    query: z.string().trim().min(1).max(100).describe('Words from the file name, or from its content if searchContent is true'),
    searchContent: z.boolean().optional().describe('Also match text inside documents'),
    kind: z.enum(['any', ...Object.keys(KINDS)] as [string, ...string[]]).optional(),
    modifiedWithinDays: z.number().int().min(1).max(3650).optional(),
    includeSensitive: z
      .boolean()
      .optional()
      .describe('List sensitive matches by name. Needs the user to approve unless they named the file themselves.')
  })
  .strict()
type FindArgs = z.infer<typeof FindArgs>

/** Spotlight query text: letters, digits and a few separators only, never query syntax. */
const cleanQuery = (q: string): string => q.replace(/[^\p{L}\p{N}\s._-]/gu, ' ').replace(/\s+/g, ' ').trim()

export function fileTools(d: FileDeps): ToolDef<never>[] {
  const pathArg = z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine((p) => checkPath(p, d.home, d.cfg).ok, 'Not allowed: outside the home folder, excluded or missing')
  // Origin of the turn under review. Set at review, used by run in the same turn (sequential).
  let origin: Origin = { channel: 'text', verified: null }
  // Sensitive files the last search matched, to tell whether a named file is unambiguous.
  let lastSensitive: string[] = []

  const needsApproval = (rel: string, o: Origin): boolean => {
    if (!isSensitive(rel, d.cfg)) return false
    const score = nameScore(o, rel, d.cfg)
    if (score < 2) return true
    // Named directly, but another sensitive file fits the request as well: ask (brief section 6).
    return lastSensitive.some((r) => r !== rel && nameScore(o, r, d.cfg) >= score)
  }

  // Schema refinement already passed, so this cannot fail during review.
  function checkOk(p: string): { real: string; rel: string } {
    const c = checkPath(p, d.home, d.cfg)
    if (!c.ok) throw new Error(c.reason)
    return c
  }

  const find: ToolDef<FindArgs> = {
    name: 'find_files',
    description:
      "Find files in the user's home folder by name words (or content with searchContent), optionally by kind and age. Excluded locations never appear. Sensitive matches are only counted unless includeSensitive is set.",
    category: 'read',
    input: FindArgs,
    describe: (a) =>
      `${a.includeSensitive ? 'Search and list sensitive files' : 'Search files'} for "${a.query}"${a.kind && a.kind !== 'any' ? ` (${a.kind})` : ''}`,
    isSensitive: (a, o) => {
      origin = o
      // Listing sensitive names needs approval unless the request itself names sensitive files.
      return Boolean(a.includeSensitive) && !namedDirectly(o, a.query, d.cfg)
    },
    run: async (a, signal) => {
      const q = cleanQuery(a.query)
      if (!q) return { files: [], sensitiveHidden: 0 }
      const words = q.toLowerCase().split(' ')
      const longest = [...words].sort((x, y) => y.length - x.length)[0]!
      const raw = a.searchContent ? await d.mdfind(['-onlyin', d.home, q], signal) : await d.mdfind(['-onlyin', d.home, '-name', longest], signal)
      const exts = a.kind && a.kind !== 'any' ? KINDS[a.kind]! : null
      const since = a.modifiedWithinDays ? Date.now() - a.modifiedWithinDays * 86_400_000 : 0
      const found: Array<{ rel: string; mtime: number; size: number }> = []
      for (const p of raw) {
        const c = checkPath(p, d.home, d.cfg)
        if (!c.ok) continue // excluded paths never appear, not even as a count
        if (!a.searchContent && !words.every((w) => basename(c.rel).toLowerCase().includes(w))) continue
        if (exts && !exts.includes(extname(c.rel).toLowerCase())) continue
        const s = await stat(c.real).catch(() => null)
        if (!s?.isFile() || s.mtimeMs < since) continue
        found.push({ rel: c.rel, mtime: s.mtimeMs, size: s.size })
      }
      found.sort((x, y) => y.mtime - x.mtime)
      lastSensitive = found.filter((f) => isSensitive(f.rel, d.cfg)).map((f) => f.rel)
      const listed = found.filter((f) => !isSensitive(f.rel, d.cfg) || a.includeSensitive || namedDirectly(origin, f.rel, d.cfg))
      const hidden = found.length - listed.length
      return {
        files: listed.slice(0, d.cfg.maxResults).map((f) => ({
          path: display(f.rel),
          modified: new Date(f.mtime).toISOString().slice(0, 10),
          sizeKB: Math.ceil(f.size / 1024),
          sensitive: isSensitive(f.rel, d.cfg)
        })),
        more: Math.max(0, listed.length - d.cfg.maxResults),
        sensitiveHidden: hidden,
        ...(hidden > 0
          ? { note: `${hidden} sensitive match(es) hidden. Tell the user the count only; to list them, ask, then call again with includeSensitive.` }
          : {})
      }
    }
  }

  const ReadArgs = z
    .object({
      path: pathArg,
      query: z.string().trim().max(200).optional().describe('What the user wants from the file; only matching parts are returned')
    })
    .strict()
  const read: ToolDef<z.infer<typeof ReadArgs>> = {
    name: 'read_file',
    description: `Read text from a file in the home folder (${READABLE_EXTS.join(', ')}). Returns an excerpt; pass query to get the relevant parts.`,
    category: 'read',
    input: ReadArgs,
    describe: (a) => `Read ${display(checkOk(a.path).rel)}`,
    isSensitive: (a, o) => {
      origin = o
      return needsApproval(checkOk(a.path).rel, o)
    },
    run: async (a, signal) => {
      const c = checkPath(a.path, d.home, d.cfg) // again at run time: the file may have changed
      if (!c.ok) throw new Error(`Not allowed: ${c.reason}`)
      const s = await stat(c.real)
      if (!s.isFile()) throw new Error('Not a file')
      if (s.size > d.cfg.maxReadMegabytes * 1024 * 1024) throw new Error(`File is over ${d.cfg.maxReadMegabytes} MB`)
      const text = await extractText(c.real, signal)
      return { path: display(c.rel), chars: text.length, ...excerpt(text, a.query, d.cfg.maxExcerptChars) }
    }
  }

  const OpenArgs = z.object({ path: pathArg }).strict()
  const open: ToolDef<z.infer<typeof OpenArgs>> = {
    name: 'open_file',
    description: 'Open a file from the home folder in its default app. Apps, scripts and installers cannot be opened.',
    category: 'prepare',
    input: OpenArgs,
    describe: (a) => `Open ${display(checkOk(a.path).rel)}`,
    isSensitive: (a, o) => {
      origin = o
      return needsApproval(checkOk(a.path).rel, o)
    },
    run: async (a) => {
      const c = checkPath(a.path, d.home, d.cfg)
      if (!c.ok) throw new Error(`Not allowed: ${c.reason}`)
      const s = await stat(c.real)
      if (!s.isFile() || NEVER_OPEN.has(extname(c.real).toLowerCase()) || (s.mode & 0o111) !== 0) {
        throw new Error('Eva does not open apps, scripts, installers or executable files')
      }
      await d.open(c.real)
      return { opened: display(c.rel) }
    }
  }

  return [find, read, open] as unknown as ToolDef<never>[]
}
