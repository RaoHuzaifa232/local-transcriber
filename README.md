# local-transcriber

A Windows desktop app that turns English video or audio into English text, entirely on this laptop. It uses whisper.cpp on the NVIDIA GPU (CUDA) and FFmpeg, with an Angular + Electron UI.

There are no cloud uploads and no telemetry. The only network use is downloading models, which are checked against pinned SHA-256 checksums.

Priorities, in order: accuracy, reliability, GPU speed, clean UI.

## Status

**Phase 2, editor and exports: built and tested, awaiting review** on branch `phase-2-editor`.

- The app transcribes one file at a time on the GPU: a 116-minute call takes 5.9 minutes with large-v3 (19.8x real time), with no repetition loops.
- The transcript opens in an editor synced to the video. You can review low-confidence words and flagged lines, edit, find and replace, undo, and export to TXT, SRT, VTT or DOCX.

The batch queue, history, settings and the installer come in Phases 3–4. The phase plan is in [CLAUDE.md](CLAUDE.md).

## Requirements

Target machine: Windows 11, NVIDIA GeForce RTX 5060 Laptop GPU (8 GB VRAM, compute capability 12.0), NVIDIA driver 621.24 (R620 branch).

| Tool | Version |
|---|---|
| Node.js | 24.x (24.15 or newer) |
| Git | 2.x |
| Visual Studio 2022 Build Tools | 17.14, "Desktop development with C++" (MSVC v143, Windows SDK, CMake, Ninja) |
| NVIDIA CUDA Toolkit | 13.5 (needs an R620 or newer driver) |
| GitHub CLI | 2.x (only needed for publishing) |

