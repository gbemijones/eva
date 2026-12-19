// Live check of EvaHelper.app (EVA_LIVE=1). Skipped in normal runs.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { HelperClient } from './helper'

describe.skipIf(!process.env.EVA_LIVE)('EvaHelper, live', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eh-'))
  const h = new HelperClient({ appPath: resolve(__dirname, '../../../helper/build/EvaHelper.app'), dataDir: dir, blockedApps: ['Notes'] })
  afterAll(() => h.stop())

  it('starts with open, answers fixed commands, refuses unknown ones and blocked apps', async () => {
    const s = await h.call<{ accessibility: boolean; screenRecording: boolean }>('status')
    expect(typeof s.accessibility).toBe('boolean')
    const apps = await h.call<{ apps: Array<{ name: string; blocked: boolean }> }>('listApps')
    expect(apps.apps.length).toBeGreaterThan(0)
    await expect(h.call('run' as never)).rejects.toThrow('unknown command')
    await expect(h.call('openApp', { name: 'Notes' })).rejects.toThrow('blocked')
    console.log('permissions', s, 'apps', apps.apps.map((a) => a.name).join(', '))
  }, 30_000)
})
