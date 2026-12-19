// Settings tab: the orb's look (owner, 2026-11-24), voice setup and backups.
import { useEffect, useState } from 'react'
import { Check, CheckCircle, Play, SpinnerGap, WarningCircle } from '@phosphor-icons/react'
import type { CloudVoice, OrbState, Status } from '../shared/ipc'
import { Backups } from './Memories'
import { ORB_STYLES, Orb, type OrbStyle } from './Orb'

type Row = { name: string; ok: boolean; detail: string; action?: { label: string; run(): void; disabled?: boolean } }

/** Every connection and whether it needs attention (brief section 11). */
function healthRows(st: Status, helper: { accessibility: boolean; screenRecording: boolean } | null, helperError?: string): Row[] {
  const diskOk = st.claude.disk === 'on' || st.claude.disk === 'encrypting'
  const g = st.google
  const days = g.expiresAt ? (new Date(g.expiresAt).getTime() - Date.now()) / 86_400_000 : 0
  const googleOk = g.connected && !g.expired && !g.missingScopes && days > 1
  return [
    {
      name: 'FileVault',
      ok: diskOk,
      detail: diskOk
        ? 'On: the whole disk is encrypted'
        : st.claude.keysWithoutFileVault
          ? 'Off: keys are stored without disk encryption (you chose Store anyway). Turn on in System Settings > Privacy & Security > FileVault'
          : 'Off: Eva asks before storing keys. Turn on in System Settings > Privacy & Security > FileVault'
    },
    { name: 'Internet', ok: st.online, detail: st.online ? 'Online' : 'Offline: answers and accounts paused' },
    { name: 'Claude', ok: st.claude.connected, detail: st.claude.connected ? 'Connected' : 'Not connected', action: st.claude.connected ? undefined : { label: 'Connect', run: () => void window.eva.connectClaude() } },
    {
      name: 'Google',
      ok: googleOk,
      detail: !g.connected ? 'Not connected' : g.expired ? 'Access ended: reconnect' : `${g.email ?? 'Connected'}; in Testing mode, reconnect within ${Math.max(0, Math.floor(days))} days`,
      action: googleOk && days > 2 ? undefined : { label: g.connected ? 'Reconnect' : 'Connect', run: () => void window.eva.connectGoogle() }
    },
    { name: 'ChatGPT', ok: st.services.openai, detail: st.services.openai ? 'Connected' : 'Off', action: st.services.openai ? undefined : { label: 'Connect', run: () => void window.eva.connectOpenAI() } },
    { name: 'Voice (ElevenLabs)', ok: st.services.elevenlabs, detail: st.services.elevenlabs ? 'Connected' : 'Off: Ava speaks', action: st.services.elevenlabs ? undefined : { label: 'Connect', run: () => void window.eva.connectElevenLabs() } },
    { name: 'Spotify', ok: st.services.spotify, detail: st.services.spotify ? 'Connected' : 'Off', action: st.services.spotify ? undefined : { label: 'Connect', run: () => void window.eva.connectSpotify() } },
    { name: 'Microphone', ok: st.voice.ready && !st.muted, detail: !st.voice.ready ? 'Voice engines not ready' : st.muted ? 'Muted' : 'Listening for "Eva"' },
    {
      name: 'Computer control',
      ok: Boolean(helper?.accessibility && helper.screenRecording),
      detail: helper ? `Accessibility ${helper.accessibility ? 'on' : 'off'}, Screen Recording ${helper.screenRecording ? 'on' : 'off'}` : helperError ? 'EvaHelper not running' : 'Checking…'
    }
  ]
}

type Props = {
  status: Status
  orbStyle: OrbStyle
  onOrbStyle(style: OrbStyle): void
  state: OrbState
  voiceEnrolled: boolean
  voiceReady: boolean
}