Install Visual Studio **before** CUDA, so the CUDA installer can add its Visual Studio integration:

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
winget install --id Nvidia.CUDA --exact --version 13.5
```

## Setup

Open a **new** terminal after installing CUDA, so `CUDA_PATH` is set, then:

```powershell
npm install
npm run setup
```

- `npm install` installs exactly pinned packages; `.npmrc` sets `save-exact`.
- `npm run setup` runs three steps. Each one skips work that is already done, and you can run a single one with `npm run setup -- ffmpeg`, `-- models` or `-- whisper`.
  - **ffmpeg**: FFmpeg 9.1 (gyan.dev essentials build) into `vendor/ffmpeg`, SHA-256 checked.
  - **models**: `ggml-large-v3.bin` (2.9 GB), `ggml-large-v3-turbo.bin` (1.5 GB) and the Silero VAD model into `%LOCALAPPDATA%\local-transcriber\models`. They are pinned to a Hugging Face revision and SHA-256 checked. Interrupted downloads resume, and a connection that sends nothing for 60 s is retried.
  - **whisper**: builds whisper.cpp with CUDA (next section).
- Electron downloads its own runtime the first time it starts, verified against checksums shipped in the `electron` package.

## CUDA build of whisper.cpp

`npm run setup -- whisper` does the following:

1. It clones whisper.cpp tag `v1.9.6` into `vendor/whisper.cpp` and checks that it is commit `96ec4d98…`.
2. It loads the Visual Studio C++ environment (`vcvars64.bat`) and configures with CMake and Ninja, using whisper.cpp's README flags: `-DGGML_CUDA=1`, plus `CMAKE_CUDA_COMPILER` set to CUDA 13.5's `nvcc`.
3. With no architecture flag, ggml detects the RTX 5060 and compiles native Blackwell code (`120a-real`).
   - Phase 1 also built the README's RTX 5000 line (`-DCMAKE_CUDA_ARCHITECTURES=86`) and compared the two on a 116-minute file.
   - The native build was faster (352.7 s vs 360.6 s) and has no 30-second first-run translation, so only it is built now.
4. It copies `whisper-cli.exe`, its DLLs and the CUDA runtime DLLs (`cudart64_13`, `cublas64_13`, `cublasLt64_13`) into `vendor/whisper/native/`, and saves the binary's `--help` as `help.txt`.

The build takes about 15–20 minutes. The number of parallel compile jobs follows free RAM, because each `nvcc` job can use 1–3 GB.

## Run

```powershell
npm start
```

This builds the UI and the main process in development mode, then opens the app.

1. Drop a video or audio file on the window, or click **Choose file…**.
2. Pick **Accurate** (large-v3) or **Fast** (large-v3-turbo).
3. Click **Transcribe**.

The right panel shows the GPU that whisper.cpp reports, video memory (in use, before the job, peak) and, at the end, the measured timings.

When a job finishes, its transcript opens in the editor. The last transcript reopens when the app starts again, including after a crash.

| To do this | Do this |
|---|---|
| Play a line | Click its time. The playing line is highlighted; untick **Follow playback** to stop the list scrolling with it. |
| Edit a line | Double-click it, or select it and press Enter. **Enter** saves, **Esc** cancels. Leave it empty to remove the line from exports. |
| Review doubtful words | They are highlighted. Use **‹ ›** next to "low-confidence", or **F8** / **Shift+F8**. |
| Review flagged lines | Repeated lines, wording Whisper invents during silence, mostly low-confidence lines and phrases looping inside a line. Use **‹ ›** next to "flags", or **F9** / **Shift+F9**. **Dismiss** a flag once checked. Flags never change text. |
| Find and replace | **Ctrl+F**, then Enter / Shift+Enter for the next or previous match. **Replace all** is one undo step. |
| Undo or redo | **Ctrl+Z**, **Ctrl+Y** (or the buttons) |
| Export | **TXT**, **SRT**, **VTT** or **DOCX**. Your edits are included. |

Every change is saved at once, and text you are still typing is saved after a one-second pause. The engine's raw output is never modified: edits live in their own file. If a video format cannot play, the player uses the audio the app extracted.

Where the app keeps its data (`%LOCALAPPDATA%\local-transcriber`):

| Path | Contents |
|---|---|
| `models\` | Downloaded models |
| `jobs\<time>\` | `audio.wav` (16 kHz mono), `whisper-args.txt`, `whisper.log`, `whisper.json` (raw engine output, never modified), `result.json` (measurements) and `edits.json` (your edits and dismissed flags) |
| `app.log` | Every job's start, rejection and outcome, and every export, with the reason |
| `last-project.txt` | The transcript to reopen on start |

If other programs hold too much video memory, a job will not start, and the app says how much is free and how much the model needs. Windows would otherwise move GPU memory into system RAM and slow the job down several times.

## Test

```powershell
npm test
npm run smoke
```

- `npm test` runs the Angular UI tests, then the main-process and script tests (Vitest).
- `npm run smoke` makes a production build and opens the app. It checks that the UI has no Node access and can reach the preload API, saves a screenshot to `tmp/smoke.png`, then exits with code 0 on success.
- Smoke runs use their own data folder in `%TEMP%\local-transcriber-smoke`, so they never touch your history. They print what the page really shows (editor, line count, toolbar counts, media state), because a screenshot of a covered window can be stale. All of these need a build first (`npm run build`):
  - `npx electron . --smoke=tmp/out.png --smoke-file=<media>` starts a transcription from inside the page and checks that the editor opens.
  - `--state-dir=<folder>` opens a prepared copy of a project. `--smoke-seek=<line>` clicks that line, with the player muted, to check click-to-play seeking.
- `npm run bench -- <media> [--model large-v3|large-v3-turbo] [--hide-gpu]` runs the app's engine from the command line and prints the measurements and the CUDA lines from the log. `--hide-gpu` must make the job fail, never fall back to the CPU. `npm run bench -- --cpu-check <job folder> --seconds 60` compares GPU and CPU text on the same clip.
- `npm run review` checks staged files for large files, secrets and personal data before a commit.

## Package (*planned, Phase 4*)
