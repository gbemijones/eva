import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { BlocklistConfig, loadJsonConfig } from '../config'
import { AuditLog, Gateway, type ToolDef } from '../security/gateway'
import { EvaBrowser, allowlisted, blockedReason, browserTools, isSecretField, isSubmitControl } from './browser'

const bl = loadJsonConfig(resolve(__dirname, '../../../config/blocklist.json'), BlocklistConfig)
const cfg = { allowlist: ['example.org'], maxReadChars: 12000 }
const TEXT = { channel: 'text' as const, verified: null }

describe('browser policy', () => {
  it('hard-blocks AI chat sites, banking, payment and checkout pages, and non-web addresses', () => {
    expect(blockedReason('https://chatgpt.com/', bl)).toContain('blocked for automation')
    expect(blockedReason('https://claude.ai/chat/1', bl)).toContain('blocked for automation')
    expect(blockedReason('https://www.gtbank.com/login', bl)).toContain('banking')
    expect(blockedReason('https://shop.example.org/checkout?step=2', bl)).toContain('checkout')
    expect(blockedReason('chrome://settings', bl)).toContain('only web pages')
    expect(blockedReason('file:///etc/passwd', bl)).toContain('only web pages')
    expect(blockedReason('https://example.org/contact', bl)).toBeNull()
  })

  it('allowlist matches the host and its subdomains only', () => {
    expect(allowlisted('https://example.org/x', cfg)).toBe(true)
    expect(allowlisted('https://www.example.org/x', cfg)).toBe(true)
    expect(allowlisted('https://example.org.evil.com/x', cfg)).toBe(false)
    expect(allowlisted('https://notexample.org/', cfg)).toBe(false)
  })

  it('recognises submit controls and secret fields in code', () => {
    const el = { tag: 'button', type: 'submit', autocomplete: '', inForm: true, text: 'Go' }
    expect(isSubmitControl(el, 'Go')).toBe(true)
    expect(isSubmitControl({ ...el, type: 'button' }, 'Next')).toBe(false)
    expect(isSubmitControl({ ...el, tag: 'a', type: '' }, 'Send message')).toBe(true)
    expect(isSecretField({ ...el, tag: 'input', type: 'password' })).toBe(true)
    expect(isSecretField({ ...el, tag: 'input', type: 'text', autocomplete: 'cc-number' })).toBe(true)
    expect(isSecretField({ ...el, tag: 'input', type: 'text' })).toBe(false)
  })
})

describe('browser tools in the gateway', () => {
  const setup = (url: string) => {
    const b = new EvaBrowser({ cfg, blocklist: bl, launch: async () => { throw new Error('no browser in unit tests') } })
    b.url = url
    const tools = browserTools(b, { cfg, blocklist: bl, launch: async () => { throw new Error('x') } })
    return { b, tools, gw: new Gateway(tools, new AuditLog(null), Date.now, 60_000) }
  }

  it('opening a page is allowed except on blocked sites', () => {
    const { gw } = setup('')
    expect(gw.review('browser_open', { url: 'https://news.example.com/' }, TEXT).kind).toBe('run')
    expect(gw.review('browser_open', { url: 'https://chatgpt.com/' }, TEXT)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('blocked') })
  })

  it('click and fill only on allowlisted sites; send-like clicks must go through submit', () => {
    expect(setup('https://other.com/').gw.review('browser_click', { ref: 'e3', label: 'Next' }, TEXT)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('allowlist') })
    const { gw } = setup('https://example.org/contact')
    expect(gw.review('browser_click', { ref: 'e3', label: 'Next' }, TEXT).kind).toBe('run')
    expect(gw.review('browser_fill', { ref: 'e4', label: 'Name', value: 'Ada' }, TEXT).kind).toBe('run')
    expect(gw.review('browser_click', { ref: 'e5', label: 'Send message' }, TEXT)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('browser_submit') })
  })

  it('submit is a Write naming the site and showing what was filled', () => {
    const { gw, b } = setup('https://example.org/contact')
    b.fills = [{ label: 'Name', value: 'Ada' }, { label: 'Message', value: 'Hello' }]
    expect(gw.review('browser_submit', { ref: 'e5', label: 'Send' }, TEXT)).toMatchObject({
      kind: 'confirm',
      approval: { summary: 'Submit on example.org: click "Send" with 2 filled fields', preview: 'Name: Ada\nMessage: Hello' }
    })
  })

  it('every browser tool schema converts to JSON Schema for Claude', () => {
    for (const t of setup('').tools) expect(() => z.toJSONSchema((t as unknown as ToolDef<unknown>).input), t.name).not.toThrow()
  })
})
