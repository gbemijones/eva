import { useEffect, useState } from 'react'
import type { BackupInfo, MemoryItem } from '../shared/ipc'

/** Memory manager: view, search, edit and delete. Shows when and why each memory was saved. */
export function Memories() {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<MemoryItem[]>([])
  const [editing, setEditing] = useState<{
    id: number
    content: string
  } | null>(null)
  const [enabled, setEnabled] = useState(true)

  const refresh = (q = query): void => void window.eva.listMemories(q).then(setItems)
  useEffect(() => {
    refresh('')
    void window.eva.memoryEnabled().then(setEnabled)
  }, [])

  async function toggle(): Promise<void> {
    setEnabled(await window.eva.setMemoryEnabled(!enabled))
  }

  async function removeAll(): Promise<void> {
    if (!window.confirm(`Delete all ${items.length} memories?\n\nThis cannot be undone.`)) return
    await window.eva.deleteAllMemories()
    refresh()
  }

  async function save(): Promise<void> {
    if (!editing || !editing.content.trim()) return
    const item = items.find((m) => m.id === editing.id)
    await window.eva.updateMemory(editing.id, editing.content, item?.category ?? null)
    setEditing(null)
    refresh()
  }

  async function remove(m: MemoryItem): Promise<void> {
    if (!window.confirm(`Delete this memory?\n\n"${m.content}"\n\nThis cannot be undone.`)) return
    await window.eva.deleteMemory(m.id)
    refresh()
  }

  return (
    <div className="memories">
      <input
        className="memory-search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          refresh(e.target.value)
        }}
        placeholder="Search memories"
        aria-label="Search memories"
      />
      <span className="memory-buttons">
        <button className="btn small ghost" onClick={() => void toggle()} aria-pressed={enabled}>
          {enabled ? 'Memory on' : 'Memory off'}
        </button>
        <button className="btn small ghost" onClick={() => void removeAll()} disabled={items.length === 0}>
          Delete all
        </button>
      </span>
      {!enabled && <p className="notice">Memory is off: Eva saves nothing and uses no memories until you turn it on.</p>}
      {items.length === 0 && <p className="notice">{query ? 'No matching memories.' : 'No memories yet. Say "Eva, remember…".'}</p>}
      <ul className="memory-list">
        {items.map((m) => (
          <li key={m.id}>
            {editing?.id === m.id ? (
              <>
                <textarea value={editing.content} onChange={(e) => setEditing({ id: m.id, content: e.target.value })} aria-label="Edit memory" maxLength={2000} />
                <span className="memory-buttons">
                  <button className="btn small primary" onClick={() => void save()}>
                    Save
                  </button>
                  <button className="btn small ghost" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </span>
              </>
            ) : (
              <>
                <p className="memory-content">{m.content}</p>
                <p className="memory-meta">
                  Saved {m.createdAt.slice(0, 10)}
                  {m.updatedAt !== m.createdAt && `, edited ${m.updatedAt.slice(0, 10)}`} · {m.source}
                  {m.category && ` · ${m.category}`}
                </p>
                <span className="memory-buttons">
                  <button className="btn small ghost" onClick={() => setEditing({ id: m.id, content: m.content })}>
                    Edit
                  </button>
                  <button className="btn small ghost" onClick={() => void remove(m)}>
                    Delete
                  </button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Encrypted daily backups: folder, passphrase, back up now, restore. */
export function Backups() {
  const [info, setInfo] = useState<BackupInfo | null>(null)
  const refresh = (): void => void window.eva.backupInfo().then(setInfo)
  useEffect(refresh, [])
  const run = (fn: () => Promise<void>) => () => void fn().then(refresh)
  return (
    <div className="backups">
      <p className="memory-meta">
        Backups: {info?.folder ?? 'no folder'} · {info?.hasPassphrase ? 'passphrase set' : 'no passphrase'} · last{' '}
        {info?.lastAt ? info.lastAt.slice(0, 16).replace('T', ' ') : 'never'}
      </p>
      <span className="memory-buttons">
        <button className="btn small ghost" onClick={run(window.eva.backupChooseFolder)}>
          Folder…
        </button>
        <button className="btn small ghost" onClick={run(window.eva.backupSetPassphrase)}>
          Passphrase…
        </button>
        <button className="btn small ghost" onClick={run(window.eva.backupNow)} disabled={!info?.folder || !info.hasPassphrase}>
          Back up now
        </button>
        <button className="btn small ghost" onClick={run(window.eva.exportData)}>
          Export…
        </button>
        <button className="btn small ghost" onClick={run(window.eva.backupRestore)}>
          Restore or import…
        </button>
      </span>
    </div>
  )
}
