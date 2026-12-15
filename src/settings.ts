import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type SovSoundboardPlugin from "./main";
import { AudioPickerModal } from "./modals";
import { CHANNEL_PALETTE, SceneTransition, SceneUnselected, createLoadout } from "./types";

export class SovSoundboardSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: SovSoundboardPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // --- Library & Ambient Settings ---
    new Setting(containerEl).setName("Sound library & ambient playback").setHeading();

    new Setting(containerEl)
      .setName("Root folder")
      .setDesc("Vault folder to scan for the Ambient & Folder Browser (leave blank for entire vault).")
      .addText((t) =>
        t
          .setPlaceholder("Soundboard")
          .setValue(this.plugin.data.rootFolder)
          .onChange(async (v) => {
            this.plugin.data.rootFolder = v.trim();
            this.plugin.data.activeSubfolder = "";
            await this.plugin.persist();
            this.plugin.refreshViews();
          })
      );

    new Setting(containerEl)
      .setName("Include root-level files")
      .setDesc("Show audio files placed directly inside the root folder (not inside a subfolder).")
      .addToggle((t) =>
        t.setValue(this.plugin.data.includeRootFiles).onChange(async (v) => {
          this.plugin.data.includeRootFiles = v;
          await this.plugin.persist();
          this.plugin.refreshViews();
        })
      );

    new Setting(containerEl)
      .setName("Default fade-in (ms)")
      .setDesc("Fade-in duration when starting an ambient track.")
      .addText((t) =>
        t.setValue(String(this.plugin.data.defaultFadeInMs)).onChange(async (v) => {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 0) {
            this.plugin.data.defaultFadeInMs = Math.round(n);
            await this.plugin.persist();
          }
        })
      );

    new Setting(containerEl)
      .setName("Default fade-out (ms)")
      .setDesc("Fade-out duration when stopping an ambient track or Stop All.")
      .addText((t) =>
        t.setValue(String(this.plugin.data.defaultFadeOutMs)).onChange(async (v) => {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 0) {
            this.plugin.data.defaultFadeOutMs = Math.round(n);
            await this.plugin.persist();
          }
        })
      );

    new Setting(containerEl)
      .setName("Allow overlapping ambient tracks")
      .setDesc("On: layer multiple ambient tracks at once. Off: starting a new ambient track fades out others.")
      .addToggle((t) =>
        t.setValue(this.plugin.data.allowOverlap && !this.plugin.data.exclusivePlayback).onChange(async (v) => {
          this.plugin.data.allowOverlap = v;
          this.plugin.data.exclusivePlayback = !v;
          await this.plugin.persist();
          this.plugin.refreshViews();
        })
      );

    // --- Loadouts & Pads ---
    new Setting(containerEl).setName("Loadouts & pads").setHeading();

    const active = this.plugin.getActiveLoadout();
    new Setting(containerEl)
      .setName("Active loadout")
      .setDesc("The 12-pad palette shown in the Pads & Mixer console.")
      .addDropdown((dd) => {
        for (const l of this.plugin.data.loadouts) {
          dd.addOption(l.id, l.name);
        }
        dd.setValue(this.plugin.data.activeLoadoutId);
        dd.onChange((id) => {
          this.plugin.setActiveLoadout(id);
          this.plugin.refreshViews();
          this.display();
        });
      })
      .addExtraButton((b) =>
        b
          .setIcon("plus")
          .setTooltip("New loadout")
          .onClick(async () => {
            const l = createLoadout(`Loadout ${this.plugin.data.loadouts.length + 1}`);
            this.plugin.data.loadouts.push(l);
            this.plugin.data.activeLoadoutId = l.id;
            await this.plugin.persist();
            this.plugin.refreshViews();
            this.display();
          })
      )
      .addExtraButton((b) =>
        b
          .setIcon("trash")
          .setTooltip("Delete this loadout")
          .onClick(async () => {
            if (this.plugin.data.loadouts.length <= 1) {
              new Notice("Sovrynth Soundboard: keep at least one loadout.");
              return;
            }
            this.plugin.data.loadouts = this.plugin.data.loadouts.filter(
              (l) => l.id !== this.plugin.data.activeLoadoutId
            );
            this.plugin.data.activeLoadoutId = this.plugin.data.loadouts[0].id;
            await this.plugin.persist();
            this.plugin.refreshViews();
            this.display();
          })
      );

    new Setting(containerEl).setName("Loadout name").addText((t) =>
      t.setValue(active.name).onChange(async (v) => {
        active.name = v || "Untitled";
        await this.plugin.persist();
        this.plugin.refreshViews();
      })
    );

    // --- Channel Names ---
    new Setting(containerEl)
      .setName("Mixer channel names")
      .setDesc("Rename the 4 mixer channels. Leave blank to restore defaults.")
      .setHeading();

    for (let i = 0; i < 4; i++) {
      const defName = CHANNEL_PALETTE[i].name;
      new Setting(containerEl)
        .setName(i === 3 ? "Effect channel" : `Channel ${i + 1}`)
        .addText((t) =>
          t
            .setPlaceholder(defName)
            .setValue(this.plugin.data.channelNames[i] ?? defName)
            .onChange(async (v) => {
              this.plugin.data.channelNames[i] = v.trim() || defName;
              await this.plugin.persist();
              this.plugin.refreshViews();
            })
        );
    }

    // --- Pad Mapping ---
    this.renderPadSection(containerEl, "pads", `Bed pad mapout ("${active.name}")`);
    this.renderPadSection(containerEl, "quickPads", `One-shot pad mapout ("${active.name}")`);

    // --- Playback & Scene Defaults ---
    new Setting(containerEl).setName("Pad playback & scene defaults").setHeading();

    new Setting(containerEl)
      .setName("Autoplay on pad tap")
      .setDesc("On: tapping a bed pad starts it immediately. Off: it arms the channel until Play is pressed.")
      .addToggle((t) =>
        t.setValue(this.plugin.data.autoplay).onChange(async (v) => {
          this.plugin.data.autoplay = v;
          await this.plugin.persist();
        })
      );

    new Setting(containerEl)
      .setName("Scene switch transition")
      .addDropdown((dd) =>
        dd
          .addOption("smooth", "Smooth (2s crossfade)")
          .addOption("sudden", "Sudden (instant)")
          .setValue(this.plugin.data.scene.transition)
          .onChange(async (v) => {
            this.plugin.data.scene.transition = v as SceneTransition;
            await this.plugin.persist();
          })
      );

    new Setting(containerEl)
      .setName("Unselected channels on scene switch")
      .addDropdown((dd) =>
        dd
          .addOption("keep", "Keep playing")
          .addOption("stop", "Stop")
          .setValue(this.plugin.data.scene.unselected)
          .onChange(async (v) => {
            this.plugin.data.scene.unselected = v as SceneUnselected;
            await this.plugin.persist();
          })
      );

    // --- Audio Cache ---
    const stats = this.plugin.engine.getCacheStats();
    new Setting(containerEl)
      .setName("Audio buffer cache")
      .setDesc(`Currently caching ${stats.count} decoded track(s) (~${stats.approxMB} MB).`)
      .addButton((b) =>
        b.setButtonText("Clear cache").onClick(() => {
          this.plugin.engine.clearCache();
          new Notice("Sovrynth Soundboard: audio cache cleared.");
          this.display();
        })
      );
  }

  private renderPadSection(parent: HTMLElement, bank: "pads" | "quickPads", heading: string): void {
    new Setting(parent).setName(heading).setHeading();
    const allAudio = this.plugin.media.listAllAudio(this.plugin.data.extensions);
    const list = this.plugin.getActiveLoadout()[bank];

    for (let i = 0; i < 12; i++) {
      const cur = list[i] ?? null;
      const s = new Setting(parent)
        .setName(`Pad ${i + 1}`)
        .setDesc(cur ? cur.path : "Empty");

      s.addButton((b) =>
        b.setButtonText(cur ? "Change" : "Set").onClick(() => {
          new AudioPickerModal(this.app, allAudio, (file) => {
            list[i] = { path: file.path, name: file.basename };
            void this.plugin.persist().then(() => {
              this.plugin.refreshViews();
              this.display();
            });
          }).open();
        })
      );

      if (cur) {
        s.addExtraButton((b) =>
          b
            .setIcon("x")
            .setTooltip("Clear pad")
            .onClick(async () => {
              list[i] = null;
              await this.plugin.persist();
              this.plugin.refreshViews();
              this.display();
            })
        );
      }
    }
  }
}
