# Decisions

Significant technical choices and their reasons, oldest first. Each entry gives the decision, the reason and the date.

This is a trimmed public log. The full private history, with personal testing notes and account details, is not published. CPU and latency figures come from a 2017 dual-core Intel Mac unless stated otherwise. Expect different numbers on other Macs.

## 2026-11-22: Platform and foundations

- **Electron 45.4.1, pinned.** Newest supported major that runs on macOS 13 (Electron 44+ requires macOS 13). Bundles Chromium 156 and Node 24. Supported until 2027-04-27. Upgrade only after checking the minimum macOS version.
- **Node 24 for tooling.** Matches Electron's bundled Node major, so tests run on the same runtime family as the app.
- **electron-vite 6 and Vite 8** build main, preload and renderer from one config.
- **Custom `eva://app` scheme, not `file://`,** for the renderer, following Electron's security guidance. The CSP gets a real origin and the renderer stays away from file URLs.
- **IPC sender check compares protocol and host, not `URL.origin`.** `URL.origin` is `"null"` for custom schemes and would match any of them.
- **Global shortcuts:** Cmd+Shift+E show or hide, Cmd+Shift+M mute, Cmd+Shift+Escape stop.

## 2026-11-22: Voice engines

- **sherpa-onnx for wake word, VAD (Silero) and speaker verification (3D-Speaker).** Rejected: Picovoice (no personal-use licence; trial only, revocable, reports usage), openWakeWord (no Node runtime), SpeechBrain (Python only).
- **Mic capture in the renderer** (getUserMedia and an AudioWorklet at 16 kHz, 100 ms frames), sent to main over a validated IPC channel. No native audio module. Muting stops every track, so the mic is closed, not ignored.
- **sherpa-onnx runs in the main process.** Buffers are copied (`enableExternalBuffer=false`) because Electron forbids external buffers.
- **Synthetic voices are not a valid wake-word test.** The keyword model missed its own shipped keyword on macOS `say` audio, but detected every keyword in its real-speech test files. Tune on real voices only.
- **Wake word "Eva", not "Hey Eva".** Measured on a live voice, 10 tries per setting: `▁HE Y ▁E V A` reached at most 5/10; `▁E V A` reached 9/10 at threshold 0.05. Zero false triggers while reading aloud for about 20 s. Production: keyword `▁E V A`, threshold 0.08, boost 2.0. "Hey Eva" still works because it contains "Eva".
- **Speaker verification is cosine similarity** between the utterance embedding and the mean enrollment embedding. A failed or too-short check counts as not verified.
- **Speaker threshold 0.25, not 0.5.** At 0.5 the enrolled user was rejected every time (scores 0.30 to 0.42). Six synthetic voices through the speakers scored -0.06 to 0.17. Short requests (1 to 2.4 s) lower genuine scores.
- **Voiceprint** stored as safeStorage-encrypted JSON, mode 600. Refuses to save if encryption is unavailable.
- **macOS voice via `say`,** chosen from `say -v ?`: Premium, then Enhanced, then default English. Text goes in through stdin. Siri voices are not available to `say`. A forced speaking rate sounded processed, so `ttsRate` defaults to none.
- **Capture keeps the last 0.8 s before the wake word** and replays it, because the detector fires a few hundred ms late and clipped the start of requests.
- **End-of-speech silence 1.0 s, not 0.6 s,** so a pause after "Eva," does not split the request.
- **Wake-word-only utterances re-listen.** If the transcript is just "Eva", Eva captures the next segment as the request.
- **Orb window uses `type: 'panel'`,** Electron's documented way to float over full-screen apps on all Spaces. Rejected with evidence: `setVisibleOnAllWorkspaces({ visibleOnFullScreen: true })`, and re-showing the orb on each Space change.
- **Closing the window hides Eva; Quit is in the panel.** A stray Cmd+W or Cmd+Q aimed at the panel used to quit Eva silently.

## 2026-11-23: Claude and the gateway

