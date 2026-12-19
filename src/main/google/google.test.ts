import { describe, expect, it, vi } from 'vitest'
import type { gmail_v1 } from 'googleapis'
import { AuditLog, Gateway, type ToolDef } from '../security/gateway'
import { GoogleAuth, NotConnectedError, SCOPES, type GoogleAuthDeps, type OAuthClient } from './auth'
import { bodyText, buildRaw, gmailTools } from './gmail'

const CLIENT = { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-test' }

/** Fake Google: the "browser" calls the loopback redirect with a code and the given state. */
function setup(opts: { mayStore?: boolean; state?: (real: string) => string; now?: Date; browserOpens?: string[] } = {}) {
  const store = new Map<string, string>()
  const seen: { authOpts?: Record<string, unknown>; verifier?: string; redirect?: string } = {}
  let now = opts.now ?? new Date('2026-11-23T12:00:00Z')
  const makeClient = (_c: unknown, redirectUri?: string): OAuthClient => {
    if (redirectUri) seen.redirect = redirectUri
    return {
      generateCodeVerifierAsync: async () => ({ codeVerifier: 'v'.repeat(43), codeChallenge: 'challenge' }),
      generateAuthUrl: (o: Record<string, unknown>) => {
        seen.authOpts = o
        return `https://accounts.google.com/o/oauth2/v2/auth?state=${o.state as string}`
      },
      getToken: async (o: { code: string; codeVerifier: string }) => {
        seen.verifier = o.codeVerifier
        expect(o.code).toBe('the-code')
        return { tokens: { refresh_token: '1//refresh', scope: SCOPES.map((s) => s.scope).join(' ') } }
      },
      setCredentials: () => {},
      on: () => {}
    } as unknown as OAuthClient
  }
  const changes: unknown[] = []
  const deps: GoogleAuthDeps = {
    secrets: { save: async (n, v) => void store.set(n, v), load: async (n) => store.get(n) ?? null },
    mayStore: async () => opts.mayStore ?? true,
    askClient: async () => CLIENT,
    confirmScopes: async () => true,
    openExternal: async (url) => {
      if (opts.browserOpens) return void opts.browserOpens.push(url) // the "user" has not signed in yet
      const real = new URL(url).searchParams.get('state')!
      await fetch(`${seen.redirect}/?code=the-code&state=${opts.state ? opts.state(real) : real}`)
    },
    makeClient,
    accountEmail: async () => 'eva.test@gmail.com',
    now: () => now,
    changed: (i) => changes.push(i)
  }
  return { auth: new GoogleAuth(deps), store, seen, changes, advance: (days: number) => (now = new Date(now.getTime() + days * 86_400_000)) }
}

describe('google sign-in', () => {
  it('loopback + PKCE flow stores the refresh token encrypted and reports the account', async () => {
    const t = setup()
    const msg = await t.auth.connect()
    expect(msg).toContain('connected as eva.test@gmail.com')
    expect(t.seen.redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(t.seen.authOpts).toMatchObject({ access_type: 'offline', code_challenge_method: 'S256', code_challenge: 'challenge' })
    expect(t.seen.authOpts!.scope).toEqual(SCOPES.map((s) => s.scope))
    expect(t.seen.verifier).toBe('v'.repeat(43))
    expect(JSON.parse(t.store.get('google-token')!)).toMatchObject({ refreshToken: '1//refresh', email: 'eva.test@gmail.com' })
    expect(JSON.parse(t.store.get('google-client')!)).toEqual(CLIENT)
    expect(t.auth.info()).toMatchObject({ connected: true, expired: false, expiresAt: '2026-11-30T12:00:00.000Z' })
  })

  it('stores nothing when FileVault is off and the user cancels the warning', async () => {
    const t = setup({ mayStore: false })
    expect(await t.auth.connect()).toContain('FileVault')
    expect(t.store.size).toBe(0)
  })

  it('a redirect with the wrong state is rejected and nothing is stored', async () => {
    const t = setup({ state: () => 'forged' })
    expect(await t.auth.connect()).toContain('did not finish')
    expect(t.store.has('google-token')).toBe(false)
  })

  it('expires after 7 days in testing mode, and invalid_grant forces a reconnect', async () => {
    const t = setup()
    await t.auth.connect()
    expect(() => t.auth.api()).not.toThrow()
    t.advance(7)
    expect(() => t.auth.api()).toThrow(NotConnectedError)
    const t2 = setup()
    await t2.auth.connect()
    await expect(t2.auth.guard(async () => Promise.reject(new Error('invalid_grant: Token has been expired or revoked.')))).rejects.toThrow('Reconnect Google')
    expect(t2.auth.info().expired).toBe(true)
  })

  it('a second click while waiting for the browser reopens the sign-in page', async () => {
    const opens: string[] = []
    const t = setup({ browserOpens: opens })
    const first = t.auth.connect()
    await vi.waitFor(() => expect(opens).toHaveLength(1))
    expect(await t.auth.connect()).toContain('opened Google sign-in in your browser again')
    expect(opens[1]).toBe(opens[0])
    const state = new URL(opens[0]!).searchParams.get('state')
    await fetch(`${t.seen.redirect}/?code=the-code&state=${state}`)
    expect(await first).toContain('connected as')
  })

  it('not connected: a plain reason, no crash', () => {
    expect(() => setup().auth.api()).toThrow('Connect Google')
  })
})

describe('gmail tools', () => {
  const b64 = (s: string): string => Buffer.from(s).toString('base64url')

  it('builds a valid plain-text message with encoded subject and reply headers', () => {
    const raw = Buffer.from(buildRaw({ to: ['a@x.com'], subject: 'Café plan', body: 'Hi Ana', inReplyTo: '<m1@x>', references: '<m0@x>' }), 'base64url').toString()
    expect(raw).toContain('To: a@x.com\r\n')
    expect(raw).toContain('Subject: =?UTF-8?B?')
    expect(raw).toContain('In-Reply-To: <m1@x>\r\nReferences: <m0@x> <m1@x>')
    expect(Buffer.from(raw.split('\r\n\r\n')[1]!, 'base64').toString()).toBe('Hi Ana')
  })

  it('reads plain text, falls back to html without tags', () => {
    expect(bodyText({ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: b64('plain') } }] })).toBe('plain')
    expect(bodyText({ mimeType: 'text/html', body: { data: b64('<p>Hi&nbsp;<b>there</b></p><script>x()</script>') } })).toBe('Hi there')
  })

  function fakeGmail() {
    const calls: string[] = []
    const g = {
      users: {
        messages: {
          list: async () => ({ data: { messages: [{ id: 'abc12345' }] } }),
          get: async (p: { id: string; format: string }) => {
            calls.push(`get:${p.format}`)
            return {
              data: {
                id: p.id,
                threadId: 't1',
                labelIds: ['UNREAD'],
                snippet: 'snip',
                payload: { headers: [{ name: 'From', value: 'Ana <ana@x.com>' }, { name: 'Subject', value: 'Hello' }, { name: 'Message-ID', value: '<m1@x>' }], mimeType: 'text/plain', body: { data: b64('Body') } }
              }
            }
          }
        },
        drafts: {
          create: async (p: { requestBody: { message: { raw: string; threadId?: string } } }) => {
            calls.push(`create:${p.requestBody.message.threadId}`)
            return { data: { id: 'd1' } }
          },
          get: async () => {
            calls.push('verify')
            return { data: { id: 'd1' } }
          }
        }
      }
    } as unknown as gmail_v1.Gmail
    return { g, calls }
  }

  it('search and read are Read tools; a draft is shown in full and confirmed first', async () => {
    const { g, calls } = fakeGmail()
    const tools = gmailTools({ gmail: () => g, guard: (fn) => fn() })
    expect(tools.map((t) => t.name).sort()).toEqual(['create_email_draft', 'read_email', 'search_email', 'send_email']) // no delete, label, archive or mark-read tool
    const gw = new Gateway(tools, new AuditLog(null), Date.now, 60_000)
    const origin = { channel: 'text' as const, verified: null }
    expect(gw.review('search_email', { query: 'from:ana' }, origin).kind).toBe('run')
    const draft = gw.review('create_email_draft', { to: ['ana@x.com'], subject: 'Re: Hello', body: 'Thanks!', replyToId: 'abc12345' }, origin)
    expect(draft.kind).toBe('confirm')
    if (draft.kind === 'confirm') expect(draft.approval.preview).toBe('To: ana@x.com\nSubject: Re: Hello\n\nThanks!')
    // Header injection through the subject is refused before anything runs.
    expect(gw.review('create_email_draft', { to: ['ana@x.com'], subject: 'Hi\r\nBcc: evil@x.com', body: 'x' }, origin).kind).toBe('reject')
    const run = (tools.find((t) => t.name === 'create_email_draft') as unknown as ToolDef<Record<string, unknown>>).run
    expect(await run({ to: ['ana@x.com'], subject: 'Re: Hello', body: 'Thanks!', replyToId: 'abc12345' }, new AbortController().signal)).toMatchObject({ saved: true })
    expect(calls).toEqual(['get:metadata', 'create:t1', 'verify'])
    const search = (tools.find((t) => t.name === 'search_email') as unknown as ToolDef<Record<string, unknown>>).run
    expect(await search({ query: 'x' }, new AbortController().signal)).toMatchObject({ messages: [{ from: 'Ana <ana@x.com>', subject: 'Hello', unread: true }] })
  })
})
