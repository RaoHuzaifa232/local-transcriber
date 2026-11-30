# local-transcriber

A Windows desktop app that turns English video or audio into English text, entirely on this laptop. It uses whisper.cpp on the NVIDIA GPU (CUDA) and FFmpeg, with an Angular + Electron UI.

There are no cloud uploads and no telemetry. The only network use is downloading models, which are checked against pinned SHA-256 checksums.

Priorities, in order: accuracy, reliability, GPU speed, clean UI.

## Status

**Phase 0, project skeleton: in progress.** Sections marked *planned* are not built yet. The phase plan is in [CLAUDE.md](CLAUDE.md).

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

## Setup (*planned, Phase 0*)

## CUDA build of whisper.cpp (*planned, Phase 1*)

## Run (*planned, Phase 0*)

## Test (*planned, Phase 0*)

## Package (*planned, Phase 4*)