- **Anthropic SDK 1.12.0, `claude-sonnet-5-5`, Messages API, client-side tools.** One model, no routing.
- **Usage and audit records are append-only JSONL** (`usage.jsonl`, `audit.jsonl`, mode 600). Token counts, costs, tool names and outcomes only. Never content or tool arguments.
- **Prompt caching layout:** tools, then the static system prompt with the cache breakpoint. Per-reply values (dials, whether a yab is allowed) go in a second, uncached system block so they never break the cache. Live: cache reads confirmed in usage fields; about $0.002 to $0.004 per turn at effort `low`.
- **Approval gateway** between Claude and every tool: allowlist, Zod validation, categories (read, prepare, sensitive, write, blocked), fail closed. Approval binds to a frozen, digest-checked copy of the arguments, is one-time and expires after 60 s. Only the gateway's recorded answer authorizes; a hook or the model claiming approval has no effect (tested).
- **Spoken approval is exact-match in code,** from a verified voice only. An unverified "yes" asks for a click. Eva listens for the answer without the wake word.
- **Emergency stop** aborts the Claude request, running tools and pending approvals.
- **Spending caps checked before every request:** warn at $10, Claude blocked at $15, every paid provider blocked at a $30 monthly total. Test runs are logged separately and never count. Prices come only from `config/model-pricing.json`; an unknown model is refused, not guessed.
- **Session commands are code, not Claude:** "tone it down", "not today", "too far". Code decides when a yab is allowed.
- **API keys are entered in a native hidden-input dialog from the main process** (fixed AppleScript, no interpolation), so a key never enters the renderer.
- **Streamed replies, spoken sentence by sentence.** A sentence splitter hands each complete sentence to the voice. One sample: first sentence spoken 0.75 s before the full reply was ready.

## 2026-11-23: Speech recognition

- **Parakeet TDT 0.6B v2 int8 via sherpa-onnx; whisper.cpp kept as an optional fallback.** Evidence on accented English: on AfriSpeech-200 test sets, Whisper base.en has 83.7% WER, small.en 54.9%, small 47.9%. Parakeet TDT 0.6B v2 has 32.6% in AfriSpeech-MultiBench (a different benchmark, not directly comparable). Transcription took 0.26 to 0.69 s for 0.5 to 2 s requests, against 4.4 to 6.3 s for Whisper base.en (indicative). Model licence CC-BY-4.0; SHA-256 verified. `decodeAsync` runs off the main thread.
- **whisper.cpp, when used, runs as `whisper-cli`, one process per utterance, WAV on stdin.** No audio on disk and no Node addon to rebuild for Electron.
- **Hotwords bias recognition toward Eva's name and session commands.** They may never contain approval phrases; config validation enforces it.

## 2026-11-23: Text to speech

- **Kokoro built in as an option; the macOS voice stays the default.** Kokoro int8 (Apache-2.0) runs through sherpa-onnx `generateAsync`, one sentence per chunk, played through Web Audio, never written to disk. Measured first audio: 5.7 to 7.7 s per sentence, 3.9 s model load. That fails the 1.5 s target, so it is not the default and setup does not download it.
- **Piper rejected** after a listening comparison: not natural enough.
- **macOS Premium voice time to first audio:** 1.3 s warm, 2.8 s on the first call after launch. Within the 1.5 s target once warm.

## 2026-11-23: Memory and history

- **SQLite with FTS5 via better-sqlite3 13.2.0,** WAL mode, database file mode 600. FTS indexes kept in sync by triggers, so deleting a memory removes its index entry. User text reaches FTS only as quoted words.
- **Memory creation only through the `save_memory` gateway tool.** Saved directly only when the user's own words ask to remember, typed or in the verified voice. Otherwise Eva proposes and the user approves.
- **Retrieval by bm25, capped,** sent after the cached prefix and labelled as data. No embeddings.
- **History:** a new conversation after 30 minutes idle. Conversations older than 30 days get a three-sentence summary, then their full text is deleted. Never deleted unsummarised.
- **Backups:** AES-256-GCM with a scrypt key from a passphrase (8+ characters) kept with safeStorage, so daily backups run unattended. Contents: database snapshot, config, voiceprint (decrypted inside the encrypted bundle so restores work on a new Mac). Never credentials. Newest 14 kept. Restore is staged and applied at the next start, before the database opens.

## 2026-11-23: Files and documents

