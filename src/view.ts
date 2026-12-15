import { ItemView, Menu, Notice, Platform, WorkspaceLeaf, setIcon } from "obsidian";
import { renderVerticalFader } from "./fader";
import { MeterLoop } from "./meters";
import { RecorderView } from "./recorderView";
import {
  AudioPickerModal,
  HelpModal,
  LoadoutNameModal,
  PadAssignTargetModal,
  PlaylistEditorModal,
  SceneSettingsModal,
} from "./modals";
import type SovSoundboardPlugin from "./main";
import { CHANNEL_PALETTE, ChannelFx, LayoutMode, PadRef, TrackPref, createLoadout } from "./types";

export const VIEW_TYPE_SOUNDBOARD = "sov-soundboard-view";

export class SovSoundboardView extends ItemView {
  private meters: MeterLoop;
  private selectedChannel = 0;
  private prepareMode = false;
  private showFxRack = false;
  private flipPads = false;
  private staged = new Map<number, PadRef>();
  private searchQuery = "";
  private renderScheduled = false;
  private padNameObserver: ResizeObserver | null = null;
  private recorderView: RecorderView;

  constructor(leaf: WorkspaceLeaf, private plugin: SovSoundboardPlugin) {
    super(leaf);
    this.meters = new MeterLoop(plugin.engine, this.containerEl.ownerDocument.defaultView ?? window);
    this.recorderView = new RecorderView(this.app, plugin, () => this.scheduleRender());
  }

  getViewType(): string {
    return VIEW_TYPE_SOUNDBOARD;
  }

  getDisplayText(): string {
    return "Sovrynth Soundboard";
  }

  getIcon(): string {
    return "music";
  }

  async onOpen(): Promise<void> {
    await this.plugin.engine.ensureRunning();
    this.plugin.engine.onStateChange = () => this.scheduleRender();
    if (!Platform.isMobile) {
      this.meters.start();
    }
    this.render();
  }

  async onClose(): Promise<void> {
    this.meters.stop();
    this.meters.bind([]);
    this.recorderView.dispose();
    this.padNameObserver?.disconnect();
    this.padNameObserver = null;
    if (this.plugin.engine.onStateChange) {
      this.plugin.engine.onStateChange = null;
    }
  }

  public refresh(): void {
    this.scheduleRender();
  }

  private scheduleRender(): void {
    if (this.renderScheduled) return;
    this.renderScheduled = true;
    window.requestAnimationFrame(() => {
      this.renderScheduled = false;
      this.render();
    });
  }

  private get quickFire(): boolean {
    return this.selectedChannel === 3;
  }

  private selectChannel(ch: number): void {
    if (ch === this.selectedChannel) return;
    const wasQuick = this.quickFire;
    this.selectedChannel = ch;
    if (wasQuick !== this.quickFire) {
      this.flipPads = true;
    }
    if (this.quickFire && this.prepareMode) {
      this.prepareMode = false;
      this.staged.clear();
    }
    this.render();
  }

  private render(): void {
    const root = this.contentEl;
    // Preserve focus/scroll on search input if active
    const activeEl = activeDocument.activeElement;
    const wasSearchFocused = activeEl instanceof HTMLInputElement && activeEl.classList.contains("sovsb-search-input");
    const selStart = wasSearchFocused ? activeEl.selectionStart : null;

    root.empty();
    root.addClass("sovsb-root");

    this.renderTopBar(root);

    const mode = this.plugin.data.layoutMode;
    const workspace = root.createDiv({ cls: `sovsb-workspace is-${mode}` });

    if (mode === "recorder") {
      const recPane = workspace.createDiv({ cls: "sovsb-pane sovsb-pane-recorder" });
      this.recorderView.render(recPane);
    } else {
      if (mode === "split" || mode === "pads") {
        const left = workspace.createDiv({ cls: "sovsb-pane sovsb-pane-pads" });
        this.renderPadConsole(left);
      }

      if (mode === "split" || mode === "ambient") {
        const right = workspace.createDiv({ cls: "sovsb-pane sovsb-pane-ambient" });
        this.renderAmbientBrowser(right);
      }
    }

    if (wasSearchFocused) {
      const newSearch = root.querySelector(".sovsb-search-input");
      if (newSearch instanceof HTMLInputElement) {
        newSearch.focus();
        if (selStart !== null) newSearch.setSelectionRange(selStart, selStart);
      }
    }
  }

