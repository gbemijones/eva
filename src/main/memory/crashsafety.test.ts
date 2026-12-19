// Reliability (brief section 13): killing the process mid-write leaves the database intact.
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { openDb } from './db'

describe('crash safety', () => {
  it('a process killed with SIGKILL mid-write leaves a consistent database', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'eva-kill-')), 'eva.db')
    openDb(file).close() // schema and WAL mode
    const writer = `
      const Database = require(${JSON.stringify(resolve(__dirname, '../../../node_modules/better-sqlite3'))});
      const db = new Database(${JSON.stringify(file)});
      db.pragma('journal_mode = WAL');
      const add = db.prepare("INSERT INTO memories (content, created_at, updated_at, source, category) VALUES (?, 'x', 'x', 'test', 'fact')");
      const many = db.transaction((n) => { for (let i = 0; i < 200; i++) add.run('memory ' + n + '-' + i) });
      let n = 0; for (;;) many(n++);
    `
    const child = spawn(process.execPath, ['-e', writer], { stdio: 'ignore' })
    await new Promise((r) => setTimeout(r, 1200))
    child.kill('SIGKILL')
    await new Promise((r) => child.once('exit', r))
    const db = new Database(file)
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    const rows = (db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n
    expect(rows % 200).toBe(0) // only whole transactions, never half of one
    expect((db.prepare("SELECT COUNT(*) AS n FROM memories_fts WHERE memories_fts MATCH 'memory'").get() as { n: number }).n).toBe(rows)
    db.close()
  }, 30_000)
})
