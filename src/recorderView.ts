import { App, Notice, normalizePath, setIcon } from "obsidian";
import type SovSoundboardPlugin from "./main";
import { AudioPickerModal } from "./modals";
import {
  MicRecorder,
  MixRenderParams,
  computeMixDuration,
  renderMixToWav,
  scheduleMixGraph,
} from "./recorder";
import { ChannelFx, clamp, defaultChannelFx } from "./types";

export class RecorderView {
  private mic = new MicRecorder();
  private devices: MediaDeviceInfo[] = [];
  private selectedDeviceId = "";

  private bedPath: string | null = null;
  private bedName: string | null = null;
  private bedBuffer: AudioBuffer | null = null;

  private voiceName: string | null = null;
  private voiceBuffer: AudioBuffer | null = null;
  private trimStartSec = 0;
  private trimEndSec = 0;

  private outputName = "";
  private exporting = false;
  private showBedFx = false;
  private showVoiceFx = false;

  // Live preview state
  private previewCtx: AudioContext | null = null;
  private previewSources: AudioBufferSourceNode[] = [];
  private previewTimer: number | null = null;
  private previewing = false;

  // Monitoring bed during recording
  private monitorCtx: AudioContext | null = null;
  private monitorSrc: AudioBufferSourceNode | null = null;

  // Live meter RAF
  private meterRaf: number | null = null;
  private meterFillEl: HTMLElement | null = null;
  private timerEl: HTMLElement | null = null;

  constructor(
    private app: App,
    private plugin: SovSoundboardPlugin,
    private onRequestRender: () => void
  ) {
    this.outputName = this.defaultFileName();
  }

