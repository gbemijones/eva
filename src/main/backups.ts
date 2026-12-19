// Backup service: folder and passphrase chosen by the owner, daily schedule, restore.
// Credentials are never backed up. Restore is staged and applied at the next start, before the
// database opens, so the live database is never overwritten while in use.
import { dialog, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { backupName, decryptBundle, encryptBundle, pruneBackups } from './backup'
import { promptHidden, type Credentials } from './credentials'
import type { Db } from './memory/db'

export type BackupInfo = { folder: string | null; lastAt: string | null; hasPassphrase: boolean }
type Settings = { folder: string | null; lastBackupAt: string | null }

const CONFIG_FILES = ['eva.json', 'voice.json', 'model-pricing.json', 'keywords.txt', ...['core', 'safety', 'personality', 'emotion', 'voice'].map((m) => `persona/${m}.md`)]
const DAY_MS = 24 * 60 * 60 * 1000

export class Backups {
  private readonly settingsFile: string
  private readonly pendingDir: string

  constructor(
    private readonly d: {
      db: () => Db | null
      dataDir: string
      configDir: string
      voiceprintFile: string
      credentials: Credentials
      notify: (text: string) => void
    }
  ) {
    this.settingsFile = join(d.dataDir, 'backup-settings.json')
    this.pendingDir = join(d.dataDir, 'restore-pending')
  }

  async info(): Promise<BackupInfo> {
    const s = this.settings()
    const hasPassphrase = (await this.d.credentials.load('backup-passphrase').catch(() => null)) !== null
    return { folder: s.folder, lastAt: s.lastBackupAt, hasPassphrase }
  }

  async chooseFolder(): Promise<void> {
    const r = await dialog.showOpenDialog({ title: 'Choose a folder for Eva backups', properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled || !r.filePaths[0]) return
    this.save({ ...this.settings(), folder: r.filePaths[0] })
  }

  async setPassphrase(): Promise<void> {
    const p = await promptHidden('Backup passphrase', 'Choose a passphrase for Eva backups (at least 8 characters). You need it to restore. It is kept in your Keychain.')
    if (!p) return
    if (p.length < 8) return this.d.notify('Backup passphrase not saved: it must be at least 8 characters.')
    await this.d.credentials.save('backup-passphrase', p)
    this.d.notify('Backup passphrase saved.')
  }

  async backupNow(): Promise<void> {
    const s = this.settings()
    const passphrase = await this.d.credentials.load('backup-passphrase').catch(() => null)
    const db = this.d.db()
    if (!s.folder || !passphrase || !db) return this.d.notify('Choose a backup folder and set a passphrase first.')
    if (!existsSync(s.folder)) return this.d.notify(`Backup folder not found: ${s.folder}. Is the drive connected?`)
    const files = await this.collect(db)
    const now = new Date()
    const name = backupName(now)
    await writeFile(join(s.folder, name), encryptBundle(files, passphrase, now), { mode: 0o600 })
    const removed = pruneBackups(s.folder, 14)
    this.save({ ...s, lastBackupAt: now.toISOString() })
    this.d.notify(`Backup saved: ${name}${removed.length ? ` (removed ${removed.length} old)` : ''}.`)
  }

  /**
   * Moving to a new Mac (brief section 11): one encrypted bundle of everything a backup holds,
   * saved where the owner chooses, with a passphrase chosen for it. Import is the restore.
   */
  async exportBundle(): Promise<void> {
    const db = this.d.db()
    if (!db) return this.d.notify('Export failed: the database is not open.')
    const pick = await dialog.showSaveDialog({ title: 'Export Eva', defaultPath: backupName(new Date()).replace('.evabak', '-export.evabak'), filters: [{ name: 'Eva backup', extensions: ['evabak'] }] })
    if (pick.canceled || !pick.filePath) return
    const passphrase = await promptHidden('Export Eva', 'Choose a passphrase for this export (at least 8 characters). You need it to import on the new Mac.')
    if (!passphrase) return
    if (passphrase.length < 8) return this.d.notify('Export not saved: the passphrase must be at least 8 characters.')
    await writeFile(pick.filePath, encryptBundle(await this.collect(db), passphrase, new Date()), { mode: 0o600 })
    this.d.notify(`Exported to ${basename(pick.filePath)}. On the new Mac, use Restore or import, then sign in to your services again.`)
  }

  /** Everything a backup or export holds: database snapshot, config files, voiceprint. No credentials. */
  private async collect(db: Db): Promise<Record<string, Buffer>> {
    const files: Record<string, Buffer> = {}
    const snapshot = join(this.d.dataDir, 'backup-snapshot.db')
    try {
      await db.backup(snapshot) // consistent copy while Eva keeps running
      files['eva.db'] = await readFile(snapshot)
    } finally {
      await unlink(snapshot).catch(() => {})
    }
    for (const f of CONFIG_FILES) {
      const p = join(this.d.configDir, f)
      if (existsSync(p)) files[`config/${f}`] = readFileSync(p)
    }
    if (existsSync(this.d.voiceprintFile)) {
      // Stored decrypted inside the encrypted backup, so a restore works on a new Mac's Keychain.
      const { result } = await safeStorage.decryptStringAsync(readFileSync(this.d.voiceprintFile))
      files['voiceprint.json'] = Buffer.from(result)
    }
    return files
  }

  /** Daily: back up if the last backup is a day old and everything is set up. Quiet otherwise. */
  async maybeDaily(): Promise<void> {
    const s = this.settings()
    if (!s.folder || (s.lastBackupAt && Date.now() - Date.parse(s.lastBackupAt) < DAY_MS)) return
    if (!(await this.d.credentials.load('backup-passphrase').catch(() => null))) return
    await this.backupNow()
  }

  /** Decrypts a chosen backup and stages it. Returns true if Eva should restart to apply it. */
  async stageRestore(): Promise<boolean> {
    const pick = await dialog.showOpenDialog({ title: 'Choose an Eva backup', properties: ['openFile'], filters: [{ name: 'Eva backup', extensions: ['evabak'] }] })
    const file = pick.filePaths[0]
    if (pick.canceled || !file) return false
    const passphrase = await promptHidden('Restore Eva', 'Enter the passphrase for this backup.')
    if (!passphrase) return false
    let bundle
    try {
      bundle = decryptBundle(await readFile(file), passphrase)
    } catch (err) {
      this.d.notify(`Restore failed: ${(err as Error).message}`)
      return false
    }
    const ok = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Cancel', 'Replace and restart'],
      defaultId: 0,
      cancelId: 0,
      message: `Replace Eva's memories, history, settings and voiceprint with the backup from ${bundle.createdAt.slice(0, 16).replace('T', ' ')}?`,
      detail: 'Current data will be replaced. API keys and sign-ins are not in backups; you will need to connect them again.'
    })
    if (ok.response !== 1) return false
    rmSync(this.pendingDir, { recursive: true, force: true })
    for (const [name, data] of Object.entries(bundle.files)) {
      const safe = name.replace(/\.\./g, '').replace(/^\/+/, '')
      const target = join(this.pendingDir, safe)
      mkdirSync(join(target, '..'), { recursive: true, mode: 0o700 })
      writeFileSync(target, data, { mode: 0o600 })
    }
    return true
  }

  /** Applies a staged restore. Call at startup after app ready, before the database opens. */
  async applyPendingRestore(): Promise<boolean> {
    if (!existsSync(this.pendingDir)) return false
    const db = join(this.pendingDir, 'eva.db')
    if (existsSync(db)) {
      for (const ext of ['', '-wal', '-shm']) rmSync(join(this.d.dataDir, `eva.db${ext}`), { force: true })
      renameSync(db, join(this.d.dataDir, 'eva.db'))
    }
    const cfg = join(this.pendingDir, 'config')
    // Only known config files come back, including the persona files in their subfolder.
    if (existsSync(cfg))
      for (const f of CONFIG_FILES) {
        if (!existsSync(join(cfg, f))) continue
        mkdirSync(join(this.d.configDir, f, '..'), { recursive: true })
        renameSync(join(cfg, f), join(this.d.configDir, f))
      }
    const vp = join(this.pendingDir, 'voiceprint.json')
    if (existsSync(vp)) writeFileSync(this.d.voiceprintFile, await safeStorage.encryptStringAsync(readFileSync(vp, 'utf8')), { mode: 0o600 })
    rmSync(this.pendingDir, { recursive: true, force: true })
    return true
  }

  private settings(): Settings {
    try {
      return { folder: null, lastBackupAt: null, ...(JSON.parse(readFileSync(this.settingsFile, 'utf8')) as Partial<Settings>) }
    } catch {
      return { folder: null, lastBackupAt: null }
    }
  }

  private save(s: Settings): void {
    writeFileSync(this.settingsFile, JSON.stringify(s, null, 2), { mode: 0o600 })
  }
}
