# Security

## Electron hardening (Milestone 1)

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, no webview tag. `app.enableSandbox()` applies the sandbox to every renderer.
- The production renderer is served from the privileged custom scheme `eva://app`, not `file://`. Requests are mapped only to files inside `out/renderer`; anything else returns 404.
- CSP (production): `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'`.
- The dev server CSP additionally allows inline scripts and styles and `ws://localhost:*`, because Vite's React refresh needs them. It is never in a build.
- The preload exposes named methods only. No generic `send` or `invoke`.
- Every IPC handler validates the sender (Eva's window, main frame, Eva's own URL) and validates arguments with Zod.
- New windows are denied, navigation away from Eva's page is blocked, webviews are blocked.
- Every web permission is denied except microphone audio, and only for Eva's own page. Camera, screen capture and notifications stay denied.
- The renderer has no shell, filesystem, credential or network access.

## Voice (Milestone 2)

- The microphone is open only while Eva is unmuted. Muting stops the audio tracks, so macOS shows the mic as off. Eva mutes itself when the screen locks or the Mac sleeps; unmuting is manual.
- Only the wake word detector and VAD run continuously. Audio before the wake word is fed to the detector and dropped. Nothing is transcribed or sent anywhere before the wake word.
- No audio is written to disk or logged. Whisper receives each utterance through stdin.
- Audio frames from the renderer are accepted only from Eva's window, only while the mic should be open, and only as Float32Array frames of at most 1 second.
- The voiceprint is a speaker embedding (not audio), encrypted with Electron safeStorage (Keychain) and stored with file mode 600. Eva refuses to save it if encryption is unavailable.
- Child processes (`whisper-cli`, `say`) get fixed arguments. Transcripts and reply text only go in through stdin, never as arguments or through a shell.
- **Known limitation:** voice verification keeps out other people and the TV, not a deliberate attacker. A recording or clone of the owner's voice can pass it. Muting is the protection when certainty matters.
- **Signing and the Keychain:** builds signed with the local "Eva Code Signing" certificate keep Keychain access across rebuilds. Ad-hoc builds (`npm run package:adhoc`) and `npm run dev` may make macOS ask for Keychain access again after each rebuild.

## Known limitations

- This Mac runs macOS Ventura 13, which no longer receives regular security updates. Treat it as a trial machine.
- Electron passes `--allow-file-access-from-files` to renderers by default. Eva loads no `file://` pages, so it has no effect today. It will be removed by flipping Electron's `GrantFileProtocolExtraPrivileges` fuse when the app is packaged.
- Electron 45 support ends 2027-04-27. A future Electron and Chromium will drop macOS 13.

Sections still to come: OAuth scopes and what they permit (Milestone 5).

## Claude and the approval gateway (Milestone 3)

- Claude only proposes tool calls. Eva's gateway decides: unknown tools, invalid arguments (Zod, strict) and blocked actions are refused; read and prepare tools run; sensitive and write actions need approval.
- Approval covers exactly one action with exactly the arguments shown. Eva freezes a copy of the arguments and checks its digest before running; any change means a new approval. An approval is used once and expires after 60 seconds (`confirmTimeoutSeconds`).
- Only the gateway's recorded answer authorizes an action. Text from Claude, emails, files or web pages saying "the user confirmed" has no effect.
- Spoken confirmation: only "yes", "approve" or "go ahead" as the whole answer, from a verified voice. Anything else, including unclear or misheard speech, cancels. A "yes" from an unverified voice asks for a click instead.
- Tool results are wrapped as `<untrusted_content>` before they reach Claude. A closing tag inside the content is neutralised so it cannot end the wrapper.
- Audit log (`audit.jsonl`, mode 600): every review, answer, execution and result, with tool name, category, outcome, a short argument digest and the plain summary. Never the arguments or results.
- Emergency stop (Cmd+Shift+Escape) aborts the Claude request, every running tool and every pending approval.
- Spending caps are checked before every paid request.

## Credentials

