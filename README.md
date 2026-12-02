# local-transcriber

A Windows desktop app that turns English video or audio into English text, entirely on this laptop. It uses whisper.cpp on the NVIDIA GPU (CUDA) and FFmpeg, with an Angular + Electron UI.

There are no cloud uploads and no telemetry. The only network use is downloading models, which are checked against pinned SHA-256 checksums.

Priorities, in order: accuracy, reliability, GPU speed, clean UI.

## Status

**Phase 4, release: merged.** Edge-case tests, the Windows installer, copy text, the app icon and the settings comparison harness are done. Not done: the accuracy comparison of settings (it needs a corrected reference transcript from you), so no defaults have changed. The installer has been built but not yet run or uninstalled on this computer.

- Drop several files and they are transcribed one at a time on the GPU, with progress, cancel and retry. The queue survives a crash or restart. A 116-minute call takes about 6 minutes with large-v3 (about 20x real time), with no repetition loops.
- Each transcript opens in an editor synced to the video. You can review low-confidence words and flagged lines, edit, find and replace, undo, and export to TXT, SRT, VTT or DOCX. Past transcripts are in **History**.
- **Settings**: default model, a vocabulary of names and terms (with whisper.cpp's exact token count), voice detection, optional noise reduction, export folder, and light or dark theme.
- Known: without a vocabulary, about two-thirds of the words in the 116-minute call came out in lowercase without punctuation. With a vocabulary of terms from the call, that dropped to 5%, with no loops, but the job took 27% longer. Phase 4 measures which settings are more accurate before any default changes.

The phase plan is in [CLAUDE.md](CLAUDE.md).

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

1. Pick **Accurate** (large-v3) or **Fast** (large-v3-turbo) at the top. This is the model for files you add next.
2. Drop video or audio files anywhere on the window, or click **Choose files…** (Ctrl+O).

Files join the **Queue** on the right and run one at a time. Each shows its progress. **Cancel** stops it, **Retry** runs a failed or cancelled file again, **Open** shows a finished transcript, and **Remove** takes it off the list.

- If the app closes or crashes during a job, that file comes back as **Interrupted**: click **Retry**. Files that were still waiting wait for you to click **Start**, so the GPU is never busy unexpectedly on launch.
- A finished transcript opens by itself only when no other transcript is open, so a batch never pulls you away from your work.
- The right panel also shows the GPU that whisper.cpp reports, video memory (in use, before the job, peak) and the last job's timings.
- The last transcript reopens when the app starts again, including after a crash. **History** (Ctrl+H) lists every finished transcript. **Remove…** moves one to the Recycle Bin; your original media file is not touched.

| To do this | Do this |
|---|---|
| Play a line | Click its time. The playing line is highlighted; untick **Follow playback** to stop the list scrolling with it. |
| Edit a line | Double-click it, or select it and press Enter. **Enter** saves, **Esc** cancels. Leave it empty to remove the line from exports. |
| Review doubtful words | They are highlighted. Use **‹ ›** next to "low-confidence", or **F8** / **Shift+F8**. |
| Review flagged lines | Repeated lines, wording Whisper invents during silence, mostly low-confidence lines and phrases looping inside a line. Use **‹ ›** next to "flags", or **F9** / **Shift+F9**. **Dismiss** a flag once checked. Flags never change text. |
| Find and replace | **Ctrl+F**, then Enter / Shift+Enter for the next or previous match. **Replace all** is one undo step. |
| Undo or redo | **Ctrl+Z**, **Ctrl+Y** (or the buttons) |
| Copy | **Copy text** puts the whole transcript, with your edits, on the clipboard as plain text, one line per row. |
| Export | **TXT**, **SRT**, **VTT** or **DOCX**. Your edits are included. |

Every change is saved at once, and text you are still typing is saved after a one-second pause. The engine's raw output is never modified: edits live in their own file. If a video format cannot play, the player uses the audio the app extracted.

Press **F1** for all keyboard shortcuts.

**Settings** (Ctrl+,) apply to files that start after you save:

| Setting | What it does |
|---|---|
| Model for new files | Accurate (large-v3, default) or Fast (large-v3-turbo) |
| Vocabulary | Names, terms and spellings, for example "Siobhan, Kubernetes, PostgreSQL". whisper.cpp reads them before every 30-second window. The box shows the exact token count. whisper.cpp keeps at most 223 tokens and would silently drop the start of a longer prompt, so the app refuses one. A prompt also steers style (an all-lowercase prompt gave all-lowercase text), so keep it to plain terms. |
| Voice detection | Silero VAD threshold, shortest speech, shortest pause and padding. The defaults are set to keep quiet speech. |
| Reduce background noise | FFmpeg's afftdn filter before transcription. Off by default, because it can also weaken quiet speech. |
| Export folder | Where the export dialog starts; by default next to the original file |
| Theme | System, light or dark |

Where the app keeps its data (`%LOCALAPPDATA%\local-transcriber`):

| Path | Contents |
|---|---|
| `models\` | Downloaded models |
| `jobs\<time>\` | `audio.wav` (16 kHz mono), `whisper-args.txt`, `whisper.log`, `whisper.json` (raw engine output, never modified), `result.json` (measurements and the settings used) and `edits.json` (your edits and dismissed flags) |
| `settings.json` | Your settings |
| `queue.json` | The queue, so it survives a restart or crash |
| `app.log` | Every job's start, rejection and outcome, every export and settings change, with the reason |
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
  - `--state-dir=<folder>` opens a prepared copy of a project or a saved queue. `--smoke-seek=<line>` clicks that line, with the player muted, to check click-to-play seeking.
  - `--smoke-ui` opens the shortcuts, settings and history dialogs from the keyboard, types a vocabulary to check the live token count, and switches to the dark theme. With `--smoke-file`, it also removes that run's transcript from the history, which moves the temporary job folder (about 0.4 MB for the JFK clip) to the Recycle Bin.
- `npm run bench -- <media> [--model large-v3|large-v3-turbo] [--hide-gpu] [--vocabulary "<terms>"] [--denoise]` runs the app's engine from the command line. It prints the measurements, the review-flag counts (a loop check for a vocabulary prompt) and the CUDA lines from the log. Its jobs go to `tmp/bench-jobs`, not your history.
  - `--hide-gpu` must make the job fail, never fall back to the CPU.
  - `npm run bench -- --cpu-check <job folder> --seconds 60` compares GPU and CPU text on the same clip.
  - `npm run bench -- --check-tokens` compares the app's prompt token counts with whisper.cpp's own count on sample texts. Run it after updating whisper.cpp.
- `npm run edge` runs the edge cases through the app's real job code on the GPU: silence, noise, speech in noise, a unicode path, a video without audio, empty and corrupt files, cancel at every stage (no leftover processes or audio), the GPU hidden (no CPU fallback), and speech after 10 minutes of silence.
- `npm run compare -- --job <job id> --range <range.json> --vocabulary "<terms>"` compares settings by word error rate on one stretch of a recording, scored against the lines you corrected in the editor. Every setting runs on the same clip. `npm run compare -- --self-test` checks the harness on the JFK clip.
- `npm run review` checks staged files for large files, secrets and personal data before a commit.

## Package

```powershell
npm run package:dir   # the app unpacked in release\win-unpacked, for testing without installing
npm run package       # the installer: release\Local Transcriber Setup <version>.exe (about 590 MB)
```

- Packaging uses electron-builder 26.18.0 with an NSIS installer for the current user (you choose the folder). Its first run downloads NSIS and 7-Zip build tools from GitHub into its cache; the app itself never uses the network except to download models.
- The package holds only the UI, the compiled main process and `docx`. whisper-cli with its CUDA DLLs and FFmpeg (about 780 MB) are copied next to it in `resources\`. The list of files is explicit, so nothing from `tmp\`, `vendor\` sources, your jobs or transcripts can get in; this was checked by listing the package.
- **Models are not included.** The installed app uses `%LOCALAPPDATA%\local-transcriber\models`, where `npm run setup -- models` already put them. On a computer without them, copy the model files there.
- The installed app and `npm start` share one data folder and one single-instance lock, so they cannot run jobs at the same time. Uninstalling does not touch `%LOCALAPPDATA%\local-transcriber` (models, jobs, settings).
- The installer is not code-signed, so Windows SmartScreen will warn when you run it.
- The app icon is drawn from `build/icon.svg`. After changing it, run `npx electron scripts/make-icon.mjs` to redraw `build/icon.png` (window) and `build/icon.ico` (exe and installer).
