// Home-folder file policy. Pure apart from realpath: decides what Eva may see (exclusions),
// what is sensitive, and whether the owner named a sensitive file directly. Code decides, never
// the model. Hidden folders, Library and anything outside the home folder are always excluded,
// whatever the config says.
import { realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { FilesConfig } from '../config'
import type { Origin } from '../security/gateway'

export type Checked = { ok: true; real: string; rel: string } | { ok: false; reason: string }

/** Path relative to the home folder, or null if outside it. */
function inside(home: string, p: string): string | null {
  const rel = relative(home, p)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
  return rel
}

/** True if any segment of a home-relative path is excluded. */
export function isExcluded(rel: string, cfg: FilesConfig): boolean {
  const segments = rel.split(sep)
  const dirNames = cfg.excludedDirNames.map((d) => d.toLowerCase())
  const name = segments[segments.length - 1] ?? ''
  return (
    segments[0] === 'Library' ||
    segments.some((s) => s.startsWith('.') || dirNames.includes(s.toLowerCase())) ||
    cfg.excludedNamePatterns.some((p) => new RegExp(p, 'i').test(name))
  )
}

/**
 * Resolves "~/x", relative ("Documents/x") and absolute paths, follows symlinks, and checks both
 * the path as given and its real target: either one outside home or excluded is refused.
 */
export function checkPath(input: string, home: string, cfg: FilesConfig): Checked {
  const given = input.startsWith('~/') ? join(home, input.slice(2)) : resolve(home, input)
  const lexical = inside(home, given)
  if (lexical === null) return { ok: false, reason: 'outside the home folder' }
  if (isExcluded(lexical, cfg)) return { ok: false, reason: 'excluded path' }
  let real: string
  try {
    real = realpathSync(given)
  } catch {
    return { ok: false, reason: 'not found' }
  }
  const rel = inside(realpathSync(home), real)
  if (rel === null) return { ok: false, reason: 'outside the home folder' }
  if (isExcluded(rel, cfg)) return { ok: false, reason: 'excluded path' }
  return { ok: true, real, rel }
}

/** Lowercase word tokens; splits camelCase, dashes, dots and slashes. */
export function tokens(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

// Short keywords (ID, SSN, IBAN, tax) match whole tokens only, so "video" is not "id".
const kwMatches = (token: string, kw: string): boolean => (kw.length >= 4 ? token.startsWith(kw) : token === kw)

export function isSensitive(rel: string, cfg: FilesConfig): boolean {
  const t = tokens(rel)
  const kws = cfg.sensitiveKeywords.map((k) => k.toLowerCase())
  return (
    kws.some((kw) => t.some((tok) => kwMatches(tok, kw))) ||
    cfg.sensitiveFolders.some((f) => rel === f || rel.startsWith(f.replace(/\/+$/, '') + sep))
  )
}

const STOPWORDS = new Set(
  'the a an my me i to of in on for and or please eva open read find show file files document doc pdf what is it this that from with about can you tell say says'.split(' ')
)

/**
 * Brief section 6, direct requests: the owner's own request this turn (typed, or spoken in the
 * verified voice) names this sensitive file. Code checks it: the request must contain a
 * sensitive keyword that is in the path, and at least two of its words must be in the path.
 */
export function namedDirectly(origin: Origin, rel: string, cfg: FilesConfig): boolean {
  return nameScore(origin, rel, cfg) >= 2
}

/** How many of the owner's request words the path contains; 0 if it does not qualify at all. */
export function nameScore(origin: Origin, rel: string, cfg: FilesConfig): number {
  if (!origin.request) return 0
  if (!(origin.channel === 'text' || origin.verified === true)) return 0
  const pathTokens = tokens(rel)
  const asked = tokens(origin.request).filter((t) => !STOPWORDS.has(t))
  // "statements" covers "statement"; "october" covers the abbreviation "oct".
  const hit = (t: string): boolean =>
    pathTokens.some((p) => p === t || (t.length >= 4 && p.startsWith(t)) || (p.length >= 3 && /^[a-z]+$/.test(p) && t.startsWith(p)))
  const kws = cfg.sensitiveKeywords.map((k) => k.toLowerCase())
  const namesKeyword = asked.some((t) => kws.some((kw) => kwMatches(t, kw)) && hit(t))
  return namesKeyword ? asked.filter(hit).length : 0
}

/** "~/Documents/x.pdf" for display and for the model. */
export const display = (rel: string): string => `~/${rel}`