- The Anthropic API key is entered in a native macOS dialog with hidden input, run from the main process, so it never enters the renderer. It is stored with Electron safeStorage (Keychain-backed) in `secrets/anthropic.bin`, mode 600, and never written to logs, config or source.
- FileVault (`fdesetup status`): with FileVault on (or on and still encrypting), keys are stored without a prompt. With FileVault off, or if its status cannot be read, Eva stores nothing until the user accepts a warning (`Credentials.mayStore`, owner decision 2026-11-26). The warning says what stays encrypted (keys, tokens, voiceprint) and what does not (conversations, memories, settings, imported chat history, file backups). Cancel stores nothing; "Store anyway" is remembered until Revoke all. Settings > Connections shows a FileVault row.
- Every credential, for every service, goes through `Credentials.save`. It refuses when safeStorage encryption is unavailable; there is no plain-text fallback. A stored key that can no longer be decrypted (for example after a Keychain reset) reads as "not connected", and the user reconnects. Keys are re-encrypted when Electron reports a rotated key.

## Google (Milestone 5)

- The user's own Google Cloud project and Desktop OAuth client (Testing mode, with the user's account as a test user). There is no shared Eva client and no server. Setup: docs/setup/google.md.
- Sign-in: loopback redirect to `http://127.0.0.1:<random port>` with PKCE (S256) and a random state, as Google recommends for desktop apps. A redirect with the wrong state is rejected. The local listener closes after one redirect or 5 minutes.
- The client file (downloaded JSON) is read once in main; only the client ID and secret are kept, encrypted (`secrets/google-client.bin`). Google treats a desktop client secret as not confidential; it is still stored encrypted. The refresh token is in `secrets/google-token.bin` (safeStorage, mode 600). Neither reaches the renderer, logs or config.
- Google follows the same FileVault rule as every other key (see Credentials above).
- Testing mode: Google expires refresh tokens for these scopes after 7 days. Eva shows that date as a Testing-mode hint, and turns Google's `invalid_grant` into a "Reconnect Google" prompt.
- Scopes and what each technically permits:
  - `gmail.readonly`: read all mail and settings. Cannot change anything.
  - `gmail.compose`: create, change and delete **drafts**, and **send** mail. Eva has no tool that deletes drafts, and sending is a separate Write tool that always needs confirmation.
  - `calendar.events`: read, create, change and delete events on all calendars the account can edit. Eva's writes always need confirmation.
  - `drive.readonly`: read every file in Drive. Google classes it as restricted; acceptable in testing mode for the owner's own accounts. Cannot change, share or delete.
  - `documents`: read and edit **every** Google Doc the account can edit, not only Eva's. Eva's edits to existing docs always need confirmation.
  - `spreadsheets`: read and edit every sheet the account can edit. Eva never deletes sheets, tabs, rows or columns; changes need confirmation.
- Calendar writes (create, change, delete) are Write actions: verified spoken confirmation or a click, every time, never covered by the direct-request exemption. The card shows title, resolved weekday and date, start, end, time zone, guests, location and description; changes show before and after. Changes and deletes work only on events Eva listed in this session, so the card names the real event. When guests are involved the card says Google will email them (invitations, updates or cancellations). Every write is read back before success is reported. Creates use an id Eva generates, so an uncertain outcome is checked by id and never retried (no duplicate events). Deleted events go to Calendar's Trash.
- Drive: search and read only, through `drive.readonly`. Drive tools cannot share, move or delete. Sensitive Drive files (keywords in the path, or a folder in `driveSensitiveFolders`) follow the local spoken-approval rules. Search text is escaped as a query literal.
- Google Docs: a new doc is created only after the full draft is approved. Edits are Write actions, shown in context, and pinned to the revision Eva read, so a doc changed by someone else since is never edited blind. Version history keeps the old text. No sharing tool.
- Google Sheets: reading follows the Drive rules. Creating a sheet needs approval of all its rows. Cell updates and appended rows are Write actions showing the sheet, tab, cells and before and after values; a cell changed by someone else since Eva read it is not overwritten. Values are written RAW, so Eva can never insert a formula. No delete tool for sheets, tabs, rows or columns.
- Sending email is a Write: recipients, subject and full body are shown, and it needs the verified spoken "approve" or a click. An uncertain send is looked up in Sent, never retried. `gmail.compose` permits sending and drafts; Eva has no tool to delete, label, archive or mark mail read.
- Heads-ups are read-only and run without Claude. They only announce (event title and time, or VIP sender and subject) and cannot trigger a tool call or action.
- Ask ChatGPT: only on the owner's request. Code sends a question without approval only when it is the owner's own words this turn; email, file or other content needs approval of the exact text, since it leaves for OpenAI. Cost counts toward the total cap.
- Spotify: PKCE (no client secret), scopes limited to reading playlists; search and playlist listing only. No playlist editing.
- Imported ChatGPT and Claude chats are untrusted data, kept apart from memories, read from zips without extracting to disk.
- Computer control: EvaHelper.app alone holds Accessibility and Screen Recording (launched with `open`, signed with the self-signed Eva Code Signing identity). Eva talks to it over an owner-only Unix socket with a per-launch token; it has a fixed command set and no script, shell or AppleScript execution. Blocked apps (config/blocklist.json plus hard-coded System Settings, Keychain Access, Terminal, iTerm, password managers) and secure text fields are refused in Eva and again in the helper. Clicks, typing, shortcuts and quitting need approval; multi-step plans are approved once as exact steps. Captures stay in memory for one request. Eva browser: dedicated Chrome profile; click, fill and submit only on allowlisted sites; submit needs approval; banking, payment, checkout and AI chat sites hard-blocked.
- Email and Drive content is untrusted data: every tool result is wrapped as untrusted content. Gmail drafts are shown in full on the approval card before saving. Draft headers are validated (addresses must be emails, subject one line) so content cannot inject headers such as Bcc.

