// SQLite with FTS5. WAL mode, so a crash or power cut mid-write leaves the database intact.
import { chmodSync, existsSync, writeFileSync } from 'node:fs'
import Database from 'better-sqlite3'

export type Db = Database.Database

const MIGRATIONS: string[] = [
  // v1: memories, conversations and messages, each searchable with FTS5 kept in sync by triggers
  `
  CREATE TABLE memories (
    id INTEGER PRIMARY KEY,
    content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source TEXT NOT NULL,
    category TEXT
  );
  CREATE VIRTUAL TABLE memories_fts USING fts5(content, category, content='memories', content_rowid='id');
  CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts(rowid, content, category) VALUES (new.id, new.content, new.category);
  END;
  CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, category) VALUES ('delete', old.id, old.content, old.category);
  END;
  CREATE TRIGGER memories_au AFTER UPDATE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, category) VALUES ('delete', old.id, old.content, old.category);
    INSERT INTO memories_fts(rowid, content, category) VALUES (new.id, new.content, new.category);
  END;

  CREATE TABLE conversations (
    id INTEGER PRIMARY KEY,
    started_at TEXT NOT NULL,
    last_at TEXT NOT NULL,
    summary TEXT
  );
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('you', 'eva')),
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX messages_by_conversation ON messages(conversation_id, id);
  CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='id');
  CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  END;
  `,
  // v2: imported ChatGPT and Claude chat history, separate from memories (brief section 8)
  `
  CREATE TABLE chat_imports (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('chatgpt', 'claude')),
    file TEXT NOT NULL,
    fingerprint TEXT NOT NULL UNIQUE,
    exported_at TEXT NOT NULL,
    covers_until TEXT,
    imported_at TEXT NOT NULL,
    conversations INTEGER NOT NULL
  );
  CREATE TABLE chat_conversations (
    id INTEGER PRIMARY KEY,
    import_id INTEGER NOT NULL REFERENCES chat_imports(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
  );
  CREATE TABLE chat_messages (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT
  );
  CREATE INDEX chat_messages_by_conversation ON chat_messages(conversation_id, id);
  CREATE VIRTUAL TABLE chat_messages_fts USING fts5(text, content='chat_messages', content_rowid='id');
  CREATE TRIGGER chat_messages_ai AFTER INSERT ON chat_messages BEGIN
    INSERT INTO chat_messages_fts(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER chat_messages_ad AFTER DELETE ON chat_messages BEGIN
    INSERT INTO chat_messages_fts(chat_messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  END;
  CREATE VIRTUAL TABLE chat_titles_fts USING fts5(title, content='chat_conversations', content_rowid='id');
  CREATE TRIGGER chat_conversations_ai AFTER INSERT ON chat_conversations BEGIN
    INSERT INTO chat_titles_fts(rowid, title) VALUES (new.id, new.title);
  END;
  CREATE TRIGGER chat_conversations_ad AFTER DELETE ON chat_conversations BEGIN
    INSERT INTO chat_titles_fts(chat_titles_fts, rowid, title) VALUES ('delete', old.id, old.title);
  END;
  `,
  // v3: memory importance (standing preferences are retrieved first) and app settings (memory on/off)
  `
  ALTER TABLE memories ADD COLUMN importance INTEGER NOT NULL DEFAULT 2 CHECK (importance BETWEEN 1 AND 3);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `
]

/** Opens (and migrates) the database. Pass ':memory:' in tests. */
export function openDb(file: string): Db {
  if (file !== ':memory:') {
    // Owner-only (600) before SQLite opens it; SQLite gives -wal and -shm the same mode.
    if (!existsSync(file)) writeFileSync(file, '', { mode: 0o600 })
    for (const f of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(f)) chmodSync(f, 0o600)
  }
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  const version = db.pragma('user_version', { simple: true }) as number
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!)
      db.pragma(`user_version = ${v + 1}`)
    })()
  }
  return db
}

const STOPWORDS = new Set(
  'a an and are as at be but by do for from how i in is it me my of on or so that the this to was what when where who why with you your eva'.split(' ')
)

/**
 * Builds a safe FTS5 query from free text: words only, each quoted, OR-ed. User text never
 * reaches FTS syntax directly. Returns null when nothing searchable is left.
 */
export function ftsQuery(text: string): string | null {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter((w) => w.length > 1 && !STOPWORDS.has(w))
  if (words.length === 0) return null
  return words.slice(0, 12).map((w) => `"${w}"`).join(' OR ')
}
