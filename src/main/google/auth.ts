// Google sign-in (brief section 7): Eva's own OAuth desktop client, loopback redirect on
// 127.0.0.1 with PKCE (S256), the flow Google recommends for desktop apps. The refresh token is
// stored encrypted with safeStorage (Credentials). The app stays in OAuth testing mode, where
// Google expires refresh tokens with these scopes after 7 days, so Eva tracks the date and asks
// for a reconnect. With FileVault off, accounts connect only after the user accepts a warning.
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Auth } from 'googleapis'
import { auth as googleAuth } from 'googleapis/build/src/apis/gmail'

/** Owner-approved scopes (Milestone 0 decision 8), with what each technically permits. */
export const SCOPES: Array<{ scope: string; why: string }> = [
  { scope: 'https://www.googleapis.com/auth/gmail.readonly', why: 'Gmail: search and read your email. Cannot change or delete anything.' },
  { scope: 'https://www.googleapis.com/auth/gmail.compose', why: 'Gmail: create drafts and send. Google also lets this scope send; Eva sends only after your confirmation.' },
  { scope: 'https://www.googleapis.com/auth/calendar.events', why: 'Calendar: read events; create, change or delete them only after your confirmation.' },
  { scope: 'https://www.googleapis.com/auth/drive.readonly', why: 'Drive: search and read all your files (Google calls this restricted). Cannot change, share or delete.' },
  { scope: 'https://www.googleapis.com/auth/documents', why: 'Docs: create new Google Docs; edit existing ones only after your confirmation.' },
  { scope: 'https://www.googleapis.com/auth/spreadsheets', why: 'Sheets: read sheets, create new ones, change existing ones only after your confirmation.' }
]

/**
 * Testing-mode refresh tokens for these scopes expire after 7 days (Google OAuth docs, verified 2026-11-26).
 * Only a hint for the UI: Personal-mode or published projects may differ, and Google's invalid_grant is the real signal.
 */
export const TOKEN_DAYS = 7
const DAY_MS = 86_400_000
const CONNECT_TIMEOUT_MS = 5 * 60_000

export type GoogleInfo = { connected: boolean; email?: string; expiresAt?: string; expired?: boolean; missingScopes?: string[] }

type ClientSecret = { clientId: string; clientSecret: string }
type StoredToken = { refreshToken: string; scopes: string[]; obtainedAt: string; email?: string }

export type SecretStore = {
  save(name: 'google-client' | 'google-token', value: string): Promise<void>
  load(name: 'google-client' | 'google-token'): Promise<string | null>
}

/** The parts of OAuth2Client Eva uses, so tests can pass a fake. */
export type OAuthClient = Pick<Auth.OAuth2Client, 'generateAuthUrl' | 'generateCodeVerifierAsync' | 'getToken' | 'setCredentials' | 'on'>

export type GoogleAuthDeps = {
  secrets: SecretStore
  /** Credentials.mayStore: FileVault on, or the user accepted the warning. */
  mayStore(): Promise<boolean>
  /** Native dialogs from main. Client ID and secret never pass through the renderer. */
  askClient(): Promise<ClientSecret | null>
  confirmScopes(text: string): Promise<boolean>
  openExternal(url: string): Promise<void>
  makeClient(c: ClientSecret, redirectUri?: string): OAuthClient
  /** Reads the account's email with a fresh client (Gmail getProfile). */
  accountEmail(client: OAuthClient): Promise<string | undefined>
  now(): Date
  changed(info: GoogleInfo): void
}

export const looksLikeClientId = (s: string): boolean => /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(s.trim())

export class NotConnectedError extends Error {}

export class GoogleAuth {
  private client: OAuthClient | null = null
  private token: StoredToken | null = null
  private expired = false
  private connecting = false
  /** Google's sign-in page while Eva waits for the browser; a second click reopens it. */
  private pendingUrl: string | null = null

  constructor(private readonly d: GoogleAuthDeps) {}

  /** Loads a stored connection at startup. */
  async start(): Promise<void> {
    const [c, t] = await Promise.all([this.d.secrets.load('google-client'), this.d.secrets.load('google-token')])
    if (c && t) {
      this.token = JSON.parse(t) as StoredToken
      this.client = this.build(JSON.parse(c) as ClientSecret)
    }
    this.d.changed(this.info())
  }

  info(): GoogleInfo {
    if (!this.token) return { connected: false }
    const expiresAt = new Date(new Date(this.token.obtainedAt).getTime() + TOKEN_DAYS * DAY_MS)
    const missing = SCOPES.map((s) => s.scope).filter((s) => !this.token!.scopes.includes(s))
    return {
      connected: true,
      email: this.token.email,
      expiresAt: expiresAt.toISOString(),
      expired: this.expired || this.d.now() >= expiresAt,
      ...(missing.length ? { missingScopes: missing.map((s) => s.split('/').pop()!) } : {})
    }
  }

  /** An authorized client for API calls. Throws a plain, speakable reason when there is none. */
  api(): OAuthClient {
    if (!this.client || !this.token) throw new NotConnectedError('Google is not connected. Use "Connect Google" in the panel.')
    if (this.info().expired) throw new NotConnectedError(this.expiredText())
    return this.client
  }

  /** Called when Google rejects the refresh token (invalid_grant). */
  markExpired(): void {
    this.expired = true
    this.d.changed(this.info())
  }

