import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type Anthropic from '@anthropic-ai/sdk'
import { AuditLog, Gateway, type Origin, type ToolDef } from '../security/gateway'
import { computerTools, stepText } from './computer'
import type { Helper, HelperCommand } from './helper'
import { dropImages } from '../ai/claude'
import { detectDictation } from '../ai/feedback'

const TEXT: Origin = { channel: 'text', verified: null }
const signal = new AbortController().signal

function setup(fail?: HelperCommand) {
  const calls: Array<[HelperCommand, unknown]> = []
  const acting: boolean[] = []
  const helper: Helper = {
    call: (async (cmd: HelperCommand, args?: Record<string, unknown>) => {
      calls.push([cmd, args])
      if (cmd === fail) throw new Error('the element changed since Eva read the window; nothing was done')
      if (cmd === 'readWindow') return { app: 'TextEdit', window: 'Untitled', elements: [{ path: '0.1', role: 'AXButton', label: 'Bold' }] }
      if (cmd === 'captureWindow') return { app: 'TextEdit', width: 10, height: 10, png: 'iVBOR' }
      if (cmd === 'focusedField') return { secure: false, role: 'AXTextArea' }
      return { ok: true }
    }) as Helper['call']
  }
  const tools = computerTools({ helper, blockedApps: ['Terminal', 'System Settings'], acting: (on) => acting.push(on) })
  const gw = new Gateway(tools, new AuditLog(null), Date.now, 60_000)
  const run = (name: string, args: unknown) => (tools.find((t) => t.name === name) as unknown as ToolDef<unknown>).run(args, signal)
  return { gw, run, calls, acting, tools }
}

describe('computer control', () => {
  it('opening or focusing an app needs no approval; blocked apps are refused', () => {
    const { gw } = setup()
    expect(gw.review('computer_open_app', { app: 'TextEdit' }, TEXT).kind).toBe('run')
    expect(gw.review('computer_focus_app', { app: 'TextEdit' }, TEXT).kind).toBe('run')
    expect(gw.review('computer_open_app', { app: 'terminal' }, TEXT)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('blocked') })
  })

  it('clicking, typing, shortcuts and quitting need approval', () => {
    const { gw } = setup()
    expect(gw.review('computer_quit_app', { app: 'TextEdit' }, TEXT).kind).toBe('confirm')
    expect(gw.review('computer_type', { text: 'Hello' }, TEXT)).toMatchObject({ kind: 'confirm', approval: { preview: 'Hello' } })
    expect(gw.review('computer_shortcut', { key: 'n', modifiers: ['cmd'] }, TEXT)).toMatchObject({ kind: 'confirm', approval: { summary: 'Press cmd+n' } })
    expect(gw.review('computer_menu', { titles: ['File', 'New'] }, TEXT)).toMatchObject({ kind: 'confirm', approval: { summary: 'Choose menu File > New' } })
  })

  it('a click must target an element from the last window read, shown by its label, and is re-read after', async () => {
    const t = setup()
    expect(t.gw.review('computer_click', { path: '0.1' }, TEXT)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('computer_read_window') })
    await t.run('computer_read_window', {})
    expect(t.gw.review('computer_click', { path: '0.1' }, TEXT)).toMatchObject({ kind: 'confirm', approval: { summary: 'In TextEdit: click button "Bold"' } })
    expect(await t.run('computer_click', { path: '0.1' })).toMatchObject({ done: { ok: true }, windowNow: { app: 'TextEdit' } })
    expect(t.calls.find(([c]) => c === 'press')![1]).toEqual({ path: '0.1', role: 'AXButton', label: 'Bold' })
    expect(t.acting).toEqual([true, false])
  })

  it('a plan is approved once as exact steps, and stops at the first failing step', async () => {
    const steps = [
      { action: 'open_app', app: 'TextEdit' },
      { action: 'shortcut', key: 'n', modifiers: ['cmd'] },
      { action: 'type', text: 'Hello Eva' },
      { action: 'click', path: '0.1', role: 'AXButton', label: 'Bold' }
    ]
    const ok = setup()
    expect(ok.gw.review('computer_plan', { goal: 'Write a note in TextEdit', steps }, TEXT)).toMatchObject({
      kind: 'confirm',
      approval: { summary: 'Write a note in TextEdit (4 steps)', preview: '1. Open TextEdit\n2. Press cmd+n\n3. Type "Hello Eva"\n4. Click button "Bold"' }
    })
    expect(ok.gw.review('computer_plan', { goal: 'x y z', steps: [{ action: 'open_app', app: 'Terminal' }, steps[1]] }, TEXT).kind).toBe('reject')
    const bad = setup('press')
    await expect(bad.run('computer_plan', { goal: 'x', steps })).rejects.toThrow('Stopped at step 4 (Click button "Bold")')
    expect(bad.calls.map(([c]) => c)).toEqual(['openApp', 'shortcut', 'typeText', 'press'])
    expect(stepText({ action: 'wait', seconds: 1 })).toBe('Wait 1 s')
  }, 10_000)

  it("dictation types the owner's own verified words without approval; anything else is approved", () => {
    const { gw } = setup()
    const request = 'type this into Slack: running ten minutes late'
    expect(gw.review('dictate', { text: 'running ten minutes late', app: 'Slack' }, { ...TEXT, request }).kind).toBe('run')
    expect(gw.review('dictate', { text: 'running ten minutes late', app: 'Slack' }, { channel: 'voice', verified: false, request }).kind).toBe('confirm')
    expect(gw.review('dictate', { text: 'Sorry, running late, back soon!', app: 'Slack' }, { ...TEXT, request }).kind).toBe('confirm')
    expect(detectDictation('Eva, start dictation')).toBe('start')
    expect(detectDictation('stop dictation')).toBe('stop')
    expect(detectDictation('how does dictation work')).toBeNull()
  })

  it('a window capture goes to Claude for this request only', async () => {
    const r = (await setup().run('computer_capture_window', {})) as { __image: { data: string } }
    expect(r.__image.data).toBe('iVBOR')
    const history: Anthropic.MessageParam[] = [
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } }, { type: 'text', text: 'x' }] }] }
    ]
    expect(JSON.stringify(dropImages(history))).not.toContain('iVBOR')
    expect(JSON.stringify(dropImages(history))).toContain('[window capture removed after use]')
  })

  it('every computer tool schema converts to JSON Schema for Claude', () => {
    for (const t of setup().tools) expect(() => z.toJSONSchema((t as unknown as ToolDef<unknown>).input), t.name).not.toThrow()
  })
})
