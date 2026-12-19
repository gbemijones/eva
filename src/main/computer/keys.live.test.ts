// Checks keyboard events from EvaHelper reach the front app (EVA_PERMS=1). Skipped in normal runs.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'vitest'
import { HelperClient } from './helper'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
describe.skipIf(!process.env.EVA_PERMS)('EvaHelper keys', () => {
  it('cmd+n opens a new TextEdit window', async () => {
    const h = new HelperClient({ appPath: resolve(__dirname, '../../../helper/build/EvaHelper.app'), dataDir: mkdtempSync(join(tmpdir(), 'eh-')), blockedApps: [] })
    await h.call('openApp', { name: 'TextEdit' })
    await wait(1200)
    const count = async () => (await h.call<{ windows: Array<{ app: string }> }>('listWindows')).windows.filter((w) => w.app === 'TextEdit').length
    const before = await count()
    await h.call('shortcut', { key: 'n', modifiers: ['cmd'] })
    await wait(1200)
    console.log('textedit windows', before, '->', await count())
    await h.call('menu', { titles: ['File', 'New'] })
    await wait(1200)
    console.log('after menu File > New', await count())
    await h.stop()
  }, 60_000)
})