  private renderTopBar(root: HTMLElement): void {
    const bar = root.createDiv({ cls: "sovsb-topbar" });

    // Layout mode switcher
    const seg = bar.createDiv({ cls: "sovsb-layout-seg" });
    const modes: [LayoutMode, string, string][] = [
      ["split", "Split", "columns-2"],
      ["pads", "Pads & Mixer", "grid-3x3"],
      ["ambient", "Ambient", "music"],
      ["recorder", "Recorder", "mic"],
    ];
    for (const [m, label, icon] of modes) {
      const btn = seg.createEl("button", { cls: "sovsb-layout-btn" });
      btn.toggleClass("is-active", this.plugin.data.layoutMode === m);
      setIcon(btn.createSpan({ cls: "sovsb-btn-ic" }), icon);
      btn.createSpan({ text: label });
      btn.addEventListener("click", () => {
        this.plugin.data.layoutMode = m;
        void this.plugin.persist();
        this.render();
      });
    }

    // Master controls
    const master = bar.createDiv({ cls: "sovsb-topbar-right" });

    const volWrap = master.createDiv({ cls: "sovsb-master-vol" });
    setIcon(volWrap.createSpan({ cls: "sovsb-btn-ic" }), "volume-2");
    const volSlider = volWrap.createEl("input", {
      cls: "sovsb-inline-slider",
      attr: {
        type: "range",
        min: "0",
        max: "100",
        value: String(Math.round(this.plugin.engine.getMasterVolume() * 100)),
        title: "Master Volume",
      },
    });
    volSlider.addEventListener("input", () => {
      const v = Number(volSlider.value) / 100;
      this.plugin.engine.setMasterVolume(v);
      this.plugin.data.masterVolume = v;
    });
    volSlider.addEventListener("change", () => void this.plugin.persist());

    const silenced = this.plugin.engine.isMasterSilenced();
    const silenceBtn = master.createEl("button", {
      cls: "sovsb-pill-btn",
      attr: { title: silenced ? "Unsilence All" : "Silence All" },
    });
    silenceBtn.toggleClass("is-danger-active", silenced);
    setIcon(silenceBtn.createSpan({ cls: "sovsb-btn-ic" }), silenced ? "bell-off" : "bell");
    silenceBtn.createSpan({ text: silenced ? "Silenced" : "Silence" });
    silenceBtn.addEventListener("click", () => {
      this.plugin.engine.toggleSilenceAll();
      this.render();
    });

    const stopAllBtn = master.createEl("button", {
      cls: "sovsb-pill-btn is-stop-all",
      attr: { title: "Stop all mixer channels, one-shots, ambient tracks, and playlists" },
    });
    setIcon(stopAllBtn.createSpan({ cls: "sovsb-btn-ic" }), "square");
    stopAllBtn.createSpan({ text: "Stop All" });
    stopAllBtn.addEventListener("click", () => {
      this.plugin.engine.stopAll(Math.min(this.plugin.data.defaultFadeOutMs, 1500));
      this.render();
    });

    const helpBtn = master.createEl("button", {
      cls: "sovsb-icon-btn clickable-icon",
      attr: { "aria-label": "Help" },
    });
    setIcon(helpBtn, "help-circle");
    helpBtn.addEventListener("click", () => new HelpModal(this.app).open());
  }

  // =========================================================================
  // LEFT PANE: PAD CONSOLE & 4-CHANNEL MIXER
  // =========================================================================

