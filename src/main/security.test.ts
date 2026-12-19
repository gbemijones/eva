import { describe, expect, it } from 'vitest'
import { APP_URL, CSP, DEV_CSP, WEB_PREFERENCES, isTrustedSenderUrl, resolveAppPath } from './security'

describe('WEB_PREFERENCES', () => {
  it('locks the renderer down', () => {
    expect(WEB_PREFERENCES).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false
    })
  })
})

describe('CSP', () => {
  it('production policy has no inline, eval or remote sources', () => {
    expect(CSP).toContain("default-src 'none'")
    expect(CSP).toContain("script-src 'self'")
    expect(CSP).not.toMatch(/unsafe-inline|unsafe-eval|https?:|ws:|\*/)
  })

  it('dev policy only adds what the Vite dev server needs', () => {
    expect(DEV_CSP).toContain('ws://localhost:*')
    expect(DEV_CSP).not.toContain('unsafe-eval')
  })
})

describe('isTrustedSenderUrl', () => {
  const prod = APP_URL
  const dev = 'http://localhost:5173'

  it('accepts Eva’s own page', () => {
    expect(isTrustedSenderUrl(prod, prod)).toBe(true)
    expect(isTrustedSenderUrl('eva://app/other#x', prod)).toBe(true)
    expect(isTrustedSenderUrl('http://localhost:5173/', dev)).toBe(true)
  })

  it('rejects everything else', () => {
    expect(isTrustedSenderUrl('file:///Users/me/Downloads/evil.html', prod)).toBe(false)
    expect(isTrustedSenderUrl('evil://app/index.html', prod)).toBe(false)
    expect(isTrustedSenderUrl('eva://other/index.html', prod)).toBe(false)
    expect(isTrustedSenderUrl('https://evil.example', prod)).toBe(false)
    expect(isTrustedSenderUrl('http://localhost:5174/', dev)).toBe(false)
    expect(isTrustedSenderUrl('https://localhost:5173/', dev)).toBe(false)
    expect(isTrustedSenderUrl(prod, dev)).toBe(false)
    expect(isTrustedSenderUrl('', prod)).toBe(false)
    expect(isTrustedSenderUrl('not a url', prod)).toBe(false)
    expect(isTrustedSenderUrl('about:blank', prod)).toBe(false)
    expect(isTrustedSenderUrl('data:text/html,hi', prod)).toBe(false)
  })
})

describe('resolveAppPath', () => {
  const root = '/Users/me/eva/out/renderer'

  it('maps eva://app paths inside the renderer folder', () => {
    expect(resolveAppPath('eva://app/index.html', root)).toBe(`${root}/index.html`)
    expect(resolveAppPath('eva://app/assets/index-1.js?v=2', root)).toBe(`${root}/assets/index-1.js`)
  })

  it('never escapes the renderer folder', () => {
    // The URL parser collapses dot segments (plain or %2e) before we see them.
    for (const url of [
      'eva://app/../secret',
      'eva://app/assets/%2e%2e/%2e%2e/../secret',
      'eva://app/assets/..%2f..%2fsecret',
      'eva://app/%2e%2e%2f%2e%2e%2fetc%2fpasswd'
    ]) {
      const out = resolveAppPath(url, root)
      expect(out === null || out.startsWith(`${root}/`), `${url} -> ${out}`).toBe(true)
    }
  })

  it('rejects encoded traversal, other hosts, other schemes and junk', () => {
    for (const bad of [
      'eva://app/%2e%2e%2fsecret',
      'eva://app/assets/..%2f..%2fsecret',
      'eva://app/a%00b',
      'eva://app/%E0%A4%A',
      'eva://app/',
      'eva://other/index.html',
      'file:///etc/passwd',
      'not a url'
    ]) {
      expect(resolveAppPath(bad, root), bad).toBeNull()
    }
  })
})