- **File tools use Spotlight** (`mdfind -onlyin ~`). Query text is stripped to letters, digits and separators, so it is never Spotlight query syntax.
- **Exclusions enforced in code.** Always: outside home, `~/Library`, hidden files and folders. Config adds folder names and file-name patterns. Paths are checked as given and after resolving symlinks, at review and at run time. Excluded files never appear, not even as a count.
- **Sensitive files:** a search reports only a count; listing needs approval; each read or open needs its own approval. The direct-request exemption is decided in code: the request must be the user's own words this turn, contain a sensitive keyword found in the path, and share at least two words with the path.
- **Reading:** plain text directly; doc, docx, rtf, odt via macOS `textutil` (fixed binary and arguments, no shell); PDF via pdfjs-dist 6.5.438 (Apache-2.0, pure JS, no eval in v6). Over 20 MB refused. Only a query-matched excerpt (up to 6,000 characters) goes to Claude.
- **`open_file` refuses apps, scripts, installers, link files and executables,** because opening them would run code.
- **Documents in one output folder, never overwritten.** Word is built from Markdown with docx 9.16.0. Files are written with the exclusive `wx` flag; a repeated title becomes "Title (v2)".
- **File management tools are all Write.** Edits are exact-text replacements in plain text and Markdown only. Word files are not edited in place, because formatting would be lost. A backup copy is made before every edit. Trash uses `shell.trashItem`. No code path deletes permanently or empties the Trash; a test checks the module source.
- **Eva cannot change her own folder.** Found while adding the voice guide: without this, edit, move and trash tools could have changed Eva's own config after an approval.

## 2026-11-23: Reminders, Notes, Messages, clipboard, Spotify, launcher

- **Fixed scripts only.** Every AppleScript or JXA script is a constant. Values reach it only as `osascript` arguments after `--` (verified: arguments like `-e` or quotes arrive literally). A test compiles every script with `osacompile`.
- **Reminders:** create, list, complete. No delete tool. A due time sets both due date and alert, so it fires while Eva is closed.
- **Notes:** create and append only. Append refuses ambiguous titles and locked notes and never changes existing text.
- **Messages:** the recipient must come from a Contacts lookup this session or be a number stated in the user's own request. The audit log records the recipient, not the text. Delivery is not confirmed: Messages gives scripts no delivery status.
- **Gateway hooks:** optional `check(args, origin)` refuses a call before any prompt; optional `auditSummary(args)` keeps private text out of the audit log.
- **Clipboard reads without approval only when the user's own words mention the clipboard or copying.** Otherwise Eva asks, so an injection or another speaker cannot pull the clipboard silently.
- **Spotify playback through one fixed JXA script,** command and value as arguments, URIs validated against a strict pattern.
- **Claude Code launcher is the only shell command.** One constant AppleScript; folder and binary come from config and are quoted with `quoted form`. The model passes only a project name.

## 2026-11-23: News rundown

- **On demand only, built in code** from `config/news.json`. The search cap is enforced by the web search tool's own `max_uses`.
- **`pause_turn` handling.** With server-side tools the API can stop with `stop_reason: "pause_turn"`. Treating that as final produced empty answers after paid searches. Eva now sends the conversation back unchanged so the server resumes, and collects all text written in the turn.
- **No source list; attribution inside each sentence.** Claims are still credited and disagreement flagged. A source list is never spoken.

## 2026-11-23: Barge-in

- **Wake-word barge-in, overriding the original "barge-in out of scope".** While Eva speaks, the mic feeds only the wake-word detector; nothing is captured or transcribed. "Eva" stops her like the stop shortcut. With a voiceprint, the clip must pass speaker verification, so Eva's own voice saying "Eva" cannot stop her.
- **Problem measured:** Eva's voice through laptop speakers reached the mic at 0 to +1.3 dBFS (clipping), and the wake word never fired over it.
- **Echo cancellation through Chromium.** Chromium's AEC cancels audio the app itself plays, not other processes such as `/usr/bin/say`; cancelling system audio needs macOS 14.2+. So each sentence is rendered with `say -o` to a temporary WAV (deleted right after reading) and played inside the app via Web Audio. No new dependency. Rejected: Voice Processing I/O (same limit, ducks other audio), a SpeexDSP or WebRTC addon (new native dependency, delay alignment).
- **Speaking state held for the whole reply.** Toggling it per sentence reset the wake detector between sentences.
- **Tuning after AEC:** Eva's cancelled voice measured about -70 dBFS; the user's "Eva" -18 to -32 dBFS. While she speaks, the wake spotter gets a boosted copy (up to 10x, peak capped at -6 dBFS) and a more sensitive spotter (`bargeKeywordsThreshold` 0.03, `bargeKeywordsScore` 4.0). The voice check uses only voiced frames (peak above -45 dBFS).
- **Mic auto-gain off.** A shouted "Eva" was clipped to 0 dBFS by auto-gain and missed. With auto-gain off (noise suppression kept): peak -2.2 dBFS, no clipping.

