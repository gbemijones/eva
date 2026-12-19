# Architecture

One Electron app, modular monolith. The specification is docs/SPEC.md. Only what exists is listed here.

## Processes

```
Renderer (React, sandboxed, eva://app)
  orb, panel, text input
        |  window.eva (preload), named IPC channels only
Main process (trusted)
  window, global shortcuts, IPC handlers, eva:// protocol, status
```

## Voice data flow

```
mic (renderer, getUserMedia) -> AudioWorklet 16 kHz, 100 ms frames -> IPC eva:audio-frame
  -> main: VoiceLoop
       waiting:   frame -> wake word detector (sherpa KWS) -> dropped
       listening: frame -> Silero VAD -> complete utterance
       busy:      frames dropped (echo guard) while whisper-cli transcribes and `say` speaks
       followup:  8 s of listening without the wake word, then back to waiting
  utterance -> whisper-cli (stdin WAV) -> transcript
           -> speaker embedding -> cosine vs voiceprint -> verified / not verified
```

## Tool execution path

1. Claude returns a `tool_use` block.
2. The gateway checks the tool name against the registry and validates the arguments with Zod.
3. The gateway applies the category policy and, if needed, creates a one-time approval bound to the exact arguments.
4. The approval card (and, for voice requests, a spoken prompt) asks the user. Code checks the answer.
5. The gateway runs the tool once, and the result goes back to Claude wrapped as untrusted content.

No tools are registered yet (Milestone 3); the path exists before any real tool.

## Modules (current)

| Path | Responsibility |
| --- | --- |
| src/main/index.ts | App lifecycle, window, shortcuts, IPC handlers, eva:// file serving |
| src/main/security.ts | webPreferences, CSP, IPC sender check, eva:// path resolution |
| src/preload/index.ts | Exposes `window.eva` with named methods only |
| src/renderer/ | React UI: orb states, panel, text input |
| src/shared/ipc.ts | Channel names, orb states, status types |
| src/shared/schemas.ts | Zod schemas for IPC arguments |
| src/main/config.ts | Loads and validates config/voice.json |
| src/main/voice/loop.ts | Listening state machine (pure, unit-tested) |
| src/main/voice/engines.ts | sherpa-onnx wake word, VAD and embeddings; whisper-cli; `say` |
| src/main/voice/index.ts | Voice controller: mute, enrollment, verification, replies |
| src/main/voice/speaker.ts, voices.ts, wav.ts | Pure helpers: cosine scoring, voice choice, WAV encoding |
| src/renderer/mic.ts, public/mic-worklet.js | Mic capture and 100 ms framing |
| config/voice.json, config/keywords.txt | Voice settings and the wake word |
| src/main/ai/claude.ts | Claude Messages API client: caching layout, tool loop through the gateway, usage recording |
| src/main/ai/assistant.ts | One request end to end: session commands, Claude turn, approvals (card and spoken), stop, errors |
| src/main/ai/persona.ts | Static system prompt, per-reply sass/yab note, session commands |
| src/main/security/gateway.ts | Approval gateway and audit log |
| src/main/usage/index.ts | Cost estimates, usage JSONL, spending caps |
| src/main/credentials.ts | safeStorage key storage, FileVault check, native key dialog |
| config/eva.json, config/model-pricing.json, config/persona/*.md | Claude settings, caps and personality dials; prices; persona (core, safety, personality, emotion, voice) |
| src/main/memory/db.ts, store.ts | SQLite + FTS5: memories, conversations, messages |
| src/main/memory/tool.ts | `save_memory` gateway tool, remember-intent detection |
| src/main/backup.ts, backups.ts | Encrypted backup format; folder, passphrase, schedule, restore |
| src/renderer/Memories.tsx | Memory panel and backup controls |
| src/main/google/ | Google OAuth (auth.ts), Gmail, Calendar, Drive, Docs, Sheets tools, heads-up poller |
| src/main/ai/routines.ts, rundown.ts | Meeting prep, inbox triage, news rundown (code-detected routines) |
| src/main/ai/mood.ts, feedback.ts | Mood cues, corrections, dictation and memory toggles (code, no AI calls) |
| src/main/ai/chatgpt.ts | Ask-ChatGPT tool (OpenAI, cost and approval rules) |
| src/main/memory/chats.ts | Imported ChatGPT and Claude history (separate FTS index) |
| src/main/media/spotifyWeb.ts | Spotify PKCE sign-in and search |
| src/main/computer/browser.ts | Eva browser (Playwright, allowlist, blocklist, approved submit) |
| src/main/computer/helper.ts, computer.ts | EvaHelper client and computer-control tools (plans, dictation) |
| helper/EvaHelper.swift | Native helper: Accessibility, Screen Recording, LocalAuthentication, fixed commands over a Unix socket |
| src/main/resilience.ts | Crash log, process and window guards |
| src/renderer/Orb.tsx, orbShader.ts, jelly.ts | Orb styles (baked WebGL loops, CSS nebula) and liquid touch |
| src/renderer/Settings.tsx | Connections health, orb picker, startup, voice, backups, revoke all |
| config/persona/ | Persona modules assembled into the cached system prompt |

## IPC

| Channel | Direction | Argument | Validation |
| --- | --- | --- | --- |
| eva:get-status | renderer to main | none | sender check |
| eva:submit-text | renderer to main | string | sender check + Zod (1 to 4000 chars, trimmed) |
| eva:toggle-mute | renderer to main | none | sender check |
| eva:toggle-panel | renderer to main | none | sender check |
| eva:start-enrollment, eva:cancel-enrollment | renderer to main | none | sender check |
| eva:quit | renderer to main | none | sender check |
| eva:connect-claude | renderer to main | none | sender check (the key itself is entered in a native dialog in main) |
| eva:answer-approval | renderer to main | { id, approved } | sender check + Zod (uuid, boolean) |
| eva:list-memories, eva:update-memory, eva:delete-memory | renderer to main | query / { id, content, category } / id | sender check + Zod |
| eva:backup-info, -choose-folder, -set-passphrase, -now, -restore | renderer to main | none | sender check (folder, file and passphrase come from native dialogs in main) |
| eva:audio-frame | renderer to main (send) | Float32Array | sender check, type, 1 to 16000 samples, mic must be open |
| eva:mic-error | renderer to main (send) | string | sender check, truncated to 200 chars |
| eva:status | main to renderer | Status | n/a |
| eva:line | main to renderer | Line | n/a |

Every handler checks: the sender is Eva's window, the frame is the main frame, and the frame URL is eva://app (or the Vite dev server in development). Rejections are logged and throw.
