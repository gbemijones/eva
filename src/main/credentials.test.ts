import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A stand-in for Electron safeStorage: reversible "encryption", switchable failures.
const safe = { available: true, failDecrypt: false, rotate: false }
vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => safe.available,
    encryptStringAsync: async (s: string) => Buffer.from((safe.rotate ? 'new:' : 'enc:') + s),
    decryptStringAsync: async (b: Buffer) => {
      if (safe.failDecrypt) throw new Error('Keychain item missing')
      return { result: b.toString().slice(4), shouldReEncrypt: safe.rotate && b.toString().startsWith('enc:') }
    }
  }
}))
const { Credentials, diskEncrypted, looksLikeAnthropicKey, parseFdesetup } = await import('./credentials')

describe('diskEncrypted', () => {
  it('FileVault on or encrypting: yes. Off or unknown: never assumed', () => {
    expect(diskEncrypted('on')).toBe(true)
    expect(diskEncrypted('encrypting')).toBe(true)
    expect(diskEncrypted('off')).toBe(false)
    expect(diskEncrypted('unknown')).toBe(false)
  })
})

describe('Credentials (owner decision 2026-11-26: keys without FileVault after a warning)', () => {
  beforeEach(() => Object.assign(safe, { available: true, failDecrypt: false, rotate: false }))
  function setup(disk: 'on' | 'encrypting' | 'off' | 'unknown', answer: boolean) {
    const dir = mkdtempSync(join(tmpdir(), 'eva-cred-'))
    const confirm = vi.fn(async () => answer)
    const c = new Credentials(join(dir, 'secrets'), { ackFile: join(dir, 'ack.json'), confirmUnencrypted: confirm, disk: async () => disk })
    return { c, confirm, dir, file: join(dir, 'secrets', 'openai.bin') }
  }

  it('FileVault on: stores without asking', async () => {
    const t = setup('on', false)
    await t.c.save('openai', 'k1')
    expect(t.confirm).not.toHaveBeenCalled()
    expect(await t.c.load('openai')).toBe('k1')
    expect(await t.c.accepted()).toBe(false)
  })

  it('FileVault off: warns before storing; Cancel stores nothing and is asked again next time', async () => {
    const t = setup('off', false)
    await expect(t.c.save('openai', 'k1')).rejects.toThrow('chose Cancel')
    expect(existsSync(t.file)).toBe(false)
    await expect(t.c.save('openai', 'k1')).rejects.toThrow()
    expect(t.confirm).toHaveBeenCalledTimes(2)
  })

  it('FileVault off: "Store anyway" stores and is remembered until Revoke all', async () => {
    const t = setup('off', true)
    await t.c.save('openai', 'k1')
    await t.c.save('anthropic', 'k2')
    expect(t.confirm).toHaveBeenCalledTimes(1)
    expect(await t.c.accepted()).toBe(true)
    expect(readFileSync(t.file, 'utf8')).toBe('enc:k1') // encrypted form only, never the plain key
    await t.c.deleteAll()
    expect(await t.c.accepted()).toBe(false)
    expect(await t.c.load('openai')).toBeNull()
  })

  it('unknown FileVault status is treated as off', async () => {
    const t = setup('unknown', false)
    expect(await t.c.mayStore()).toBe(false)
    expect(t.confirm).toHaveBeenCalledTimes(1)
  })

  it('refuses when Keychain encryption is unavailable (no plain-text fallback)', async () => {
    const t = setup('on', true)
    safe.available = false
    await expect(t.c.save('openai', 'k1')).rejects.toThrow('unavailable')
    expect(existsSync(t.file)).toBe(false)
  })

  it('a key that can no longer be decrypted reads as not connected; a rotated key is re-saved', async () => {
    const t = setup('on', true)
    await t.c.save('openai', 'k1')
    safe.failDecrypt = true
    expect(await t.c.load('openai')).toBeNull()
    safe.failDecrypt = false
    writeFileSync(t.file, 'enc:old-form')
    safe.rotate = true
    expect(await t.c.load('openai')).toBe('old-form')
    expect(readFileSync(t.file, 'utf8')).toBe('new:old-form') // re-encrypted with the new key
  })
})

describe('parseFdesetup', () => {
  it('treats "still encrypting" as not ready', () => {
    expect(parseFdesetup('FileVault is On.\n')).toBe('on')
    expect(parseFdesetup('FileVault is On.\nEncryption in progress: Percent completed = 34\n')).toBe('encrypting')
    expect(parseFdesetup('FileVault is Off.\n')).toBe('off')
    expect(parseFdesetup('')).toBe('unknown')
  })
})

describe('looksLikeAnthropicKey', () => {
  it('accepts the Anthropic key shape only', () => {
    expect(looksLikeAnthropicKey('sk-ant-api03-' + 'a'.repeat(40))).toBe(true)
    expect(looksLikeAnthropicKey('sk-proj-' + 'a'.repeat(40))).toBe(false)
    expect(looksLikeAnthropicKey('sk-ant-short')).toBe(false)
    expect(looksLikeAnthropicKey('sk-ant-api03-has space ' + 'a'.repeat(30))).toBe(false)
  })
})