## 2026-11-24: Two mic streams

- **A clean stream for hearing, an echo-cancelled stream only for barge-in.** With echo cancellation on the only stream, recognition got worse.
- **Chromium 156 pins echo cancellation to the first open stream of a device** (`media_stream_constraints_util_audio.cc`). Opening the clean stream first gave both streams the same settings. Fix: open the echo-cancelled stream first, then the clean one with `echoCancellation: {exact: false}`. If the clean track still reports echo cancellation, Eva drops barge-in and reopens clean only. Measured while Eva speaks: clean -0.5 to -8 dBFS, echo-cancelled -45 to -60 dBFS.
- **Barge-in has its own speaker threshold, 0.15.** Echo-cancelled audio scored 0.20 against a voiceprint enrolled on clean audio. Barge-in can only stop Eva, so the looser threshold is acceptable. Every other check keeps 0.25. Trade-off: a similar voice may occasionally stop her.
- **Approval word "approve" replaces "confirm".** Recognition often heard "confirm" as "Confirmed." or worse. Accepted answers are exactly "yes", "approve" or "go ahead".
- **Approval answers use the raw mic audio plus 1.5 s before the VAD segment.** Answer clips were 0.5 s because VAD cut off the first sound.

## 2026-11-23 to 2026-11-24: Google

- **`googleapis` 190.0.0, pinned,** Google's official client. Chosen over the per-API `@googleapis/*` packages (about 246 MB unpacked against about 7 MB) for one maintained package. Eva imports only per-API entry points, so startup does not load every API. No direct `google-auth-library` dependency.
- **Sign-in:** loopback redirect on 127.0.0.1 with PKCE S256 and a random state, Google's recommended desktop flow (custom URI schemes and copy/paste are no longer supported). `access_type=offline` with `prompt=consent` so a refresh token always comes back.
- **Testing-mode expiry:** Google expires refresh tokens after 7 days unless the only scopes are name, email and profile. Eva shows the expiry and maps `invalid_grant` to one reconnect prompt.
- **Dialogs need `app.focus({steal: true})`.** Eva's panel never takes focus, so native dialogs opened behind other windows and the flow waited forever.
- **Calendar dates are plain strings in the calendar's time zone,** read from `events.list` (the `calendar.events` scope cannot read calendar settings). The approval card shows the resolved weekday and date. Each request now tells Claude the current date and time; before this Eva had no clock.
- **Free time is computed from events,** so no free/busy scope is needed.
- **No duplicate events:** creates use an Eva-generated id. On a network error, 5xx or 409, Eva looks up that id. Never retried.
- **Update and delete only on events listed this session,** so the card shows the real event.
- **Drive reads Docs, Slides, Sheets (first tab) and text files.** PDF and Word in Drive are refused for now.
- **Doc edits pinned to the revision read** with `writeControl.requiredRevisionId`. If the doc changed since, nothing is edited.
- **The `documents` scope covers new docs too.** A separate creator-only scope would add nothing, since editing existing docs already needs `documents`.
- **Sheets values written `RAW`.** Text starting with "=" stays text, which blocks formulas such as IMPORTXML that could send sheet data out. Cells are re-read just before writing; if any changed, nothing is written. Appends use `INSERT_ROWS`.
- **Sending email:** Eva sets her own Message-ID. An uncertain send is looked up in Sent, never retried. Success only after the message is read back with the SENT label.
- **Routines and heads-ups are fixed code.** Heads-ups use Google APIs only, with no Claude call and no cost, and cannot trigger an action.

## 2026-11-24: Ask ChatGPT, Spotify search, chat history

