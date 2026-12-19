// Encrypted backups: AES-256-GCM with a scrypt key from the owner's passphrase. Credentials are
// never included. A wrong passphrase or a tampered file fails, it never restores garbage.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

const MAGIC = Buffer.from('EVABK1')
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
export const BACKUP_PATTERN = /^eva-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.evabak$/

export type Bundle = { version: 1; createdAt: string; files: Record<string, Buffer> }

export function encryptBundle(files: Record<string, Buffer>, passphrase: string, now = new Date()): Buffer {
  if (passphrase.length < 8) throw new Error('Backup passphrase must be at least 8 characters.')
  const json = JSON.stringify({
    version: 1,
    createdAt: now.toISOString(),
    files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.toString('base64')]))
  })
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32, SCRYPT), iv)
  const body = Buffer.concat([cipher.update(gzipSync(json)), cipher.final()])
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body])
}

export function decryptBundle(data: Buffer, passphrase: string): Bundle {
  if (data.length < 50 || !data.subarray(0, 6).equals(MAGIC)) throw new Error('Not an Eva backup file.')
  const salt = data.subarray(6, 22)
  const iv = data.subarray(22, 34)
  const tag = data.subarray(34, 50)
  const decipher = createDecipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32, SCRYPT), iv)
  decipher.setAuthTag(tag)
  let plain: Buffer
  try {
    plain = Buffer.concat([decipher.update(data.subarray(50)), decipher.final()])
  } catch {
    throw new Error('Wrong passphrase, or the backup file is damaged.')
  }
  const parsed = JSON.parse(gunzipSync(plain).toString('utf8')) as { version: number; createdAt: string; files: Record<string, string> }
  if (parsed.version !== 1) throw new Error(`Unsupported backup version ${parsed.version}.`)
  return {
    version: 1,
    createdAt: parsed.createdAt,
    files: Object.fromEntries(Object.entries(parsed.files).map(([k, v]) => [k, Buffer.from(v, 'base64')]))
  }
}

export const backupName = (now: Date): string => `eva-backup-${now.toISOString().slice(0, 19).replace(/:/g, '-')}.evabak`

/** Keeps the newest `keep` Eva backups in the folder; never touches other files. */
export function pruneBackups(dir: string, keep = 14): string[] {
  const old = readdirSync(dir).filter((f) => BACKUP_PATTERN.test(f)).sort().reverse().slice(keep)
  for (const f of old) unlinkSync(join(dir, f))
  return old
}
