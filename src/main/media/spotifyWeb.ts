// Spotify Web API (brief section 8): search tracks, artists, albums and playlists, and list the
// owner's playlists, so the fixed `spotify` playback tool can play the best match by URI.
// Authorization Code with PKCE on a loopback redirect (no client secret). Scopes: reading
// playlists only. Tokens are stored with safeStorage (FileVault on, or the user accepted the warning). No tool edits
// playlists (blocked by the brief).
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { z } from 'zod'
import type { ToolDef } from '../security/gateway'

export const SPOTIFY_SCOPES = ['playlist-read-private', 'playlist-read-collaborative']
const AUTH_URL = 'https://accounts.spotify.com/authorize'
const TOKEN_URL = 'https://accounts.spotify.com/api/token'
const API = 'https://api.spotify.com/v1'
const CONNECT_TIMEOUT_MS = 5 * 60_000
/**
 * Registered in the Spotify dashboard exactly as REDIRECT_URI. The dashboard flags a loopback URI
 * without a port as "not secure", so Eva listens on a fixed port during sign-in only.
 */
export const REDIRECT_PORT = 8888
export const REDIRECT_PATH = '/callback'
export const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}${REDIRECT_PATH}`

export type SpotifySecrets = {
  load(name: 'spotify-client' | 'spotify-token'): Promise<string | null>
  save(name: 'spotify-client' | 'spotify-token', value: string): Promise<void>
}

export type SpotifyDeps = {
  secrets: SpotifySecrets
  /** Credentials.mayStore: FileVault on, or the user accepted the warning. */
  mayStore(): Promise<boolean>
  askClientId(): Promise<string | null>
  openExternal(url: string): Promise<void>
  fetch: typeof fetch
  now(): number
  changed(connected: boolean): void
}

type Token = { refresh: string; access?: string; expiresAt?: number }

export const looksLikeSpotifyClientId = (s: string): boolean => /^[0-9a-f]{32}$/i.test(s.trim())

const b64url = (b: Buffer): string => b.toString('base64url')

export class SpotifyAuth {
  private token: Token | null = null
  private clientId: string | null = null
  private busy = false

  constructor(private readonly d: SpotifyDeps) {}

  async start(): Promise<void> {
    this.clientId = await this.d.secrets.load('spotify-client').catch(() => null)
    const raw = await this.d.secrets.load('spotify-token').catch(() => null)
    this.token = raw ? { refresh: raw } : null
    this.d.changed(this.connected)
  }

  get connected(): boolean {
    return Boolean(this.clientId && this.token)
  }

  /** Client id once (not secret, stored encrypted with the token), then the PKCE sign-in. */
  async connect(): Promise<string> {
    if (this.busy) return 'Spotify sign-in is already open in your browser.'
    if (!(await this.d.mayStore())) return 'Spotify was not connected: FileVault is off and you chose Cancel. Nothing was stored.'
    this.busy = true
    try {
      let clientId = this.clientId
      if (!clientId) {
        const entered = (await this.d.askClientId())?.trim() ?? null
        if (!entered) return 'Spotify not connected.'
        if (!looksLikeSpotifyClientId(entered)) return 'That does not look like a Spotify Client ID (32 letters and digits).'
        clientId = entered
      }
      const refresh = await this.consent(clientId)
      await this.d.secrets.save('spotify-client', clientId)
      await this.d.secrets.save('spotify-token', refresh)
      this.clientId = clientId
      this.token = { refresh }
      this.d.changed(true)
      return 'Spotify connected.'
    } catch (err) {
      return `Spotify not connected: ${(err as Error).message}`
    } finally {
      this.busy = false
    }
  }

  private async consent(clientId: string): Promise<string> {
    const state = b64url(randomBytes(24))
    const verifier = b64url(randomBytes(48)) // 64 characters
    const challenge = b64url(createHash('sha256').update(verifier).digest())
    let resolveCode!: (c: string) => void
    let rejectCode!: (e: Error) => void
    const codeP = new Promise<string>((res, rej) => {
      resolveCode = res
      rejectCode = rej
    })
    codeP.catch(() => {}) // a bad redirect can arrive before the await below; it is still thrown there
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== REDIRECT_PATH) return void res.writeHead(404).end()
      const ok = url.searchParams.get('state') === state && url.searchParams.get('code')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<p style="font-family:-apple-system">${ok ? 'Eva is connected to Spotify. You can close this tab.' : 'Spotify sign-in did not finish. You can close this tab.'}</p>`)
      if (ok) resolveCode(url.searchParams.get('code')!)
      else rejectCode(new Error(url.searchParams.get('error') === 'access_denied' ? 'you declined access' : 'sign-in did not finish'))
    })
    await new Promise<void>((res, rej) => {
      server.once('error', (e: NodeJS.ErrnoException) =>
        rej(new Error(e.code === 'EADDRINUSE' ? `port ${REDIRECT_PORT} is in use by another app; close it and try again` : e.message))
      )
      server.listen(REDIRECT_PORT, '127.0.0.1', res)
    })
    const timer = setTimeout(() => rejectCode(new Error('sign-in timed out after 5 minutes')), CONNECT_TIMEOUT_MS)
    try {
      const redirectUri = REDIRECT_URI
      const q = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirectUri, code_challenge_method: 'S256', code_challenge: challenge, scope: SPOTIFY_SCOPES.join(' '), state })
      await this.d.openExternal(`${AUTH_URL}?${q}`)
      const code = await codeP
      const t = await this.tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier })
      if (!t.refresh_token) throw new Error('Spotify returned no refresh token')
      return t.refresh_token
    } finally {
      clearTimeout(timer)
      server.close()
    }
  }

  private async tokenRequest(body: Record<string, string>): Promise<{ access_token: string; expires_in: number; refresh_token?: string }> {
    const r = await this.d.fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; refresh_token?: string; error?: string }
    if (!r.ok || !j.access_token) {
      if (j.error === 'invalid_grant' && body.grant_type === 'refresh_token') {
        this.token = null
        this.d.changed(false)
        throw new Error('Spotify access was revoked or expired. Use Connect Spotify in the panel.')
      }
      throw new Error(`Spotify sign-in failed (${r.status}${j.error ? `: ${j.error}` : ''})`)
    }
    return { access_token: j.access_token, expires_in: j.expires_in ?? 3600, refresh_token: j.refresh_token }
  }

  /** A valid access token, refreshed when needed. A new refresh token, when Spotify sends one, replaces the old. */
  async accessToken(): Promise<string> {
    if (!this.clientId || !this.token) throw new Error('Spotify is not connected. Use Connect Spotify in the panel.')
    if (this.token.access && (this.token.expiresAt ?? 0) > this.d.now() + 60_000) return this.token.access
    const t = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: this.token.refresh, client_id: this.clientId })
    if (t.refresh_token && t.refresh_token !== this.token.refresh) await this.d.secrets.save('spotify-token', t.refresh_token)
    this.token = { refresh: t.refresh_token ?? this.token.refresh, access: t.access_token, expiresAt: this.d.now() + t.expires_in * 1000 }
    return t.access_token
  }

  async get(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
    const r = await this.d.fetch(`${API}${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${await this.accessToken()}` }, signal })
    if (r.status === 401 && this.token) this.token = { refresh: this.token.refresh } // refresh next time
    if (!r.ok) throw new Error(`Spotify error ${r.status}`)
    return r.json()
  }
}