- **`openai` 7.54.0, pinned.** The official SDK, newest release at least two weeks old. Responses API, `reasoning.effort: low`. Each call is logged and counts toward the total cap.
- **Sensitivity decided by code:** a question goes without approval only when it is the user's own words this turn. Anything else needs approval of the exact text.
- **Spotify Web API with `fetch`, no SDK.** Authorization Code with PKCE, no client secret. The dashboard rejects a port-less loopback URI, so Eva listens on a fixed port during sign-in only: `http://127.0.0.1:8888/callback`. Scopes: playlist read only.
- **Chat history import reads zips with `unzip -p` to stdout,** so nothing is extracted to disk. Separate FTS tables. Export formats are undocumented; parsing follows third-party documentation and fails loudly on an unknown shape.

## 2026-11-24: Measurements and effort

- **Idle CPU while listening, still orb:** about 2.4% of one core across Eva's processes (12 samples over 60 s). With the second mic stream and an animated orb: about 19 to 20% in total, mostly redrawing the transparent floating window.
- **Effort stays `low`.** Benchmark (`EVA_BENCH=effort`): 20 acceptance-scenario requests twice at each effort, checking the first tool chosen. Low 36/40, medium 36/40, identical misses. Median first response 1.27 s vs 1.24 s; 90th percentile 3.8 s vs 4.4 s. Medium bought no accuracy and had a slower tail.
- **Battery drain with listening on:** not yet measured properly.

## 2026-11-24: Persona, memory and learning

- **Modular persona files** (`core`, `safety`, `personality`, `emotion`, `voice`) instead of one system prompt file. Assembled in order into the cached prefix. Each carries a version line.
- **Dials** (sass, humour, warmth, formality, verbosity, energy), each mapped to one fixed sentence in code.
- **Mood cues in code, no AI call.** Distress or frustration turns sass and yabs off; distress keeps them off for three more exchanges.
- **Memory schema v3:** importance 1 to 3 and categories. Standing categories are sent every reply; others only on keyword match. `update_memory` and `forget_memory` always need approval. Memory on/off persists. Memory text that reads like an instruction to bypass rules is refused.
- **Learning is "propose, you approve".** A clear standing instruction counts as asking to remember. A second correction of the same kind in a session proposes a memory. Nothing is saved silently.
- **`speakable()` strips markdown, URLs and emoji before speech.**
- **Rejected:** a realtime cloud voice model (only Anthropic as the brain), embeddings (no retrieval failures yet), model-graded tone tests (need paid scenario runs; unit tests cover the code paths).

## 2026-11-24: Browser and computer control

- **`playwright-core` 1.65.1 with installed Chrome: GO.** Playwright officially requires macOS 14, so a go/no-go test ran first on macOS 13: navigate, fill, click, password-field detection and an external site all worked. Launch 4.2 s. Raw CDP was the fallback and is not needed. No bundled browsers. Never pin an old Playwright release.
- **Pages are read as Playwright's AI aria snapshot.** Its element refs are what click, fill and submit target: elements, not coordinates.
- **Browser policy checked twice:** before acting and on the live page after any redirect.
- **EvaHelper is its own app,** started with `/usr/bin/open -g -n -a`, so macOS grants Accessibility and Screen Recording to the helper only, never to Electron.
- **Self-signed code-signing certificate** (RSA 2048, codeSigning EKU), so privacy grants and Keychain access survive rebuilds.
- **Helper IPC:** owner-only Unix socket, same-user peers (`getpeereid`), a per-launch token in an owner-only file deleted after reading, a fixed command set. The helper enforces the app blocklist and secure-field rules itself.
- **No coordinate clicks.** When an accessibility element can't be found, Eva says so and stops.
- **Typing via accessibility (`AXSelectedText`), verified by reading the field back.** Apps dropped multi-character unicode key events, so typing reported success while the field stayed empty. Keyboard events remain the fallback, one character per event. Menu search now includes items inside the AXMenu (second-level items were never found).
- **Plans approved once,** up to 15 exact steps; the first failing step stops the rest.
- **Captures go to Claude for one request,** then are replaced by a note in history.

## 2026-11-24: UI

- **Orb styles are WebGL shaders baked into frame strips.** Live WebGL drawing measured about 22% CPU. Now each state's loop is drawn once (36 frames) and played back at about 13 fps. A CSS hue-shift filter cost about 9% and was dropped.
- **Only transform, scale and opacity animate.** The level loop runs only while listening or speaking. Muted pauses all animation. Reduced motion freezes it.
- **`@phosphor-icons/react` 2.1.10 (MIT)** for panel icons instead of hand-drawn SVG. Renderer only.
- **Draggable orb.** Main moves the window and keeps it inside the work area. Position saved in an owner-only file.
- **Liquid touch** uses a damped spring on one transform that stops once settled, so it has no idle cost.

