// Reminders, Notes, Contacts lookup and Messages through fixed scripts (brief section 7).
// Every script below is a constant. User and model text reach a script only as osascript
// arguments after "--", never as script code. Eva does not read message history.
import { execFile } from 'node:child_process'
import { z } from 'zod'
import type { Origin, ToolDef } from '../security/gateway'

export type Osa = (lang: 'AppleScript' | 'JavaScript', script: string, args: string[], signal: AbortSignal) => Promise<string>

export const osascript: Osa = (lang, script, args, signal) =>
  new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-l', lang, '-e', script, '--', ...args], { signal, timeout: 30_000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.trim())
      // osascript errors look like "execution error: Error: No list named X (-2700)". Keep the message only.
      const m = /Error: (.*?)(?: \(-?\d+\))?$/m.exec(stderr)
      reject(new Error(m?.[1] ?? (/not allowed|-1743/.test(stderr) ? 'macOS blocked Eva from controlling this app (System Settings > Privacy & Security > Automation)' : 'The app did not respond')))
    })
  })

export const SCRIPTS = {
  createReminder: `function run(a) {
  const R = Application('Reminders')
  const [title, due, listName, notes] = a
  let list = R.defaultList()
  if (listName) {
    const found = R.lists.whose({ name: listName })
    if (found.length === 0) throw new Error('No reminders list named ' + listName)
    list = found[0]
  }
  const props = { name: title }
  if (notes) props.body = notes
  if (due) {
    const p = due.split(/[-T:]/).map(Number)
    const d = new Date(p[0], p[1] - 1, p[2], p[3], p[4])
    props.dueDate = d
    props.remindMeDate = d
  }
  const r = R.Reminder(props)
  list.reminders.push(r)
  return JSON.stringify({ id: r.id(), list: list.name() })
}`,
  listReminders: `function run(a) {
  const R = Application('Reminders')
  const listName = a[0], limit = Number(a[1])
  const lists = listName ? R.lists.whose({ name: listName })() : R.lists()
  const out = []
  for (const l of lists) {
    const open = l.reminders.whose({ completed: false })
    const ids = open.id(), names = open.name(), dues = open.dueDate()
    for (let i = 0; i < ids.length && out.length < limit; i++) {
      out.push({ id: ids[i], title: names[i], due: dues[i] ? dues[i].toISOString() : null, list: l.name() })
    }
  }
  return JSON.stringify(out)
}`,
  completeReminder: `function run(a) {
  const R = Application('Reminders')
  const r = R.reminders.byId(a[0])
  let name
  try { name = r.name() } catch (e) { throw new Error('No such reminder') }
  r.completed = true
  return JSON.stringify({ done: name })
}`,
  createNote: `function run(a) {
  const N = Application('Notes')
  const title = a[0], text = a[1], folderName = a[2]
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const acct = N.defaultAccount()
  let folder = acct.defaultFolder()
  if (folderName) {
    const found = acct.folders.whose({ name: folderName })
    if (found.length === 0) throw new Error('No Notes folder named ' + folderName)
    folder = found[0]
  }
  const body = '<div><h1>' + esc(title) + '</h1></div>' + text.split('\\n').map((l) => '<div>' + (esc(l) || '<br>') + '</div>').join('')
  const n = N.Note({ body: body })
  folder.notes.push(n)
  return JSON.stringify({ note: n.name(), folder: folder.name() })
}`,
  appendNote: `function run(a) {
  const N = Application('Notes')
  const title = a[0], text = a[1]
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const found = N.notes.whose({ name: title })
  if (found.length === 0) {
    const near = N.notes.whose({ name: { _contains: title.split(' ')[0] } }).name().slice(0, 10)
    throw new Error('No note named "' + title + '"' + (near.length ? '. Similar: ' + near.join('; ') : ''))
  }
  if (found.length > 1) throw new Error(found.length + ' notes are named "' + title + '". Rename one first.')
  const n = found[0]
  if (n.passwordProtected()) throw new Error('That note is locked')
  n.body = n.body() + text.split('\\n').map((l) => '<div>' + (esc(l) || '<br>') + '</div>').join('')
  return JSON.stringify({ appended: n.name() })
}`,
  findContact: `function run(a) {
  const C = Application('Contacts')
  const people = C.people.whose({ name: { _contains: a[0] } })()
  return JSON.stringify(people.slice(0, 10).map((p) => ({
    name: p.name(),
    phones: p.phones().map((x) => ({ label: x.label(), value: x.value() })),
    emails: p.emails().map((x) => ({ label: x.label(), value: x.value() }))
  })))
}`,
  spotify: `function run(a) {
  const cmd = a[0], arg = a[1]
  const S = Application('Spotify')
  if (cmd === 'now' && !S.running()) return JSON.stringify({ state: 'not running' })
  if (!S.running()) {
    S.launch()
    for (let i = 0; i < 20 && !S.running(); i++) delay(0.5)
    delay(2)
  }
  if (cmd === 'play') S.play()
  else if (cmd === 'pause') S.pause()
  else if (cmd === 'next') S.nextTrack()
  else if (cmd === 'previous') S.previousTrack()
  else if (cmd === 'volume') S.soundVolume = Number(arg)
  else if (cmd === 'playUri') S.playTrack(arg)
  else if (cmd !== 'now') throw new Error('Unknown command')
  if (cmd !== 'now' && cmd !== 'volume') delay(0.7)
  let track = null
  try { const t = S.currentTrack(); track = { name: t.name(), artist: t.artist(), album: t.album() } } catch (e) {}
  return JSON.stringify({ state: S.playerState(), volume: S.soundVolume(), track: track })
}`,
  // The fixed Claude Code launcher. Folder and binary come from config/launcher.json only and are
  // quoted with AppleScript's quoted form, so no text can become part of the shell command.
  claudeCode: `on run argv
  set folderPath to item 1 of argv
  set claudePath to item 2 of argv
  tell application "Terminal"
    activate
    do script "cd " & quoted form of folderPath & " && exec " & quoted form of claudePath
  end tell
  return "{}"
end run`,
  sendMessage: `on run argv
  set h to item 1 of argv
  set t to item 2 of argv
  set s to item 3 of argv
  tell application "Messages"
    if s is "SMS" then
      set acct to 1st account whose service type = SMS
    else
      set acct to 1st account whose service type = iMessage
    end if
    send t to participant h of acct
  end tell
  return "sent"
end run`
} as const

