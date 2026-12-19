// Client for EvaHelper.app (Milestone 7). Eva starts the helper with `open` (so macOS gives the
// Accessibility and Screen Recording grants to the helper, not to Eva), hands it a one-time token
// through an owner-only file, and talks to it over an owner-only Unix socket. Only the fixed
// commands below exist; arguments are plain JSON values the helper validates again.
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'

export type HelperCommand =
  | 'status'
  | 'requestPermissions'
  | 'setBlockedApps'
  | 'listApps'
  | 'listWindows'
  | 'frontmost'
  | 'openApp'
  | 'focusApp'
  | 'quitApp'
  | 'readWindow'
  | 'press'
  | 'focusElement'
  | 'menu'
  | 'typeText'
  | 'shortcut'
  | 'focusedField'
  | 'selectedText'
  | 'captureWindow'
  | 'authenticate'
  | 'shutdown'

export interface Helper {
  call<T = Record<string, unknown>>(cmd: HelperCommand, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

export class HelperClient implements Helper {
  private socket: Socket | null = null
  private starting: Promise<void> | null = null
  private token = ''
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private buffer = ''

  constructor(private readonly d: { appPath: string; dataDir: string; blockedApps: string[] }) {}

  private get socketPath(): string {
    return join(this.d.dataDir, 'helper.sock')
  }

  private async start(): Promise<void> {
    if (!existsSync(this.d.appPath)) throw new Error('EvaHelper.app is not built. Run scripts/build-helper.sh.')
    this.token = randomBytes(32).toString('hex')
    const tokenFile = join(this.d.dataDir, `helper-token-${process.pid}`)
    writeFileSync(tokenFile, this.token, { mode: 0o600 })
    if (existsSync(this.socketPath)) unlinkSync(this.socketPath)
    await new Promise<void>((resolve, reject) =>
      execFile('/usr/bin/open', ['-g', '-n', '-a', this.d.appPath, '--args', '--socket', this.socketPath, '--token-file', tokenFile], { timeout: 15_000 }, (e) =>
        e ? reject(new Error(`Could not start EvaHelper: ${e.message}`)) : resolve()
      )
    )
    for (let i = 0; i < 50 && !existsSync(this.socketPath); i++) await new Promise((r) => setTimeout(r, 100))
    if (!existsSync(this.socketPath)) throw new Error('EvaHelper did not start')
    await new Promise<void>((resolve, reject) => {
      const s = connect(this.socketPath, () => resolve())
      s.once('error', reject)
      s.setEncoding('utf8')
      s.on('data', (chunk: string) => this.onData(chunk))
      s.on('close', () => this.onClose())
      this.socket = s
    })
    await this.send('setBlockedApps', { names: this.d.blockedApps }, 5000)
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    let nl: number
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl)
      this.buffer = this.buffer.slice(nl + 1)
      let msg: { id?: number; ok?: boolean; result?: unknown; error?: string }
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      const p = msg.id !== undefined ? this.pending.get(msg.id) : undefined
      if (!p) continue
      this.pending.delete(msg.id!)
      clearTimeout(p.timer)
      if (msg.ok) p.resolve(msg.result)
      else p.reject(new Error(msg.error ?? 'EvaHelper failed'))
    }
  }

  private onClose(): void {
    this.socket = null
    this.buffer = ''
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error('EvaHelper stopped'))
      this.pending.delete(id)
    }
  }

  private send<T>(cmd: HelperCommand, args: Record<string, unknown>, timeoutMs: number): Promise<T> {
    const s = this.socket
    if (!s) return Promise.reject(new Error('EvaHelper is not running'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`EvaHelper did not answer (${cmd})`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      s.write(`${JSON.stringify({ id, token: this.token, cmd, args })}\n`)
    })
  }

  /** Starts the helper on first use (and again if it stopped). */
  async call<T = Record<string, unknown>>(cmd: HelperCommand, args: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    if (!this.socket) {
      this.starting ??= this.start().finally(() => (this.starting = null))
      await this.starting
    }
    return this.send<T>(cmd, args, timeoutMs)
  }

  async stop(): Promise<void> {
    if (this.socket) await this.send('shutdown', {}, 2000).catch(() => {})
    this.socket?.destroy()
  }
}
