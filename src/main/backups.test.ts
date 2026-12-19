import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ safeStorage: { encryptStringAsync: async (s: string) => Buffer.from(s) }, dialog: {} }))

describe('restore', () => {
  it('brings back config files in subfolders (persona) and never unknown files', async () => {
    const { Backups } = await import('./backups')
    const root = mkdtempSync(join(tmpdir(), 'eva-restore-'))
    const dataDir = join(root, 'data')
    const configDir = join(root, 'config')
    mkdirSync(join(dataDir, 'restore-pending', 'config', 'persona'), { recursive: true })
    mkdirSync(join(configDir, 'persona'), { recursive: true })
    writeFileSync(join(dataDir, 'restore-pending', 'config', 'persona', 'core.md'), 'restored core')
    writeFileSync(join(dataDir, 'restore-pending', 'config', 'eva.json'), '{"restored":true}')
    writeFileSync(join(dataDir, 'restore-pending', 'config', 'evil.sh'), 'rm -rf ~')
    const b = new Backups({ db: () => null, dataDir, configDir, voiceprintFile: join(dataDir, 'voiceprint.bin'), credentials: {} as never, notify: () => {} })
    expect(await b.applyPendingRestore()).toBe(true)
    expect(readFileSync(join(configDir, 'persona', 'core.md'), 'utf8')).toBe('restored core')
    expect(readFileSync(join(configDir, 'eva.json'), 'utf8')).toBe('{"restored":true}')
    expect(existsSync(join(configDir, 'evil.sh'))).toBe(false)
    expect(existsSync(join(dataDir, 'restore-pending'))).toBe(false)
  })
})
