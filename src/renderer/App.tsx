import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Brain, ChatsCircle, Check, Fingerprint, GearSix, LockSimple, Microphone, MicrophoneSlash, PaperPlaneRight, Plugs, Power, SealCheck, WarningCircle, X } from '@phosphor-icons/react'
import { STATE_LABELS, type Line, type Status } from '../shared/ipc'
import { closeMic, openMic } from './mic'
import { Memories } from './Memories'
import { Orb, type OrbStyle } from './Orb'
import { Settings } from './Settings'

// The chosen orb look, kept in this browser profile (a display preference; nothing private).
const ORB_KEY = 'eva.orbStyle'
function loadOrbStyle(): OrbStyle {
  try {
    const v = localStorage.getItem(ORB_KEY)
    return v === 'nebula' || v === 'plasma' || v === 'ribbons' || v === 'symbiote' ? v : 'ribbons'
  } catch {
    return 'ribbons'
  }
}
import { handleSpeech } from './player'

/** One thing that needs the owner's attention: a short line and one action. */
type Attention = { key: string; text: string; action?: { label: string; run(): void; disabled?: boolean } }

/** Connections and setup that need attention, most important first. Empty when all is well. */
function attention(status: Status): Attention[] {
  const out: Attention[] = []
  // With FileVault off, Connect still works: Eva asks the user to accept a warning first (owner, 2026-11-26).
  if (!status.claude.connected) {
    out.push({ key: 'claude', text: 'Claude is not connected', action: { label: 'Connect', run: () => void window.eva.connectClaude() } })
    return out
  }
  const g = status.google
  const daysLeft = g.expiresAt ? (new Date(g.expiresAt).getTime() - Date.now()) / 86_400_000 : 0
  if (!g.connected || g.expired || daysLeft <= 1 || g.missingScopes) {
    // The countdown assumes a Google project in Testing (7-day access); Google's own rejection sets "expired".
    const text = !g.connected
      ? 'Google is not connected'
      : g.expired
        ? 'Google access ended: reconnect'
        : g.missingScopes
          ? `Google is missing: ${g.missingScopes.join(', ')}`
          : `If your Google project is in Testing, access ends in ${Math.max(1, Math.round(daysLeft * 24))} hours`
    out.push({ key: 'google', text, action: { label: g.connected ? 'Reconnect' : 'Connect', run: () => void window.eva.connectGoogle() } })
  }
  if (!status.services.openai) out.push({ key: 'openai', text: 'Ask ChatGPT is off', action: { label: 'Connect', run: () => void window.eva.connectOpenAI() } })
  if (!status.services.spotify) out.push({ key: 'spotify', text: 'Spotify search is off', action: { label: 'Connect', run: () => void window.eva.connectSpotify() } })
  if (status.voice.ready && !status.muted && !status.voice.enrolled && !status.voice.enrolling) {
    out.push({ key: 'voice', text: 'Your voice is not set up', action: { label: 'Set up', run: () => void window.eva.startEnrollment() } })
  }
  return out
}

function Connections({ items }: { items: Attention[] }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (items.length === 0) return null
  const urgent = items[0]!
  return (
    <div className={`attention${open ? ' open' : ''}`}>
      <div className="attention-row">
        <Plugs size={15} weight="duotone" aria-hidden="true" />
        <span className="attention-text">{urgent.text}</span>
        {urgent.action && (
          <button className="btn small" onClick={urgent.action.run} disabled={urgent.action.disabled}>
            {urgent.action.label}
          </button>
        )}
        {items.length > 1 && (
          <button className="link" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'Less' : `+${items.length - 1}`}
          </button>
        )}
      </div>
      {open &&
        items.slice(1).map((a) => (
          <div className="attention-row sub" key={a.key}>
            <span className="attention-text">{a.text}</span>
            {a.action && (
              <button className="btn small ghost" onClick={a.action.run} disabled={a.action.disabled}>
                {a.action.label}
              </button>
            )}
          </div>
        ))}
    </div>
  )
}

function VerifiedTag({ line }: { line: Line }): React.JSX.Element | null {
  if (line.role !== 'you' || line.verified === undefined) return null
  if (line.verified === null) return <span className="tag">voice not set up</span>
  return (
    <span className={`tag ${line.verified ? 'ok' : 'no'}`}>
      {line.verified ? <SealCheck size={12} weight="fill" aria-hidden="true" /> : <WarningCircle size={12} weight="fill" aria-hidden="true" />}
      {line.verified ? 'your voice' : 'not verified'}
      {line.score !== undefined && <span className="tag-score">{line.score}</span>}
    </span>
  )
}

