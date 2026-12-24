# NAI Blue

<p align="center">
  <img src="public/nai-blue.png" alt="NAI Blue logo" width="128" height="128">
</p>

<p align="center">
  A desktop and Android workspace for planning, generating, and organizing NovelAI images.
</p>

<p align="center">
  <a href="./README.md">English</a> ·
  <a href="./README.ko.md">한국어</a> ·
  <a href="./README.ja.md">日本語</a>
</p>

> NAI Blue is an independent community client and is not affiliated with or endorsed by NovelAI.

![Make images: a folder of image descriptions with copy counts](docs/images/en-make-images.png)

## What you can do

| Screen | What it is for |
|---|---|
| **Images** | A three-column workspace: a **persistent left generation dock** with a top **Single \| Multi** mode toggle (`Alt+I` / `Alt+V`), a **center stage** that opens on the built-in **Launch Center Wiki** (`F1`) and switches cleanly between the wiki, Scenes/Images gallery, and the wide **Character Matrix** in Multi mode, and a **collapsible right folder explorer** (`Alt+A`). |
| **Single mode** | Write a prompt in structured steps (Prompt, UC, Characters, References, Output), pick model and resolution, and generate straight into the selected folder or edit any Scene inline. |
| **Multi mode** | Pick Scenes in the left dock, assign Characters across the wide center matrix, adjust execution rules at the bottom of the dock (`F4`), and run the whole batch from the floating bottom-right start layer (`Ctrl/Cmd+Enter`). |
| **Presets & Characters** | Organize reusable style/composition presets (link or unpack into Scenes) and character profiles with references and test renders. |
| **Smart Tools** | Inpainting, Image to Image, Lineart/Sketch/Colorize/Emotion/Declutter (grouped by Opus free / Anlas / Local / External tiers), Upscale, Enhance, Mosaic, Pixel Snap, Background Removal, and Style Analysis. |
| **Style Lab** | Build artist-tag combinations, run blind 1-on-1 duels, evolve winning mixes, and save verified styles as Presets. |
| **Data Hub & Settings** | Read metadata from up to 500 images, restore from 30-day Trash, configure optional R2 upload, backup/restore, sync devices, register AI agents, and tune theme brightness, API vault, output paths, and shortcuts. |

On startup, the center stage opens on the built-in **Launch Center Wiki**. Press `F1` to open the Wiki from Images, Data Hub, or Settings (or the tab-specific guide on Presets, Characters, Smart Tools, and Style Lab), `Alt+I` / `Alt+V` on Images to switch **Single | Multi** (`Alt+V` focuses the trail on Smart Tools), and `Ctrl/Cmd+Enter` to run the primary action of the current screen.

![Single: the prompt panel with four slots, model settings, and the Generate Image button](docs/images/en-single.png)

![Tools menu: authoring, archive, data, and panel entries with their shortcuts](docs/images/en-tools.png)

## Install

Download the installer for your platform from [GitHub Releases](https://github.com/bluehair-blue/NAI-Blue/releases/latest).

- Windows: use the `x64-setup.exe` installer. The MSI is also provided for managed environments.
- macOS: use the build that matches Apple Silicon (`aarch64`) or Intel (`x64`). If Gatekeeper reports that the app is damaged, run `xattr -cr "/Applications/NAI Blue.app"` in Terminal after confirming that the file came from this repository.
- Android: install the signed universal APK. Android may ask you to allow installs from the app that opened the APK.

## First run

You need your own NovelAI account. On every startup, the center stage opens on the built-in **Launch Center Wiki** (`F1`) with step-by-step playbooks by goal and instant search (`/`).

1. Open **Settings → NovelAI Account** to unlock the Credential Vault, add your NovelAI token, and verify it. The token is encrypted by the operating system's vault.
2. Open **Settings → Output Location** (or step 5 **Output** in the left dock) to choose where images are saved, the image format, and how metadata is handled: **Embed metadata**, **Sidecar only**, or **Strip image metadata and write sidecar**.
3. Use the left dock in **Single** mode (`Alt+I`) for one-off generations straight into your chosen folder, or switch to **Multi** (`Alt+V`) to pair Scenes with Characters in the center matrix and start the batch with `Ctrl/Cmd+Enter`.
4. Track queue progress in the bottom queue tray or in **Multi → Progress**.

Cloudflare R2 upload is optional. Set it up in **Data Hub → R2 Upload** only if you want remote storage.

## Importing metadata

Drag an image onto the **Images** screen to restore its generation settings as a Scene, Preset, or Character, or read up to 500 files at once in **Data Hub → Read Image Info**. NAI Blue reads PNG, WebP, and JPEG images (including those made with NAIS2 and NAIS3), `.nai-blue.json` sidecars, and supported external sidecar JSON.

## Folders, devices, and privacy

- Each folder has its own save location, shared image description, and optional R2 upload.
- **Data Hub → Devices** connects the desktop and mobile apps so you can move data between them.
- Background removal and style analysis in **Smart Tools** send the selected image to external Hugging Face Spaces. NovelAI tokens are never sent there.
- On Android, desktop-only features remain visible along with the reason and an alternative.

## AI agents

NAI Blue can take requests from AI agents that you register in **Data Hub → AI editing**. A registered agent reads prompts, generation settings, and save locations, submits validated edits, and requests generation through the MCP adapter in this repository (`scripts/run-agent-mcp-stdio.mjs`). You decide for each registered client whether editing and generation need your approval every time.

Connection setup is in [ADR-013](docs/architecture/ADR-013-agent-folder-production.md), and the rules for automation agents are in [the agent automation guide](docs/에이전트%20자동화%20안내.md) (both in Korean).

## Troubleshooting and bug reports

Before reporting a problem:

1. Retry once with the same inputs and note the exact step that failed.
2. Choose **Tools → Open diagnostics**.
3. Use **Copy redacted log** or **Export JSON** for the related event.
4. Check the latest release notes and existing [issues](https://github.com/bluehair-blue/NAI-Blue/issues).

Submit a [bug report](https://github.com/bluehair-blue/NAI-Blue/issues/new?template=bug_report.yml) with:

- NAI Blue version, operating system, and installation type;
- the shortest reproducible sequence;
- expected and actual behavior;
- the displayed `DiagnosticCode` and redacted log;
- a screenshot with tokens, paths, prompts, and private metadata redacted.

Never attach a NovelAI token, Cloudflare secret, signing key, raw credential backup, or unreviewed private sidecar. For a security vulnerability, do not open a public issue; use the repository's private security advisory flow.

## Build from source

Requirements: Node.js 24 LTS, npm, Rust 1.93 or newer, and the native build tools required by Tauri. Python 3.11 is required when rebuilding the tagger sidecar.

```bash
git clone https://github.com/bluehair-blue/NAI-Blue.git
cd NAI-Blue
npm ci
npm run tauri dev
```

Useful checks:

```bash
npm run lint
npm run test:composition
npm run build
npm run tauri build
```

`npm run tauri build` produces the desktop app. Android builds and the release process are in [RELEASING.md](./RELEASING.md). The design contract is in [DESIGN.md](./DESIGN.md), and architecture decisions are indexed in [docs/README.md](./docs/README.md) (in Korean).

## Credits and license

NAI Blue started from [NAIS2](https://github.com/sunanakgo/NAIS2); its wildcard and scene workflows also drew on [NAIA2.0](https://github.com/DNT-LAB/NAIA2.0) and [SDStudio](https://github.com/sunho/SDStudio).

Licensed under [GPL-3.0](./LICENSE).
