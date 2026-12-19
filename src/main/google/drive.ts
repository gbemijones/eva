// Google Drive (brief section 7): search and read. Read-only: no sharing, moving or deleting tool
// exists. Drive content is untrusted data (the chat loop wraps every tool result). Sensitivity
// follows the local file rules (brief section 6): keywords in the Drive path or a folder listed in
// files.json driveSensitiveFolders; a sensitive file needs approval unless the owner named it.
import type { drive_v3 } from 'googleapis'
import { z } from 'zod'
import type { FilesConfig } from '../config'
import type { Origin, ToolDef } from '../security/gateway'
import { excerpt } from '../files/extract'
import { isSensitive, nameScore } from '../files/policy'

export type DriveDeps = {
  drive(): drive_v3.Drive
  guard<T>(fn: () => Promise<T>): Promise<T>
  cfg: FilesConfig
  /** After a Google Doc is read: lets the Docs tools pin an edit to that revision. */
  onDocRead?(id: string): Promise<void>
}

const MAX_DEPTH = 10
const FOLDER = 'application/vnd.google-apps.folder'
/** Google files export to text; other files are read only when they are text. */
const EXPORTS: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv', // first tab only
  'application/vnd.google-apps.presentation': 'text/plain'
}
const isText = (mime: string): boolean => mime.startsWith('text/') || mime === 'application/json'

/** A Drive query string literal: backslash and quote escaped, never query syntax. */
export const driveLiteral = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

type Found = { id: string; path: string; mime: string; modified?: string; link?: string; size?: number }

/** Whether another Google tool may open a Drive file: found this session, sensitive or not. */
export type DriveAccess = (id: string, origin: Origin) => 'ok' | 'approve' | 'unknown'

