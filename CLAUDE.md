# CLAUDE.md

Guide for coding sessions in this repo. Keep it current: update "Current phase" and "Commands" whenever they change.

## Product

A personal Windows desktop app: English audio or video in, English text out. It runs fully offline on an NVIDIA RTX 5060 Laptop GPU (8 GB VRAM, compute capability 12.0) with 16 GB RAM.
Priorities, in order: 1) accuracy, 2) reliability, 3) GPU speed, 4) clean UI.

## Current phase

**Phase 0**: git, GitHub repo and project skeleton (branch `phase-0-skeleton`). Built and tested; waiting for the user's approval before merging.

| Phase | Branch | Scope |
|---|---|---|
| 0 | `phase-0-skeleton` | git and GitHub, Angular + Electron skeleton, setup script (pinned FFmpeg) |
| 1 | `phase-1-gpu-proof` | whisper.cpp CUDA build, model download with checksums, one video end to end, measured time and peak VRAM |
| 2 | `phase-2-editor` | editor synced to the player, confidence review, search and replace, undo and redo, autosave, exports |
| 3 | `phase-3-queue` | batch queue, history, settings, vocabulary, themes, shortcuts |
| 4 | `phase-4-release` | WER harness, edge-case tests, Windows installer |

## Architecture

```
Angular UI (sandboxed renderer, no Node)
   | window.api: small typed preload (contextBridge)
   v
Electron main: validates every IPC call
   +- Job queue: one job at a time; cancel and retry; survives a crash
   |    +- ffprobe: streams and duration
   |    +- ffmpeg: job\audio.wav (16 kHz, mono, s16le) [+ optional afftdn]
   |    +- TranscriptionEngine (interface) -> WhisperCppEngine
   |         spawn whisper-cli.exe @args.txt (argument array, no shell)
   |         stderr -> progress, device check, errors; -ojf JSON -> raw.json
   +- GPU monitor: nvidia-smi -lms 500 -> VRAM now and peak
   +- Model manager: Hugging Face at a pinned revision -> SHA-256 check
   +- Store in %LOCALAPPDATA%\local-transcriber: raw output, edits, history, autosave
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

## Rules

### Way of working
- Phase gates: at the end of each phase, run the tests, show the real output, list what is unfinished, and wait for the user's approval. Then merge into main and push.
- Ask before installing or changing system-level software, drivers or environment variables.
- Never claim something works unless it was tested.
- Check the official docs and the built `whisper-cli --help` before using any version, build option or flag. Do not guess.

### Git
- One branch per phase. Small commits with Conventional Commit messages.
- Before every commit, review the staged files for secrets, personal files and large files.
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
- Silero VAD is tuned so quiet speech is not cut. Validate any VAD change with the WER harness (cut speech shows up as deletions).
- Run one job at a time. On GPU failure or out-of-memory, show the reason. Never switch to the CPU or a smaller model without asking.
- whisper.cpp silently continues on the CPU when GPU init fails. Require `using CUDA0 backend` in stderr, or fail the job.
- whisper-cli on Windows receives argv in the ANSI code page. Use an ASCII-only job folder and a UTF-8 response file (`whisper-cli @args.txt`).
- The vocabulary prompt is at most 224 tokens (223 with `--carry-initial-prompt`). Longer prompts silently keep only the last tokens, so enforce the limit in the UI.
- Never silently rewrite, summarize or delete transcript text. Raw engine output is immutable, edits are stored separately, and review flags only mark text.
- Noise reduction is optional and off by default.
- Change defaults only after comparing settings with the WER harness.

## Layout

| Path | Contents |
|---|---|
| `src/` | Angular UI (standalone components, signals, zoneless, Tailwind) |
| `electron/` | Main process and preload, compiled by `tsc -p electron` to `dist-electron/` (CommonJS) |
| `shared/api.ts` | The `window.api` contract. The UI reaches the main process only through it. |
| `scripts/setup.mjs` | Fetches pinned native tools into `vendor/` with SHA-256 checks |
| `vendor/`, `dist/`, `dist-electron/`, `tmp/` | Generated, gitignored |

Conventions:
- Pure logic goes in files that don't import `electron`, so Vitest can test it (example: `electron/security.ts`).
- Every IPC handler first checks that the sender is `app://local`.
- npm 11 blocks dependency install scripts by default, and none are approved. Electron 45 downloads its binary on first run instead.

## Commands

| Command | What it does |
|---|---|
| `npm install` | Install the pinned packages |
| `npm run setup` | Fetch pinned FFmpeg into `vendor/` with a SHA-256 check (the whisper.cpp build is added in Phase 1) |
| `npm start` | Development build of the UI and main process, then launch Electron |
| `npm run build` | Production build: `dist/` (UI) and `dist-electron/` (main and preload) |
| `npm test` | `ng test` (Vitest, jsdom), then Vitest for `electron/` and `scripts/` |
| `npm run smoke` | Production build, launch, check renderer isolation and the preload API, screenshot to `tmp/smoke.png` |