## Memory, history and backups (Milestone 4)

- `eva.db` (memories, conversation history) is owner-only (mode 600), WAL mode.
- Claude cannot write memories directly; only the `save_memory` gateway tool can, and only on the owner's say-so or approval. Memories go back to Claude labelled as data.
- Backups are AES-256-GCM encrypted with a scrypt key from the owner's passphrase; the passphrase is kept in the Keychain (safeStorage). Backups never contain API keys or sign-ins. Anyone with a backup file and the passphrase can read the memories, history and voiceprint inside it, so the passphrase must stay private.

## Files

- File tools can see only the home folder. Outside paths, `~/Library`, hidden files and folders, and the exclusions in `config/files.json` are refused in code, checked on the path as given and on its real target (symlinks), at review and again at run time.
- Sensitive files (keywords and folders in `config/files.json`) are counted, not named, in search results until the owner approves. Reading or opening one needs approval unless the owner's own typed or verified-voice request named it unambiguously (checked in code).
- `open_file` refuses apps, scripts, installers, link files and executables, so opening a file cannot run code.
- File contents are untrusted data; only a query-matched excerpt is sent to Claude.
- Known limit: the rule "never put file or email content into a web search unless the owner asked for that search" is in the system prompt only. It relies on the model and cannot be fully enforced in code. A prompt injection in a file or web page could try to leak readable (non-excluded) content through a search query.
- Edit, move, rename and trash are Write actions: always confirmed (verified voice or click), with a backup before every edit. Eva has no permanent-delete or empty-Trash capability; trashed files can be put back from the Trash.
- Eva's own app folder (config, voice guide, exclusions, allowlists, source) is protected from her edit, move and trash tools: only the owner changes it.

## Where Eva stores data

| Data | Where | Protection |
| --- | --- | --- |
| API keys, OAuth tokens, backup passphrase | `~/Library/Application Support/eva/secrets/` | Encrypted (safeStorage; the key is in the login Keychain as "eva Safe Storage"), mode 600 |
| Voiceprint | `~/Library/Application Support/eva/voiceprint.bin` | Encrypted the same way |
| Conversations and memories | `~/Library/Application Support/eva/eva.db` | Not encrypted (mode 600); protected by FileVault if on |
| Audit, usage and crash logs | `~/Library/Application Support/eva/` | Not encrypted; hold no keys and no email or file content |
| Settings | `~/Eva/config` | Not encrypted |
| Imported chat history | `~/Eva/Import` | Not encrypted |
| File-operation backups (copies of edited files) | `~/Eva/Backups` | Not encrypted |
| Eva's browser profile | `~/Eva/chrome-profile` | Managed by Chrome. Chrome on macOS normally encrypts cookie values with its own Keychain key ("Chrome Safe Storage"); history and cache are not encrypted. Not yet confirmed for Eva's profile. |
| Backup bundles (Settings > Backups) | the folder you choose | Encrypted with your passphrase (AES-256-GCM) |

FileVault protects the whole disk while the Mac is shut down. It does not protect data from software running as you, or from someone using your unlocked Mac.

## Reporting a security problem

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting on this repository (Security tab > Report a vulnerability). This is a personal project: reports are read on a best-effort basis.
