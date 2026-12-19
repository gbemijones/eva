# Maintenance

## Pinned dependencies

Exact versions are in package.json (`save-exact`), locked by package-lock.json.

| Package | Version | Why |
| --- | --- | --- |
| electron | 45.4.1 | App shell. Last checked: supports macOS 13, supported until 2027-04-27. |
| react, react-dom | 19.3.1 | UI |
| zod | 4.6.7 | IPC and tool argument validation |
| typescript | 7.0.2 | Type checking only |
| vite, @vitejs/plugin-react, electron-vite | 8.3.8, 6.3.0, 6.0.0 | Build |
| vitest | 5.1.1 | Unit tests |
| @types/node, @types/react, @types/react-dom | 24.19.2, 19.3.0, 19.3.0 | Types |
| sherpa-onnx-node | 2.0.3 | Wake word, VAD, speaker embeddings (native, darwin-x64 prebuilt) |
| @anthropic-ai/sdk | 1.12.0 | Claude Messages API (claude-sonnet-5-5) |
| better-sqlite3 (+ @types 9.6.0) | 13.2.0 | SQLite + FTS5 for memories and history |
| googleapis | 190.0.0 | Gmail, Calendar, Drive, Docs, Sheets (official client, per-API imports) |
| openai | 7.54.0 | Ask-ChatGPT tool only (Responses API, gpt-6.2-sol) |
| playwright-core | 1.65.1 | Eva browser in a dedicated Chrome profile (no bundled browsers) |
| docx | 9.16.0 | Word document creation |
| pdfjs-dist | 6.5.438 | PDF text extraction |
| @phosphor-icons/react | 2.1.10 | Panel icons |
| electron-builder | 26.18.1 | Local signed Eva.app (dev only) |

## Outside npm (not in the repo)

| Item | Version | Location | Integrity |
| --- | --- | --- | --- |
| cmake | 4.5.1 (Homebrew) | /usr/local/bin/cmake | Homebrew |
| whisper.cpp | v1.9.5 | ~/Eva/vendor/whisper.cpp, binary build/bin/whisper-cli | git tag |
| Whisper base.en | ggml | ~/Eva/models/whisper/ggml-base.en.bin | sha256 a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002 (matches Hugging Face) |
| Whisper small.en | ggml | ~/Eva/models/whisper/ggml-small.en.bin | sha256 c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d (matches Hugging Face) |
| KWS gigaspeech 3.3M | 2024-01-01 | ~/Eva/models/kws/ | archive sha256 f170013b…6561a (matches release checksum.txt) |
| Silero VAD | silero_vad.onnx | ~/Eva/models/vad/ | sherpa-onnx asr-models release |
| 3D-Speaker CAM++ en | voxceleb 16k | ~/Eva/models/speaker/ | sherpa-onnx speaker-recongition-models release |
| Parakeet TDT 0.6B v2 int8 | sherpa-onnx | ~/Eva/models/asr/ | SHA-256 verified (DECISIONS.md) |
| Kokoro int8 en v0_19 | sherpa-onnx | ~/Eva/models/tts/ | optional voice, not the default |
| Google Chrome | installed app | /Applications | used by playwright-core for the Eva browser |
| Eva Code Signing | self-signed certificate | login keychain | signs EvaHelper.app and Eva.app (valid to 2036) |

Model files live outside the source tree. `config/voice.json` points at them.

## Rebuilding whisper.cpp

```bash
cd ~/Eva/vendor/whisper.cpp
cmake -B build -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF
cmake --build build -j 4 --config Release --target whisper-cli
```

## Updating a dependency

1. Check the release notes. For Electron, also check the minimum macOS version in the breaking-changes doc. Never upgrade Electron without owner approval.
2. `npm install <pkg>@<exact version>`.
3. Run `npm test`, `npm run typecheck`, `npm run build`, then launch the app and check the orb, panel, text input and both shortcuts.
4. Update this table and docs/DECISIONS.md.

## Switching the Claude model

1. Check the model ID, prices and caching rules in the official Anthropic docs.
2. Change `model` in `config/eva.json` and add its prices (with `lastVerified`) to `config/model-pricing.json`. Eva refuses a model with no price.
3. Rerun the unit tests and, once live, the acceptance scenarios.

## Building Eva.app and EvaHelper

```bash
npm run build:helper   # EvaHelper.app, signed with "Eva Code Signing"
npm run package        # helper + Eva.app into dist/mac/Eva.app, signed, not notarized
```

The signature keeps macOS privacy grants (Accessibility, Screen Recording, microphone, Keychain) across rebuilds. If the certificate is ever recreated, grant them again. The installed app reads config from `~/Eva/config`; after changing defaults in the repo, edit that copy too (existing files are never overwritten).

## Re-authorization

- Google (testing mode): access lasts 7 days. The panel warns a day before; Settings > Connections > Reconnect covers Gmail, Calendar, Drive, Docs and Sheets at once.
- Claude, OpenAI, Spotify, ElevenLabs, Google: Settings > Connections. Keys are encrypted with safeStorage (key in the Keychain). With FileVault off, Eva asks before storing them.
- After "Revoke all" or a move to a new Mac: connect each service again.

## What to rerun after an update

1. `npm test` and `npm run typecheck`.
2. Live tests (`EVA_LIVE=1 npx vitest run src/main/computer/browser.live.test.ts src/main/computer/helper.live.test.ts`).
3. The effort benchmark if the model or prompt changed: `EVA_BENCH=effort npm run dev` (test usage, a few tens of cents).
4. The acceptance scenarios in docs/SPEC.md, on a Google account you use for testing.
