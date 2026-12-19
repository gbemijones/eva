// Memories (saved only on the owner's say-so) and conversation history.
import { ftsQuery, type Db } from './db'

export type Memory = { id: number; content: string; createdAt: string; updatedAt: string; source: string; category: string | null; importance: number }

/** Memory categories (persona layer D). Standing ones shape every reply and are retrieved first. */
export const MEMORY_CATEGORIES = ['preference', 'communication', 'correction', 'boundary', 'interest', 'project', 'context', 'fact'] as const
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number]
export const STANDING_CATEGORIES: MemoryCategory[] = ['preference', 'communication', 'correction', 'boundary']

type MemoryRow = { id: number; content: string; created_at: string; updated_at: string; source: string; category: string | null; importance: number }
const toMemory = (r: MemoryRow): Memory => ({
  id: r.id,
  content: r.content,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  source: r.source,
  category: r.category,
  importance: r.importance
})

export class MemoryStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** Memory on/off (owner setting, persisted). Off: nothing is saved and nothing is retrieved. */
  get enabled(): boolean {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = 'memoryEnabled'").get() as { value: string } | undefined
    return r?.value !== 'false'
  }
  set enabled(on: boolean) {
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('memoryEnabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(on))
  }

  /** Only called after the owner said "remember this" or approved a proposed memory. */
  add(content: string, source: string, category: string | null = null, importance = 2): Memory {
    if (!this.enabled) throw new Error('Memory is off')
    const ts = this.now().toISOString()
    const r = this.db
      .prepare('INSERT INTO memories (content, created_at, updated_at, source, category, importance) VALUES (?, ?, ?, ?, ?, ?) RETURNING *')
      .get(content.trim(), ts, ts, source, category, importance) as MemoryRow
    return toMemory(r)
  }

  get(id: number): Memory | null {
    const r = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as MemoryRow | undefined
    return r ? toMemory(r) : null
  }

  /** Deletes every memory and its FTS entry (owner action from the panel). */
  deleteAll(): number {
    return this.db.prepare('DELETE FROM memories').run().changes
  }

  /**
   * Memories for one reply: standing preferences first (most important, most recent), then the
   * best keyword matches for the request. Never the whole table; nothing when memory is off.
   */
  forReply(text: string, standing = 5, relevant = 5): Memory[] {
    if (!this.enabled) return []
    const marks = STANDING_CATEGORIES.map(() => '?').join(', ')
    const pinned = (
      this.db.prepare(`SELECT * FROM memories WHERE category IN (${marks}) ORDER BY importance DESC, updated_at DESC LIMIT ?`).all(...STANDING_CATEGORIES, standing) as MemoryRow[]
    ).map(toMemory)
    const seen = new Set(pinned.map((m) => m.id))
    return [...pinned, ...this.search(text, relevant).filter((m) => !seen.has(m.id))]
  }

  update(id: number, content: string, category: string | null): Memory | null {
    const r = this.db
      .prepare('UPDATE memories SET content = ?, category = ?, updated_at = ? WHERE id = ? RETURNING *')
      .get(content.trim(), category, this.now().toISOString(), id) as MemoryRow | undefined
    return r ? toMemory(r) : null
  }

  /** Deletes the row; the trigger removes its FTS index entry. */
  delete(id: number): boolean {
    return this.db.prepare('DELETE FROM memories WHERE id = ?').run(id).changes === 1
  }

  list(limit = 200): Memory[] {
    return (this.db.prepare('SELECT * FROM memories ORDER BY updated_at DESC LIMIT ?').all(limit) as MemoryRow[]).map(toMemory)
  }

  /** FTS5 search, best matches first (bm25). Never returns the whole table. */
  search(text: string, limit = 5): Memory[] {
    const q = ftsQuery(text)
    if (!q) return []
    const rows = this.db
      .prepare(
        'SELECT m.* FROM memories_fts f JOIN memories m ON m.id = f.rowid WHERE memories_fts MATCH ? ORDER BY bm25(memories_fts) LIMIT ?'
      )
      .all(q, limit) as MemoryRow[]
    return rows.map(toMemory)
  }
}

export type HistoryMessage = { id: number; conversationId: number; role: 'you' | 'eva'; text: string; createdAt: string }
export type Conversation = { id: number; startedAt: string; lastAt: string; summary: string | null }

export class HistoryStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date()
  ) {}

  startConversation(): number {
    const ts = this.now().toISOString()
    return Number(this.db.prepare('INSERT INTO conversations (started_at, last_at) VALUES (?, ?)').run(ts, ts).lastInsertRowid)
  }

  add(conversationId: number, role: 'you' | 'eva', text: string): void {
    const ts = this.now().toISOString()
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO messages (conversation_id, role, text, created_at) VALUES (?, ?, ?, ?)').run(conversationId, role, text, ts)
      this.db.prepare('UPDATE conversations SET last_at = ? WHERE id = ?').run(ts, conversationId)
    })()
  }

  search(text: string, limit = 20): HistoryMessage[] {
    const q = ftsQuery(text)
    if (!q) return []
    return this.db
      .prepare(
        `SELECT m.id, m.conversation_id AS conversationId, m.role, m.text, m.created_at AS createdAt
         FROM messages_fts f JOIN messages m ON m.id = f.rowid WHERE messages_fts MATCH ? ORDER BY m.id DESC LIMIT ?`
      )
      .all(q, limit) as HistoryMessage[]
  }

  conversations(limit = 50): Conversation[] {
    return this.db
      .prepare('SELECT id, started_at AS startedAt, last_at AS lastAt, summary FROM conversations ORDER BY last_at DESC LIMIT ?')
      .all(limit) as Conversation[]
  }

  messages(conversationId: number): HistoryMessage[] {
    return this.db
      .prepare(
        'SELECT id, conversation_id AS conversationId, role, text, created_at AS createdAt FROM messages WHERE conversation_id = ? ORDER BY id'
      )
      .all(conversationId) as HistoryMessage[]
  }

  /** Conversations whose last message is older than the retention period and not yet summarized. */
  dueForSummary(retentionDays: number): Conversation[] {
    const cutoff = new Date(this.now().getTime() - retentionDays * 86_400_000).toISOString()
    return this.db
      .prepare(
        'SELECT id, started_at AS startedAt, last_at AS lastAt, summary FROM conversations WHERE last_at < ? AND summary IS NULL ORDER BY last_at'
      )
      .all(cutoff) as Conversation[]
  }

  /** Replaces a conversation's full text with a short session note. Summaries are not memories. */
  summarize(conversationId: number, summary: string): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE conversations SET summary = ? WHERE id = ?').run(summary, conversationId)
      this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(conversationId)
    })()
  }

  deleteConversation(id: number): boolean {
    return this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id).changes === 1
  }

  deleteAll(): void {
    this.db.prepare('DELETE FROM conversations').run()
  }
}
