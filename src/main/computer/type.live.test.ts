// Diagnoses typing through EvaHelper into TextEdit (EVA_PERMS=1). Skipped in normal runs.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'vitest'
import { HelperClient } from './helper'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
describe.skipIf(!process.env.EVA_PERMS)('EvaHelper typing', () => {
  it('types into a new TextEdit document', async () => {
    const h = new HelperClient({ appPath: resolve(__dirname, '../../../helper/build/EvaHelper.app'), dataDir: mkdtempSync(join(tmpdir(), 'eh-')), blockedApps: [] })
    console.log('status', await h.call('status'))
    console.log('open', await h.call('openApp', { name: 'TextEdit' }))
    await wait(1500)
    console.log('front', await h.call('frontmost'))
    console.log('new', await h.call('shortcut', { key: 'n', modifiers: ['cmd'] }))
    await wait(1200)
    console.log('front', await h.call('frontmost'), 'field', await h.call('focusedField').catch((e: Error) => e.message))
    console.log('type', await h.call('typeText', { text: 'Hello from Eva' }))
    await wait(800)
    const w = await h.call<{ elements: Array<{ role: string; value?: string }> }>('readWindow')
    console.log('textarea', JSON.stringify(w.elements.filter((e) => e.role === 'AXTextArea')))
    await h.stop()
  }, 60_000)
})