  private renderPadConsole(parent: HTMLElement): void {
    // Loadout row
    const loadoutRow = parent.createDiv({ cls: "sovsb-loadout-row" });
    loadoutRow.createSpan({ cls: "sovsb-label", text: "Loadout" });

    const select = loadoutRow.createEl("select", { cls: "dropdown sovsb-loadout-select" });
    for (const l of this.plugin.data.loadouts) {
      const opt = select.createEl("option", { text: l.name, value: l.id });
      if (l.id === this.plugin.data.activeLoadoutId) opt.selected = true;
    }
    select.addEventListener("change", () => {
      this.plugin.setActiveLoadout(select.value);
      this.render();
    });

    this.iconBtn(loadoutRow, "plus", "New loadout", () => {
      new LoadoutNameModal(this.app, "New loadout", `Loadout ${this.plugin.data.loadouts.length + 1}`, (name) => {
        const l = createLoadout(name);
        this.plugin.data.loadouts.push(l);
        this.plugin.data.activeLoadoutId = l.id;
        void this.plugin.persist();
        this.render();
      }).open();
    });

    this.iconBtn(loadoutRow, "pencil", "Rename loadout", () => {
      const cur = this.plugin.getActiveLoadout();
      new LoadoutNameModal(this.app, "Rename loadout", cur.name, (name) => {
        cur.name = name;
        void this.plugin.persist();
        this.render();
      }).open();
    });

    this.iconBtn(loadoutRow, "trash-2", "Delete loadout", () => {
      if (this.plugin.data.loadouts.length <= 1) {
        new Notice("Sovrynth Soundboard: keep at least one loadout.");
        return;
      }
      this.plugin.data.loadouts = this.plugin.data.loadouts.filter(
        (l) => l.id !== this.plugin.data.activeLoadoutId
      );
      this.plugin.data.activeLoadoutId = this.plugin.data.loadouts[0].id;
      void this.plugin.persist();
      this.render();
    });

    const modeBadge = loadoutRow.createSpan({
      cls: `sovsb-bank-badge ${this.quickFire ? "is-quick" : "is-bed"}`,
      text: this.quickFire ? "One-Shot Bank" : "Bed Bank",
    });
    modeBadge.title = this.quickFire
      ? "Effect channel selected: tapping pads fires one-shots"
      : "Bed channel selected: tapping pads loads looping beds";

    // Pad Grid (4x3)
    const grid = parent.createDiv({ cls: "sovsb-pad-grid" });
    if (this.quickFire) grid.addClass("is-quick");
    if (this.flipPads) {
      grid.addClass("is-flipping");
      this.flipPads = false;
    }

    const loadout = this.plugin.getActiveLoadout();
    const bankKey: "pads" | "quickPads" = this.quickFire ? "quickPads" : "pads";
    const activePads = loadout[bankKey];
    const nameEls: HTMLElement[] = [];

    for (let i = 0; i < 12; i++) {
      const ref = activePads[i] ?? null;
      const pad = grid.createDiv({ cls: "sovsb-pad" });
      const nameWrap = pad.createSpan({ cls: "sovsb-pad-name" });
      nameWrap.createSpan({ cls: "sovsb-pad-name-text", text: ref ? ref.name : "Empty" });

      if (!ref) {
        pad.addClass("is-empty");
      } else {
        nameEls.push(nameWrap);
        const tint = this.getPadTint(ref);
        if (tint) {
          pad.addClass("is-tinted");
          pad.style.setProperty("--pad-tint", tint.color);
          if (tint.incoming) pad.addClass("is-incoming");
        }
      }

      pad.addEventListener("click", () => void this.onPadTap(i));

      // Right-click context menu for direct pad assignment
      pad.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        const menu = new Menu();
        menu.addItem((item) =>
          item
            .setTitle(ref ? `Change Pad ${i + 1}…` : `Assign Pad ${i + 1}…`)
            .setIcon("music")
            .onClick(() => {
              const allAudio = this.plugin.media.listAllAudio(this.plugin.data.extensions);
              new AudioPickerModal(this.app, allAudio, (file) => {
                activePads[i] = { path: file.path, name: file.basename };
                void this.plugin.persist();
                this.render();
              }).open();
            })
        );
        if (ref) {
          menu.addItem((item) =>
            item
              .setTitle("Clear pad")
              .setIcon("x")
              .onClick(() => {
                activePads[i] = null;
                void this.plugin.persist();
                this.render();
              })
          );
        }
        menu.showAtMouseEvent(ev);
      });

