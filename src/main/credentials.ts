// Credentials: encrypted with Electron safeStorage (the key is held in the login Keychain), stored
// in owner-only files (mode 600), never in the renderer, logs, config or source. With FileVault
// off, nothing is stored until the user accepts a warning once (owner decision, 2026-11-26).
import { execFile } from 'node:child_process'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { safeStorage } from 'electron'

export type DiskEncryption = 'on' | 'encrypting' | 'off' | 'unknown'

/**
 * Whether the disk is encrypted: FileVault on, or on and still encrypting (owner, 2026-11-23).
 * Off or unknown (the check failed) means not encrypted: never assume on.
 */
export const diskEncrypted = (disk: DiskEncryption): boolean => disk === 'on' || disk === 'encrypting'

/** Shown before any key is stored while FileVault is off. Matches docs/PUBLIC-RELEASE-PLAN.md (verified storage table). */
export const UNENCRYPTED_DISK_WARNING =
  "FileVault is off. Eva will still encrypt your keys with a key kept in your Mac's Keychain. But your conversations, memories, " +
  'settings, imported chat history and file backups are stored unencrypted, so someone who gets this Mac\'s disk (for example, a ' +
  'stolen Mac) could read them. FileVault encrypts the whole disk when the Mac is shut down. Turn it on in System Settings > ' +
  'Privacy & Security > FileVault.'

type CredentialOptions = {
  /** Where the user's "Store anyway" choice is remembered (not in the secrets folder). */
  ackFile: string
  /** Shows UNENCRYPTED_DISK_WARNING; true means "Store anyway". */
  confirmUnencrypted(): Promise<boolean>
  disk?: () => Promise<DiskEncryption>
}

/** Parses `fdesetup status`. */
export function parseFdesetup(output: string): DiskEncryption {
  if (/FileVault is Off/i.test(output)) return 'off'
  if (/FileVault is On/i.test(output)) return /in progress/i.test(output) ? 'encrypting' : 'on'
  return 'unknown'
}

export function fileVaultStatus(): Promise<DiskEncryption> {
  return new Promise((resolve) => {
    execFile('/usr/bin/fdesetup', ['status'], { timeout: 10_000 }, (err, stdout) => resolve(err ? 'unknown' : parseFdesetup(stdout)))
  })
}

export type SecretName = 'anthropic' | 'backup-passphrase' | 'elevenlabs' | 'google-client' | 'google-token' | 'openai' | 'spotify-client' | 'spotify-token'

export class Credentials {
  constructor(
    private readonly dir: string,
    private readonly opts: CredentialOptions
  ) {}

  /**
   * Whether keys may be stored now. FileVault on: yes. Off or unknown: only after the user chose
   * "Store anyway" once; Cancel stores nothing and is not remembered.
   */
  async mayStore(): Promise<boolean> {
    if (diskEncrypted(await (this.opts.disk ?? fileVaultStatus)())) return true
    if (await this.accepted()) return true
    if (!(await this.opts.confirmUnencrypted())) return false
    await writeFile(this.opts.ackFile, JSON.stringify({ acceptedAt: new Date().toISOString() }), { mode: 0o600 })
    return true
  }

  /** True when the user accepted storing keys without FileVault. */
  async accepted(): Promise<boolean> {
    return access(this.opts.ackFile).then(
      () => true,
      () => false
    )
  }

  async save(name: SecretName, value: string): Promise<void> {
    if (!(await this.mayStore())) throw new Error('nothing was stored, because FileVault is off and you chose Cancel.')
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Keychain encryption is unavailable, so nothing was stored.')
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await writeFile(join(this.dir, `${name}.bin`), await safeStorage.encryptStringAsync(value), { mode: 0o600 })
  }

  /**
   * Null when nothing is stored or it can no longer be decrypted (for example after the Keychain
   * was reset): the user reconnects. Re-saves when Electron reports a rotated key.
   */
  async load(name: SecretName): Promise<string | null> {
    let encrypted: Buffer
    try {
      encrypted = await readFile(join(this.dir, `${name}.bin`))
    } catch {
      return null
    }
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(encrypted)
      if (shouldReEncrypt) {
        await writeFile(join(this.dir, `${name}.bin`), await safeStorage.encryptStringAsync(result), { mode: 0o600 }).catch(() => {})
      }
      return result
    } catch {
      return null
    }
  }

  /** "Revoke all": delete every stored key and token, and the "Store anyway" choice. */
  async deleteAll(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true })
    await rm(this.opts.ackFile, { force: true })
  }
}

export const looksLikeAnthropicKey = (s: string): boolean => /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(s.trim())

/**
 * Asks for the key in a native macOS dialog with hidden input, from the main process, so the
 * key never enters the renderer. Fixed script, no interpolation. Resolves null on Cancel.
 */
export function promptForAnthropicKey(): Promise<string | null> {
  return promptHidden(
    'Connect Claude',
    "Paste your Anthropic API key (from console.anthropic.com). Eva stores it encrypted with a key kept in your Mac's Keychain."
  )
}

/** Native hidden-input dialog from main. Title and message are fixed strings from Eva's code. */
export function promptHidden(title: string, message: string): Promise<string | null> {
  const esc = (s: string): string => s.replace(/["\\]/g, '')
  const script = [
    `display dialog "${esc(message)}" default answer "" with hidden answer buttons {"Cancel", "Save"} default button "Save" with title "${esc(title)}"`,
    'text returned of result'
  ]
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', script.flatMap((s) => ['-e', s]), { timeout: 300_000 }, (err, stdout) =>
      resolve(err ? null : stdout.trim() || null)
    )
  })
}