## 2026-11-24: Stabilization

- **Self-healing:** main errors go to a capped crash log (no content) and Eva keeps running. A crashed renderer reloads after 1 s; a window frozen for 15 s is reloaded. The renderer reopens a lost mic track up to three times.
- **Offline:** `net.isOnline()` every 15 s. While offline Eva answers at once with what still works. Writes are never queued.
- **Lock:** on screen lock or sleep, Eva mutes, stops the turn and pending approvals, and refuses IPC except status, unlock, panel toggle and quit. Unlock uses LocalAuthentication `deviceOwnerAuthentication` in the helper.
- **Revoke all** deletes every stored secret, moves the Eva Chrome profile to the Trash, and restarts Eva so nothing stays in memory.
- **Restore walks the known config list,** so persona files come back and unknown files do not.
- **`electron-builder` 26.18.1 (devDependency).** Builds `dist/mac/Eva.app`, hardened runtime with entitlements for V8, native modules, the microphone and Apple Events. Not notarized. Native modules use prebuilt N-API binaries (`npmRebuild: false`).
- **The installed app keeps editable config in `~/Eva/config`,** seeded once from bundled defaults and never overwritten.
- **One app name in dev and installed,** so the Keychain item and data folder are shared. Single-instance lock.
- **Launch at login via `app.setLoginItemSettings`.** No launchd agent for crash restarts; main errors are caught instead.
- **Claude's in-memory history clears when a new conversation starts.** Before, it carried up to 11 old turns and their tool results.

## 2026-11-24: Cloud voice

- **ElevenLabs as an optional cloud voice,** overriding the "Anthropic only, plus OpenAI for ask-ChatGPT" provider rule for text-to-speech only. Model `eleven_v4_turbo` ($0.04 per 1,000 characters). OpenAI's `gpt-4o-mini-tts` was rejected because OpenAI shuts it down on 2027-01-06.
- **Every spoken reply goes to ElevenLabs when it is on,** including replies that summarise email or files. Only reply text is sent, never mic audio.
- **The macOS voice is the fallback** when ElevenLabs is off, fails, takes over 6 s, or the total cap is reached. Audio plays in the app, so echo cancelling and barge-in still work.
- **No SDK:** built-in `fetch`.

## 2026-11-26: Public release

- **MIT licence.** A fresh public repository with one first commit; the private history stays private. This log is a rewritten, trimmed version.
- **Keys without FileVault, after a warning.** Earlier, Eva refused to store keys unless FileVault was on. Now, with FileVault off or unknown, she shows a warning naming what stays unencrypted on disk (conversations, memories, settings, imported history, file backups). "Store anyway" proceeds and is remembered. Cancel stores nothing. Settings shows the state. Keys are still encrypted with safeStorage either way, and nothing is stored if safeStorage is unavailable.
- **Whisper is optional.** It is required only when `asrEngine` is `whisper` or Parakeet is missing.
- **One setup command,** `scripts/setup.sh`. It uses only tools built into macOS. It downloads models from a manifest (`scripts/models.tsv`) with exact sizes and SHA-256 hashes, resumes interrupted downloads, and swaps each model into place only after verification. A hash mismatch stops setup; the hash is never "updated" to match. Release-asset tags upstream are rolling, so the hash is the integrity anchor.
- **Download failure tests** run against small fake files on a local server: fresh download, resume, no range support, checksum mismatch, corrupt archive, retried failure, existing model, disk full, interrupted install.
- **Kokoro and Piper are left out of setup:** not default, and too slow on older Intel Macs.
- **The helper is built for the Mac's own architecture** (`uname -m`), not hard-coded to x86_64.
- **`npm run package:adhoc`** for Macs without the signing certificate. Ad-hoc builds ask for permissions and Keychain access again after each rebuild.
- **`scripts/doctor.sh`** reports the same checks as setup plus model hashes. It reports microphone, Accessibility and Screen Recording as "can't be checked from here" when macOS does not expose them, rather than guessing.
- **Google expiry countdown shown only for Testing mode.** Google's `invalid_grant` remains the real signal.
- **Neutral defaults:** persona dials at their stock values, global news topics, empty launcher allowlist, empty browser allowlist.
