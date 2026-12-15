# Sovrynth Soundboard

A unified TTRPG soundboard plugin for [Obsidian](https://obsidian.md), combining a **4-channel Web Audio pad mixer** (loadouts, bed/one-shot banks, live VU meters, and crossfading scene switches) with a **folder-based ambient & playlist browser** (per-track loop/volume, smooth fade-in/fade-out, and note triggers).

## Features

- **4-Channel Web Audio Mixer**
  - **Channels 1–3 (Beds):** Looping music and ambience with individual faders, live post-fader VU meters, mute, and pause/resume that preserves playback position.
  - **Channel 4 (Effect):** Polyphonic one-shot fire mode. Selecting the Effect strip flips the 4×3 pad grid to your one-shot bank.
  - **Loadouts:** Create, rename, and switch between 12-pad palettes (12 Bed pads + 12 One-shot pads per loadout).
  - **Scene Staging:** Toggle **Prepare Scene** to stage incoming beds across Channels 1–3, then **Trigger Switch** with smooth 2-second crossfades or sudden cuts.
- **Ambient & Folder Browser**
  - Browse a configurable vault root folder (default: `Soundboard`) with instant search and subfolder filter pills.
  - Direct playback with configurable **Fade-In / Fade-Out (ms)**, **Per-Track Loop & Volume**, and **Overlap vs. Exclusive** mode.
  - **Playlists:** Gold playlist tiles for sequential track playback with optional looping.
  - **Direct Pad Assignment:** Drag any track from the browser onto a pad, right-click a pad, or use the assign button on any track tile.
- **Note Triggers (`soundboard` codeblock)**
  Embed clickable audio triggers directly in your session notes:

  ````markdown
  ```soundboard
  track: Soundboard/Ambient/Tavern.mp3 | Tavern Ambience | loop
  bed: Soundboard/Combat/Battle.mp3 | 1 | Battle Music
  oneshot: Soundboard/SFX/Sword.mp3 | Sword Clash
  playlist: Dungeon Crawl
  loadout: Combat
  stop: all
  ```
  ````

## Installation

### From GitHub Release
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest release.
2. Place them in `<your-vault>/.obsidian/plugins/sov-soundboard/`.
3. Enable **Sovrynth Soundboard** in Obsidian Settings → Community Plugins.

### Building from Source
```bash
npm install
npm run build
```

## License

This project is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see the [LICENSE](LICENSE) file for details.
