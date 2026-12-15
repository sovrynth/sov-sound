import { App, FuzzySuggestModal, Modal, Notice, Setting, TFile } from "obsidian";
import { Loadout, PlaylistDef, SceneTransition, SceneUnselected, makeId } from "./types";

export class AudioPickerModal extends FuzzySuggestModal<TFile> {
  constructor(
    app: App,
    private files: TFile[],
    private onChoose: (file: TFile) => void,
    placeholder = "Pick an audio file…"
  ) {
    super(app);
    this.setPlaceholder(placeholder);
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(item: TFile): string {
    return item.path;
  }

  onChooseItem(item: TFile): void {
    this.onChoose(item);
  }
}

export class PadAssignTargetModal extends Modal {
  constructor(
    app: App,
    private trackName: string,
    private loadout: Loadout,
    private onSelect: (bank: "pads" | "quickPads", index: number) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("sovsb-modal");
    contentEl.createEl("h2", { text: `Assign "${this.trackName}" to pad` });

    const renderBank = (title: string, bank: "pads" | "quickPads") => {
      contentEl.createEl("h3", { text: title, cls: "sovsb-modal-sub" });
      const grid = contentEl.createDiv({ cls: "sovsb-assign-grid" });
      const items = this.loadout[bank];
      for (let i = 0; i < 12; i++) {
        const cur = items[i];
        const btn = grid.createEl("button", { cls: "sovsb-assign-cell" });
        btn.createDiv({ cls: "sovsb-assign-num", text: `Pad ${i + 1}` });
        btn.createDiv({
          cls: "sovsb-assign-cur",
          text: cur ? cur.name : "Empty",
        });
        if (cur) btn.addClass("is-occupied");
        btn.addEventListener("click", () => {
          this.onSelect(bank, i);
          this.close();
        });
      }
    };

    renderBank(`Bed Pads (${this.loadout.name})`, "pads");
    renderBank(`One-Shot Pads (${this.loadout.name})`, "quickPads");
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class SceneSettingsModal extends Modal {
  constructor(
    app: App,
    private state: { transition: SceneTransition; unselected: SceneUnselected },
    private onChange: (transition: SceneTransition, unselected: SceneUnselected) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("sovsb-modal");
    contentEl.createEl("h2", { text: "Scene switch settings" });

    this.renderSegmented(
      contentEl,
      "Transition",
      "How a staged scene switch plays.",
      [
        ["smooth", "Smooth (2s crossfade)"],
        ["sudden", "Sudden (instant)"],
      ],
      () => this.state.transition,
      (val) => {
        this.state.transition = val as SceneTransition;
        this.onChange(this.state.transition, this.state.unselected);
      }
    );

    this.renderSegmented(
      contentEl,
      "Unselected channels",
      "What happens to bed channels with nothing staged.",
      [
        ["keep", "Keep playing"],
        ["stop", "Stop"],
      ],
      () => this.state.unselected,
      (val) => {
        this.state.unselected = val as SceneUnselected;
        this.onChange(this.state.transition, this.state.unselected);
      }
    );
  }

  private renderSegmented(
    parent: HTMLElement,
    label: string,
    desc: string,
    options: [string, string][],
    getVal: () => string,
    setVal: (v: string) => void
  ): void {
    const row = parent.createDiv({ cls: "sovsb-segmented" });
    row.createSpan({ cls: "sovsb-segmented-label", text: label });
    const group = row.createDiv({ cls: "sovsb-segmented-group" });
    const buttons: HTMLButtonElement[] = [];

    for (const [val, text] of options) {
      const btn = group.createEl("button", { cls: "sovsb-seg-btn", text });
      btn.toggleClass("is-active", val === getVal());
      btn.addEventListener("click", () => {
        setVal(val);
        for (const b of buttons) b.toggleClass("is-active", b === btn);
      });
      buttons.push(btn);
    }
    parent.createDiv({ cls: "setting-item-description", text: desc });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class LoadoutNameModal extends Modal {
  constructor(
    app: App,
    private titleText: string,
    private initialName: string,
    private onSubmit: (name: string) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: this.titleText });

    let value = this.initialName;
    new Setting(contentEl)
      .setName("Loadout name")
      .addText((t) => {
        t.setValue(value).onChange((v) => {
          value = v;
        });
        window.setTimeout(() => t.inputEl.focus(), 20);
      });

    new Setting(contentEl).addButton((b) =>
      b
        .setButtonText("Save")
        .setCta()
        .onClick(() => {
          const trimmed = value.trim();
          if (!trimmed) {
            new Notice("Please enter a loadout name.");
            return;
          }
          this.onSubmit(trimmed);
          this.close();
        })
    );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class PlaylistEditorModal extends Modal {
  private draft: PlaylistDef;

  constructor(
    app: App,
    existing: PlaylistDef | null,
    private allAudio: TFile[],
    private onSave: (pl: PlaylistDef) => void
  ) {
    super(app);
    this.draft = existing
      ? { ...existing, tracks: [...existing.tracks] }
      : { id: makeId("pl"), name: "New Playlist", tracks: [], loop: true, volume: 0.85 };
  }

  onOpen(): void {
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("sovsb-modal");
    contentEl.createEl("h2", { text: "Playlist editor" });

    new Setting(contentEl).setName("Name").addText((t) =>
      t.setValue(this.draft.name).onChange((v) => {
        this.draft.name = v;
      })
    );

    new Setting(contentEl)
      .setName("Loop playlist")
      .setDesc("Restart from the first track after the last track finishes.")
      .addToggle((t) =>
        t.setValue(this.draft.loop).onChange((v) => {
          this.draft.loop = v;
        })
      );

    new Setting(contentEl)
      .setName("Volume")
      .addSlider((s) =>
        s
          .setLimits(0, 100, 1)
          .setValue(Math.round(this.draft.volume * 100))
          .setDynamicTooltip()
          .onChange((v) => {
            this.draft.volume = v / 100;
          })
      );

    new Setting(contentEl)
      .setName("Tracks")
      .setDesc(`${this.draft.tracks.length} track(s) in sequence`)
      .addButton((b) =>
        b.setButtonText("+ Add track").onClick(() => {
          new AudioPickerModal(this.app, this.allAudio, (file) => {
            this.draft.tracks.push(file.path);
            this.render();
          }).open();
        })
      );

    const listEl = contentEl.createDiv({ cls: "sovsb-pl-editor-list" });
    if (this.draft.tracks.length === 0) {
      listEl.createDiv({ cls: "sovsb-hint", text: "No tracks added yet." });
    } else {
      this.draft.tracks.forEach((trackPath, idx) => {
        const row = listEl.createDiv({ cls: "sovsb-pl-editor-row" });
        const name = trackPath.split("/").pop() ?? trackPath;
        row.createSpan({ cls: "sovsb-pl-editor-idx", text: `${idx + 1}.` });
        row.createSpan({ cls: "sovsb-pl-editor-name", text: name, attr: { title: trackPath } });

        const btns = row.createDiv({ cls: "sovsb-pl-editor-btns" });
        if (idx > 0) {
          const up = btns.createEl("button", { text: "↑" });
          up.addEventListener("click", () => {
            [this.draft.tracks[idx - 1], this.draft.tracks[idx]] = [
              this.draft.tracks[idx],
              this.draft.tracks[idx - 1],
            ];
            this.render();
          });
        }
        if (idx < this.draft.tracks.length - 1) {
          const dn = btns.createEl("button", { text: "↓" });
          dn.addEventListener("click", () => {
            [this.draft.tracks[idx + 1], this.draft.tracks[idx]] = [
              this.draft.tracks[idx],
              this.draft.tracks[idx + 1],
            ];
            this.render();
          });
        }
        const rm = btns.createEl("button", { text: "✕" });
        rm.addEventListener("click", () => {
          this.draft.tracks.splice(idx, 1);
          this.render();
        });
      });
    }

    new Setting(contentEl).addButton((b) =>
      b
        .setButtonText("Save playlist")
        .setCta()
        .onClick(() => {
          this.draft.name = this.draft.name.trim() || "Untitled Playlist";
          this.onSave(this.draft);
          this.close();
        })
    );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class HelpModal extends Modal {
  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("sovsb-help");
    contentEl.createEl("h2", { text: "Sovrynth Soundboard — Quick Guide" });

    const sections: { heading: string; items: [string, string][] }[] = [
      {
        heading: "Pad Console & 4-Channel Mixer (Left)",
        items: [
          ["Loadouts", "Switch, create, rename, or delete 12-pad palettes. Each loadout holds 12 Bed pads and 12 One-shot pads."],
          ["Channels 1–3 (Beds)", "Click a channel strip to select it, then tap any Bed pad to load and loop it on that channel."],
          ["Effect Channel", "Select Effect to flip the pad grid to One-shots. Tapping a pad fires it immediately (polyphonic)."],
          ["Prepare Scene", "Toggle Prepare Scene to stage incoming beds on Channels 1–3, then click Trigger Switch to crossfade."],
          ["Assigning Pads", "Drag any track from the Ambient Browser onto a pad, right-click a pad, or click the pad icon on any track tile."],
        ],
      },
      {
        heading: "Ambient & Folder Browser (Right)",
        items: [
          ["Folder Filters", "Browse your Soundboard root folder and subfolders (e.g., Ambient, Set 1) with instant search."],
          ["Direct Play", "Click Play on any tile for smooth fade-in/fade-out playback with per-track Loop and Volume controls."],
          ["Send to Channel", "Click the channel arrow on any tile to load it straight into the currently selected mixer channel."],
          ["Playlists", "Gold playlist tiles play tracks sequentially with optional looping."],
        ],
      },
    ];

    for (const sec of sections) {
      contentEl.createEl("h3", { text: sec.heading });
      const dl = contentEl.createEl("dl");
      for (const [dt, dd] of sec.items) {
        dl.createEl("dt", { text: dt });
        dl.createEl("dd", { text: dd });
      }
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