  private defaultFileName(): string {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `Narrative ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;
  }

  dispose(): void {
    this.stopMeterLoop();
    this.stopPreview();
    this.stopMonitorBed();
    this.mic.dispose();
  }

  render(parent: HTMLElement): void {
    const wrap = parent.createDiv({ cls: "sovsb-rec-wrap" });

    this.renderTopStrip(wrap);

    const cols = wrap.createDiv({ cls: "sovsb-rec-cols" });
    this.renderChannelA(cols);
    this.renderChannelB(cols);

    this.renderDuckingBar(wrap);

    if (this.mic.isRecording()) {
      this.startMeterLoop();
    }
  }

  private renderTopStrip(parent: HTMLElement): void {
    const strip = parent.createDiv({ cls: "sovsb-rec-top" });

    const nameGroup = strip.createDiv({ cls: "sovsb-rec-field" });
    nameGroup.createSpan({ cls: "sovsb-label", text: "Output" });
    const nameInput = nameGroup.createEl("input", {
      cls: "sovsb-rec-name-input",
      attr: { type: "text", placeholder: "Narrative filename…" },
    });
    nameInput.value = this.outputName;
    nameInput.addEventListener("input", () => {
      this.outputName = nameInput.value;
    });

    const folderGroup = strip.createDiv({ cls: "sovsb-rec-field" });
    folderGroup.createSpan({ cls: "sovsb-label", text: "Folder" });
    const folderInput = folderGroup.createEl("input", {
      cls: "sovsb-rec-folder-input",
      attr: { type: "text", placeholder: "Narratives" },
    });
    folderInput.value = this.plugin.data.recorder.saveSubfolder;
    folderInput.addEventListener("input", () => {
      this.plugin.data.recorder.saveSubfolder = folderInput.value.trim();
    });
    folderInput.addEventListener("change", () => void this.plugin.persist());

    const actions = strip.createDiv({ cls: "sovsb-rec-actions" });

    const dur = computeMixDuration(this.buildParams());
    actions.createSpan({
      cls: "sovsb-hint",
      text: dur > 0 ? `Mix: ${dur.toFixed(1)}s` : "No audio loaded",
    });

    const prevBtn = actions.createEl("button", { cls: "sovsb-pill-btn" });
    prevBtn.toggleClass("is-active", this.previewing);
    setIcon(prevBtn.createSpan({ cls: "sovsb-btn-ic" }), this.previewing ? "square" : "play");
    prevBtn.createSpan({ text: this.previewing ? "Stop Preview" : "Preview Mix" });
    prevBtn.addEventListener("click", () => {
      if (this.previewing) {
        this.stopPreview();
        this.onRequestRender();
      } else {
        void this.startPreview();
      }
    });

    const exportBtn = actions.createEl("button", {
      cls: "sovsb-pill-btn sovsb-rec-export-btn",
    });
    setIcon(exportBtn.createSpan({ cls: "sovsb-btn-ic" }), "download");
    exportBtn.createSpan({ text: this.exporting ? "Exporting…" : "Export WAV" });
    exportBtn.disabled = this.exporting || (!this.bedBuffer && !this.voiceBuffer);
    exportBtn.addEventListener("click", () => void this.exportWav());
  }

  private renderChannelA(parent: HTMLElement): void {
    const card = parent.createDiv({ cls: "sovsb-rec-card" });
    const hdr = card.createDiv({ cls: "sovsb-rec-card-hdr" });
    hdr.createSpan({ cls: "sovsb-rec-ch-badge is-bed", text: "Channel A — Soundbed" });
    const fxBtn = hdr.createEl("button", {
      cls: "sovsb-mini-btn",
      text: this.hasActiveFx(this.plugin.data.recorder.bedFx) ? "FX •" : "FX",
    });
    fxBtn.toggleClass("is-active", this.showBedFx);
    fxBtn.addEventListener("click", () => {
      this.showBedFx = !this.showBedFx;
      this.onRequestRender();
    });

    const pickerRow = card.createDiv({ cls: "sovsb-rec-row" });
    const chooseBtn = pickerRow.createEl("button", { cls: "sovsb-pill-btn", text: "Choose bed…" });
    chooseBtn.addEventListener("click", () => {
      const files = this.plugin.media.listAllAudio(this.plugin.data.extensions);
      new AudioPickerModal(this.app, files, (file) => {
        void this.loadBedFromPath(file.path, file.basename);
      }).open();
    });

    const ch1Bed = this.plugin.engine.getBed(0);
    if (ch1Bed) {
      const pullBtn = pickerRow.createEl("button", {
        cls: "sovsb-mini-btn",
        text: "Pull from Ch 1",
        attr: { title: `Load "${ch1Bed.ref.name}" from Mixer Channel 1` },
      });
      pullBtn.addEventListener("click", () => {
        void this.loadBedFromPath(ch1Bed.ref.path, ch1Bed.ref.name);
      });
    }

    if (this.bedPath) {
      const clearBtn = pickerRow.createEl("button", { cls: "sovsb-mini-btn", text: "Clear" });
      clearBtn.addEventListener("click", () => {
        this.bedPath = null;
        this.bedName = null;
        this.bedBuffer = null;
        this.onRequestRender();
      });
    }

    card.createDiv({
      cls: "sovsb-rec-track-name",
      text: this.bedName
        ? `${this.bedName} (${this.bedBuffer ? this.bedBuffer.duration.toFixed(1) + "s" : "loading…"})`
        : "No soundbed selected (optional)",
    });

    const r = this.plugin.data.recorder;

    this.sliderRow(card, "Bed Volume", `${Math.round(r.bedVolume * 100)}%`, 0, 100, 1, Math.round(r.bedVolume * 100), (v) => {
      r.bedVolume = v / 100;
    });

    this.toggleRow(card, "Loop Bed", r.loopBed, (v) => {
      r.loopBed = v;
      void this.plugin.persist();
    });

    this.sliderRow(card, "Lead-in (before voice)", `${r.leadInSec}s`, 0, 10, 0.5, r.leadInSec, (v) => {
      r.leadInSec = v;
    });

    this.sliderRow(card, "Tail (after voice)", `${r.tailSec}s`, 0, 10, 0.5, r.tailSec, (v) => {
      r.tailSec = v;
    });

    this.sliderRow(card, "Fade In", `${r.fadeInMs} ms`, 0, 6000, 250, r.fadeInMs, (v) => {
      r.fadeInMs = v;
    });

    this.sliderRow(card, "Fade Out", `${r.fadeOutMs} ms`, 0, 6000, 250, r.fadeOutMs, (v) => {
      r.fadeOutMs = v;
    });

    if (this.showBedFx) {
      this.renderInlineFxRack(card, r.bedFx, "#3b82f6", () => {
        r.bedFx = defaultChannelFx();
      });
    }
  }

  private renderChannelB(parent: HTMLElement): void {
    const card = parent.createDiv({ cls: "sovsb-rec-card" });
    const hdr = card.createDiv({ cls: "sovsb-rec-card-hdr" });
    hdr.createSpan({ cls: "sovsb-rec-ch-badge is-voice", text: "Channel B — Narrative / Voice" });
    const fxBtn = hdr.createEl("button", {
      cls: "sovsb-mini-btn",
      text: this.hasActiveFx(this.plugin.data.recorder.voiceFx) ? "FX •" : "FX",
    });
    fxBtn.toggleClass("is-active", this.showVoiceFx);
    fxBtn.addEventListener("click", () => {
      this.showVoiceFx = !this.showVoiceFx;
      this.onRequestRender();
    });

    // Mic selector row
    const micRow = card.createDiv({ cls: "sovsb-rec-row" });
    const select = micRow.createEl("select", { cls: "dropdown sovsb-rec-mic-select" });
    if (this.devices.length === 0) {
      select.createEl("option", { text: "Default Microphone", value: "" });
    } else {
      for (const dev of this.devices) {
        const opt = select.createEl("option", {
          text: dev.label || `Mic ${dev.deviceId.slice(0, 6)}`,
          value: dev.deviceId,
        });
        if (dev.deviceId === this.selectedDeviceId) opt.selected = true;
      }
    }
    select.addEventListener("change", () => {
      this.selectedDeviceId = select.value;
    });

    const refreshBtn = micRow.createEl("button", {
      cls: "sovsb-icon-btn clickable-icon",
      attr: { title: "Refresh microphones" },
    });
    setIcon(refreshBtn, "refresh-cw");
    refreshBtn.addEventListener("click", () => void this.refreshDevices());

    // Transport row
    const transport = card.createDiv({ cls: "sovsb-rec-transport" });
    const isRec = this.mic.isRecording();

    const recBtn = transport.createEl("button", {
      cls: `sovsb-pill-btn ${isRec ? "is-danger-active" : "sovsb-rec-btn"}`,
    });
    setIcon(recBtn.createSpan({ cls: "sovsb-btn-ic" }), isRec ? "square" : "mic");
    recBtn.createSpan({ text: isRec ? "Stop Recording" : "Record" });
    recBtn.addEventListener("click", () => {
      if (isRec) {
        void this.stopRecording();
      } else {
        void this.startRecording();
      }
    });

    this.timerEl = transport.createSpan({
      cls: "sovsb-rec-timer",
      text: isRec ? this.formatTime(this.mic.getElapsedSec()) : "00:00",
    });

    const meter = transport.createDiv({ cls: "sovsb-rec-meter" });
    this.meterFillEl = meter.createDiv({ cls: "sovsb-rec-meter-fill" });

    // Import / Clear row
    const importRow = card.createDiv({ cls: "sovsb-rec-row" });
    const importBtn = importRow.createEl("button", { cls: "sovsb-mini-btn", text: "Import Voice Clip…" });
    importBtn.addEventListener("click", () => {
      const files = this.plugin.media.listAllAudio(this.plugin.data.extensions);
      new AudioPickerModal(this.app, files, (file) => {
        void this.loadVoiceFromPath(file.path, file.basename);
      }).open();
    });

    if (this.voiceBuffer) {
      const clearBtn = importRow.createEl("button", { cls: "sovsb-mini-btn", text: "Clear Voice" });
      clearBtn.addEventListener("click", () => {
        this.voiceBuffer = null;
        this.voiceName = null;
        this.trimStartSec = 0;
        this.trimEndSec = 0;
        this.onRequestRender();
      });
    }

    card.createDiv({
      cls: "sovsb-rec-track-name",
      text: this.voiceBuffer
        ? `${this.voiceName ?? "Recorded Take"} (${this.voiceBuffer.duration.toFixed(1)}s)`
        : "No voice recorded or imported yet",
    });

    const r = this.plugin.data.recorder;

    this.toggleRow(card, "Monitor Bed While Recording (use headphones)", r.monitorBed, (v) => {
      r.monitorBed = v;
      void this.plugin.persist();
    });

    this.toggleRow(card, "Voice Clarity (80Hz high-pass + compressor)", r.voiceClarity, (v) => {
      r.voiceClarity = v;
      void this.plugin.persist();
    });

    this.sliderRow(card, "Voice Volume", `${Math.round(r.voiceVolume * 100)}%`, 0, 150, 1, Math.round(r.voiceVolume * 100), (v) => {
      r.voiceVolume = v / 100;
    });

    if (this.voiceBuffer) {
      const maxDur = Math.max(0.2, Math.round(this.voiceBuffer.duration * 10) / 10);
      this.sliderRow(card, "Trim Start", `${this.trimStartSec.toFixed(1)}s`, 0, maxDur, 0.1, this.trimStartSec, (v) => {
        this.trimStartSec = Math.min(v, Math.max(0, this.trimEndSec - 0.1));
      });
      this.sliderRow(card, "Trim End", `${this.trimEndSec.toFixed(1)}s`, 0.1, maxDur, 0.1, this.trimEndSec, (v) => {
        this.trimEndSec = Math.max(v, Math.min(maxDur, this.trimStartSec + 0.1));
      });
    }

    if (this.showVoiceFx) {
      this.renderInlineFxRack(card, r.voiceFx, "#ef4444", () => {
        r.voiceFx = defaultChannelFx();
      });
    }
  }

  private renderDuckingBar(parent: HTMLElement): void {
    const bar = parent.createDiv({ cls: "sovsb-rec-duck" });
    const r = this.plugin.data.recorder;

    this.toggleRow(bar, "Auto-Duck Bed Under Voice", r.autoDuck, (v) => {
      r.autoDuck = v;
      void this.plugin.persist();
      this.onRequestRender();
    });

    if (r.autoDuck) {
      this.sliderRow(bar, "Duck Amount", `${r.duckDb} dB`, -20, -3, 1, r.duckDb, (v) => {
        r.duckDb = v;
      });
    }
  }

  private sliderRow(
    parent: HTMLElement,
    label: string,
    readoutText: string,
    min: number,
    max: number,
    step: number,
    value: number,
    onChange: (val: number) => void
  ): void {
    const row = parent.createDiv({ cls: "sovsb-rec-slider-row" });
    row.createSpan({ cls: "sovsb-rec-slider-lbl", text: label });
    const input = row.createEl("input", {
      cls: "sovsb-rec-slider",
      attr: {
        type: "range",
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(value),
      },
    });
    const readout = row.createSpan({ cls: "sovsb-rec-slider-val", text: readoutText });
    input.addEventListener("input", () => {
      const v = Number(input.value);
      onChange(v);
      // Update readout dynamically
      if (readoutText.endsWith("%")) readout.setText(`${Math.round(v)}%`);
      else if (readoutText.endsWith("ms")) readout.setText(`${Math.round(v)} ms`);
      else if (readoutText.endsWith("dB")) readout.setText(`${Math.round(v)} dB`);
      else if (readoutText.endsWith("s")) readout.setText(`${v.toFixed(1)}s`);
      else readout.setText(String(v));
    });
    input.addEventListener("change", () => {
      void this.plugin.persist();
      this.onRequestRender();
    });
  }

  private toggleRow(
    parent: HTMLElement,
    label: string,
    value: boolean,
    onChange: (v: boolean) => void
  ): void {
    const row = parent.createEl("label", { cls: "sovsb-rec-toggle-row" });
    const cb = row.createEl("input", { attr: { type: "checkbox" } });
    cb.checked = value;
    cb.addEventListener("change", () => onChange(cb.checked));
    row.createSpan({ text: label });
  }

  // --- Actions ---

  private async refreshDevices(): Promise<void> {
    try {
      // Request brief mic access if labels are empty
      const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const t of tempStream.getTracks()) t.stop();
      const all = await navigator.mediaDevices.enumerateDevices();
      this.devices = all.filter((d) => d.kind === "audioinput");
      if (this.devices.length > 0 && !this.devices.some((d) => d.deviceId === this.selectedDeviceId)) {
        this.selectedDeviceId = this.devices[0].deviceId;
      }
      this.onRequestRender();
    } catch (err) {
      new Notice(`Sovrynth Soundboard: could not access microphones (${String(err)})`);
    }
  }

  private async loadBedFromPath(path: string, name: string): Promise<void> {
    this.bedPath = path;
    this.bedName = name;
    this.bedBuffer = null;
    this.onRequestRender();
    try {
      this.bedBuffer = await this.plugin.engine.getBuffer(path);
    } catch {
      new Notice(`Sovrynth Soundboard: failed to decode "${name}"`);
      this.bedPath = null;
      this.bedName = null;
    }
    this.onRequestRender();
  }

  private async loadVoiceFromPath(path: string, name: string): Promise<void> {
    try {
      const buf = await this.plugin.engine.getBuffer(path);
      this.voiceBuffer = buf;
      this.voiceName = name;
      this.trimStartSec = 0;
      this.trimEndSec = Math.round(buf.duration * 10) / 10;
      this.onRequestRender();
    } catch {
      new Notice(`Sovrynth Soundboard: failed to decode "${name}"`);
    }
  }

  private async startRecording(): Promise<void> {
    this.stopPreview();
    try {
      await this.mic.start(this.selectedDeviceId || undefined);
      if (this.plugin.data.recorder.monitorBed && this.bedBuffer) {
        this.startMonitorBed();
      }
      this.onRequestRender();
    } catch (err) {
      new Notice(`Sovrynth Soundboard: mic recording failed (${String(err)})`);
    }
  }

  private async stopRecording(): Promise<void> {
    this.stopMeterLoop();
    this.stopMonitorBed();
    const buf = await this.mic.stop();
    if (buf) {
      this.voiceBuffer = buf;
      this.voiceName = "Recorded Take";
      this.trimStartSec = 0;
      this.trimEndSec = Math.round(buf.duration * 10) / 10;
    }
    this.onRequestRender();
  }

  private startMonitorBed(): void {
    this.stopMonitorBed();
    if (!this.bedBuffer) return;
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const gain = ctx.createGain();
    gain.gain.value = clamp(this.plugin.data.recorder.bedVolume, 0, 1);
    gain.connect(ctx.destination);

    const src = ctx.createBufferSource();
    src.buffer = this.bedBuffer;
    src.loop = this.plugin.data.recorder.loopBed;
    src.connect(gain);
    src.start();

    this.monitorCtx = ctx;
    this.monitorSrc = src;
  }

  private stopMonitorBed(): void {
    try {
      this.monitorSrc?.stop();
      this.monitorSrc?.disconnect();
      if (this.monitorCtx) void this.monitorCtx.close().catch(() => {});
    } catch {
      // ignore
    }
    this.monitorSrc = null;
    this.monitorCtx = null;
  }

  private startMeterLoop(): void {
    this.stopMeterLoop();
    const tick = () => {
      if (!this.mic.isRecording()) return;
      if (this.meterFillEl) {
        this.meterFillEl.style.width = `${Math.round(this.mic.getLevel() * 100)}%`;
      }
      if (this.timerEl) {
        this.timerEl.setText(this.formatTime(this.mic.getElapsedSec()));
      }
      this.meterRaf = window.requestAnimationFrame(tick);
    };
    this.meterRaf = window.requestAnimationFrame(tick);
  }

  private stopMeterLoop(): void {
    if (this.meterRaf !== null) {
      window.cancelAnimationFrame(this.meterRaf);
      this.meterRaf = null;
    }
  }

  private formatTime(sec: number): string {
    const s = Math.floor(sec);
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return `${mm}:${ss}`;
  }

  private buildParams(): MixRenderParams {
    const r = this.plugin.data.recorder;
    return {
      bedBuffer: this.bedBuffer,
      voiceBuffer: this.voiceBuffer,
      bedVolume: r.bedVolume,
      voiceVolume: r.voiceVolume,
      loopBed: r.loopBed,
      leadInSec: r.leadInSec,
      tailSec: r.tailSec,
      fadeInMs: r.fadeInMs,
      fadeOutMs: r.fadeOutMs,
      trimStartSec: this.trimStartSec,
      trimEndSec: this.trimEndSec,
      voiceClarity: r.voiceClarity,
      autoDuck: r.autoDuck,
      duckDb: r.duckDb,
      bedFx: r.bedFx,
      voiceFx: r.voiceFx,
    };
  }

  private hasActiveFx(fx: ChannelFx): boolean {
    return (
      Math.abs(fx.gain - 1) > 0.02 ||
      Math.abs(fx.pan) > 0.02 ||
      fx.drive > 0.01 ||
      Math.abs(fx.low) > 0.2 ||
      Math.abs(fx.mid) > 0.2 ||
      Math.abs(fx.high) > 0.2 ||
      fx.delay > 0.01 ||
      fx.reverb > 0.01 ||
      fx.echo > 0.01
    );
  }

  private renderInlineFxRack(
    parent: HTMLElement,
    fx: ChannelFx,
    accent: string,
    onReset: () => void
  ): void {
    const rack = parent.createDiv({ cls: "sovsb-fx-rack" });
    rack.style.setProperty("--ch-accent", accent);

    const hdr = rack.createDiv({ cls: "sovsb-fx-hdr" });
    hdr.createSpan({ cls: "sovsb-fx-title", text: "Channel FX" });
    const resetBtn = hdr.createEl("button", { cls: "sovsb-mini-btn", text: "Reset" });
    resetBtn.addEventListener("click", () => {
      onReset();
      void this.plugin.persist();
      this.onRequestRender();
    });

    const grid = rack.createDiv({ cls: "sovsb-fx-grid" });

    const addParam = (
      key: keyof ChannelFx,
      label: string,
      min: number,
      max: number,
      step: number,
      defVal: number,
      fmt: (v: number) => string
    ) => {
      const cell = grid.createDiv({ cls: "sovsb-fx-cell" });
      const top = cell.createDiv({ cls: "sovsb-fx-cell-top" });
      top.createSpan({ cls: "sovsb-fx-lbl", text: label });
      const valEl = top.createSpan({ cls: "sovsb-fx-val", text: fmt(fx[key]) });

      const slider = cell.createEl("input", {
        cls: "sovsb-fx-slider",
        attr: {
          type: "range",
          min: String(min),
          max: String(max),
          step: String(step),
          value: String(fx[key]),
          title: `${label} (double-click to reset)`,
        },
      });

      slider.addEventListener("input", () => {
        const v = Number(slider.value);
        fx[key] = v;
        valEl.setText(fmt(v));
      });
      slider.addEventListener("change", () => void this.plugin.persist());
      slider.addEventListener("dblclick", () => {
        fx[key] = defVal;
        slider.value = String(defVal);
        valEl.setText(fmt(defVal));
        void this.plugin.persist();
      });
    };

    addParam("gain", "Gain", 0, 2, 0.02, 1, (v) => `${Math.round(v * 100)}%`);
    addParam("pan", "Pan", -1, 1, 0.05, 0, (v) =>
      Math.abs(v) < 0.04 ? "C" : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`
    );
    addParam("drive", "Drive", 0, 1, 0.02, 0, (v) => `${Math.round(v * 100)}%`);

