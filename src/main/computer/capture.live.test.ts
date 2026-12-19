// Tries one in-memory window capture through EvaHelper (EVA_PERMS=1). Skipped in normal runs.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'vitest'
import { HelperClient } from './helper'

describe.skipIf(!process.env.EVA_PERMS)('EvaHelper capture', () => {
  it('captures the front window in memory', async () => {
    const h = new HelperClient({ appPath: resolve(__dirname, '../../../helper/build/EvaHelper.app'), dataDir: mkdtempSync(join(tmpdir(), 'eh-')), blockedApps: [] })
    console.log('status', await h.call('status'))
    try {
      const r = await h.call<{ app: string; width: number; png: string }>('captureWindow')
      console.log('capture', r.app, r.width, r.png.length)
    } catch (e) {
      console.log('capture error', (e as Error).message)
    }
    console.log('window', JSON.stringify(await h.call('readWindow').catch((e: Error) => e.message)).slice(0, 300))
    await h.stop()
  }, 30_000)
})