export function Settings({ status, orbStyle, onOrbStyle, state, voiceEnrolled, voiceReady }: Props): React.JSX.Element {
  const shown: OrbState = state === 'muted' ? 'waiting' : state
  const [helper, setHelper] = useState<{ helper: { accessibility: boolean; screenRecording: boolean } | null; helperError?: string }>({ helper: null })
  useEffect(() => void window.eva.health().then(setHelper), [])
  const [login, setLogin] = useState<{ available: boolean; on: boolean }>({ available: false, on: false })
  useEffect(() => void window.eva.loginItem().then(setLogin), [])
  return (
    <div className="settings">
      <section className="settings-card" aria-labelledby="health-heading">
        <h2 id="health-heading">Connections</h2>
        <ul className="health">
          {healthRows(status, helper.helper, helper.helperError).map((r) => (
            <li key={r.name}>
              {r.ok ? <CheckCircle size={15} weight="fill" className="ok" aria-label="OK" /> : <WarningCircle size={15} weight="fill" className="warn" aria-label="Needs attention" />}
              <span className="health-name">{r.name}</span>
              <span className="health-detail">{r.detail}</span>
              {r.action && (
                <button className="btn small ghost" onClick={r.action.run} disabled={r.action.disabled}>
                  {r.action.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="settings-card" aria-labelledby="orb-heading">
        <h2 id="orb-heading">Orb</h2>
        <div className="orb-choices" role="radiogroup" aria-labelledby="orb-heading">
          {ORB_STYLES.map((s) => (
            <button key={s.id} role="radio" aria-checked={orbStyle === s.id} className={`orb-choice${orbStyle === s.id ? ' on' : ''}`} onClick={() => onOrbStyle(s.id)}>
              <span className="orb-choice-art">
                <Orb state={shown} orbStyle={s.id} label={s.name} preview />
              </span>
              <span className="orb-choice-name">
                {orbStyle === s.id && <Check size={12} weight="bold" aria-hidden="true" />}
                {s.name}
              </span>
            </button>
          ))}
        </div>
      </section>
      <section className="settings-card">
        <h2>Startup</h2>
        <div className="settings-row">
          <span>{login.available ? 'Open Eva when you log in' : 'Open at login works in the installed Eva.app'}</span>
          <button className={`btn small ${login.on ? 'primary' : 'ghost'}`} aria-pressed={login.on} disabled={!login.available} onClick={() => void window.eva.setLoginItem(!login.on).then(setLogin)}>
            {login.on ? 'On' : 'Off'}
          </button>
        </div>
      </section>
      <section className="settings-card">
        <h2>Voice</h2>
        <div className="settings-row">
          <span>{voiceEnrolled ? 'Your voice is set up' : 'Your voice is not set up'}</span>
          <button className="btn small ghost" onClick={() => void window.eva.startEnrollment()} disabled={!voiceReady}>
            {voiceEnrolled ? 'Redo' : 'Set up'}
          </button>
        </div>
        <VoicePicker connected={status.services.elevenlabs} />
      </section>
      <section className="settings-card">
        <h2>Backups and moving Macs</h2>
        <Backups />
      </section>
      <section className="settings-card danger">
        <h2>Revoke all</h2>
        <div className="settings-row">
          <span>Delete every stored key and token, and sign Eva's browser out of every site.</span>
          <button className="btn small ghost danger" onClick={() => void window.eva.revokeAll()}>
            Revoke all
          </button>
        </div>
      </section>
    </div>
  )
}

/** Eva's speaking voice: ElevenLabs voices with a spoken sample each; Ava when ElevenLabs is off. */
function VoicePicker({ connected }: { connected: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<{ current: string | null; voices: CloudVoice[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  if (!connected) {
    return (
      <div className="settings-row">
        <span>Eva speaks with Ava. Connect ElevenLabs above to choose another voice.</span>
      </div>
    )
  }
  const load = (): void => {
    setOpen(true)
    setError(null)
    void window.eva.listVoices().then((r) => ('error' in r ? setError(r.error) : setList(r)))
  }
  const sample = (id: string): void => {
    setPlaying(id)
    void window.eva.sampleVoice(id).then((ok) => {
      setPlaying(null)
      if (!ok) setError("Couldn't play a sample (Eva may be speaking). Try again.")
    })
  }
  const choose = (v: CloudVoice): void => {
    void window.eva.chooseVoice(v).then((err) => (err ? setError(err) : setList((l) => (l ? { ...l, current: v.name } : l))))
  }
  return (
    <div className="voice-picker">
      <div className="settings-row">
        <span>{list?.current ? `Eva's voice: ${list.current}` : "Eva's voice: ElevenLabs"}</span>
        {!open && (
          <button className="btn small ghost" onClick={load}>
            Change
          </button>
        )}
      </div>
      {error && <p className="voice-error">{error}</p>}
      {open && !list && !error && <p className="voice-error">Loading voices…</p>}
      {list && (
        <ul className="voice-list" aria-label="ElevenLabs voices">
          {list.voices.map((v) => {
            const inUse = v.name === list.current
            return (
              <li key={v.id} className={inUse ? 'on' : undefined}>
                <button className="btn small ghost icon" aria-label={`Play a sample of ${v.name}`} disabled={playing !== null} onClick={() => sample(v.id)}>
                  {playing === v.id ? <SpinnerGap size={13} className="spin" aria-hidden="true" /> : <Play size={13} weight="fill" aria-hidden="true" />}
                </button>
                <span className="voice-name">{v.name}</span>
                <span className="voice-kind">{v.category}</span>
                <button className={`btn small ${inUse ? 'primary' : 'ghost'}`} aria-pressed={inUse} disabled={inUse} onClick={() => choose(v)}>
                  {inUse ? 'In use' : 'Use'}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