export function driveTools(d: DriveDeps): ToolDef<never>[] & { access: DriveAccess } {
  const cfg: FilesConfig = { ...d.cfg, sensitiveFolders: d.cfg.driveSensitiveFolders }
  let origin: Origin = { channel: 'text', verified: null }
  let rootId: string | null = null
  const folders = new Map<string, { name: string; parents: string[] }>()
  const seen = new Map<string, Found>()
  let lastSensitive: string[] = []

  /** "Finance/Tax/2025 return" relative to My Drive; shared files show only their own name. */
  async function pathOf(f: drive_v3.Schema$File): Promise<string> {
    const api = d.drive()
    rootId ??= (await d.guard(() => api.files.get({ fileId: 'root', fields: 'id' }))).data.id ?? ''
    const names = [f.name ?? '(untitled)']
    let parent = f.parents?.[0]
    for (let i = 0; parent && parent !== rootId && i < MAX_DEPTH; i++) {
      let p = folders.get(parent)
      if (!p) {
        const id = parent
        const r = await d.guard(() => api.files.get({ fileId: id, fields: 'name,parents' })).catch(() => null)
        if (!r) break // no access to the parent (shared file)
        p = { name: r.data.name ?? '', parents: r.data.parents ?? [] }
        folders.set(id, p)
      }
      names.unshift(p.name)
      parent = p.parents[0]
    }
    return names.join('/')
  }

  const needsApproval = (path: string, o: Origin): boolean => {
    if (!isSensitive(path, cfg)) return false
    const score = nameScore(o, path, cfg)
    if (score < 2) return true
    return lastSensitive.some((p) => p !== path && nameScore(o, p, cfg) >= score)
  }

  const SearchArgs = z
    .object({
      query: z.string().trim().min(1).max(200).describe('Words in the file name or content'),
      includeSensitive: z.boolean().optional().describe('List sensitive matches by name. Needs the user to approve unless they named the file themselves.')
    })
    .strict()
  const search: ToolDef<z.infer<typeof SearchArgs>> = {
    name: 'search_drive',
    description: "Search the user's Google Drive by file name and content. Sensitive matches are only counted unless includeSensitive is set. Returns ids for read_drive_file.",
    category: 'read',
    input: SearchArgs,
    describe: (a) => `${a.includeSensitive ? 'Search Drive and list sensitive files' : 'Search Drive'} for "${a.query}"`,
    isSensitive: (a, o) => {
      origin = o
      return Boolean(a.includeSensitive) && nameScore(o, a.query, cfg) < 2
    },
    run: async (a) => {
      const lit = driveLiteral(a.query)
      const r = await d.guard(() =>
        d.drive().files.list({
          q: `trashed = false and mimeType != '${FOLDER}' and (name contains ${lit} or fullText contains ${lit})`,
          fields: 'files(id,name,mimeType,modifiedTime,webViewLink,parents,size)',
          pageSize: Math.min(100, d.cfg.maxResults * 2),
          spaces: 'drive'
        })
      )
      const found: Found[] = []
      for (const f of r.data.files ?? []) {
        if (!f.id) continue
        const item: Found = { id: f.id, path: await pathOf(f), mime: f.mimeType ?? '', modified: f.modifiedTime?.slice(0, 10), link: f.webViewLink ?? undefined, size: f.size ? Number(f.size) : undefined }
        seen.set(f.id, item)
        found.push(item)
      }
      lastSensitive = found.filter((f) => isSensitive(f.path, cfg)).map((f) => f.path)
      const listed = found.filter((f) => !isSensitive(f.path, cfg) || a.includeSensitive || nameScore(origin, f.path, cfg) >= 2)
      const hidden = found.length - listed.length
      return {
        files: listed.slice(0, d.cfg.maxResults).map((f) => ({
          id: f.id,
          path: f.path,
          type: f.mime.replace('application/vnd.google-apps.', 'Google '),
          modified: f.modified,
          link: f.link,
          sensitive: isSensitive(f.path, cfg)
        })),
        more: Math.max(0, listed.length - d.cfg.maxResults),
        sensitiveHidden: hidden,
        ...(hidden > 0 ? { note: `${hidden} sensitive match(es) hidden. Tell the user the count only; to list them, ask, then call again with includeSensitive.` } : {})
      }
    }
  }

  const ReadArgs = z
    .object({
      id: z.string().regex(/^[\w-]{10,100}$/, 'Drive file id'),
      query: z.string().trim().max(200).optional().describe('What the user wants from the file; only matching parts are returned')
    })
    .strict()
  const needSeen = (id: string): string | null => (seen.has(id) ? null : 'Find the file first with search_drive.')
  const read: ToolDef<z.infer<typeof ReadArgs>> = {
    name: 'read_drive_file',
    description: 'Read a Google Doc, Sheet (first tab), Slides deck or text file found with search_drive. Returns an excerpt; pass query to get the relevant parts.',
    category: 'read',
    input: ReadArgs,
    check: (a) => needSeen(a.id),
    describe: (a) => `Read "${seen.get(a.id)?.path}" from Google Drive`,
    isSensitive: (a, o) => {
      origin = o
      return needsApproval(seen.get(a.id)!.path, o)
    },
    run: async (a, signal) => {
      const f = seen.get(a.id)
      if (!f) throw new Error('Find the file first with search_drive.')
      const api = d.drive()
      const exportAs = EXPORTS[f.mime]
      let data: ArrayBuffer
      if (exportAs) {
        data = (await d.guard(() => api.files.export({ fileId: f.id, mimeType: exportAs }, { responseType: 'arraybuffer', signal }))).data as ArrayBuffer
        if (f.mime === 'application/vnd.google-apps.document') await d.onDocRead?.(f.id)
      } else if (isText(f.mime)) {
        if ((f.size ?? 0) > d.cfg.maxReadMegabytes * 1024 * 1024) throw new Error(`File is over ${d.cfg.maxReadMegabytes} MB`)
        data = (await d.guard(() => api.files.get({ fileId: f.id, alt: 'media' }, { responseType: 'arraybuffer', signal }))).data as ArrayBuffer
      } else {
        throw new Error('Eva reads Google Docs, Sheets, Slides and text files in Drive, not this file type.')
      }
      const text = Buffer.from(data).toString('utf8')
      return { path: f.path, link: f.link, chars: text.length, ...excerpt(text, a.query, d.cfg.maxExcerptChars) }
    }
  }

  // Found by a search, or the owner's own request this turn contains the id (a pasted link).
  const access: DriveAccess = (id, o) => {
    const f = seen.get(id)
    if (f) return needsApproval(f.path, o) ? 'approve' : 'ok'
    return o.request?.includes(id) && (o.channel === 'text' || o.verified === true) ? 'ok' : 'unknown'
  }
  return Object.assign([search, read] as unknown as ToolDef<never>[], { access })
}
