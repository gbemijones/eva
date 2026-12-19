# Third-party components

This file lists the third-party components that Eva uses or downloads, and their licenses.

Eva's own code is released under the MIT license. That license covers Eva's own code only. Each component below keeps its own license.

Checked on 2026-11-26 against the installed `node_modules`, the packaged `Eva.app`, and the source pages linked below.

## 1. npm packages shipped in the app

These are the packages in the packaged app's `node_modules`: the `dependencies` in `package.json` plus all of their production dependencies (from `npm ls --omit=dev --all`). Licenses come from each package's `package.json` `license` field. The list matches the `node_modules` inside `Eva.app/Contents/Resources/app.asar`.

Development tools (Electron's npm package, electron-builder, Vite, TypeScript, Vitest and the `@types` packages listed under `devDependencies`) are not shipped and are not listed.

### Counts

| License | Packages |
|---|---|
| MIT | 55 |
| Apache-2.0 | 14 |
| BSD-3-Clause | 3 (one declared only as "BSD", see flags) |
| Unlicense | 1 |
| ISC | 0 |
| Total | 73 |

### MIT (55)

@babel/runtime@7.29.15, @napi-rs/canvas@1.2.0, @napi-rs/canvas-darwin-x64@1.2.0, @phosphor-icons/react@2.1.10, @stablelib/base64@1.0.1, @types/node@26.6.6, agent-base@7.1.4, base64-js@1.5.1, better-sqlite3@13.2.0, bignumber.js@9.3.1, call-bind-apply-helpers@1.0.2, call-bound@1.0.4, data-uri-to-buffer@4.0.1, debug@4.4.3, docx@9.16.0, dunder-proto@1.0.1, es-define-property@1.0.1, es-errors@1.3.0, es-object-atoms@1.1.2, extend@3.0.2, fetch-blob@3.2.0, fflate@0.8.3, formdata-polyfill@4.0.10, function-bind@1.1.2, get-intrinsic@1.3.0, get-proto@1.0.1, gopd@1.2.0, has-symbols@1.1.0, hasown@2.0.4, https-proxy-agent@7.0.6, json-bigint@1.0.0, json-schema-to-ts@3.1.1, jwa@2.0.1, jws@4.0.1, math-intrinsics@1.1.0, ms@2.1.3, nanoid@6.0.2, node-addon-api@8.9.2, node-domexception@1.0.0, node-fetch@3.3.2, object-inspect@1.14.0, react@19.3.1, react-dom@19.3.1, safe-buffer@5.2.1, scheduler@0.28.0, side-channel@1.1.1, side-channel-list@1.0.1, side-channel-map@1.0.1, side-channel-weakmap@1.0.2, standardwebhooks@1.3.0, ts-algebra@2.0.0, undici@7.30.2, undici-types@8.9.0, web-streams-polyfill@3.3.3, zod@4.6.7

### Apache-2.0 (14)

@anthropic-ai/sdk@1.12.0, @opentelemetry/api@1.10.0, ecdsa-sig-formatter@1.0.11, gaxios@8.3.3, gcp-metadata@9.2.3, google-auth-library@11.3.4, google-logging-utils@2.2.0, googleapis@190.0.0, googleapis-common@9.3.1, openai@7.54.0, pdfjs-dist@6.5.438, playwright-core@1.65.1, sherpa-onnx-node@2.0.3, sherpa-onnx-darwin-x64@2.0.3

### BSD-3-Clause (3)

buffer-equal-constant-time@1.0.1, qs@6.17.1, url-template@2.0.8 (declared as "BSD", see flags)

### Unlicense (1)

fast-sha256@1.3.0

### Native code inside these packages

| Package | Native files | What is inside | License |
|---|---|---|---|
| sherpa-onnx-darwin-x64@2.0.3 | `sherpa-onnx.node`, `libsherpa-onnx-c-api.dylib`, `libonnxruntime.dylib` | sherpa-onnx (k2-fsa) and Microsoft ONNX Runtime (1.28.x) | Apache-2.0 (sherpa-onnx), MIT (ONNX Runtime) |
| sherpa-onnx-darwin-arm64@2.0.3 | same files, Apple Silicon | same | Apache-2.0, MIT. Installed instead of the x64 package on Apple Silicon Macs. Not in this Intel build. |
| better-sqlite3@13.2.0 | `prebuilds/darwin-x64.node`, `prebuilds/darwin-arm64.node` (plus Linux and Windows prebuilds that macOS never loads) | SQLite 3.54.1 amalgamation | MIT (better-sqlite3), public domain (SQLite) |
| @napi-rs/canvas-darwin-x64@1.2.0 | `skia.darwin-x64.node` | Skia plus the libraries in its `sbom.cdx.json`: FreeType, ICU, libpng, libjpeg-turbo, Rust crates | MIT (package). Bundled parts: BSD-3-Clause, FTL, ICU, libpng-2.0, IJG, Zlib, MPL-2.0 and others. See flags. |
| @napi-rs/canvas-darwin-arm64@1.2.0 | Apple Silicon build of the above | same | MIT. Installed instead of the x64 package on Apple Silicon Macs. |

### Flags

Decision (2026-11-26): Eva keeps the KWS model. It is never stored in this repository or in the app; `scripts/setup.sh` downloads it from the official sherpa-onnx release on the user's own Mac. Check that its terms fit your use, especially for anything commercial.

| Package | Issue | Used for |
|---|---|---|
| url-template@2.0.8 | `license` field says only "BSD". The bundled `LICENSE` file is the BSD 3-clause text (Copyright (c) 2012-2014, Bram Stein). Permissive. | Dependency of `googleapis-common` (Google API URL building). |
| fast-sha256@1.3.0 | Unlicense (public-domain dedication). Permissive, but less common. | Dependency of `standardwebhooks`, pulled in by `@anthropic-ai/sdk`. |
| @napi-rs/canvas@1.2.0 and its darwin binary | The binary bundles MPL-2.0 Rust crates (cssparser 0.38.0, cssparser-macros 0.7.1, dtoa-short 0.3.5, selectors 0.43.0). MPL-2.0 is weak, file-level copyleft. Eva does not modify them, so no source obligation falls on Eva beyond pointing to their source. It also bundles FreeType (FTL), which asks for a credit line in the documentation (see section 5). | Optional dependency of `pdfjs-dist`. Eva reads PDF text with `pdfjs-dist` and does not render pages, so this package is probably unused at runtime. It is still shipped. |
| @types/node@26.6.6 | MIT, no issue. Listed because it is a TypeScript type package that ends up shipped. | Declared as a runtime dependency by `docx`. Not executed. |

No shipped package has a missing license field or a strong copyleft (GPL or AGPL) license.

## 2. Electron 45.4.1 and Chromium

Eva runs on Electron 45.4.1, which includes Chromium, Node.js and V8.

Electron ships its own license files. In the packaged app they are in `Eva.app/Contents/Resources/`:

- `LICENSE.electron.txt`: Electron's MIT license (Copyright (c) Electron contributors, Copyright (c) 2013-2020 GitHub Inc.). It is `LICENSE` in `node_modules/electron/dist/`; electron-builder renames it.
- `LICENSES.chromium.html`: the licenses of Chromium and every component it includes (about 5.6 MB). Some of these are LGPL, for example FFmpeg. FFmpeg ships as a separate dynamic library (`Electron Framework.framework/Libraries/libffmpeg.dylib`), which is how LGPL allows it.

Keep both files in every build of Eva.

Electron on macOS also bundles three frameworks in `Eva.app/Contents/Frameworks/`. They are MIT and are not covered by `LICENSES.chromium.html`:

| Framework | License | Source |
|---|---|---|
| Squirrel.framework | MIT | https://github.com/Squirrel/Squirrel.Mac |
| Mantle.framework | MIT | https://github.com/Mantle/Mantle |
| ReactiveObjC.framework | MIT | https://github.com/ReactiveCocoa/ReactiveObjC |

## 3. Bundled assets

| Asset | Origin | License |
|---|---|---|
| App icon (`build/icon.icns`, `build/icon.png`) | Made for Eva by the project | Eva's MIT license |
| Phosphor icons (`@phosphor-icons/react@2.1.10`) | Phosphor Icons, https://github.com/phosphor-icons/react | MIT, Copyright (c) 2020 Phosphor Icons |
| Fonts | None bundled. Eva uses the macOS system font. | Not applicable |
| Copied code snippets | None found. A search of `src`, `helper` and `scripts` for "adapted from", "based on", "copied", Stack Overflow and gist links found no third-party code. | Not applicable |

## 4. Voice models and tools downloaded by setup

`scripts/setup.sh` downloads these files to the user's Mac. They are listed in `scripts/models.tsv`. They are not in the repository and not inside `Eva.app`. Eva does not redistribute them. Each user downloads them from the original source.

| Model | Source Eva downloads from | License | Checked at |
|---|---|---|---|
| Parakeet TDT 0.6B v2, int8 (speech recognition) | `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8` on Hugging Face, commit `84b478d`. ONNX export by the sherpa-onnx project of NVIDIA's model. | CC-BY-4.0. Attribution required (see section 5). | https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8 and https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2 ("GOVERNING TERMS: ... CC-BY-4.0") |
| KWS zipformer GigaSpeech 3.3M, 2024-01-01 (wake word) | sherpa-onnx GitHub release `kws-models` | No license is stated on the release asset. The training code (icefall) and sherpa-onnx are Apache-2.0. See flags. | https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models, https://github.com/k2-fsa/icefall, https://huggingface.co/datasets/speechcolab/gigaspeech |
| Silero VAD (`silero_vad.onnx`, voice activity) | sherpa-onnx GitHub release `asr-models` (a copy of Silero's model) | MIT, Copyright (c) 2020-present Silero Team | https://github.com/snakers4/silero-vad (LICENSE) |
| 3D-Speaker CAM++ English VoxCeleb 16k (speaker check) | `csukuangfj/speaker-embedding-models` on Hugging Face, commit `a8055d6`. That repo states no license. The model is 3D-Speaker's `speech_campplus_sv_en_voxceleb_16k`. | Apache-2.0 (from the original model page and the 3D-Speaker repo) | https://www.modelscope.cn/models/iic/speech_campplus_sv_en_voxceleb_16k ("Apache License 2.0"), https://github.com/modelscope/3D-Speaker (LICENSE) |
| Whisper base.en, ggml (optional speech recognition) | `ggerganov/whisper.cpp` on Hugging Face, commit `5359861` | MIT. Weights by OpenAI (Copyright (c) 2022 OpenAI), converted to ggml by the whisper.cpp project. | https://huggingface.co/ggerganov/whisper.cpp, https://github.com/openai/whisper (LICENSE) |

Tools:

| Tool | How Eva gets it | License | Checked at |
|---|---|---|---|
| sherpa-onnx 2.0.3 | Shipped in the app as `sherpa-onnx-node` and its darwin binary | Apache-2.0 | https://github.com/k2-fsa/sherpa-onnx (LICENSE). No NOTICE file in the repo. |
| ONNX Runtime | Shipped inside the sherpa-onnx darwin binary | MIT, Copyright (c) Microsoft Corporation | npm `onnxruntime-node` and PyPI `onnxruntime` metadata. The GitHub LICENSE page could not be fetched. |
| whisper.cpp v1.9.5 (optional) | `setup.sh --whisper` clones and builds it on the user's Mac | MIT, Copyright (c) 2023-2026 The ggml authors | https://github.com/ggml-org/whisper.cpp (LICENSE) |

Kokoro (optional local voice): Eva can use `tts/kokoro-int8-en-v0_19` if the user adds it. `setup.sh` does not download it, so it is not listed above. The Kokoro-82M weights are Apache-2.0 (https://huggingface.co/hexgrad/Kokoro-82M). Eva does not load espeak-ng data, which is GPL-3.0.

### Flags

Decision (2026-11-26): Eva keeps the KWS model. It is never stored in this repository or in the app; `scripts/setup.sh` downloads it from the official sherpa-onnx release on the user's own Mac. Check that its terms fit your use, especially for anything commercial.

| Model | Issue |
|---|---|
| KWS zipformer GigaSpeech 3.3M | The weights carry no stated license. They were trained on GigaSpeech. GigaSpeech's metadata is Apache-2.0, but its audio is available only "for non-commercial research and educational purposes", and SpeechColab does not own the audio copyright. Whether those terms reach the trained weights is not settled. Eva only points users to the official download and does not redistribute it. Do not bundle this model in a release. |
| 3D-Speaker CAM++ | Eva downloads it from a Hugging Face mirror that states no license. The Apache-2.0 license comes from the original ModelScope page. |

## 5. Attribution text

Paste this into the README, the About window, or both:

```text
Eva uses these third-party models and libraries:

Speech recognition: NVIDIA parakeet-tdt-0.6b-v2, by NVIDIA, licensed under
CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).
Source: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2
Eva uses the int8 ONNX export by the sherpa-onnx project
(https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8).
The weights were quantised to int8 and converted to ONNX. NVIDIA does not
endorse Eva.

Voice activity detection: Silero VAD, Copyright (c) 2020-present Silero Team,
MIT license. https://github.com/snakers4/silero-vad

Speaker verification: 3D-Speaker CAM++ (speech_campplus_sv_en_voxceleb_16k),
Apache-2.0. https://github.com/modelscope/3D-Speaker

Wake word: sherpa-onnx KWS zipformer GigaSpeech 3.3M, by the k2-fsa project.
https://github.com/k2-fsa/sherpa-onnx

Speech engine: sherpa-onnx, Apache-2.0, https://github.com/k2-fsa/sherpa-onnx,
with ONNX Runtime, Copyright (c) Microsoft Corporation, MIT license.

Optional: Whisper base.en, Copyright (c) 2022 OpenAI, MIT license, run with
whisper.cpp, Copyright (c) 2023-2026 The ggml authors, MIT license.

Portions of this software are copyright (c) The FreeType Project
(www.freetype.org). All rights reserved.

Eva is built on Electron (MIT) and Chromium. Their licenses are in
LICENSE.electron.txt and LICENSES.chromium.html inside Eva.app.
```
