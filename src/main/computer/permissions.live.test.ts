// Asks macOS to show EvaHelper's permission prompts (EVA_LIVE=1). Skipped in normal runs.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'vitest'
import { HelperClient } from './helper'

describe.skipIf(!process.env.EVA_PERMS)('EvaHelper permissions', () => {
  it('requests Accessibility and Screen Recording', async () => {
    const h = new HelperClient({ appPath: resolve(__dirname, '../../../helper/build/EvaHelper.app'), dataDir: mkdtempSync(join(tmpdir(), 'eh-')), blockedApps: [] })
    console.log('before', await h.call('requestPermissions'))
    await new Promise((r) => setTimeout(r, 3000))
    await h.stop()
  }, 30_000)
})
