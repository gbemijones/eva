// Heads-ups (brief section 8): read-only alerts before calendar events and for new mail from VIP
// senders. Polls Google directly (no Claude calls, no cost). Announces only: it holds no tool,
// cannot draft, send or change anything. Silent in quiet hours, on do-not-disturb and while muted.
import type { RoutinesConfig } from '../config'

export type Upcoming = { id: string; title: string; startMs: number }
export type VipMail = { id: string; from: string; subject: string }

export type HeadsUpDeps = {
  cfg: RoutinesConfig['headsUps']
  /** Google connected and not expired. */
  connected(): boolean
  /** Timed events starting between the two instants (all-day events excluded). */
  upcoming(fromMs: number, toMs: number): Promise<Upcoming[]>
  vipUnread(): Promise<VipMail[]>
  /** Shows the line and speaks it if Eva is idle. */
  announce(text: string): void
  silenced(): boolean // muted or do-not-disturb
  now(): number
  timeText(ms: number): string
  trace?(line: string): void
}

const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))

/** Inside quiet hours; a window like 22:00-07:00 crosses midnight. */
export function inQuietHours(q: RoutinesConfig['headsUps']['quietHours'], d: Date): boolean {
  if (!q) return false
  const m = d.getHours() * 60 + d.getMinutes()
  const [a, b] = [minutesOf(q.start), minutesOf(q.end)]
  return a <= b ? m >= a && m < b : m >= a || m < b
}

/** "Ana Obi <ana@x.com>" -> "Ana Obi". */
const senderName = (from: string): string => from.replace(/<[^>]*>/, '').replace(/"/g, '').trim() || from

export class HeadsUp {
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly scheduled = new Map<string, ReturnType<typeof setTimeout>>()
  private seenMail: Set<string> | null = null // null until the first poll: existing mail is not announced

  constructor(private readonly d: HeadsUpDeps) {}

  start(): void {
    if (!this.d.cfg.enabled || this.timer) return
    void this.poll()
    this.timer = setInterval(() => void this.poll(), this.d.cfg.pollMinutes * 60_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const t of this.scheduled.values()) clearTimeout(t)
    this.scheduled.clear()
  }

  private quiet(): boolean {
    return this.d.silenced() || inQuietHours(this.d.cfg.quietHours, new Date(this.d.now()))
  }

  private say(text: string): void {
    if (this.quiet()) return this.d.trace?.('[heads-up] silenced')
    this.d.announce(text)
  }

  async poll(): Promise<void> {
    if (!this.d.connected()) return
    try {
      await this.pollCalendar()
      await this.pollMail()
    } catch (err) {
      this.d.trace?.(`[heads-up] poll failed: ${(err as Error).message}`) // try again next poll
    }
  }

  private async pollCalendar(): Promise<void> {
    const now = this.d.now()
    const lead = this.d.cfg.minutesBefore * 60_000
    const window = lead + this.d.cfg.pollMinutes * 60_000 + 60_000
    for (const e of await this.d.upcoming(now, now + window)) {
      const key = `${e.id}@${e.startMs}`
      if (this.scheduled.has(key) || e.startMs <= now) continue
      const text = `Heads-up: ${e.title} at ${this.d.timeText(e.startMs)}.`
      this.scheduled.set(key, setTimeout(() => this.say(text), Math.max(0, e.startMs - lead - now)))
    }
    for (const [key, t] of this.scheduled) {
      if (Number(key.slice(key.lastIndexOf('@') + 1)) < now - 3_600_000) {
        clearTimeout(t)
        this.scheduled.delete(key)
      }
    }
  }

  private async pollMail(): Promise<void> {
    if (!this.d.cfg.vipSenders.length) return
    const mail = await this.d.vipUnread()
    const first = this.seenMail === null
    this.seenMail ??= new Set()
    for (const m of mail) {
      if (this.seenMail.has(m.id)) continue
      this.seenMail.add(m.id)
      if (!first) this.say(`Email from ${senderName(m.from)}: ${m.subject || '(no subject)'}.`)
    }
  }
}
