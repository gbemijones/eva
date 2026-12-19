import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { backupName, decryptBundle, encryptBundle, pruneBackups } from './backup'

describe('backup bundle', () => {
  const files = { 'eva.db': Buffer.from('SQLite format 3\0data'), 'config/eva.json': Buffer.from('{"a":1}') }

  it('round-trips with the right passphrase and hides the content', () => {
    const enc = encryptBundle(files, 'correct horse battery')
    expect(enc.includes(Buffer.from('SQLite format'))).toBe(false)
    const dec = decryptBundle(enc, 'correct horse battery')
    expect(dec.files['eva.db']!.equals(files['eva.db'])).toBe(true)
    expect(dec.files['config/eva.json']!.toString()).toBe('{"a":1}')
  })

  it('fails on a wrong passphrase, a tampered byte or a foreign file', () => {
    const enc = encryptBundle(files, 'correct horse battery')
    expect(() => decryptBundle(enc, 'wrong passphrase!')).toThrow('Wrong passphrase')
    const tampered = Buffer.from(enc)
    tampered[tampered.length - 1]! ^= 1
    expect(() => decryptBundle(tampered, 'correct horse battery')).toThrow('Wrong passphrase')
    expect(() => decryptBundle(Buffer.from('hello world, not a backup at all, really not one'), 'x')).toThrow('Not an Eva backup')
  })

  it('refuses a short passphrase', () => {
    expect(() => encryptBundle(files, 'short')).toThrow('at least 8')
  })
})

describe('pruneBackups', () => {
  it('keeps the newest 14 Eva backups and leaves other files alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eva-bk-'))
    for (let d = 1; d <= 20; d++) writeFileSync(join(dir, backupName(new Date(Date.UTC(2026, 10, d, 3)))), 'x')
    writeFileSync(join(dir, 'my-notes.txt'), 'keep me')
    const removed = pruneBackups(dir, 14)
    expect(removed).toHaveLength(6)
    const left = readdirSync(dir)
    expect(left).toContain('my-notes.txt')
    expect(left).toContain(backupName(new Date(Date.UTC(2026, 10, 20, 3))))
    expect(left).not.toContain(backupName(new Date(Date.UTC(2026, 10, 1, 3))))
  })
})
