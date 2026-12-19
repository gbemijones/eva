# Eva

A voice assistant for your Mac. Say "Eva", ask, and she answers out loud. She can search the web, read and draft email, manage your calendar, find and edit files, and more, using Anthropic's Claude. Actions that send, delete or change your data wait for your approval.

Personal project, shared as is: best-effort support, no warranty. MIT license (see [LICENSE](LICENSE)); third-party parts are listed in [THIRD-PARTY.md](THIRD-PARTY.md).

Voice models are downloaded by setup, not included here. The wake-word model states no license and was trained on data licensed for non-commercial research and education only. Check [THIRD-PARTY.md](THIRD-PARTY.md) before any commercial use.

## What you need

- A Mac with macOS 13 Ventura or later. Tested on Intel; Apple Silicon is less tested (the release notes give the current level).
- About 2 GB of free disk space (690 MB of voice models, plus the app and its build files).
- An Anthropic API key with billing (console.anthropic.com). You pay Anthropic directly; Eva has monthly caps (see Costs).
- FileVault is recommended. Without it Eva still works, but asks you to accept a warning before storing keys.

## Install

1. **Install the prerequisites** (once):
   - Command Line Tools: run `xcode-select --install` in Terminal.
   - Node 24: download the v24 macOS installer from [nodejs.org](https://nodejs.org).
   - Google Chrome (optional, used for Eva's web browsing).
2. **Get the code:**
   ```bash
   git clone https://github.com/gbemijones/eva
   ```
   ```bash
   cd eva
   ```
3. **Run setup.** It checks your Mac, downloads and verifies the voice models, and creates a local signing certificate. It works before anything else is installed, and it is safe to run again whenever something breaks.
   ```bash
   ./scripts/setup.sh
   ```
4. **Install the dependencies:**
   ```bash
   npm ci
   ```
5. **Build Eva:**
   ```bash
   npm run package
   ```
   If setup said to use `npm run package:adhoc`, run that instead. It works the same, but macOS asks for permissions again after each rebuild.
6. **Install the app:** drag `dist/mac/Eva.app` into Applications and open it. macOS may warn that it cannot check the app, because Eva is built on your Mac and not notarized by Apple. See [Opening Eva the first time](docs/setup/gatekeeper.md).

## First launch

1. Allow the microphone when macOS asks.
2. Click the orb, then **Connect** next to Claude, and paste your Anthropic API key.
3. Say "Eva, what time is it?"
4. Optional: Settings > Voice > **Set up**, so Eva recognizes your voice. Voice approvals then work only for you.
5. Optional, for controlling apps on your Mac: grant **Eva Helper** Accessibility and Screen Recording. See [Permissions](docs/setup/permissions.md).

## Optional connections (Settings > Connections)

| Service | What it adds | Guide |
| --- | --- | --- |
| Google | Gmail, Calendar, Drive, Docs, Sheets | [google.md](docs/setup/google.md) (about 20 minutes) |
| ElevenLabs | A more natural cloud voice | [elevenlabs.md](docs/setup/elevenlabs.md) |
| OpenAI | "Ask ChatGPT" | [openai.md](docs/setup/openai.md) |
| Spotify | Search and play music | [spotify.md](docs/setup/spotify.md) |

Each service uses your own key or your own app. Nothing goes through anyone else's server.

## Using Eva

Say "Eva" and your request. After she answers you have 8 seconds to follow up without saying "Eva" again. Say "Eva" while she talks to stop her.

| Shortcut | Action |
| --- | --- |
| Cmd+Shift+E | Show or hide Eva |
| Cmd+Shift+M | Mute or unmute (muted closes the microphone) |
| Cmd+Shift+Escape | Stop Eva and cancel what she is doing |

Click the orb to open the panel. Drag the orb to move it. A red dot means the microphone is on. Settings changes the orb style and the voice.

**Approvals:** say "approve" (or "yes", "go ahead") with your verified voice, or click Approve.

**Session words:** "tone it down", "not today", "do not disturb", "memory off" / "memory on".

**Memories:** "Eva, remember …" saves a memory. The Memory tab lists, edits and deletes them. Eva never saves a memory without telling you.

**Chat history:** drop a ChatGPT or Claude data export (`.zip`) into `~/Eva/Import`, then ask "What did I discuss with ChatGPT about …?".

**Backups and moving Macs:** Settings > Backups. Backups are encrypted with your passphrase. Keys are never in backups.

## Costs

Eva uses your Anthropic key; ElevenLabs and OpenAI use your keys too. Eva tracks spending and stops at monthly caps: Claude warns at $10 and stops at $15; all services together stop at $30. Change the caps in `~/Eva/config/eva.json` (`caps`).

## Privacy and security

- Speech recognition runs on your Mac; your voice recordings are never uploaded. Claude receives the text of your requests, and screenshots only when you ask Eva to control your Mac. With ElevenLabs on, Eva's reply text goes to ElevenLabs to be spoken.
- Keys and tokens are stored encrypted with a key kept in your Mac's Keychain.
- Conversations, memories and settings are stored unencrypted on your Mac. FileVault encrypts them as part of the disk.
- Approvals are checked by Eva's code, not by the AI.
- Settings > **Revoke all** deletes every stored key and token. Details: [SECURITY.md](docs/SECURITY.md).

## Troubleshooting

Run the doctor. It changes nothing and tells you what to fix:

```bash
./scripts/doctor.sh
```

- **"Voice files missing":** run `./scripts/setup.sh` again.
- **macOS asks for permissions again after a rebuild:** this happens with `package:adhoc`. Build with the certificate (`./scripts/setup.sh`, then `npm run package`) to stop it.
- **Google says access ended:** click Reconnect. See [google.md](docs/setup/google.md).

## Uninstall

1. In Eva: Settings > **Revoke all**. Then quit Eva.
2. Delete `/Applications/Eva.app`, the `~/Eva` folder and `~/Library/Application Support/eva`.
3. Optional: in Keychain Access, delete "eva Safe Storage" and the "Eva Code Signing" certificate.

## For developers

- `npm run dev` (hot reload), `npm test`, `npm run typecheck`.
- How Eva is built: [ARCHITECTURE.md](docs/ARCHITECTURE.md). What she should do and must never do: [SPEC.md](docs/SPEC.md). Security model: [SECURITY.md](docs/SECURITY.md). Why things are the way they are: [DECISIONS.md](docs/DECISIONS.md).
- Contributions: see [CONTRIBUTING.md](CONTRIBUTING.md).
