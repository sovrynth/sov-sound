import { MarkdownPostProcessorContext, Notice, setIcon } from "obsidian";
import type SovSoundboardPlugin from "./main";

/**
 * Supports ```soundboard codeblocks in notes:
 *
 * track: Soundboard/Ambient/1-Dark Fantasy Studio- Born of a hero (seamless).mp3 | Hero Theme | loop
 * bed: Soundboard/Ambient/2-Dark fantasy studio -  Last hope (seamless).mp3 | Channel 1 | Last Hope
 * oneshot: Soundboard/Set 1/10-Dark Fantasy Studio- Fight for after.mp3 | Fight!
 * playlist: My Tavern List
 * loadout: Combat
 * stop: all
 */
export function registerSoundboardMarkdownProcessor(plugin: SovSoundboardPlugin): void {
  plugin.registerMarkdownCodeBlockProcessor(
    "soundboard",
    (source: string, el: HTMLElement, _ctx: MarkdownPostProcessorContext) => {
      const wrap = el.createDiv({ cls: "sovsb-md-block" });
      const lines = source
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("#"));

      if (lines.length === 0) {
        wrap.createSpan({ cls: "sovsb-hint", text: "Empty soundboard block." });
        return;
      }

      for (const line of lines) {
        const colonIdx = line.indexOf(":");
        if (colonIdx === -1) continue;
        const cmd = line.slice(0, colonIdx).trim().toLowerCase();
        const rest = line.slice(colonIdx + 1).trim();
        const parts = rest.split("|").map((p) => p.trim());

        if (cmd === "stop") {
          const btn = wrap.createEl("button", { cls: "sovsb-md-btn is-stop" });
          setIcon(btn.createSpan({ cls: "sovsb-btn-ic" }), "square");
          btn.createSpan({ text: parts[0] && parts[0] !== "all" ? parts[0] : "Stop All" });
          btn.addEventListener("click", () => {
            plugin.engine.stopAll(Math.min(plugin.data.defaultFadeOutMs, 1500));
            plugin.refreshViews();
          });
        } else if (cmd === "loadout") {
          const target = parts[0];
          const btn = wrap.createEl("button", { cls: "sovsb-md-btn" });
          setIcon(btn.createSpan({ cls: "sovsb-btn-ic" }), "grid-3x3");
          btn.createSpan({ text: parts[1] || `Loadout: ${target}` });
          btn.addEventListener("click", () => {
            const found = plugin.data.loadouts.find(
              (l) => l.id === target || l.name.toLowerCase() === target.toLowerCase()
            );
            if (!found) {
              new Notice(`Sovrynth Soundboard: loadout "${target}" not found.`);
              return;
            }
            plugin.setActiveLoadout(found.id);
            plugin.refreshViews();
            new Notice(`Switched loadout to "${found.name}"`);
          });
        } else if (cmd === "playlist") {
          const target = parts[0];
          const btn = wrap.createEl("button", { cls: "sovsb-md-btn is-playlist" });
          setIcon(btn.createSpan({ cls: "sovsb-btn-ic" }), "list-music");
          btn.createSpan({ text: parts[1] || `Playlist: ${target}` });
          btn.addEventListener("click", () => {
            const found = plugin.data.playlists.find(
              (p) => p.id === target || p.name.toLowerCase() === target.toLowerCase()
            );
            if (!found) {
              new Notice(`Sovrynth Soundboard: playlist "${target}" not found.`);
              return;
            }
            void plugin.engine.togglePlaylist(found, 1000, plugin.data.defaultFadeOutMs);
          });
        } else if (cmd === "oneshot" || cmd === "sfx") {
          const path = parts[0];
          const label = parts[1] || path.split("/").pop() || path;
          const btn = wrap.createEl("button", { cls: "sovsb-md-btn is-sfx" });
          setIcon(btn.createSpan({ cls: "sovsb-btn-ic" }), "zap");
          btn.createSpan({ text: label });
          btn.addEventListener("click", () => {
            void plugin.engine.fireQuick({ path, name: label });
          });
        } else if (cmd === "bed") {
          const path = parts[0];
          const chArg = parts[1] || "1";
          const chIdx = Math.max(0, Math.min(2, (parseInt(chArg, 10) || 1) - 1));
          const label = parts[2] || path.split("/").pop() || path;
          const btn = wrap.createEl("button", { cls: "sovsb-md-btn" });
          setIcon(btn.createSpan({ cls: "sovsb-btn-ic" }), "disc");
          btn.createSpan({ text: label });
          btn.addEventListener("click", () => {
            void plugin.engine.loadBed(chIdx, { path, name: label }, true);
          });
        } else {
          // Default: ambient track ("track: path | label | loop")
          const path = cmd === "track" ? parts[0] : line;
          const label = (cmd === "track" ? parts[1] : undefined) || path.split("/").pop() || path;
          const loopFlag = cmd === "track" && parts.some((p) => p.toLowerCase() === "loop");
          const btn = wrap.createEl("button", { cls: "sovsb-md-btn" });
          setIcon(btn.createSpan({ cls: "sovsb-btn-ic" }), "play");
          btn.createSpan({ text: label });
          btn.addEventListener("click", () => {
            const pref = plugin.data.trackPrefs[path] ?? {};
            void plugin.engine.toggleAmbient(
              path,
              label,
              { ...pref, loop: loopFlag || pref.loop },
              {
                fadeInMs: plugin.data.defaultFadeInMs,
                fadeOutMs: plugin.data.defaultFadeOutMs,
                allowOverlap: plugin.data.allowOverlap,
                exclusive: plugin.data.exclusivePlayback,
              }
            );
          });
        }
      }
    }
  );
}
