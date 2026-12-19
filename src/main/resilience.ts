// Self-healing (Milestone 8): failures are logged (message and stack only, never content or
// secrets) and Eva keeps running. A crashed or frozen window is reloaded; an uncaught error in
// main is recorded instead of killing the app. The log is owner-only and capped.
import { appendFileSync, chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import type { BrowserWindow } from 'electron'

const MAX_BYTES = 200_000

export class CrashLog {
  constructor(private readonly file: string) {}

  write(kind: string, err: unknown): void {
    const e = err instanceof Error ? err : new Error(String(err))
    const entry = { ts: new Date().toISOString(), kind, message: e.message.slice(0, 500), stack: (e.stack ?? '').split('\n').slice(1, 8).join('\n') }
    try {
      if (existsSync(this.file) && statSync(this.file).size > MAX_BYTES) {
        const keep = readFileSync(this.file, 'utf8').slice(-MAX_BYTES / 2)
        writeFileSync(this.file, keep.slice(keep.indexOf('\n') + 1), { mode: 0o600 })
      }
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
      chmodSync(this.file, 0o600)
    } catch {
      // logging must never become the next crash
    }
  }
}

/** Main-process errors are recorded; Eva stays up. */
export function guardProcess(log: CrashLog): void {
  process.on('uncaughtException', (err) => {
    log.write('uncaughtException', err)
    console.error(`[eva] uncaught: ${err.message}`)
  })
  process.on('unhandledRejection', (reason) => {
    log.write('unhandledRejection', reason)
    console.error(`[eva] unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`)
  })
}

/** Reloads the window when its renderer crashes or stays frozen. */
export function guardWindow(win: BrowserWindow, log: CrashLog, onReload: () => void): void {
  let frozen: ReturnType<typeof setTimeout> | null = null
  win.webContents.on('render-process-gone', (_e, details) => {
    log.write('render-process-gone', new Error(`${details.reason} (exit ${details.exitCode})`))
    if (details.reason === 'clean-exit') return
    setTimeout(() => {
      if (!win.isDestroyed()) {
        win.webContents.reload()
        onReload()
      }
    }, 1000)
  })
  win.on('unresponsive', () => {
    frozen ??= setTimeout(() => {
      frozen = null
      log.write('unresponsive', new Error('window frozen for 15 s; reloading'))
      if (!win.isDestroyed()) {
        win.webContents.forcefullyCrashRenderer()
        win.webContents.reload()
        onReload()
      }
    }, 15_000)
  })
  win.on('responsive', () => {
    if (frozen) clearTimeout(frozen)
    frozen = null
  })
}
