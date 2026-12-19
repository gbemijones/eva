// Picks the macOS voice used by `say`. Siri voices are never listed by `say` and are never used.

export type MacVoice = { name: string; locale: string; quality: 'premium' | 'enhanced' | 'default' }

/** Parses `say -v '?'` output, e.g. "Ava (Premium)       en_US    # Hello, my name is Ava." */
export function parseSayVoices(output: string): MacVoice[] {
  const voices: MacVoice[] = []
  for (const line of output.split('\n')) {
    const m = /^(.+?)\s{2,}([a-z]{2,3}_[A-Z0-9]{2,3})\s+#/.exec(line)
    if (!m) continue
    const name = m[1]!.trim()
    const quality = /\(Premium\)/i.test(name) ? 'premium' : /\(Enhanced\)/i.test(name) ? 'enhanced' : 'default'
    voices.push({ name, locale: m[2]!, quality })
  }
  return voices
}

const RANK = { premium: 0, enhanced: 1, default: 2 } as const

/**
 * "auto": best English voice, Premium over Enhanced over default, en_US first.
 * A named voice is used only if installed. Returns null if nothing usable exists.
 */
export function pickVoice(voices: MacVoice[], wanted: string): MacVoice | null {
  if (wanted !== 'auto') return voices.find((v) => v.name === wanted) ?? null
  const english = voices.filter((v) => v.locale.startsWith('en_'))
  english.sort(
    (a, b) => RANK[a.quality] - RANK[b.quality] || Number(b.locale === 'en_US') - Number(a.locale === 'en_US')
  )
  return english[0] ?? null
}
