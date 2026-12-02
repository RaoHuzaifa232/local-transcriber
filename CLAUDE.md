# CLAUDE.md

Guide for coding sessions in this repo. Keep it current: update "Current phase" and "Commands" whenever they change.

## Product

A personal Windows desktop app: English audio or video in, English text out. It runs fully offline on an NVIDIA RTX 5060 Laptop GPU (8 GB VRAM, compute capability 12.0) with 16 GB RAM.
Priorities, in order: 1) accuracy, 2) reliability, 3) GPU speed, 4) clean UI.

## Current phase

**Phases 0–4 are merged into `main`** (Phase 4 merged on 2026-12-02 at the user's request, before the accuracy comparison). **Still open:** the WER comparison of settings. `npm run compare` is built and self-tested, but the user has not yet supplied a corrected reference (no `edits.json` was ever saved; a text file via `--reference` also works). Suggested stretch: 92:02 to 95:55 of job `2026-11-30T22-48-27-294Z` (`tmp/reference-range-short.json`). Compare no prompt, a neutral punctuated prompt, the vocabulary prompt, two VAD variants and noise reduction. Defaults are unchanged until then, and a winner needs a full 116-minute loop test before it becomes a default. Also open: in-app model download (the installed app expects models in `%LOCALAPPDATA%\local-transcriber\models`), running the installer and uninstaller on this machine (never done), speaker labels (later).

| Phase | Branch | Scope |
|---|---|---|
| 0 | `phase-0-skeleton` | git and GitHub, Angular + Electron skeleton, setup script (pinned FFmpeg) |
| 1 | `phase-1-gpu-proof` | whisper.cpp CUDA build, model download with checksums, one video end to end, measured time and peak VRAM |
| 2 | `phase-2-editor` | editor synced to the player, confidence review, search and replace, undo and redo, autosave, exports |
| 3 | `phase-3-queue` | batch queue, history, settings, vocabulary, themes, shortcuts |
| 4 | `phase-4-release` | WER harness, edge-case tests, Windows installer |
| later | (not scheduled) | Speaker labels: a local diarization step (sherpa-onnx 2.0.3, Apache-2.0, Windows x64 build) run as a separate program on the extracted audio, labels per segment or word by time overlap, rename and fix in the editor, names in exports. The user chose "later phase" on 2026-12-01. |

## Architecture

```
Angular UI (sandboxed renderer, no Node)
   | window.api: small typed preload (contextBridge)
   v
Electron main: validates every IPC call
   +- Settings (settings.json): default model, vocabulary, VAD, noise reduction, export folder, theme
   +- Job queue (queue.json): one job at a time; cancel and retry; survives a crash
   |    +- ffprobe: streams and duration
   |    +- ffmpeg: job\audio.wav (16 kHz, mono, s16le) [+ optional afftdn]
   |    +- TranscriptionEngine (interface) -> WhisperCppEngine
   |         spawn whisper-cli.exe @args.txt (argument array, no shell)
   |         stderr -> progress, device check, errors; -ojf JSON -> raw.json
   +- GPU monitor: nvidia-smi -lms 500 -> VRAM now and peak
   +- Model manager: Hugging Face at a pinned revision -> SHA-256 check
   +- Store in %LOCALAPPDATA%\local-transcriber: raw output, edits, history, autosave, settings, queue
```

## Pinned stack

- Angular 22.3.0 (standalone components, signals, strict TypeScript), TypeScript 6.0.x, Tailwind CSS 4.3.5, Vitest
- Electron 45.5.0 (Node 24.22.3, Chromium 156)
- whisper.cpp v1.9.6, built with CUDA 13.5 and VS 2022 Build Tools 17.14
- FFmpeg 9.1 essentials build (gyan.dev)
- Models: `ggml-large-v3.bin` (default), `ggml-large-v3-turbo.bin` ("Fast"), Silero VAD `ggml-silero-v6.2.0.bin`

## Verified toolchain (2026-12-01)

| Tool | Version | Notes |
|---|---|---|
| Visual Studio 2022 Build Tools | 17.14.37906.3 | MSVC 19.44.35230, Windows SDK 10.0.26100.0. CMake 3.31.6 and Ninja 1.12.1 are bundled under `Common7\IDE\CommonExtensions\Microsoft\CMake` (not on PATH; locate them with vswhere). |
| CUDA Toolkit | 13.5 (nvcc V13.5.37) | `CUDA_PATH` is set machine-wide. Runtime DLLs (cudart, cublas, cublasLt) are in `bin\x64`. The VS integration (`CUDA 13.5.props`) is installed in the Build Tools. |
| NVIDIA driver | 621.24 | CUDA runtime and driver report 13.5 |

- A native `-arch=sm_120` test kernel built with nvcc + MSVC ran on the RTX 5060 (compute capability 12.0).
- Shells started before the installs keep the old PATH. Call `nvcc`, `gh` and `cmake` by full path, or open a new terminal.
- `vcvars64.bat` prints "'vswhere.exe' is not recognized". This is harmless: the environment is still set up.

## Verified behaviour (Phase 1, whisper.cpp v1.9.6 on the RTX 5060)

- **CUDA proof in `whisper.log`:** `ggml_cuda_init: found 1 CUDA devices`, `Device 0: NVIDIA GeForce RTX 5060 Laptop GPU, compute capability 12.0`, `use gpu = 1`, `flash attn = 1`, `whisper_model_load: CUDA0 total size = 3094.36 MB`, `whisper_backend_init_gpu: using CUDA0 backend`.
- **False "no GPU found":** the Silero VAD context is CPU-only by design and logs `whisper_backend_init_gpu: no GPU found` after the model got `CUDA0`. `GpuPolicy` ignores that line once a GPU is selected. Real "no GPU" signals are `ggml_cuda_init: failed to initialize CUDA`, `whisper_model_load: CPU total size`, and `no GPU found` before `using CUDA0 backend`.
- **Hidden GPU** (`CUDA_VISIBLE_DEVICES=-1`) stops the job on the first log line. Tested with `bench --hide-gpu`.
- **VRAM overcommit:** when several programs together need more VRAM than exists, Windows (WDDM) moves GPU memory into system RAM instead of failing. Jobs then slow from 3–5 s to 6–16 s on the JFK clip. An NVIDIA profile for `whisper-cli.exe` with "CUDA – Sysmem Fallback Policy: Prefer No Sysmem Fallback" (set by the user on 2026-12-01) did not change that. So `transcribe.ts` refuses to start when free VRAM is below `VRAM_NEEDED_MIB` (the user chose "fail clearly").
- **Repetition loops:** with whisper.cpp's default previous-text context, one sentence repeated for 16+ minutes of a 116-minute call (2,041 of 2,072 segments repeated the one before). whisper.cpp's loop check (entropy of the last 32 tokens below 2.4) only catches loops of about 11 distinct tokens or fewer. Decoding without context (`-mc 0`) removed it: no loop-like minute in 116 minutes, and 2.2x faster. The user approved `-mc 0` as the default. A punctuated "style" prompt brought loops back, so prompts must be loop-tested (Phase 3 vocabulary).
- **Long file (the user's 116-minute call, large-v3, `-mc 0`, through the app):** 352.7 s, 19.8x real time. VRAM 1.03 → 5.37 GB peak (+4.34 GB; whisper.cpp buffers 3.39 GB). 1,224 segments, 14,988 words, 2.8% of words below 50% confidence. Without `-mc 0` the same file used +5.3 GB and 13.2 min because of the loop.
- **Short clip (JFK, 11 s):** large-v3 3.2 s, +4.0–4.2 GB VRAM; turbo 1.9 s, +2.0 GB. The model load (2–3.6 s) dominates short clips.
- **Build choice: native (`120a-real`).** The README's arch-86 build JIT-compiles PTX on first run (about 33 s, cached in `%APPDATA%\NVIDIA\ComputeCache`), took 360.6 s vs native's 352.7 s on the 116-minute file, and its `ggml-cuda.dll` is 57 MB vs 38 MB. It was removed from setup.
- **GPU vs CPU** (`bench --cpu-check`) gives identical text on the JFK clip and on the first 60 s of the user's recording, for both builds (0.00% WER). The open cuBLAS issues for compute capability 12.0 did not show up. Output is deterministic for a given input, but the same audio cut differently (a 10-minute clip vs the whole file) changes about 7% of words, because VAD segments it differently.
- **Two app instances** started jobs on the same file within seconds, and each counted the other's VRAM as "other programs". The app now holds a single-instance lock; smoke tests use their own profile. A job that starts while a finished one is still releasing VRAM waits up to 10 s.
- **Speaker separation:** whisper-cli's `--diarize` needs each speaker on a separate stereo channel. The user's recordings carry the same mix on both channels (L−R is −85.5 dB vs −23.4 dB of speech), so it cannot work. `--tinydiarize` needs a special small.en model. See "later" in the phase table.

## Verified behaviour (Phase 2)

- **The user's 116-minute project in the editor:** all 1,224 lines render, and opening plus rendering takes about 3 s. The 539 MB 2560×1600 H.264 MP4 plays through `media://` (readyState 4, duration 6,970 s). Clicking line 600 (3774.6 s) seeks there and plays, and the active-line highlight follows. The toolbar shows 274 low-confidence lines and 2 flags.
- **Word confidence ignores punctuation tokens:** "you," no longer counts as low confidence because of its comma. Projects re-parse `whisper.json`, so this applies to older jobs too.
- **Exports of that project:** TXT 75.6 KB, SRT 118.6 KB (1,224 cues), VTT 113.6 KB and DOCX 46 KB, each in milliseconds. .NET's `ZipFile` opens the DOCX and its `document.xml` parses with 1,226 paragraphs.
- **Smoke screenshots:** Windows does not repaint a covered window or a locked screen, so `capturePage` can return a stale frame. The smoke test therefore reports the page's DOM state, which is the real check. It once showed "Reading the file 0%" while the DOM already held the finished editor.
- **Autosave:** every committed change is saved at once, in order (one save in flight, the newest queued). Text being typed is saved after 1 s. Exports wait for pending saves.
- **Downloads:** the Wi-Fi here stalls and drops. The large-v3 download was interrupted twice and resumed correctly, and its SHA-256 matched.

## Verified behaviour (Phase 3)

- **Prompt token count:** `electron/tokenizer.ts` gives the same count as whisper.cpp itself on 10 varied samples, for both models. whisper.cpp's count comes from its "initial prompt is too long (N tokens)" warning, which `-mc 2` triggers.
  - The samples cover accents, Cyrillic, Greek, CJK, emoji, NBSP, thin space and U+2028, contractions, digits, tabs, runs of spaces, and a 170-token text.
  - large-v3 and turbo have identical token tables (50,257 tokens).
  - whisper.cpp's `std::regex` runs in the C locale, so only ASCII counts as letters, digits and spaces.
- **The carried prompt reaches every window:** with `--carry-initial-prompt` and `-mc` = tokens + 1, whisper.cpp logged no truncation.
  - An all-lowercase, unpunctuated prompt turned JFK's punctuated output into all-lowercase text, so the prompt steers style as well as spelling.
  - The prompt gets one leading space, as in OpenAI's reference (`" " + prompt`).
- **Vocabulary loop test** (the user's 116-minute call, large-v3, a 35-token list of terms from the call): no loops.
  - No loop-like minute, and at most 3 identical lines in a row (baseline: 2).
  - The 5 "repeated" flags (baseline: 1) are real repetitions by the speaker, now split into separate lines.
  - "Angular" appears 33 times, each where the baseline had "angular": the prompt fixed the capitalization and inserted nothing.
  - 447.6 s vs 352.7 s (+27%), with 1,448 lines vs 1,224.
- **Punctuation without a prompt:** in the `-mc 0` baseline, 66.2% of words sit in lines with no capital letter and no punctuation (539 lines), and there are 205 fillers (um, uh).
  - With the vocabulary prompt: 5.4% of words (50 lines) and 23 fillers.
  - 8.4% of non-filler words differ between the two runs. Which is more accurate needs the Phase 4 WER test against the user's corrected transcript. That test should also try a neutral punctuated prompt as a possible default.
- **Crash recovery:** killing the Electron main process during a transcription also ended whisper-cli, because libuv puts children in a job object that closes with the parent. The restarted app showed the file as interrupted. After a restart, waiting files wait for **Start**.
- **Noise reduction:** `afftdn=tn=1` (options from the pinned build's `-h filter=afftdn`) runs, and a job with it finished on the GPU. Its effect on accuracy is not measured yet (Phase 4).
- **Background timers:** Chromium throttles the timers of a window that is behind others to about 1 s, so the smoke test waits 2 s for the vocabulary count (300 ms debounce).

## Verified behaviour (Phase 4)

- **Edge cases** (`npm run edge`, all 10 pass on the RTX 5060):
  - 30 s of silence and 30 s of pink noise produce no text.
  - JFK mixed into noise still scores under 10% WER.
  - A unicode path (`Vidéos 東京\réunion – 1.wav`) transcribes exactly.
  - A video without audio, a zero-byte file, a corrupt file and a missing file each fail with a clear message and leave no job folder.
  - JFK after 10 minutes of silence starts at the right time.
  - Cancelling at probe, extract, load and transcribe leaves no ffmpeg or whisper-cli process and no `audio.wav` on disk.
  - With the GPU hidden the job fails and never runs on the CPU.
  - A transcript with no lines opens, says "No speech was found", and exports valid files (an SRT without cues is empty).
- **Not reproduced: a real CUDA out-of-memory.** Windows pages GPU memory into system RAM instead of failing, so only the refusal check (free VRAM below the model's need) and the log parsing are tested.
- **Disk:** failed and cancelled jobs used to keep their extracted `audio.wav` (223 MB for the 116-minute call). They now delete it and keep the log. Unreadable files no longer leave an empty job folder.
- **Installer:** the asar has 120 entries (`dist`, `dist-electron`, `node_modules` for docx, `package.json`) and no specs, maps, vendor, jobs, audio or transcripts. A copy of `win-unpacked` run from a temp folder transcribed JFK on CUDA from its own `resources`.
- **One lock:** Electron resolves `appData` through Windows, not the `APPDATA` variable. The packaged and development apps both set userData to `%APPDATA%\local-transcriber`, and a second launch of the other build exits while the first keeps running (tested on a throwaway profile with `--user-data`).
- **electron-builder:** `electronDist` reuses the installed Electron instead of downloading it again. The exe is unsigned (no certificate) but carries the app icon, so `signAndEditExecutable` stays at its default; skipping it was only needed while there was no icon to apply.
- **Icon:** `build/icon.svg` is the source; `npx electron scripts/make-icon.mjs` draws each size onto a canvas in a hidden window. Things that failed: `await app.whenReady()` at the top level of an ESM main script deadlocks Electron, and `capturePage` of a hidden or off-screen window throws "display surface not available".
- **Electron 45 `clipboard.readText()` is async.** Copy goes through the main process (`clipboard:copy`) because the renderer has no clipboard permission.
- **PowerShell `Start-Process -ArgumentList` with an array** does not quote elements that contain spaces. A test once launched the app with `--state-dir=D:\Personal` because of this. Pass one string with explicit quotes.

## Rules

### Way of working
- Phase gates: at the end of each phase, run the tests, show the real output, list what is unfinished, and wait for the user's approval. Then merge into main and push.
- Ask before installing or changing system-level software, drivers or environment variables.
- Never claim something works unless it was tested.
- Check the official docs and the built `whisper-cli --help` before using any version, build option or flag. Do not guess.

### Git
- One branch per phase. Small commits with Conventional Commit messages.
- Before every commit, review the staged files for secrets, personal files and large files: `npm run review`.
- Never commit binaries (whisper.cpp, FFmpeg, CUDA DLLs), models, media, transcripts, app data, logs or `.env` files.
- Never force push or rewrite history.

### Security
- Run FFmpeg and whisper.cpp only from the main process with `spawn(file, args[])`. Never use shell strings or `shell: true`.
- `contextIsolation` on, `nodeIntegration` off, `sandbox` on. Keep the preload API small and typed, and validate all IPC input in main.
- No cloud uploads and no telemetry. The network is used only to download models from pinned URLs, and their SHA-256 is verified before use.

### Transcription
- Default model is large-v3 (not turbo); turbo is the "Fast" option. Language is `en`.
- Audio is converted with FFmpeg to 16 kHz, mono, 16-bit PCM WAV.
- Use beam search. Temperature fallback stays on: never pass `-nf`.
- Decode each window without the previous text (`-mc 0`). Any prompt (vocabulary) must be static per window (`--carry-initial-prompt` with `-mc` = prompt tokens + 1), never the rolling text, and must be loop-tested.
- Silero VAD is tuned so quiet speech is not cut. Validate any VAD change with the WER harness (cut speech shows up as deletions).
- Run one job at a time. On GPU failure or out-of-memory, show the reason. Never switch to the CPU or a smaller model without asking.
- whisper.cpp silently continues on the CPU when GPU init fails. Require `using CUDA0 backend` in stderr, or fail the job.
- whisper-cli on Windows receives argv in the ANSI code page. Use an ASCII-only job folder and a UTF-8 response file (`whisper-cli @args.txt`).
- The vocabulary prompt is at most 223 tokens with `--carry-initial-prompt` (224 without). Longer prompts silently keep only the last tokens, so the app counts tokens exactly (`electron/tokenizer.ts`, a port of whisper.cpp's `tokenize()`) and refuses longer ones. Re-check the count after any whisper.cpp update: `npm run bench -- --check-tokens`.
- Never silently rewrite, summarize or delete transcript text. Raw engine output (`whisper.json`) is immutable, edits live in `edits.json` (validated, written via temp file + rename), and review flags only mark text. A damaged `edits.json` is reported, never discarded.
- Noise reduction is optional and off by default.
- Change defaults only after comparing settings with the WER harness.

## Layout

| Path | Contents |
|---|---|
| `src/` | Angular UI (standalone components, signals, zoneless, Tailwind) |
| `electron/` | Main process and preload, compiled by `tsc -p electron` to `dist-electron/` (CommonJS) |
| `electron/engine/` | `engine.ts`: the `TranscriptionEngine` interface. `whisper-cpp.ts`: argument builder, UTF-8 response file, log parser, `GpuPolicy` (no CPU fallback), JSON-to-words parser |
| `electron/transcribe.ts` | One job end to end: input checks, ASCII job folder, probe, extract, free-VRAM check, engine, `result.json` |
| `electron/ffmpeg.ts`, `electron/gpu.ts` | FFmpeg probe and extraction; nvidia-smi VRAM sampling |
| `electron/project.ts` | Open a project (re-parses `whisper.json`), validate and atomically save edits, last-project marker, history list |
| `electron/queue.ts`, `electron/settings.ts` | The persisted job queue (one at a time, cancel, retry, interrupted after a crash); settings validation and storage, vocabulary prompt text |
| `electron/tokenizer.ts` | whisper.cpp's prompt tokenizer (GPT-2 split under the C locale, greedy longest match), reading the token table from the model file |
| `electron/exports.ts`, `electron/media.ts` | TXT/SRT/VTT/DOCX (docx 9.16.2); `media://local/<id>/source\|audio` with Range support |
| `shared/api.ts` | The `window.api` contract, job events, `Project` and `Edits`. The UI reaches the main process only through it. |
| `shared/review.ts` | Review flags (repeated, invented, low confidence, looping phrase) and the low-confidence threshold |
| `src/app/editor.*`, `src/app/transcript.ts` | The editor component, and its pure helpers (search/replace, undo history, active line, low-confidence list) |
| `src/app/app.*`, `src/app/settings.*` | App shell (queue panel, history and shortcuts dialogs, drop area); the settings form with the live token count |
| `scripts/setup.mjs` | Pinned FFmpeg, models (resumable, SHA-256) and the whisper.cpp CUDA build |
| `scripts/bench.mjs`, `scripts/wer.mjs` | Command-line measurements with the app's engine; word error rate (substitutions, deletions, insertions; fillers dropped) |
| `scripts/compare.mjs`, `scripts/edge-cases.mjs` | Settings comparison on one clip against a corrected reference; edge cases |
| `build/` | `icon.svg` (source), `icon.png` and `icon.ico` (generated by `scripts/make-icon.mjs`) |
| `release/` | electron-builder output (gitignored). `package.json` "build" has the explicit file list and `extraResources` |
| `scripts/review-staged.mjs` | Pre-commit review of staged files |
| `vendor/`, `dist/`, `dist-electron/`, `tmp/` | Generated, gitignored |
| `%LOCALAPPDATA%\local-transcriber\` | `models\`, `jobs\<time>\` (audio, args, log, raw JSON, result with the settings used, edits), `settings.json`, `queue.json`, `last-project.txt` and `app.log` |

Conventions:
- Pure logic goes in files that don't import `electron`, so Vitest can test it (example: `electron/security.ts`).
- Every IPC handler first checks that the sender is `app://local`.
- npm 11 blocks dependency install scripts by default, and none are approved. Electron 45 downloads its binary on first run instead.

## Commands

| Command | What it does |
|---|---|
| `npm install` | Install the pinned packages |
| `npm run setup [-- ffmpeg models whisper]` | Pinned FFmpeg, models and the whisper.cpp CUDA build (needs `CUDA_PATH`) |
| `npm start` | Development build of the UI and main process, then launch Electron |
| `npm run build` | Production build: `dist/` (UI) and `dist-electron/` (main and preload) |
| `npm test` | `ng test` (Vitest, jsdom), then Vitest for `electron/` and `scripts/` |
| `npm run smoke` | Production build, launch, check renderer isolation and the preload API, screenshot to `tmp/smoke.png` |
| `npx electron . --smoke=<png> --smoke-file=<media>` | Same, plus a real transcription started from inside the page; prints the page's DOM state |
| `npx electron . --smoke=<png> --state-dir=<folder> [--smoke-seek=<line>]` | Opens a prepared copy of a project (`<folder>\jobs\<id>` and `last-project.txt`) or a saved queue; optionally clicks a line, muted, to test seeking |
| `npx electron . --smoke=<png> --smoke-ui` | Drives the shortcuts, settings (live token count, dark theme) and history dialogs from the keyboard |
| `npm run bench -- <media> [--model] [--hide-gpu] [--vocabulary "<terms>"] [--denoise]` | Engine measurements from the command line, plus review-flag counts (loop check). Jobs go to `tmp/bench-jobs`, not the app's history. `--cpu-check <job> --seconds N` compares GPU and CPU text; `--check-tokens` compares the app's token counts with whisper.cpp's |
| `npm run edge` | Edge cases through the real job code (needs a build, the GPU and no running whisper-cli) |
| `npm run compare -- --job <id> --range <json> [--vocabulary ".."]` | Compare settings by WER on one stretch, scored against the user's corrected lines; `--self-test` |
| `npm run package:dir`, `npm run package` | Unpacked app in `release/win-unpacked`; NSIS installer in `release/` |
| `npm run review` | Check staged files before committing |