type Named = { name?: string; uri?: string; artists?: Array<{ name?: string }>; owner?: { display_name?: string | null }; release_date?: string; album?: { name?: string } }
const item = (x: Named | null | undefined) =>
  x?.uri
    ? {
        name: x.name ?? '',
        uri: x.uri,
        ...(x.artists ? { by: x.artists.map((a) => a.name).filter(Boolean).join(', ') } : {}),
        ...(x.album?.name ? { album: x.album.name } : {}),
        ...(x.owner ? { owner: x.owner.display_name ?? '' } : {}),
        ...(x.release_date ? { released: x.release_date } : {})
      }
    : null

export function spotifyWebTools(auth: SpotifyAuth): ToolDef<never>[] {
  const SearchArgs = z
    .object({
      query: z.string().trim().min(1).max(200),
      type: z.enum(['track', 'artist', 'album', 'playlist']).describe('What to look for')
    })
    .strict()
  const search: ToolDef<z.infer<typeof SearchArgs>> = {
    name: 'spotify_search',
    description:
      'Search Spotify for a track, artist, album or playlist by name. Returns up to 10 matches with URIs. To play one, pick the best match and pass its URI to the spotify tool (playUri). If nothing matches, say so; never play something random.',
    category: 'read',
    input: SearchArgs,
    describe: (a) => `Search Spotify for ${a.type} "${a.query}"`,
    run: async (a, signal) => {
      const r = (await auth.get('/search', { q: a.query, type: a.type, limit: '10' }, signal)) as Record<string, { items?: Array<Named | null> }>
      const found = (r[`${a.type}s`]?.items ?? []).map(item).filter(Boolean)
      return { type: a.type, results: found, ...(found.length ? {} : { note: 'No match. Tell the user; do not play anything.' }) }
    }
  }

  const ListArgs = z.object({}).strict()
  const playlists: ToolDef<z.infer<typeof ListArgs>> = {
    name: 'spotify_my_playlists',
    description: "List the user's own and followed Spotify playlists (names and URIs, up to 50).",
    category: 'read',
    input: ListArgs,
    describe: () => 'List your Spotify playlists',
    run: async (_a, signal) => {
      const r = (await auth.get('/me/playlists', { limit: '50' }, signal)) as { items?: Array<Named | null>; total?: number }
      return { playlists: (r.items ?? []).map(item).filter(Boolean), total: r.total ?? 0 }
    }
  }

  return [search, playlists] as unknown as ToolDef<never>[]
}