    addParam("low", "Low", -12, 12, 0.5, 0, (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}dB`);
    addParam("mid", "Mid", -12, 12, 0.5, 0, (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}dB`);
    addParam("high", "High", -12, 12, 0.5, 0, (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}dB`);

    addParam("delay", "Delay", 0, 1, 0.02, 0, (v) => `${Math.round(v * 100)}%`);
    addParam("reverb", "Reverb", 0, 1, 0.02, 0, (v) => `${Math.round(v * 100)}%`);
    addParam("echo", "Echo", 0, 1, 0.02, 0, (v) => `${Math.round(v * 100)}%`);
  }

  private async startPreview(): Promise<void> {
    this.stopPreview();
    const params = this.buildParams();
    const dur = computeMixDuration(params);
    if (dur <= 0) {
      new Notice("Sovrynth Soundboard: select a bed or record a voice first.");
      return;
    }

    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const { sources, totalDur } = scheduleMixGraph(ctx, ctx.destination, params, ctx.currentTime + 0.05);
    this.previewCtx = ctx;
    this.previewSources = sources;
    this.previewing = true;
    this.onRequestRender();

    this.previewTimer = window.setTimeout(() => {
      this.stopPreview();
      this.onRequestRender();
    }, totalDur * 1000 + 150);
  }

  private stopPreview(): void {
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    for (const s of this.previewSources) {
      try {
        s.stop();
        s.disconnect();
      } catch {
        // ignore
      }
    }
    this.previewSources = [];
    if (this.previewCtx) {
      void this.previewCtx.close().catch(() => {});
      this.previewCtx = null;
    }
    this.previewing = false;
  }

  private async exportWav(): Promise<void> {
    if (this.exporting) return;
    this.stopPreview();
    this.exporting = true;
    this.onRequestRender();

    try {
      const wavBytes = await renderMixToWav(this.buildParams());
      const root = this.plugin.data.rootFolder.replace(/^\/+|\/+$/g, "");
      const sub = this.plugin.data.recorder.saveSubfolder.replace(/^\/+|\/+$/g, "");
      const folderPath = normalizePath([root, sub].filter(Boolean).join("/") || "Soundboard/Narratives");

      if (!(await this.app.vault.adapter.exists(folderPath))) {
        await this.app.vault.createFolder(folderPath);
      }

      const rawName = (this.outputName.trim() || this.defaultFileName()).replace(/[\\/:*?"<>|]/g, "-");
      const baseName = rawName.toLowerCase().endsWith(".wav") ? rawName.slice(0, -4) : rawName;
      let targetPath = normalizePath(`${folderPath}/${baseName}.wav`);
      let suffix = 2;
      while (await this.app.vault.adapter.exists(targetPath)) {
        targetPath = normalizePath(`${folderPath}/${baseName} (${suffix++}).wav`);
      }

      await this.app.vault.createBinary(targetPath, wavBytes);
      new Notice(`Sovrynth Soundboard: exported "${targetPath}"`);
      this.outputName = this.defaultFileName();
    } catch (err) {
      new Notice(`Sovrynth Soundboard: export failed — ${String(err)}`);
    } finally {
      this.exporting = false;
      this.onRequestRender();
    }
  }
}
