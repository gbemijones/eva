// Dev-only design preview: when the renderer is opened in a plain browser (no preload, so no
// window.eva), this fakes Eva's API with sample data. ?state=speaking&panel=1&approval=1&cycle=1
// Never bundled into a production build path that has window.eva.
import type { Line, OrbState, Status } from '../shared/ipc'

export function installPreview(): void {
  const q = new URLSearchParams(location.search)
  if (q.get('bg')) document.documentElement.style.background = `#${q.get('bg')}` // see the orb on a backdrop
  const states: OrbState[] = ['waiting', 'listening', 'transcribing', 'thinking', 'speaking', 'executing', 'awaiting_approval', 'error', 'muted']
  let status: Status = {
    state: (q.get('state') as OrbState) ?? 'waiting',
    muted: q.get('state') === 'muted',
    micOpen: q.get('state') !== 'muted',
    panelOpen: q.get('panel') === '1',
    voice: { ready: true, enrolled: true, wakeWordEnabled: true, enrolling: q.get('enroll') ? { done: 2, total: 5, prompt: 'Eva, what is on my calendar this afternoon?' } : null },
    claude: { connected: true, disk: 'on' },
    google: { connected: true, email: 'me@example.com', expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
    services: { openai: true, spotify: q.get('attention') !== '1', elevenlabs: q.get('eleven') !== '0' },
    approval:
      q.get('approval') === '1'
        ? { id: 'a1', summary: 'Send email to ada@example.com, subject "Q4 numbers"', preview: 'To: ada@example.com\nSubject: Q4 numbers\n\nHi Ada,\nThe Q4 numbers are attached. Revenue closed at 41.2M naira.\nBest' }
        : null,
    acting: q.get('acting') === '1',
    online: q.get('offline') !== '1',
    locked: q.get('locked') === '1',
    usage: { anthropicUsd: 3.12, totalUsd: 3.48, testUsd: 0.36, rundownUsd: 0.4, warn: false, capReached: false, anthropicCapUsd: 15, totalCapUsd: 30 }
  } as Status
  const statusListeners = new Set<(s: Status) => void>()
  const lineListeners = new Set<(l: Line) => void>()
  const set = (patch: Partial<Status>): void => {
    status = { ...status, ...patch }
    statusListeners.forEach((f) => f(status))
  }
  if (q.get('cycle')) {
    let i = 0
    setInterval(() => set({ state: states[++i % states.length]!, muted: states[i % states.length] === 'muted' }), 2500)
  }
  const sample: Line[] = [
    { role: 'you', text: "What's on my calendar this afternoon?", verified: true, score: 0.42 },
    { role: 'eva', text: 'Standup at 2, then nothing until the Ada call at 4:30. Try not to fill it with emails.' },
    { role: 'you', text: 'Draft a reply to Ada saying the numbers are ready.', verified: true, score: 0.38 }
  ]
  const noop = async (): Promise<void> => {}
  ;(window as unknown as { eva: unknown }).eva = new Proxy(
    {
      getStatus: async () => status,
      onStatus: (f: (s: Status) => void) => (statusListeners.add(f), () => statusListeners.delete(f)),
      onLine: (f: (l: Line) => void) => {
        lineListeners.add(f)
        if (q.get('panel') === '1') setTimeout(() => sample.forEach((l) => f(l)), 50)
        return () => lineListeners.delete(f)
      },
      onSpeech: () => () => {},
      togglePanel: async () => set({ panelOpen: !status.panelOpen }),
      toggleMute: async () => set({ muted: !status.muted, state: status.muted ? 'waiting' : 'muted' }),
      submitText: async (t: string) => ({ reply: `You said: ${t}` }),
      listMemories: async () => [
        { id: 1, content: 'Keep answers short unless I ask', createdAt: '2026-11-20T10:00:00Z', updatedAt: '2026-11-20T10:00:00Z', source: 'You asked Eva to remember this', category: 'communication' },
        { id: 2, content: 'Acme launches in March', createdAt: '2026-11-21T10:00:00Z', updatedAt: '2026-11-21T10:00:00Z', source: "You approved Eva's proposal", category: 'project' }
      ],
      memoryEnabled: async () => true,
      backupInfo: async () => ({ folder: '~/Backups/Eva', hasPassphrase: true, lastAt: '2026-11-24T06:00:00Z' }),
      answerApproval: async () => set({ approval: null }),
      health: async () => ({ helper: { accessibility: true, screenRecording: true } }),
      loginItem: async () => ({ available: true, on: false }),
      listVoices: async () => ({
        current: 'Bella',
        voices: [
          { id: 'v1aaaaaa', name: 'Aria', category: 'premade' },
          { id: 'v2aaaaaa', name: 'Bella', category: 'premade' },
          { id: 'v3aaaaaa', name: 'Charlotte', category: 'premade' },
          { id: 'v4aaaaaa', name: 'My cloned voice with a very long name', category: 'cloned' }
        ]
      }),
      sampleVoice: () => new Promise((r) => setTimeout(() => r(true), 1200)),
      chooseVoice: async () => null
    },
    { get: (target, key) => (key in target ? target[key as keyof typeof target] : noop) }
  )
}
