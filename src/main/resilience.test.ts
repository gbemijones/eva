import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CrashLog } from './resilience'
import { DROPPED, OFFLINE, describeError, isNetworkDrop } from './ai/assistant'

describe('self-healing', () => {
  it('records failures owner-only, as message and short stack, and stays capped', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'eva-crash-')), 'crash.log')
    const log = new CrashLog(file)
    log.write('uncaughtException', new Error('boom'))
    log.write('unhandledRejection', 'plain reason')
    const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string; message: string })
    expect(lines.map((l) => [l.kind, l.message])).toEqual([
      ['uncaughtException', 'boom'],
      ['unhandledRejection', 'plain reason']
    ])
    expect(statSync(file).mode & 0o777).toBe(0o600)
    writeFileSync(file, `${'x'.repeat(300_000)}\n`, { mode: 0o600 })
    log.write('later', new Error('still logged'))
    expect(statSync(file).size).toBeLessThan(150_000)
    expect(readFileSync(file, 'utf8')).toContain('still logged')
  })

  it('offline answers say what still works and that nothing was queued', () => {
    expect(OFFLINE).toContain("I'm offline")
    expect(OFFLINE).toContain('nothing was queued')
  })
  it('a connection that drops mid-request gets a clear message, not "terminated"', () => {
    expect(describeError(new TypeError('terminated'), false)).toBe(DROPPED)
    expect(isNetworkDrop(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }))).toBe(true)
    expect(isNetworkDrop(new Error('Invalid arguments'))).toBe(false)
  })
})
