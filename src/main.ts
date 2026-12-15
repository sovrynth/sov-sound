import { Notice, Plugin } from "obsidian";
import { UnifiedAudioEngine } from "./audio";
import { registerSoundboardMarkdownProcessor } from "./markdown";
import { MediaLibrary } from "./media";
import { AudioPickerModal } from "./modals";
import { SovSoundboardSettingTab } from "./settings";
import { Loadout, SoundboardData, normalizeData } from "./types";
import { SovSoundboardView, VIEW_TYPE_SOUNDBOARD } from "./view";

export default class SovSoundboardPlugin extends Plugin {
  public data!: SoundboardData;
  public media!: MediaLibrary;
  public engine!: UnifiedAudioEngine;

  async onload(): Promise<void> {
    const raw = (await this.loadData()) as Partial<SoundboardData> | null;
    this.data = normalizeData(raw);

    if (!this.data.migratedFromLegacy) {
      await this.tryMigrateLegacyConfigs();
    }

    this.media = new MediaLibrary(this.app);
    this.engine = new UnifiedAudioEngine(
      this.media,
      this.data.channelVolumes,
      this.data.masterVolume,
      this.data.ambienceVolume,
      this.data.channelFx
    );

    this.registerView(VIEW_TYPE_SOUNDBOARD, (leaf) => new SovSoundboardView(leaf, this));

    this.addRibbonIcon("music", "Open Sovrynth Soundboard", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-sov-soundboard",
      name: "Open Sovrynth Soundboard",
      callback: () => void this.activateView(),
    });

    this.addCommand({
      id: "stop-all-sounds",
      name: "Stop all sounds",
      callback: () => {
        this.engine.stopAll(Math.min(this.data.defaultFadeOutMs, 1500));
        this.refreshViews();
      },
    });

    this.addCommand({
      id: "toggle-silence-all",
      name: "Toggle Silence All (mute/unmute)",
      callback: () => {
        this.engine.toggleSilenceAll();
        this.refreshViews();
      },
    });

    this.addCommand({
      id: "quick-play-sound",
      name: "Quick play sound (ambient)",
      callback: () => {
        const files = this.media.listAllAudio(this.data.extensions);
        new AudioPickerModal(
          this.app,
          files,
          (file) => {
            const pref = this.data.trackPrefs[file.path] ?? {};
            void this.engine.toggleAmbient(file.path, file.basename, pref, {
              fadeInMs: this.data.defaultFadeInMs,
              fadeOutMs: this.data.defaultFadeOutMs,
              allowOverlap: this.data.allowOverlap,
              exclusive: this.data.exclusivePlayback,
            });
          },
          "Quick play / toggle ambient sound…"
        ).open();
      },
    });

    this.addCommand({
      id: "preload-audio",
      name: "Preload audio buffers",
      callback: async () => {
        const { files } = this.media.listFolderAudio(
          this.data.rootFolder,
          this.data.extensions,
          this.data.includeRootFiles
        );
        new Notice(`Sovrynth Soundboard: preloading ${files.length} track(s)…`);
        const count = await this.engine.preloadPaths(files.map((f) => f.path));
        new Notice(`Sovrynth Soundboard: preloaded ${count} new track(s).`);
      },
    });

    this.addCommand({
      id: "clear-audio-cache",
      name: "Clear decoded audio cache",
      callback: () => {
        this.engine.clearCache();
        new Notice("Sovrynth Soundboard: audio cache cleared.");
      },
    });

    registerSoundboardMarkdownProcessor(this);
    this.addSettingTab(new SovSoundboardSettingTab(this.app, this));

    const unlock = () => void this.engine.ensureRunning();
    this.registerDomEvent(activeDocument, "pointerdown", unlock);
    this.registerDomEvent(activeDocument, "keydown", unlock);
  }

  onunload(): void {
    this.engine?.dispose();
  }

  async persist(): Promise<void> {
    await this.saveData(this.data);
  }

  getActiveLoadout(): Loadout {
    return (
      this.data.loadouts.find((l) => l.id === this.data.activeLoadoutId) ?? this.data.loadouts[0]
    );
  }

  setActiveLoadout(id: string): void {
    if (this.data.loadouts.some((l) => l.id === id)) {
      this.data.activeLoadoutId = id;
      void this.persist();
    }
  }

  refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SOUNDBOARD)) {
      if (leaf.view instanceof SovSoundboardView) {
        leaf.view.refresh();
      }
    }
  }

  async activateView(): Promise<void> {
    await this.engine.ensureRunning();
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_SOUNDBOARD)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_SOUNDBOARD, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  private async tryMigrateLegacyConfigs(): Promise<void> {
    const adapter = this.app.vault.adapter;
    const configDir = this.app.vault.configDir;
    let changed = false;

    try {
      const dndjayPath = `${configDir}/plugins/dndjay/data.json`;
      if (await adapter.exists(dndjayPath)) {
        const parsed = JSON.parse(await adapter.read(dndjayPath));
        if (Array.isArray(parsed?.loadouts) && parsed.loadouts.length > 0) {
          this.data.loadouts = parsed.loadouts;
          this.data.activeLoadoutId = parsed.activeLoadoutId ?? parsed.loadouts[0].id;
        }
        if (Array.isArray(parsed?.channelNames) && parsed.channelNames.length === 4) {
          this.data.channelNames = parsed.channelNames;
        }
        if (typeof parsed?.autoplay === "boolean") {
          this.data.autoplay = parsed.autoplay;
        }
        if (parsed?.scene) {
          this.data.scene = { ...this.data.scene, ...parsed.scene };
        }
        changed = true;
      }
    } catch {
      // ignore migration errors
    }

    try {
      const ttrpgPath = `${configDir}/plugins/ttrpg-soundboard/data.json`;
      if (await adapter.exists(ttrpgPath)) {
        const parsed = JSON.parse(await adapter.read(ttrpgPath));
        const s = parsed?.settings;
        if (s) {
          if (typeof s.rootFolder === "string") this.data.rootFolder = s.rootFolder;
          if (typeof s.includeRootFiles === "boolean") this.data.includeRootFiles = s.includeRootFiles;
          if (typeof s.defaultFadeInMs === "number") this.data.defaultFadeInMs = s.defaultFadeInMs;
          if (typeof s.defaultFadeOutMs === "number") this.data.defaultFadeOutMs = s.defaultFadeOutMs;
          if (typeof s.allowOverlap === "boolean") this.data.allowOverlap = s.allowOverlap;
          if (typeof s.exclusivePlayback === "boolean") this.data.exclusivePlayback = s.exclusivePlayback;
          if (typeof s.ambienceVolume === "number") this.data.ambienceVolume = s.ambienceVolume;
          if (typeof s.masterVolume === "number") this.data.masterVolume = s.masterVolume;
        }
        if (parsed?.soundPrefs && typeof parsed.soundPrefs === "object") {
          for (const [k, v] of Object.entries(parsed.soundPrefs)) {
            const cleanKey = k.startsWith("vault:") ? k.slice(6) : k;
            if (v && typeof v === "object") {
              this.data.trackPrefs[cleanKey] = v as { loop?: boolean; volume?: number };
            }
          }
        }
        changed = true;
      }
    } catch {
      // ignore migration errors
    }

    this.data = normalizeData({ ...this.data, migratedFromLegacy: true });
    if (changed) {
      await this.persist();
    } else {
      await this.persist();
    }
  }
}