/** Phone numbers by digits (with +), emails lowercased. */
export const normHandle = (h: string): string => (h.includes('@') ? h.trim().toLowerCase() : h.replace(/[^\d+]/g, ''))

/**
 * Brief: recipients come from Contacts or are a number the owner stated. Contacts: a handle that
 * find_contact returned this session. Stated: the number's last 9 digits (all, if shorter) appear
 * in the owner's own request this turn, so text from a file or web page cannot pick a number.
 */
export function recipientAllowed(handle: string, known: Map<string, string>, origin: Origin): boolean {
  if (known.has(normHandle(handle))) return true
  if (handle.includes('@') || !origin.request) return false
  const digits = handle.replace(/\D/g, '')
  return digits.length >= 7 && origin.request.replace(/\D/g, '').includes(digits.slice(-9))
}

const HANDLE = /^(\+?[\d ()-]{7,20}|[^\s@]+@[^\s@]+\.[^\s@]+)$/
const DUE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

const when = (due: string): string => {
  const [y, m, d, h, mi] = due.split(/[-T:]/).map(Number) as [number, number, number, number, number]
  return new Date(y, m - 1, d, h, mi).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export function appleTools(osa: Osa): ToolDef<never>[] {
  const known = new Map<string, string>() // handle -> contact name, from find_contact
  const reminderNames = new Map<string, string>() // id -> title, from list/create
  const json = async (lang: 'AppleScript' | 'JavaScript', script: string, args: string[], signal: AbortSignal): Promise<unknown> =>
    JSON.parse(await osa(lang, script, args, signal))

  const CreateReminder = z
    .object({
      title: z.string().trim().min(1).max(200),
      due: z.string().regex(DUE).optional().describe('Local date and time, YYYY-MM-DDTHH:MM'),
      list: z.string().trim().max(100).optional(),
      notes: z.string().max(1000).optional()
    })
    .strict()
  const createReminder: ToolDef<z.infer<typeof CreateReminder>> = {
    name: 'create_reminder',
    description: 'Create a reminder in the macOS Reminders app (it alerts at the due time even when Eva is closed). Repeat the title and time back to the user.',
    category: 'prepare',
    input: CreateReminder,
    describe: (a) => `Create reminder "${a.title}"${a.due ? ` for ${when(a.due)}` : ''}`,
    run: async (a, signal) => {
      const r = (await json('JavaScript', SCRIPTS.createReminder, [a.title, a.due ?? '', a.list ?? '', a.notes ?? ''], signal)) as { id: string; list: string }
      reminderNames.set(r.id, a.title)
      return { created: a.title, due: a.due ? when(a.due) : null, list: r.list, id: r.id }
    }
  }

  const ListReminders = z.object({ list: z.string().trim().max(100).optional(), limit: z.number().int().min(1).max(30).optional() }).strict()
  const listReminders: ToolDef<z.infer<typeof ListReminders>> = {
    name: 'list_reminders',
    description: 'List open (not completed) reminders, with ids for complete_reminder.',
    category: 'read',
    input: ListReminders,
    describe: (a) => `List reminders${a.list ? ` in ${a.list}` : ''}`,
    run: async (a, signal) => {
      const items = (await json('JavaScript', SCRIPTS.listReminders, [a.list ?? '', String(a.limit ?? 20)], signal)) as Array<{ id: string; title: string }>
      for (const r of items) reminderNames.set(r.id, r.title)
      return { reminders: items }
    }
  }

  const CompleteReminder = z.object({ id: z.string().trim().min(1).max(200) }).strict()
  const completeReminder: ToolDef<z.infer<typeof CompleteReminder>> = {
    name: 'complete_reminder',
    description: 'Mark a reminder as completed, by id from list_reminders.',
    category: 'prepare',
    input: CompleteReminder,
    describe: (a) => `Mark reminder done: "${reminderNames.get(a.id) ?? a.id}"`,
    run: async (a, signal) => json('JavaScript', SCRIPTS.completeReminder, [a.id], signal)
  }

  const CreateNote = z
    .object({ title: z.string().trim().min(1).max(200), text: z.string().max(20000), folder: z.string().trim().max(100).optional() })
    .strict()
  const createNote: ToolDef<z.infer<typeof CreateNote>> = {
    name: 'create_note',
    description: 'Create a new note in the macOS Notes app. Use when the user says "note that…", "make a note" or "jot down", even if the note mentions a meeting or event.',
    category: 'prepare',
    input: CreateNote,
    describe: (a) => `Create note "${a.title}"`,
    run: async (a, signal) => json('JavaScript', SCRIPTS.createNote, [a.title, a.text, a.folder ?? ''], signal)
  }

  const AppendNote = z.object({ title: z.string().trim().min(1).max(200), text: z.string().min(1).max(20000) }).strict()
  const appendNote: ToolDef<z.infer<typeof AppendNote>> = {
    name: 'append_to_note',
    description: 'Add text to the end of an existing note, found by its exact title. Existing text is never changed.',
    category: 'prepare',
    input: AppendNote,
    describe: (a) => `Add to note "${a.title}"`,
    run: async (a, signal) => json('JavaScript', SCRIPTS.appendNote, [a.title, a.text], signal)
  }

  const FindContact = z.object({ name: z.string().trim().min(2).max(100) }).strict()
  const findContact: ToolDef<z.infer<typeof FindContact>> = {
    name: 'find_contact',
    description: "Look up a person in the user's Contacts by name: phone numbers and emails. Needed before messaging anyone the user did not give a number for.",
    category: 'read',
    input: FindContact,
    describe: (a) => `Look up "${a.name}" in Contacts`,
    run: async (a, signal) => {
      const people = (await json('JavaScript', SCRIPTS.findContact, [a.name], signal)) as Array<{
        name: string
        phones: Array<{ value: string }>
        emails: Array<{ value: string }>
      }>
      for (const p of people) for (const h of [...p.phones, ...p.emails]) known.set(normHandle(h.value), p.name)
      return { people }
    }
  }

  const SendMessage = z
    .object({
      to: z.string().trim().regex(HANDLE, 'phone number or email'),
      text: z.string().trim().min(1).max(2000),
      service: z.enum(['iMessage', 'SMS']).optional()
    })
    .strict()
  const recipient = (to: string): string => {
    const name = known.get(normHandle(to))
    return name ? `${name} (${to})` : to
  }
  const sendMessage: ToolDef<z.infer<typeof SendMessage>> = {
    name: 'send_message',
    description:
      'Send an iMessage (or SMS) through the Messages app. The recipient must come from find_contact or be a number the user said. The user must confirm the exact recipient and text.',
    category: 'write',
    input: SendMessage,
    // Read back recipient and exact text (brief). The audit log gets the recipient only.
    describe: (a) => `Send ${a.service ?? 'iMessage'} to ${recipient(a.to)}: "${a.text}"`,
    auditSummary: (a) => `Send ${a.service ?? 'iMessage'} to ${recipient(a.to)}`,
    check: (a, origin) =>
      recipientAllowed(a.to, known, origin) ? null : 'The recipient must be in Contacts (use find_contact) or be a number the user said in this request',
    run: async (a, signal) => {
      await osa('AppleScript', SCRIPTS.sendMessage, [a.to, a.text, a.service ?? 'iMessage'], signal)
      return { sent: true, to: recipient(a.to), note: 'Sent to Messages; delivery is not confirmed.' }
    }
  }

  return [createReminder, listReminders, completeReminder, createNote, appendNote, findContact, sendMessage] as unknown as ToolDef<never>[]
}

/** Spotify URIs only, e.g. spotify:track:4uLU6hMCjMI75M1A2tKUQC (validated before use). */
export const SPOTIFY_URI = /^spotify:(track|album|playlist|artist|episode|show):[A-Za-z0-9]{22}$/

const SpotifyArgs = z
  .object({
    command: z.enum(['play', 'pause', 'next', 'previous', 'volume', 'playUri', 'now']),
    volume: z.number().int().min(0).max(100).optional(),
    uri: z.string().regex(SPOTIFY_URI, 'a Spotify URI').optional()
  })
  .strict()
  .refine((a) => (a.command === 'volume') === (a.volume !== undefined) && (a.command === 'playUri') === (a.uri !== undefined), 'volume goes with "volume", uri with "playUri"')
type SpotifyArgs = z.infer<typeof SpotifyArgs>

/** One fixed Spotify tool (brief section 7). Playback needs no approval: it cannot change the account. */
export function spotifyTool(osa: Osa): ToolDef<never> {
  const tool: ToolDef<SpotifyArgs> = {
    name: 'spotify',
    description:
      'Control the Spotify desktop app: play, pause, next, previous, volume (0-100), playUri (a spotify: URI), now (what is playing). Opens Spotify if needed. Cannot search or change playlists.',
    category: 'prepare',
    input: SpotifyArgs,
    describe: (a) =>
      a.command === 'volume' ? `Spotify volume ${a.volume}` : a.command === 'playUri' ? `Spotify play ${a.uri}` : a.command === 'now' ? 'Spotify: what is playing' : `Spotify ${a.command}`,
    run: async (a, signal) =>
      JSON.parse(await osa('JavaScript', SCRIPTS.spotify, [a.command, a.command === 'volume' ? String(a.volume) : (a.uri ?? '')], signal))
  }
  return tool as unknown as ToolDef<never>
}

/** Words that show the owner asked about the clipboard in this request. */
const CLIPBOARD_WORDS = /\b(clipboard|copied|copy|paste|pasted)\b/i

/**
 * Clipboard only when asked (brief section 7). Without the owner asking in their own words
 * (typed, or the verified voice), Eva must ask first. Clipboard text is untrusted data.
 */
export const askedForClipboard = (o: Origin): boolean =>
  Boolean(o.request && CLIPBOARD_WORDS.test(o.request)) && (o.channel === 'text' || o.verified === true)

export function clipboardTools(clip: { read(): Promise<string>; write(text: string): Promise<void> }): ToolDef<never>[] {
  const Read = z.object({}).strict()
  const read: ToolDef<z.infer<typeof Read>> = {
    name: 'read_clipboard',
    description: 'Read the text the user copied. Only when the user asks about what they copied.',
    category: 'read',
    input: Read,
    describe: () => 'Read the clipboard',
    isSensitive: (_a, o) => !askedForClipboard(o),
    run: async () => {
      const text = await clip.read()
      return text ? { text: text.slice(0, 20000), truncated: text.length > 20000 } : { text: '', note: 'The clipboard has no text' }
    }
  }
  const Write = z.object({ text: z.string().min(1).max(50000) }).strict()
  const write: ToolDef<z.infer<typeof Write>> = {
    name: 'write_clipboard',
    description: 'Put text on the clipboard so the user can paste it. Only when the user asks.',
    category: 'prepare',
    input: Write,
    describe: (a) => `Copy ${a.text.length} characters to the clipboard`,
    preview: (a) => a.text,
    isSensitive: (_a, o) => !askedForClipboard(o),
    run: async (a) => {
      await clip.write(a.text)
      return { copied: a.text.length }
    }
  }
  return [read, write] as unknown as ToolDef<never>[]
}

/**
 * "Open Acme in Claude Code" (brief section 7): opens Terminal in an allowlisted project folder
 * and starts Claude Code. Nothing else: Eva never types into, reads or controls the session.
 */
export function claudeCodeTool(osa: Osa, home: string, cfg: { claudeBinary: string; projects: Record<string, string> }): ToolDef<never> {
  const names = Object.keys(cfg.projects)
  const find = (project: string): string | undefined => names.find((n) => n.toLowerCase() === project.trim().toLowerCase())
  const Args = z.object({ project: z.string().trim().min(1).max(60) }).strict()
  const tool: ToolDef<z.infer<typeof Args>> = {
    name: 'open_claude_code',
    description: `Open Terminal and start Claude Code in one of the user's allowlisted projects: ${names.join(', ')}. Nothing else.`,
    category: 'prepare',
    input: Args,
    describe: (a) => `Open ${find(a.project) ?? a.project} in Claude Code`,
    check: (a) => (find(a.project) ? null : `"${a.project}" is not on the Claude Code allowlist (config/launcher.json)`),
    run: async (a, signal) => {
      const name = find(a.project)!
      const folder = `${home}/${cfg.projects[name]}`
      await osa('AppleScript', SCRIPTS.claudeCode, [folder, cfg.claudeBinary], signal)
      return { opened: name, folder: `~/${cfg.projects[name]}` }
    }
  }
  return tool as unknown as ToolDef<never>
}

