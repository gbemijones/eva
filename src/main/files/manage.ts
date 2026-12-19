// File management (brief section 7): edit, move or rename, and trash files in the home folder
// outside the exclusions. All are Write actions: the gateway always asks, naming the exact file
// and change. Every edit is preceded by a timestamped backup. Trash is the macOS Trash (restorable);
// nothing here deletes a file, and nothing empties the Trash.
import { constants, realpathSync } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { z } from 'zod'
import type { FilesConfig } from '../config'
import type { ToolDef } from '../security/gateway'
import { TEXT_EXTS } from './extract'
import { checkPath, display, isExcluded, isSensitive } from './policy'

export type ManageDeps = {
  home: string
  cfg: FilesConfig
  /** Moves a checked path to the macOS Trash (Electron shell.trashItem). */
  trash(file: string): Promise<void>
  now(): Date
  /** Folders Eva must never change (her own app and config), as real paths. */
  protectedDirs: string[]
}

const short = (s: string, n = 40): string => (s.length > n ? `${s.slice(0, n)}…` : s)
const occurrences = (text: string, find: string): number => text.split(find).length - 1

export function manageTools(d: ManageDeps): ToolDef<never>[] {
  const backupDir = join(d.home, d.cfg.backupFolder)
  const backupLabel = display(d.cfg.backupFolder)

  // Eva's own app and config (voice guide, exclusions, allowlists) are the owner's to change.
  const isProtected = (real: string): boolean => d.protectedDirs.some((dir) => real === dir || real.startsWith(`${dir}/`))
  const writable = (p: string): boolean => {
    const c = checkPath(p, d.home, d.cfg)
    return c.ok && !isProtected(c.real)
  }

  /** Existing regular file, allowed by the policy. Throws with a plain reason. */
  async function file(p: string): Promise<{ real: string; rel: string }> {
    const c = checkPath(p, d.home, d.cfg)
    if (!c.ok) throw new Error(`Not allowed: ${c.reason}`)
    if (isProtected(c.real)) throw new Error("Not allowed: Eva's own files are changed only by you")
    if (!(await stat(c.real)).isFile()) throw new Error('Only single files, not folders')
    return c
  }
  const fileArg = z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine(writable, "Not allowed: outside the home folder, excluded, missing, or Eva's own files")
  const rel = (p: string): string => {
    const c = checkPath(p, d.home, d.cfg)
    return c.ok ? c.rel : p
  }
  const where = (r: string): string => `${basename(r)} in ${display(dirname(r) === '.' ? '' : dirname(r))}`

  /** Destination folder of a target path; the home folder itself is allowed as a destination. */
  function parentOf(to: string): { ok: true; real: string; rel: string } | { ok: false; reason: string } {
    const dir = dirname(to)
    if (dir === '~' || dir === d.home || dir === '.') return { ok: true, real: realpathSync(d.home), rel: '' }
    const c = checkPath(dir, d.home, d.cfg)
    return c.ok ? c : { ok: false, reason: c.reason === 'not found' ? 'destination folder not found' : c.reason }
  }

  /** Null if the destination is allowed: in home, not excluded, folder exists, name not taken. */
  function targetProblem(to: string): string | null {
    const name = basename(to)
    if (!name || name.startsWith('.') || name === '~') return 'hidden or empty file name'
    const parent = parentOf(to)
    if (!parent.ok) return parent.reason
    if (isProtected(join(parent.real, name))) return "Eva's own files are changed only by you"
    if (isExcluded(join(parent.rel, name), d.cfg)) return 'excluded name or location'
    const t = checkPath(join(parent.real, name), d.home, d.cfg)
    return t.ok || t.reason !== 'not found' ? 'a file with that name already exists' : null
  }

  /** Copy to the backup folder as "2026-11-23T15-04-05 name.ext"; never replaces a backup. */
  async function backup(real: string): Promise<string> {
    await mkdir(backupDir, { recursive: true })
    const stamp = d.now().toISOString().slice(0, 19).replace(/:/g, '-')
    for (let n = 1; n < 100; n++) {
      const name = `${stamp}${n > 1 ? `-${n}` : ''} ${basename(real)}`
      try {
        await copyFile(real, join(backupDir, name), constants.COPYFILE_EXCL)
        return `${backupLabel}/${name}`
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
    }
    throw new Error('Could not create a backup')
  }

  const EditArgs = z
    .object({
      path: fileArg,
      find: z.string().min(1).max(5000).describe('Exact text to replace, copied from the file'),
      replace: z.string().max(20000),
      all: z.boolean().optional().describe('Replace every occurrence; otherwise the text must occur exactly once')
    })
    .strict()
  const edit: ToolDef<z.infer<typeof EditArgs>> = {
    name: 'edit_file',
    description: `Edit a text file (${TEXT_EXTS.join(', ')}) in the home folder by replacing exact text. Read the file first. A backup is saved in ${backupLabel} first. Always needs the user's confirmation.`,
    category: 'write',
    input: EditArgs,
    // Spoken and shown: names the file and the change. Sensitive files: no file text in the
    // spoken prompt or the audit log, only sizes (the card preview still shows the change).
    describe: (a) => {
      const r = rel(a.path)
      const change = isSensitive(r, d.cfg)
        ? `replace ${a.find.length} characters with ${a.replace.length}`
        : `replace "${short(a.find)}" with "${short(a.replace)}"`
      return `Edit ${where(r)}: ${change}${a.all ? ', every occurrence' : ''}`
    },
    preview: (a) => `Replace:\n${a.find}\n\nWith:\n${a.replace}`,
    run: async (a) => {
      const f = await file(a.path)
      if (!TEXT_EXTS.includes(extname(f.real).toLowerCase())) {
        throw new Error('Eva can only edit plain text and Markdown files. For Word, save a new version with save_document.')
      }
      if ((await stat(f.real)).size > d.cfg.maxReadMegabytes * 1024 * 1024) throw new Error('File too large to edit')
      const text = await readFile(f.real, 'utf8')
      const n = occurrences(text, a.find)
      if (n === 0) throw new Error('That text is not in the file (it may have changed). Nothing was edited.')
      if (n > 1 && !a.all) throw new Error(`That text appears ${n} times. Give more surrounding text. Nothing was edited.`)
      const saved = await backup(f.real) // before any change
      await writeFile(f.real, a.all ? text.split(a.find).join(a.replace) : text.replace(a.find, () => a.replace))
      return { edited: display(f.rel), replaced: a.all ? n : 1, backup: saved }
    }
  }

  const MoveArgs = z
    .object({
      path: fileArg,
      to: z.string().trim().min(1).max(1000).describe('New full path (folder and file name), e.g. ~/Documents/Archive/report.pdf')
    })
    .strict()
    .refine((a) => targetProblem(a.to) === null, 'Not allowed: destination outside the home folder, excluded, missing folder or name taken')
  const move: ToolDef<z.infer<typeof MoveArgs>> = {
    name: 'move_file',
    description: "Move or rename a file in the home folder. Never replaces an existing file. Always needs the user's confirmation.",
    category: 'write',
    input: MoveArgs,
    describe: (a) => {
      const from = rel(a.path)
      const parent = parentOf(a.to)
      const toRel = parent.ok ? join(parent.rel, basename(a.to)) : a.to
      return dirname(from) === dirname(toRel)
        ? `Rename ${where(from)} to ${basename(toRel)}`
        : `Move ${where(from)} to ${display(dirname(toRel) === '.' ? '' : dirname(toRel))}${basename(toRel) !== basename(from) ? ` as ${basename(toRel)}` : ''}`
    },
    run: async (a) => {
      const f = await file(a.path)
      const problem = targetProblem(a.to) // again at run time
      if (problem) throw new Error(`Not moved: ${problem}`)
      const parent = parentOf(a.to) as { real: string; rel: string }
      // ponytail: check-then-rename leaves a tiny race window; fine for one user on one Mac.
      await rename(f.real, join(parent.real, basename(a.to)))
      return { moved: display(f.rel), to: display(join(parent.rel, basename(a.to))) }
    }
  }

  const TrashArgs = z.object({ path: fileArg }).strict()
  const trash: ToolDef<z.infer<typeof TrashArgs>> = {
    name: 'trash_file',
    description: "Move a file to the macOS Trash, where the user can restore it. Never deletes permanently. Always needs the user's confirmation.",
    category: 'write',
    input: TrashArgs,
    describe: (a) => `Move ${where(rel(a.path))} to the Trash`,
    run: async (a) => {
      const f = await file(a.path)
      await d.trash(f.real)
      return { trashed: display(f.rel), restore: 'Open the Trash in Finder and choose Put Back' }
    }
  }

  const ClearArgs = z.object({ olderThanDays: z.number().int().min(1).max(3650).optional() }).strict()
  const clear: ToolDef<z.infer<typeof ClearArgs>> = {
    name: 'clear_old_backups',
    description: `Only when the user asks: move edit backups in ${backupLabel} older than ${d.cfg.backupRetentionDays} days (or olderThanDays) to the Trash.`,
    category: 'write',
    input: ClearArgs,
    describe: (a) => `Move backups older than ${a.olderThanDays ?? d.cfg.backupRetentionDays} days in ${backupLabel} to the Trash`,
    run: async (a) => {
      const cutoff = d.now().getTime() - (a.olderThanDays ?? d.cfg.backupRetentionDays) * 86_400_000
      const names = await readdir(backupDir).catch(() => [] as string[])
      let moved = 0
      for (const name of names) {
        const p = join(backupDir, name)
        const s = await stat(p)
        if (s.isFile() && s.mtimeMs < cutoff) {
          await d.trash(p)
          moved++
        }
      }
      return { movedToTrash: moved }
    }
  }

  return [edit, move, trash, clear] as unknown as ToolDef<never>[]
}