  /** Runs a Google API call; an expired or revoked token becomes a plain reconnect message. */
  async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (!isInvalidGrant(err)) throw err
      this.markExpired()
      throw new NotConnectedError(this.expiredText())
    }
  }

  expiredText(): string {
    return 'Google access has expired. While Eva is in Google testing mode it lasts 7 days. Use "Reconnect Google" in the panel.'
  }

  /** Full connect flow: client ID dialog (first time), scope explanation, browser consent. Returns a message. */
  async connect(): Promise<string> {
    if (this.pendingUrl) {
      await this.d.openExternal(this.pendingUrl)
      return 'I opened Google sign-in in your browser again.'
    }
    if (this.connecting) return 'An Eva dialog for connecting Google is still open. It may be behind other windows.'
    if (!(await this.d.mayStore())) return 'Google was not connected: FileVault is off and you chose Cancel. Nothing was stored.'
    this.connecting = true
    try {
      const stored = await this.d.secrets.load('google-client')
      const secret = stored ? (JSON.parse(stored) as ClientSecret) : await this.d.askClient()
      if (!secret) return 'Google was not connected.'
      if (!looksLikeClientId(secret.clientId)) return "That doesn't look like a Google OAuth client ID (it ends in .apps.googleusercontent.com). Nothing was saved."
      const explained = SCOPES.map((s) => `• ${s.why}`).join('\n')
      if (!(await this.d.confirmScopes(explained))) return 'Google was not connected.'

      const { refreshToken, scopes } = await this.consent(secret)
      this.token = { refreshToken, scopes, obtainedAt: this.d.now().toISOString() }
      const client = this.build(secret)
      this.token.email = await this.d.accountEmail(client).catch(() => undefined)
      await this.d.secrets.save('google-client', JSON.stringify(secret))
      await this.d.secrets.save('google-token', JSON.stringify(this.token))
      this.client = client
      this.expired = false
      const info = this.info()
      this.d.changed(info)
      const who = info.email ? ` as ${info.email}` : ''
      return info.missingScopes
        ? `Google is connected${who}, but you did not allow: ${info.missingScopes.join(', ')}. Those features will not work until you reconnect and allow them.`
        : `Google is connected${who}. In testing mode this lasts 7 days, then I will ask you to reconnect.`
    } catch (err) {
      return `Google was not connected: ${(err as Error).message}`
    } finally {
      this.connecting = false
    }
  }

  private build(c: ClientSecret, redirectUri?: string): OAuthClient {
    const client = this.d.makeClient(c, redirectUri)
    if (this.token) client.setCredentials({ refresh_token: this.token.refreshToken })
    // Google may issue a new refresh token on refresh; keep the stored one current.
    client.on('tokens', (t) => {
      if (t.refresh_token && this.token && t.refresh_token !== this.token.refreshToken) {
        this.token = { ...this.token, refreshToken: t.refresh_token }
        void this.d.secrets.save('google-token', JSON.stringify(this.token))
      }
    })
    return client
  }

  /** Loopback redirect with PKCE and a random state. Resolves with the refresh token. */
  private async consent(secret: ClientSecret): Promise<{ refreshToken: string; scopes: string[] }> {
    const state = randomBytes(24).toString('hex')
    let resolveCode!: (code: string) => void
    let rejectCode!: (err: Error) => void
    const codeP = new Promise<string>((res, rej) => {
      resolveCode = res
      rejectCode = rej
    })
    codeP.catch(() => {}) // a bad redirect can arrive before the await below; it is still thrown there
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/') {
        res.writeHead(404).end()
        return
      }
      const ok = url.searchParams.get('state') === state && url.searchParams.get('code')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<p style="font-family:-apple-system">${ok ? 'Eva is connected to Google. You can close this tab.' : 'Google sign-in did not finish. You can close this tab.'}</p>`)
      if (ok) resolveCode(url.searchParams.get('code')!)
      else rejectCode(new Error(url.searchParams.get('error') === 'access_denied' ? 'you declined access' : 'sign-in did not finish'))
    })
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res))
    const timer = setTimeout(() => rejectCode(new Error('sign-in timed out after 5 minutes')), CONNECT_TIMEOUT_MS)
    try {
      const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      const client = this.d.makeClient(secret, redirectUri)
      const pkce = await client.generateCodeVerifierAsync()
      const url = client.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent', // always returns a refresh token
        scope: SCOPES.map((s) => s.scope),
        state,
        code_challenge_method: 'S256' as Auth.CodeChallengeMethod,
        code_challenge: pkce.codeChallenge
      })
      this.pendingUrl = url
      await this.d.openExternal(url)
      const code = await codeP
      this.pendingUrl = null
      const { tokens } = await client.getToken({ code, codeVerifier: pkce.codeVerifier, redirect_uri: redirectUri })
      if (!tokens.refresh_token) throw new Error('Google returned no refresh token')
      return { refreshToken: tokens.refresh_token, scopes: (tokens.scope ?? '').split(' ').filter(Boolean) }
    } finally {
      this.pendingUrl = null
      clearTimeout(timer)
      server.close()
    }
  }
}

/** Real OAuth2 client from googleapis (no extra package). */
export const realClient = (c: ClientSecret, redirectUri?: string): OAuthClient =>
  new googleAuth.OAuth2(c.clientId, c.clientSecret, redirectUri) as unknown as OAuthClient

/** True for Google's "refresh token expired or revoked" error. */
export const isInvalidGrant = (err: unknown): boolean => /invalid_grant/i.test(String((err as { message?: string })?.message ?? err))
