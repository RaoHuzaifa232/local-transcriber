# local-transcriber

A Windows desktop app that turns English video or audio into English text, entirely on this laptop. It uses whisper.cpp on the NVIDIA GPU (CUDA) and FFmpeg, with an Angular + Electron UI.

There are no cloud uploads and no telemetry. The only network use is downloading models, which are checked against pinned SHA-256 checksums.

Priorities, in order: accuracy, reliability, GPU speed, clean UI.

## Status

**Phase 0, project skeleton: built and tested, awaiting review.** The app window opens with a sandboxed UI, but it can't transcribe yet; that's Phase 1. Sections marked *planned* are not built yet. The phase plan is in [CLAUDE.md](CLAUDE.md).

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

```powershell
npm install
npm run setup
```

- `npm install` installs exactly pinned packages; `.npmrc` sets `save-exact`.
- `npm run setup` downloads FFmpeg 9.1 (gyan.dev essentials build) into `vendor/ffmpeg` and checks its SHA-256 before using it. It skips the download when that version is already installed.
- Electron downloads its own runtime the first time it starts, verified against checksums shipped in the `electron` package.

## CUDA build of whisper.cpp (*planned, Phase 1*)

## Run

```powershell
npm start
```

This builds the UI and the main process in development mode, then opens the app.

## Test

```powershell
npm test
npm run smoke
```

- `npm test` runs the Angular UI tests, then the main-process and setup-script tests (Vitest).
- `npm run smoke` makes a production build and opens the app. It checks that the UI has no Node access and can reach the preload API, saves a screenshot to `tmp/smoke.png`, then exits with code 0 on success.

## Package (*planned, Phase 4*)
