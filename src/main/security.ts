// Electron hardening settings. Pure module (no electron import) so it is unit-testable.

export const WEB_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  navigateOnDragDrop: false,
  spellcheck: false
} as const

const BASE_CSP = {
  'default-src': ["'none'"],
  'script-src': ["'self'"],
  'style-src': ["'self'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
  'frame-ancestors': ["'none'"],
  'object-src': ["'none'"]
}

function render(policy: Record<string, string[]>): string {
  return Object.entries(policy)
    .map(([k, v]) => `${k} ${v.join(' ')}`)
    .join('; ')
}

/** Production CSP: no inline scripts, no eval, no remote anything. */
export const CSP = render(BASE_CSP)

/**
 * Dev-server CSP only. Vite's React refresh preamble is an inline script and HMR
 * uses a websocket. Never shipped in a build.
 */
export const DEV_CSP = render({
  ...BASE_CSP,
  'script-src': ["'self'", "'unsafe-inline'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'connect-src': ["'self'", 'ws://localhost:*']
})

/** Production renderer is served from this privileged custom scheme, never file://. */
export const APP_SCHEME = 'eva'
export const APP_HOST = 'app'
export const APP_URL = `${APP_SCHEME}://${APP_HOST}/index.html`

/**
 * True only if a URL belongs to Eva's own renderer: eva://app in production,
 * or the Vite dev server in development. Compares protocol and host, because
 * URL.origin is "null" for custom schemes and would match any of them.
 */
export function isTrustedSenderUrl(senderUrl: string, rendererUrl: string): boolean {
  let sender: URL
  let renderer: URL
  try {
    sender = new URL(senderUrl)
    renderer = new URL(rendererUrl)
  } catch {
    return false
  }
  return sender.protocol === renderer.protocol && sender.host !== '' && sender.host === renderer.host
}

/**
 * Maps an eva://app/... request path to a file inside rootDir, or null if it
 * would escape rootDir. rootDir must be absolute.
 */
export function resolveAppPath(requestUrl: string, rootDir: string): string | null {
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return null
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.host !== APP_HOST) return null
  let pathname: string
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (pathname.includes('\0')) return null
  const root = rootDir.endsWith('/') ? rootDir.slice(0, -1) : rootDir
  const parts: string[] = []
  for (const part of pathname.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') return null
    parts.push(part)
  }
  return parts.length === 0 ? null : `${root}/${parts.join('/')}`
}