export function App() {
  const [status, setStatus] = useState<Status | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [draft, setDraft] = useState('')
  const [tab, setTab] = useState<'chat' | 'memories' | 'settings'>('chat')
  const [orbStyle, setOrbStyle] = useState<OrbStyle>(loadOrbStyle)
  const chooseOrb = (s: OrbStyle): void => {
    setOrbStyle(s)
    try {
      localStorage.setItem(ORB_KEY, s)
    } catch {
      // the choice still applies for this session
    }
  }
  const listEnd = useRef<HTMLLIElement>(null)

  useEffect(() => {
    void window.eva.getStatus().then(setStatus)
    const offStatus = window.eva.onStatus(setStatus)
    const offLine = window.eva.onLine((line) => setLines((l) => [...l, line]))
    const offSpeech = window.eva.onSpeech((cmd) => handleSpeech(cmd, window.eva.playDone))
    return () => {
      offStatus()
      offLine()
      offSpeech()
    }
  }, [])

  // The mic is open exactly when main says so. Failures go back to main, which mutes.
  const micOpen = status?.micOpen ?? false
  useEffect(() => {
    if (!micOpen) {
      void closeMic()
      return
    }
    let retries = 0
    const open = (): void => {
      openMic(window.eva.sendAudio, window.eva.sendEcho, () => {
        // The mic dropped (device change or audio service restart): reopen, up to three times.
        void closeMic().then(() => (retries++ < 3 ? setTimeout(open, 1000) : window.eva.micError('The microphone stopped and could not be reopened.')))
      }).catch((err: unknown) => {
        void closeMic()
        window.eva.micError(err instanceof Error ? err.message : String(err))
      })
    }
    open()
  }, [micOpen])

  useEffect(() => {
    void listEnd.current?.scrollIntoView({ block: 'end' }) // returns a Promise in newer Chromium: not a cleanup
  }, [lines.length, tab, status?.panelOpen])

  if (!status) return null
  const label = STATE_LABELS[status.state]
  const { voice } = status

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    const text = draft.trim()
    if (!text) return
    setDraft('')
    setLines((l) => [...l, { role: 'you', text }])
    try {
      const result = await window.eva.submitText(text)
      if (result.reply) setLines((l) => [...l, { role: 'eva', text: result.reply }])
    } catch {
      setLines((l) => [...l, { role: 'eva', text: 'That input was rejected.' }])
    }
  }

  const usage = status.usage
  const spent = Math.min(1, usage.totalCapUsd > 0 ? usage.totalUsd / usage.totalCapUsd : 0)

  return (
    <main className={status.panelOpen ? 'root open' : 'root'}>
      <div className="orb-row">
        <Orb state={status.state} orbStyle={orbStyle} acting={status.acting} micOpen={status.micOpen} label={label} onClick={() => void window.eva.togglePanel()} />
        {status.acting && (
          <span className="acting-badge" role="status" title="Eva is using your Mac. ⌘⇧⎋ stops her.">
            Acting · ⌘⇧⎋
          </span>
        )}
      </div>
      {status.panelOpen && status.locked && (
        <section className="panel locked" aria-label="Eva is locked">
          <div className="locked-view">
            <LockSimple size={28} weight="duotone" aria-hidden="true" />
            <p className="empty-title">Eva is locked</p>
            <p className="empty-body">She locked with your Mac. Unlock with your Mac password.</p>
            <button className="btn primary" onClick={() => void window.eva.unlock()}>
              Unlock
            </button>
          </div>
        </section>
      )}
      {status.panelOpen && !status.locked && (
        <section className="panel" aria-label="Eva panel">
          <header className="panel-head">
            <div className="who">
              <span className="brand">Eva</span>
              <span className={`state-chip s-${status.state}`} role="status">
                {label}
              </span>
            </div>
            <div className="tabs" role="tablist" aria-label="View">
              <button role="tab" aria-selected={tab === 'chat'} className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')} title="Conversation">
                <ChatsCircle size={16} weight={tab === 'chat' ? 'fill' : 'regular'} aria-hidden="true" />
                <span className="sr">Conversation</span>
              </button>
              <button role="tab" aria-selected={tab === 'memories'} className={tab === 'memories' ? 'on' : ''} onClick={() => setTab('memories')} title="Memory">
                <Brain size={16} weight={tab === 'memories' ? 'fill' : 'regular'} aria-hidden="true" />
                <span className="sr">Memory</span>
              </button>
              <button role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')} title="Settings">
                <GearSix size={16} weight={tab === 'settings' ? 'fill' : 'regular'} aria-hidden="true" />
                <span className="sr">Settings</span>
              </button>
            </div>
            <div className="head-actions">
              <button
                className={`icon${status.muted ? ' off' : ''}`}
                onClick={() => void window.eva.toggleMute()}
                disabled={!voice.ready}
                title={status.muted ? 'Unmute' : 'Mute'}
                aria-label={status.muted ? 'Unmute' : 'Mute'}
              >
                {status.muted ? <MicrophoneSlash size={16} aria-hidden="true" /> : <Microphone size={16} weight="fill" aria-hidden="true" />}
              </button>
              <button className="icon" onClick={() => void window.eva.quit()} title="Quit Eva" aria-label="Quit Eva">
                <Power size={16} aria-hidden="true" />
              </button>
            </div>
          </header>

          {status.message && (
            <p className="notice" role="status">
              {status.message}
            </p>
          )}

          {voice.enrolling ? (
            <div className="enroll" role="status">
              <div className="enroll-top">
                <Fingerprint size={18} weight="duotone" aria-hidden="true" />
                <span>
                  Voice setup, {voice.enrolling.done + 1} of {voice.enrolling.total}
                </span>
                <button className="link" onClick={() => void window.eva.cancelEnrollment()}>
                  Cancel
                </button>
              </div>
              <p className="enroll-prompt">“{voice.enrolling.prompt}”</p>
              <div className="enroll-steps" aria-hidden="true">
                {Array.from({ length: voice.enrolling.total }, (_, i) => (
                  <span key={i} className={i < voice.enrolling!.done ? 'done' : i === voice.enrolling!.done ? 'now' : ''} />
                ))}
              </div>
            </div>
          ) : (
            <Connections items={attention(status)} />
          )}

          {status.approval && (
            <div className="approval" role="alertdialog" aria-label="Approval needed">
              <p className="approval-kicker">Needs your OK</p>
              <p className="approval-summary">{status.approval.summary}</p>
              {status.approval.preview && (
                <pre className="approval-preview" tabIndex={0} aria-label="Exactly what will happen">
                  {status.approval.preview}
                </pre>
              )}
              <div className="approval-actions">
                <button className="btn primary" onClick={() => void window.eva.answerApproval(status.approval!.id, true)}>
                  <Check size={15} weight="bold" aria-hidden="true" />
                  Approve
                </button>
                <button className="btn ghost" onClick={() => void window.eva.answerApproval(status.approval!.id, false)}>
                  <X size={15} weight="bold" aria-hidden="true" />
                  Cancel
                </button>
                <span className="approval-hint">or say “approve”</span>
              </div>
            </div>
          )}

          {tab === 'memories' && <Memories />}
          {tab === 'settings' && (
            <Settings status={status} orbStyle={orbStyle} onOrbStyle={chooseOrb} state={status.state} voiceEnrolled={voice.enrolled} voiceReady={voice.ready && !status.muted} />
          )}
          <ol className="history" aria-live="polite" hidden={tab !== 'chat'}>
            {lines.length === 0 && (
              <li className="empty">
                <p className="empty-title">Say “Eva” and ask.</p>
                <p className="empty-body">Or type below. Your conversation shows here.</p>
              </li>
            )}
            {lines.map((line, i) => (
              <li key={i} className={`msg ${line.role}`}>
                <p className="msg-text">{line.text}</p>
                <VerifiedTag line={line} />
              </li>
            ))}
            <li ref={listEnd} className="end" aria-hidden="true" />
          </ol>

          <footer className="panel-foot">
            <form onSubmit={submit} className="composer">
              <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Message Eva" maxLength={4000} aria-label="Message to Eva" autoFocus />
              <button type="submit" className="send" disabled={!draft.trim()} aria-label="Send">
                <PaperPlaneRight size={16} weight="fill" aria-hidden="true" />
              </button>
            </form>
            <div className={`spend ${usage.capReached ? 'cap' : usage.warn ? 'warn' : ''}`} title="Estimates, not Anthropic's billing records">
              <span className="spend-bar" aria-hidden="true">
                <span style={{ transform: `scaleX(${spent})` }} />
              </span>
              <span className="spend-text">
                ${usage.totalUsd.toFixed(2)} of ${usage.totalCapUsd} this month
                {usage.testUsd > 0 && <span className="muted"> · tests ${usage.testUsd.toFixed(2)}</span>}
              </span>
            </div>
          </footer>
        </section>
      )}
    </main>
  )
}