      // Drag-and-drop from Ambient Browser
      pad.addEventListener("dragover", (ev) => {
        if (ev.dataTransfer?.types.includes("application/sovsb-track")) {
          ev.preventDefault();
          pad.addClass("is-drag-over");
        }
      });
      pad.addEventListener("dragleave", () => pad.removeClass("is-drag-over"));
      pad.addEventListener("drop", (ev) => {
        pad.removeClass("is-drag-over");
        const raw = ev.dataTransfer?.getData("application/sovsb-track");
        if (!raw) return;
        ev.preventDefault();
        try {
          const parsed = JSON.parse(raw) as PadRef;
          activePads[i] = { path: parsed.path, name: parsed.name };
          void this.plugin.persist();
          new Notice(`Assigned "${parsed.name}" to Pad ${i + 1}`);
          this.render();
        } catch {
          // ignore
        }
      });
    }

    this.observePadNames(grid, nameEls);

    // Mixer
    this.renderMixer(parent);

    // Collapsible Channel FX Rack
    if (this.showFxRack) {
      this.renderFxRack(parent);
    }
  }

  private observePadNames(grid: HTMLElement, els: HTMLElement[]): void {
    this.padNameObserver?.disconnect();
    const check = () => {
      for (const el of els) {
        const inner = el.firstElementChild as HTMLElement | null;
        if (!inner) continue;
        el.removeClass("is-marquee");
        el.style.removeProperty("--marquee-shift");
        el.style.removeProperty("--marquee-dur");
        if (el.scrollHeight <= el.clientHeight + 1) continue;
        el.addClass("is-marquee");
        const shift = inner.scrollWidth - el.clientWidth;
        if (shift <= 0) {
          el.removeClass("is-marquee");
          continue;
        }
        el.style.setProperty("--marquee-shift", `-${shift}px`);
        el.style.setProperty("--marquee-dur", `${(shift / 25 + 4).toFixed(1)}s`);
      }
    };
    this.padNameObserver = new ResizeObserver(check);
    this.padNameObserver.observe(grid);
    window.requestAnimationFrame(check);
  }

  private getPadTint(ref: PadRef): { color: string; incoming: boolean } | null {
    if (this.prepareMode) {
      for (const [ch, stagedRef] of this.staged) {
        if (stagedRef.path === ref.path) {
          return { color: CHANNEL_PALETTE[ch].light, incoming: true };
        }
      }
    }
    for (let ch = 0; ch < 3; ch++) {
      const bed = this.plugin.engine.getBed(ch);
      if (bed && bed.playing && bed.ref.path === ref.path) {
        return { color: CHANNEL_PALETTE[ch].mid, incoming: false };
      }
    }
    return null;
  }

  private async onPadTap(index: number): Promise<void> {
    const loadout = this.plugin.getActiveLoadout();
    const bank = this.quickFire ? loadout.quickPads : loadout.pads;
    const ref = bank[index] ?? null;

    await this.plugin.engine.ensureRunning();

    if (!ref) {
      if (!this.prepareMode) {
        // Offer quick assign on empty pad click? Keep DnDJay notice or open picker if shift-clicked
        new Notice("Empty pad — drag a track here or right-click to assign.");
      }
      return;
    }

    if (this.prepareMode) {
      this.staged.set(this.selectedChannel, ref);
      this.render();
      return;
    }

    if (this.quickFire) {
      await this.plugin.engine.fireQuick(ref);
    } else {
      await this.plugin.engine.loadBed(this.selectedChannel, ref, this.plugin.data.autoplay);
      this.render();
    }
  }

  private renderMixer(parent: HTMLElement): void {
    const mixer = parent.createDiv({ cls: "sovsb-mixer" });

    // Side controls
    const side = mixer.createDiv({ cls: "sovsb-side" });
    const prepText = this.prepareMode ? `Prepare (${this.staged.size})` : "Prepare scene";
    this.railBtn(side, "layers", prepText, () => {
      this.prepareMode = !this.prepareMode;
      if (this.prepareMode) {
        if (this.quickFire) {
          this.selectedChannel = 0;
          this.flipPads = true;
        }
      } else {
        this.staged.clear();
      }
      this.render();
    }).toggleClass("is-active", this.prepareMode);

    this.railBtn(side, "shuffle", "Trigger switch", () => void this.triggerScene()).addClass(
      "sovsb-trigger-btn"
    );

    this.railBtn(side, "sliders-horizontal", "Scene settings", () => {
      new SceneSettingsModal(
        this.app,
        {
          transition: this.plugin.data.scene.transition,
          unselected: this.plugin.data.scene.unselected,
        },
        (transition, unselected) => {
          this.plugin.data.scene.transition = transition;
          this.plugin.data.scene.unselected = unselected;
          void this.plugin.persist();
        }
      ).open();
    });

    this.railBtn(side, "audio-waveform", "Channel FX", () => {
      this.showFxRack = !this.showFxRack;
      this.render();
    }).toggleClass("is-active", this.showFxRack);

    // 4 Channel Strips
    const strips = mixer.createDiv({ cls: "sovsb-strips" });
    for (let ch = 0; ch < 4; ch++) {
      this.renderStrip(strips, ch);
    }

    const meterEls = Array.from(strips.querySelectorAll<HTMLElement>(".sovsb-meter-fill")).map((el) => ({
      channel: Number(el.dataset.channel),
      fillEl: el,
    }));
    this.meters.bind(meterEls);
  }

  private renderStrip(parent: HTMLElement, ch: number): void {
    const pal = CHANNEL_PALETTE[ch];
    const isEffect = ch === 3;
    const isBed = ch < 3;

    const strip = parent.createDiv({ cls: "sovsb-strip" });
    strip.style.setProperty("--ch-accent", pal.accent);
    if (isEffect) strip.addClass("is-quick");
    if (ch === this.selectedChannel) strip.addClass("is-selected");

    strip.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (!target.closest("button, .sovsb-fader")) {
        this.selectChannel(ch);
      }
    });

    const header = strip.createDiv({ cls: "sovsb-strip-header" });
    header.createDiv({ cls: "sovsb-strip-accent" });
    const title = header.createDiv({ cls: "sovsb-strip-title" });
    const chName = this.plugin.data.channelNames?.[ch] ?? pal.name;
    title.createSpan({ cls: "sovsb-strip-name", text: chName });
    if (this.plugin.engine.hasActiveFx(ch)) {
      const fxTag = title.createSpan({ cls: "sovsb-strip-fx-tag", text: "FX" });
      fxTag.addEventListener("click", (e) => {
        e.stopPropagation();
        this.selectedChannel = ch;
        this.showFxRack = true;
        this.render();
      });
    }

    const bed = isBed ? this.plugin.engine.getBed(ch) : null;
    header.createDiv({
      cls: "sovsb-strip-loaded",
      text: bed ? bed.ref.name : isEffect ? "one-shots" : "—",
      attr: { title: bed ? bed.ref.path : "" },
    });

    const body = strip.createDiv({ cls: "sovsb-strip-body" });
    if (!Platform.isMobile) {
      const meter = body.createDiv({ cls: "sovsb-meter" });
      const fill = meter.createDiv({ cls: "sovsb-meter-fill" });
      fill.dataset.channel = String(ch);
    }

    renderVerticalFader(body, {
      value: this.plugin.engine.getVolume(ch),
      color: pal.accent,
      onInput: (v) => {
        void this.plugin.engine.ensureRunning();
        this.plugin.engine.setVolume(ch, v);
        this.plugin.data.channelVolumes[ch] = v;
      },
      onCommit: () => void this.plugin.persist(),
    });

    const controls = strip.createDiv({ cls: "sovsb-strip-controls" });
    this.iconBtn(controls, "square", isEffect ? "Stop one-shots" : "Stop (keep position)", () => {
      this.plugin.engine.stopChannel(ch);
      this.render();
    });

    const playing = this.plugin.engine.isChannelPlaying(ch);
    this.iconBtn(controls, "play", isEffect ? "Play" : "Resume", () => {
      void this.plugin.engine.ensureRunning();
      this.plugin.engine.playChannel(ch);
      this.render();
    }).toggleClass("is-active", playing);

    const muted = this.plugin.engine.isMuted(ch);
    const muteBtn = this.iconBtn(controls, muted ? "volume-x" : "volume-2", muted ? "Unmute" : "Mute", () => {
      this.plugin.engine.toggleMute(ch);
      this.render();
    });
    muteBtn.addClass("sovsb-mute-btn");
    muteBtn.toggleClass("is-active", muted);
  }

  private async triggerScene(): Promise<void> {
    if (this.staged.size === 0 && this.plugin.data.scene.unselected === "keep") {
      new Notice("Sovrynth Soundboard: nothing staged.");
      return;
    }
    await this.plugin.engine.triggerScene(
      this.staged,
      this.plugin.data.scene.transition,
      this.plugin.data.scene.unselected
    );
    this.staged.clear();
    this.prepareMode = false;
    this.render();
  }

  private renderFxRack(parent: HTMLElement): void {
    const ch = this.selectedChannel;
    const pal = CHANNEL_PALETTE[ch];
    const chName = this.plugin.data.channelNames?.[ch] ?? pal.name;
    const fx = this.plugin.engine.getChannelFx(ch);

    const rack = parent.createDiv({ cls: "sovsb-fx-rack" });
    rack.style.setProperty("--ch-accent", pal.accent);

    const hdr = rack.createDiv({ cls: "sovsb-fx-hdr" });
    const titleWrap = hdr.createDiv({ cls: "sovsb-fx-title" });
    titleWrap.createSpan({ cls: "sovsb-fx-dot" });
    titleWrap.createSpan({ text: `${chName} — FX` });

    const resetBtn = hdr.createEl("button", { cls: "sovsb-mini-btn", text: "Reset FX" });
    resetBtn.addEventListener("click", () => {
      this.plugin.engine.resetChannelFx(ch);
      this.plugin.data.channelFx[ch] = { ...this.plugin.engine.getChannelFx(ch) };
      void this.plugin.persist();
      this.render();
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
        valEl.setText(fmt(v));
        this.plugin.engine.setChannelFx(ch, { [key]: v });
        this.plugin.data.channelFx[ch] = { ...this.plugin.engine.getChannelFx(ch) };
      });
      slider.addEventListener("change", () => {
        void this.plugin.persist();
      });
      slider.addEventListener("dblclick", () => {
        slider.value = String(defVal);
        valEl.setText(fmt(defVal));
        this.plugin.engine.setChannelFx(ch, { [key]: defVal });
        this.plugin.data.channelFx[ch] = { ...this.plugin.engine.getChannelFx(ch) };
        void this.plugin.persist();
        this.render();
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

  // =========================================================================
  // RIGHT PANE: AMBIENT & FOLDER BROWSER + PLAYLISTS
  // =========================================================================

  private renderAmbientBrowser(parent: HTMLElement): void {
    const { rootFolder, includeRootFiles, extensions } = this.plugin.data;
    const { subfolders, files } = this.plugin.media.listFolderAudio(rootFolder, extensions, includeRootFiles);

    // Toolbar
    const toolbar = parent.createDiv({ cls: "sovsb-amb-toolbar" });
    const search = toolbar.createEl("input", {
      cls: "sovsb-search-input",
      attr: { type: "text", placeholder: `Search ${rootFolder || "vault"}…` },
    });
    search.value = this.searchQuery;
    search.addEventListener("input", () => {
      this.searchQuery = search.value;
      this.render();
    });

    // Overlap / Exclusive toggle
    const overlapBtn = toolbar.createEl("button", {
      cls: "sovsb-pill-btn",
      attr: { title: "Toggle Overlap vs Exclusive ambient playback" },
    });
    const isExclusive = this.plugin.data.exclusivePlayback || !this.plugin.data.allowOverlap;
    overlapBtn.toggleClass("is-active", !isExclusive);
    overlapBtn.createSpan({ text: isExclusive ? "Exclusive" : "Overlap" });
    overlapBtn.addEventListener("click", () => {
      if (isExclusive) {
        this.plugin.data.exclusivePlayback = false;
        this.plugin.data.allowOverlap = true;
      } else {
        this.plugin.data.exclusivePlayback = true;
        this.plugin.data.allowOverlap = false;
      }
      void this.plugin.persist();
      this.render();
    });

    // Ambience master volume
    const ambVol = toolbar.createDiv({ cls: "sovsb-amb-vol" });
    ambVol.createSpan({ cls: "sovsb-hint", text: "Amb" });
    const ambSlider = ambVol.createEl("input", {
      cls: "sovsb-inline-slider",
      attr: {
        type: "range",
        min: "0",
        max: "100",
        value: String(Math.round(this.plugin.engine.getAmbienceVolume() * 100)),
        title: "Ambience Master Volume",
      },
    });
    ambSlider.addEventListener("input", () => {
      const v = Number(ambSlider.value) / 100;
      this.plugin.engine.setAmbienceVolume(v);
      this.plugin.data.ambienceVolume = v;
    });
    ambSlider.addEventListener("change", () => void this.plugin.persist());

    // Subfolder pills
    const pills = parent.createDiv({ cls: "sovsb-folder-pills" });
    const allPill = pills.createEl("button", { cls: "sovsb-folder-pill", text: "All" });
    allPill.toggleClass("is-active", this.plugin.data.activeSubfolder === "");
    allPill.addEventListener("click", () => {
      this.plugin.data.activeSubfolder = "";
      void this.plugin.persist();
      this.render();
    });

    for (const sub of subfolders) {
      const pill = pills.createEl("button", { cls: "sovsb-folder-pill", text: sub });
      pill.toggleClass("is-active", this.plugin.data.activeSubfolder === sub);
      pill.addEventListener("click", () => {
        this.plugin.data.activeSubfolder = sub;
        void this.plugin.persist();
        this.render();
      });
    }

    // Playlists section
    this.renderPlaylistsSection(parent);

    // Filtered track list
    const q = this.searchQuery.trim().toLowerCase();
    const activeSub = this.plugin.data.activeSubfolder;
    const filtered = files.filter((f) => {
      if (activeSub) {
        const sub = this.plugin.media.getSubfolderForFile(f.path, rootFolder);
        if (sub !== activeSub) return false;
      }
      if (q && !f.path.toLowerCase().includes(q)) return false;
      return true;
    });

    const scroll = parent.createDiv({ cls: "sovsb-amb-scroll" });
    if (filtered.length === 0) {
      scroll.createDiv({
        cls: "sovsb-hint",
        text: `No audio files found in "${rootFolder || "vault"}"${activeSub ? ` / ${activeSub}` : ""}.`,
      });
      return;
    }

    const grid = scroll.createDiv({ cls: "sovsb-tile-grid" });
    for (const file of filtered) {
      this.renderTrackTile(grid, file.path, file.basename);
    }
  }

  private renderPlaylistsSection(parent: HTMLElement): void {
    const header = parent.createDiv({ cls: "sovsb-section-hdr" });
    header.createSpan({ cls: "sovsb-section-title", text: "Playlists" });
    const addBtn = header.createEl("button", { cls: "sovsb-mini-btn", text: "+ Playlist" });
    addBtn.addEventListener("click", () => {
      const allAudio = this.plugin.media.listAllAudio(this.plugin.data.extensions);
      new PlaylistEditorModal(this.app, null, allAudio, (pl) => {
        this.plugin.data.playlists.push(pl);
        void this.plugin.persist();
        this.render();
      }).open();
    });

    if (this.plugin.data.playlists.length === 0) return;

    const plGrid = parent.createDiv({ cls: "sovsb-pl-grid" });
    const activePl = this.plugin.engine.getActivePlaylist();

    for (const pl of this.plugin.data.playlists) {
      const isPlaying = activePl?.playlistId === pl.id && !activePl.fadingOut;
      const tile = plGrid.createDiv({ cls: "sovsb-pl-tile" });
      tile.toggleClass("is-playing", isPlaying);

      const top = tile.createDiv({ cls: "sovsb-pl-top" });
      top.createSpan({ cls: "sovsb-pl-name", text: pl.name });
      const statusText = isPlaying
        ? `Track ${activePl!.currentIndex + 1}/${pl.tracks.length}`
        : `${pl.tracks.length} tracks${pl.loop ? " • Loop" : ""}`;
      top.createSpan({ cls: "sovsb-pl-meta", text: statusText });

      const actions = tile.createDiv({ cls: "sovsb-pl-actions" });
      const playBtn = actions.createEl("button", { cls: "sovsb-pl-play" });
      setIcon(playBtn, isPlaying ? "square" : "play");
      playBtn.addEventListener("click", () => {
        void this.plugin.engine.togglePlaylist(
          pl,
          1000,
          this.plugin.data.defaultFadeOutMs
        );
      });

      this.iconBtn(actions, "pencil", "Edit playlist", () => {
        const allAudio = this.plugin.media.listAllAudio(this.plugin.data.extensions);
        new PlaylistEditorModal(this.app, pl, allAudio, (updated) => {
          const idx = this.plugin.data.playlists.findIndex((x) => x.id === pl.id);
          if (idx !== -1) this.plugin.data.playlists[idx] = updated;
          void this.plugin.persist();
          this.render();
        }).open();
      });

      this.iconBtn(actions, "trash-2", "Delete playlist", () => {
        if (isPlaying) this.plugin.engine.stopPlaylist(500);
        this.plugin.data.playlists = this.plugin.data.playlists.filter((x) => x.id !== pl.id);
        void this.plugin.persist();
        this.render();
      });
    }
  }

  private renderTrackTile(grid: HTMLElement, path: string, name: string): void {
    const pref: TrackPref = this.plugin.data.trackPrefs[path] ?? {};
    const isPlaying = this.plugin.engine.isAmbientPlaying(path);
    const isLoop = pref.loop ?? false;
    const vol = pref.volume ?? 1;

    const tile = grid.createDiv({ cls: "sovsb-tile", attr: { draggable: "true" } });
    tile.toggleClass("is-playing", isPlaying);

    tile.addEventListener("dragstart", (ev) => {
      ev.dataTransfer?.setData("application/sovsb-track", JSON.stringify({ path, name }));
    });

    const top = tile.createDiv({ cls: "sovsb-tile-top" });
    const titleEl = top.createDiv({ cls: "sovsb-tile-title", text: name, attr: { title: path } });
    titleEl.addEventListener("click", () => {
      void this.plugin.engine.toggleAmbient(path, name, pref, {
        fadeInMs: this.plugin.data.defaultFadeInMs,
        fadeOutMs: this.plugin.data.defaultFadeOutMs,
        allowOverlap: this.plugin.data.allowOverlap,
        exclusive: this.plugin.data.exclusivePlayback,
      });
    });

    const controls = tile.createDiv({ cls: "sovsb-tile-controls" });

    // Play / Stop
    const playBtn = this.iconBtn(
      controls,
      isPlaying ? "square" : "play",
      isPlaying ? "Stop (fade out)" : "Play ambient (fade in)",
      () => {
        void this.plugin.engine.toggleAmbient(path, name, pref, {
          fadeInMs: this.plugin.data.defaultFadeInMs,
          fadeOutMs: this.plugin.data.defaultFadeOutMs,
          allowOverlap: this.plugin.data.allowOverlap,
          exclusive: this.plugin.data.exclusivePlayback,
        });
      }
    );
    playBtn.addClass("sovsb-tile-play");
    playBtn.toggleClass("is-active", isPlaying);

    // Loop toggle
    const loopBtn = this.iconBtn(controls, "repeat", "Toggle loop", () => {
      const nextLoop = !isLoop;
      this.plugin.data.trackPrefs[path] = { ...pref, loop: nextLoop };
      this.plugin.engine.setAmbientTrackLoop(path, nextLoop);
      void this.plugin.persist();
      this.render();
    });
    loopBtn.toggleClass("is-active", isLoop);

    // Per-track volume slider
    const volSlider = controls.createEl("input", {
      cls: "sovsb-tile-vol",
      attr: {
        type: "range",
        min: "0",
        max: "100",
        value: String(Math.round(vol * 100)),
        title: `Track volume: ${Math.round(vol * 100)}%`,
      },
    });
    volSlider.addEventListener("input", () => {
      const v = Number(volSlider.value) / 100;
      this.plugin.data.trackPrefs[path] = { ...this.plugin.data.trackPrefs[path], volume: v };
      this.plugin.engine.setAmbientTrackVolume(path, v);
    });
    volSlider.addEventListener("change", () => void this.plugin.persist());

    // Send to selected mixer channel
    const chLabel = this.quickFire
      ? "Fire on Effect"
      : `Load to ${this.plugin.data.channelNames[this.selectedChannel] ?? `Ch ${this.selectedChannel + 1}`}`;
    this.iconBtn(controls, "arrow-left-circle", chLabel, async () => {
      const ref: PadRef = { path, name };
      if (this.quickFire) {
        await this.plugin.engine.fireQuick(ref);
      } else {
        await this.plugin.engine.loadBed(this.selectedChannel, ref, this.plugin.data.autoplay);
      }
      this.render();
    });

    // Assign to Pad
    this.iconBtn(controls, "layout-grid", "Assign to pad…", () => {
      const loadout = this.plugin.getActiveLoadout();
      new PadAssignTargetModal(this.app, name, loadout, (bank, idx) => {
        loadout[bank][idx] = { path, name };
        void this.plugin.persist();
        new Notice(`Assigned "${name}" to ${bank === "quickPads" ? "One-Shot" : "Bed"} Pad ${idx + 1}`);
        this.render();
      }).open();
    });
  }

  private iconBtn(
    parent: HTMLElement,
    icon: string,
    label: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: "sovsb-icon-btn clickable-icon",
      attr: { "aria-label": label, title: label },
    });
    setIcon(btn, icon);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  private railBtn(
    parent: HTMLElement,
    icon: string,
    label: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: "sovsb-rail-btn",
      attr: { "aria-label": label, title: label },
    });
    setIcon(btn.createSpan({ cls: "sovsb-btn-ic" }), icon);
    btn.addEventListener("click", onClick);
    return btn;
  }
}
