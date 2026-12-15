# Sovrynth Soundboard — Audio Recorder & 2-Channel Mixdown Spec

> **Status:** Draft Spec (not yet implemented)  
> **Target:** `Sovrynth Soundboard` (`sov-soundboard`) as a 4th view mode (`Recorder`) alongside `Split | Pads & Mixer | Ambient`.

---

## 1. Purpose

Allow a GM to record a spoken narrative (or import an existing voice clip), layer it over any vault soundbed with clean fader balance, fades, and optional auto-ducking, preview the mix, and export a ready-to-use `.wav` file directly into the vault's `Soundboard/` library with **zero external dependencies**.

---

## 2. Architecture & Placement

- **View Integration:** Add `"recorder"` to `LayoutMode` (`"split" | "pads" | "ambient" | "recorder"`) in the top bar mode switcher of `SovSoundboardView`.
- **Shared Services:** Reuses `MediaLibrary` (vault audio discovery + binary reading) and `UnifiedAudioEngine` (decoded `AudioBuffer` cache).
- **Zero-Dependency Audio Pipeline:**
  - **Capture:** `navigator.mediaDevices.getUserMedia({ audio: ... })` → `MediaStreamAudioSourceNode` + `AnalyserNode` (live mic meter) + `AudioWorkletNode` / `ScriptProcessorNode` (or `MediaRecorder` → `decodeAudioData`) capturing PCM `Float32Array` chunks into memory.
  - **Mixdown:** `OfflineAudioContext` renders Channel A (Bed) + Channel B (Voice) with gain automation, fades, and optional voice clarity filter.
  - **Encoding:** Pure TypeScript 16-bit PCM RIFF/WAV encoder (`encodeWav(AudioBuffer): ArrayBuffer`) → `app.vault.createBinary(...)`.

---

## 3. UI & Controls

### Top Action Strip
- **Output Name:** Text input (default: `Narrative YYYY-MM-DD HH-mm`).
- **Save Subfolder:** Dropdown of subfolders under `rootFolder` (plus `Narratives`, created if missing).
- **Preview Mix / Stop Preview:** Real-time playback of Bed + Voice with current faders, offset, fades, and ducking.
- **Export WAV to Vault:** Renders offline and writes the `.wav` file to the vault, then refreshes the Ambient Browser.

### Channel A — Soundbed
- **Bed Picker:** Fuzzy picker button (`Choose bed…`) + **"Pull from Channel 1"** shortcut if a bed is already loaded in the mixer.
- **Bed Gain Fader:** `0% – 100%` (default `75%`).
- **Loop Bed:** Toggle (loops bed to cover the full narrative + tail).
- **Pre-roll / Post-roll:**
  - **Lead-in (s):** `0 – 10s` (default `2s` — bed fades in before voice begins).
  - **Tail (s):** `0 – 10s` (default `3s` — bed lingers and fades out after voice ends).
- **Fade-In / Fade-Out (ms):** Defaults to `2000ms` / `3000ms`.

### Channel B — Narrative / Voice
- **Input Device:** Dropdown populated via `navigator.mediaDevices.enumerateDevices()` (audioinput).
- **Transport:**
  - **Record / Stop** button (with elapsed timer `00:00` and live peak/RMS meter).
  - **Monitor Bed While Recording** toggle (default `ON` — plays Channel A bed through `AudioContext.destination` while recording so the GM can pace delivery; headphones recommended).
  - **Import Voice Clip…** button (pick an existing vault audio file instead of recording).
- **Voice Gain Fader:** `0% – 150%` (with soft limiter/clamp on export).
- **Voice Clarity Toggle:** Optional gentle `80 Hz` high-pass filter + light compressor (`threshold: -18 dB`, `ratio: 3:1`) to clean up room rumble.
- **Trim & Alignment:**
  - Simple waveform/timeline preview bar showing Bed + Voice blocks.
  - **Trim Start (s)** / **Trim End (s)** sliders for the recorded/imported voice clip.

### Auto-Ducking (Bed under Voice)
- **Enable Auto-Ducking:** Toggle (default `ON`).
- **Duck Amount:** `-3 dB` to `-18 dB` (default `-9 dB`).
- **Behavior:** Smoothly ramps the Bed `GainNode` down (`150 ms` attack) when Voice starts (or during active voice regions) and back up (`600 ms` release) during pauses and the post-roll tail.

---

## 4. Offline Mixdown & Export Flow

1. **Calculate Total Duration:**
   - `voiceDur = trimEnd - trimStart`
   - `totalDur = leadInSec + voiceDur + tailSec` (or Bed duration if Bed is longer and not trimmed).
2. **Create `OfflineAudioContext`:**
   - `sampleRate = 44100` (or `ctx.sampleRate`), `numberOfChannels = 2`, `length = Math.ceil(totalDur * sampleRate)`.
3. **Schedule Bed (Channel A):**
   - Connect `AudioBufferSourceNode` (`loop = loopBed`) → `bedGain` → `offlineCtx.destination`.
   - Schedule fade-in from `0` to `bedGain` over `fadeInMs`, and fade-out to `0` ending at `totalDur`.
   - Apply ducking envelope on `bedGain` (either over `[leadInSec, leadInSec + voiceDur]` or envelope-followed per 50ms RMS frame of the voice buffer).
4. **Schedule Voice (Channel B):**
   - Connect `AudioBufferSourceNode` → optional `[highpass(80Hz) -> compressor]` → `voiceGain` → `offlineCtx.destination`.
   - `voiceSource.start(leadInSec, trimStart, voiceDur)`.
5. **Render & Save:**
   - `const rendered = await offlineCtx.startRendering();`
   - `const wavBytes = encodeWav(rendered);`
   - `await app.vault.createBinary(targetPath, wavBytes);`
   - Show `Notice("Saved narrative to <targetPath>")` and refresh `SovSoundboardView`.

---

## 5. Planned File Structure

| File | Responsibility |
| :--- | :--- |
| `src/recorder.ts` | `MicRecorder` (capture + live meter), `encodeWav`, `renderMixOffline`, `previewMix` |
| `src/recorderView.ts` | UI rendering for the 2-channel Recorder & Mixdown tab |
| `src/types.ts` | Add `"recorder"` to `LayoutMode` and `RecorderPrefs` defaults |
| `src/view.ts` | Wire the 4th mode button (`Recorder`) to `RecorderView` |

---

## 6. Mobile & Permission Notes

- Request mic permission only when the user clicks **Record** or **Refresh Devices** (never on plugin load).
- Handle `NotAllowedError` / missing mic gracefully with a clear `Notice`.
- Works on Obsidian Desktop (Electron); mobile support depends on WebView `getUserMedia` permissions.
