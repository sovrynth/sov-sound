import { Notice } from "obsidian";
import { MediaLibrary } from "./media";
import { PadRef, PlaylistDef, SceneTransition, SceneUnselected, TrackPref, clamp } from "./types";

interface BedVoice {
  ref: PadRef;
  buffer: AudioBuffer;
  node: AudioBufferSourceNode | null;
  gain: GainNode;
  startedAt: number;
  offset: number;
  playing: boolean;
}

interface MixerChannel {
  gain: GainNode;
  analyser: AnalyserNode;
  userVolume: number;
  isMuted: boolean;
  voices: BedVoice[];
}

export interface AmbientVoice {
  path: string;
  name: string;
  buffer: AudioBuffer;
  node: AudioBufferSourceNode;
  gain: GainNode;
  trackVolume: number;
  loop: boolean;
  fadingOut: boolean;
  fadeTimer: number | null;
}

export interface ActivePlaylistState {
  playlistId: string;
  name: string;
  tracks: string[];
  currentIndex: number;
  loop: boolean;
  volume: number;
  node: AudioBufferSourceNode | null;
  gain: GainNode | null;
  fadingOut: boolean;
  fadeTimer: number | null;
}

const GAIN_TC = 0.02;

export class UnifiedAudioEngine {
  private ctx: AudioContext;
  private masterGain: GainNode;
  private ambienceMasterGain: GainNode;
  private channels: MixerChannel[] = [];
  private quickSources = new Set<AudioBufferSourceNode>();
  private ambientVoices = new Map<string, AmbientVoice>();
  private activePlaylist: ActivePlaylistState | null = null;

  private bufferCache = new Map<string, AudioBuffer>();
  private bufferLoading = new Map<string, Promise<AudioBuffer>>();

  private masterVolume = 1;
  private masterSilenced = false;
  private ambienceVolume = 1;

  public onStateChange: (() => void) | null = null;

  constructor(private media: MediaLibrary, initialChannelVolumes?: number[], masterVol = 1, ambienceVol = 1) {
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx();

    this.masterGain = this.ctx.createGain();
    this.masterVolume = clamp(masterVol, 0, 1);
    this.masterGain.gain.value = this.masterVolume;
    this.masterGain.connect(this.ctx.destination);

    this.ambienceMasterGain = this.ctx.createGain();
    this.ambienceVolume = clamp(ambienceVol, 0, 1);
    this.ambienceMasterGain.gain.value = this.ambienceVolume;
    this.ambienceMasterGain.connect(this.masterGain);

    for (let i = 0; i < 4; i++) {
      const vol = clamp(initialChannelVolumes?.[i] ?? 0.8, 0, 1);
      const gain = this.ctx.createGain();
      gain.gain.value = vol;
      gain.connect(this.masterGain);

      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.6;
      gain.connect(analyser);

      this.channels.push({
        gain,
        analyser,
        userVolume: vol,
        isMuted: false,
        voices: [],
      });
    }
  }

  async ensureRunning(): Promise<void> {
    if (this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch {
        // ignore autoplay lock until user gesture
      }
    }
  }

  getAnalyser(channel: number): AnalyserNode | null {
    return this.channels[channel]?.analyser ?? null;
  }

  // --- Master & Ambience Volume ---

  getMasterVolume(): number {
    return this.masterVolume;
  }

  setMasterVolume(vol: number): void {
    this.masterVolume = clamp(vol, 0, 1);
    const target = this.masterSilenced ? 0 : this.masterVolume;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, GAIN_TC);
  }

  getAmbienceVolume(): number {
    return this.ambienceVolume;
  }

  setAmbienceVolume(vol: number): void {
    this.ambienceVolume = clamp(vol, 0, 1);
    this.ambienceMasterGain.gain.setTargetAtTime(this.ambienceVolume, this.ctx.currentTime, GAIN_TC);
  }

  isMasterSilenced(): boolean {
    return this.masterSilenced || this.channels.every((c) => c.isMuted);
  }

  toggleSilenceAll(): boolean {
    const currentlySilenced = this.isMasterSilenced();
    this.masterSilenced = !currentlySilenced;
    const target = this.masterSilenced ? 0 : this.masterVolume;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, GAIN_TC);
    for (let i = 0; i < 4; i++) {
      this.setMuted(i, this.masterSilenced);
    }
    this.notify();
    return this.masterSilenced;
  }

  // --- Mixer Channels (0-2 = Beds, 3 = Effect) ---

  getVolume(channel: number): number {
    return this.channels[channel]?.userVolume ?? 0.8;
  }

  setVolume(channel: number, vol: number): void {
    const ch = this.channels[channel];
    if (!ch) return;
    ch.userVolume = clamp(vol, 0, 1);
    this.applyChannelGain(channel);
  }

  isMuted(channel: number): boolean {
    return this.channels[channel]?.isMuted ?? false;
  }

  setMuted(channel: number, muted: boolean): void {
    const ch = this.channels[channel];
    if (!ch) return;
    ch.isMuted = muted;
    if (!muted && this.masterSilenced) {
      this.masterSilenced = false;
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, GAIN_TC);
    }
    this.applyChannelGain(channel);
  }

  toggleMute(channel: number): boolean {
    const ch = this.channels[channel];
    if (!ch) return false;
    this.setMuted(channel, !ch.isMuted);
    this.notify();
    return ch.isMuted;
  }

  anyUnmuted(): boolean {
    return this.channels.some((c) => !c.isMuted);
  }

  private applyChannelGain(channel: number): void {
    const ch = this.channels[channel];
    if (!ch) return;
    const target = ch.isMuted ? 0 : ch.userVolume;
    ch.gain.gain.setTargetAtTime(target, this.ctx.currentTime, GAIN_TC);
  }

  getBed(channel: number): { ref: PadRef; playing: boolean } | null {
    const ch = this.channels[channel];
    if (!ch || ch.voices.length === 0) return null;
    const v = ch.voices[ch.voices.length - 1];
    return { ref: v.ref, playing: v.playing };
  }

  async loadBed(channel: number, ref: PadRef, autoplay: boolean): Promise<void> {
    if (channel < 0 || channel >= 3) return;
    await this.ensureRunning();
    const ch = this.channels[channel];
    if (!ch) return;
    this.teardownVoices(ch);
    const voice = await this.createBedVoice(ref, ch.gain);
    if (!voice) return;
    voice.gain.gain.value = 1;
    ch.voices.push(voice);
    if (autoplay) {
      this.startBedVoice(voice);
    }
    this.notify();
  }

  playChannel(channel: number): void {
    void this.ensureRunning();
    const ch = this.channels[channel];
    if (!ch) return;
    for (const v of ch.voices) {
      this.startBedVoice(v);
    }
    this.notify();
  }

  stopChannel(channel: number): void {
    if (channel === 3) {
      this.stopQuick();
      this.notify();
      return;
    }
    const ch = this.channels[channel];
    if (!ch) return;
    for (const v of ch.voices) {
      this.pauseBedVoice(v);
    }
    this.notify();
  }

  isChannelPlaying(channel: number): boolean {
    if (channel === 3) return this.quickSources.size > 0;
    const ch = this.channels[channel];
    return ch ? ch.voices.some((v) => v.playing) : false;
  }

  private async createBedVoice(ref: PadRef, dest: AudioNode): Promise<BedVoice | null> {
    let buffer: AudioBuffer;
    try {
      buffer = await this.getBuffer(ref.path);
    } catch {
      new Notice(`Sovrynth Soundboard: could not play "${ref.name}"`);
      return null;
    }
    const gain = this.ctx.createGain();
    gain.connect(dest);
    return {
      ref,
      buffer,
      node: null,
      gain,
      startedAt: 0,
      offset: 0,
      playing: false,
    };
  }

  private startBedVoice(v: BedVoice): void {
    if (v.playing) return;
    const src = this.ctx.createBufferSource();
    src.buffer = v.buffer;
    src.loop = true;
    src.connect(v.gain);
    src.start(0, v.offset % Math.max(v.buffer.duration, 0.01));
    v.node = src;
    v.startedAt = this.ctx.currentTime;
    v.playing = true;
  }

  private pauseBedVoice(v: BedVoice): void {
    if (!v.playing) return;
    v.offset = (v.offset + this.ctx.currentTime - v.startedAt) % Math.max(v.buffer.duration, 0.01);
    if (v.node) {
      try {
        v.node.stop();
        v.node.disconnect();
      } catch {
        // ignore
      }
      v.node = null;
    }
    v.playing = false;
  }

  private teardownVoices(ch: MixerChannel): void {
    for (const v of ch.voices) {
      this.disposeBedVoice(v);
    }
    ch.voices = [];
  }

  private disposeBedVoice(v: BedVoice): void {
    try {
      if (v.node) {
        v.node.stop();
        v.node.disconnect();
        v.node = null;
      }
      v.gain.disconnect();
      v.playing = false;
    } catch {
      // ignore
    }
  }

  async fireQuick(ref: PadRef): Promise<void> {
    await this.ensureRunning();
    const ch = this.channels[3];
    if (!ch) return;
    let buffer: AudioBuffer;
    try {
      buffer = await this.getBuffer(ref.path);
    } catch {
      new Notice(`Sovrynth Soundboard: could not play "${ref.name}"`);
      return;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ch.gain);
    this.quickSources.add(src);
    src.addEventListener("ended", () => {
      this.quickSources.delete(src);
      try {
        src.disconnect();
      } catch {
        // ignore
      }
      this.notify();
    });
    src.start();
    this.notify();
  }

  stopQuick(): void {
    for (const src of this.quickSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
    this.quickSources.clear();
  }

  async triggerScene(
    staged: Map<number, PadRef>,
    transition: SceneTransition,
    unselected: SceneUnselected
  ): Promise<void> {
    await this.ensureRunning();
    const fadeSec = transition === "smooth" ? 2 : 0;

    for (let i = 0; i < 3; i++) {
      const ch = this.channels[i];
      if (!ch) continue;
      const incoming = staged.get(i);
      if (incoming) {
        const nextVoice = await this.createBedVoice(incoming, ch.gain);
        if (!nextVoice) continue;
        nextVoice.gain.gain.value = fadeSec > 0 ? 1e-4 : 1;
        ch.voices.push(nextVoice);
        this.startBedVoice(nextVoice);
        const oldVoices = ch.voices.slice(0, -1);
        this.crossfadeVoices(oldVoices, nextVoice, fadeSec, ch);
      } else if (unselected === "stop") {
        this.fadeOutAndStopChannel(ch, fadeSec);
      }
    }
    this.notify();
  }

  private crossfadeVoices(oldVoices: BedVoice[], nextVoice: BedVoice, fadeSec: number, ch: MixerChannel): void {
    const now = this.ctx.currentTime;
    if (fadeSec > 0) {
      nextVoice.gain.gain.setValueAtTime(1e-4, now);
      nextVoice.gain.gain.exponentialRampToValueAtTime(1, now + fadeSec);
      for (const old of oldVoices) {
        old.gain.gain.setValueAtTime(Math.max(old.gain.gain.value, 1e-4), now);
        old.gain.gain.exponentialRampToValueAtTime(1e-4, now + fadeSec);
      }
      window.setTimeout(() => {
        for (const old of oldVoices) this.disposeBedVoice(old);
        ch.voices = ch.voices.filter((v) => !oldVoices.includes(v));
        this.notify();
      }, fadeSec * 1000 + 80);
    } else {
      nextVoice.gain.gain.value = 1;
      for (const old of oldVoices) this.disposeBedVoice(old);
      ch.voices = ch.voices.filter((v) => v === nextVoice);
    }
  }

  private fadeOutAndStopChannel(ch: MixerChannel, fadeSec: number): void {
    if (ch.voices.length === 0) return;
    const toStop = [...ch.voices];
    const now = this.ctx.currentTime;
    if (fadeSec > 0) {
      for (const v of toStop) {
        v.gain.gain.setValueAtTime(Math.max(v.gain.gain.value, 1e-4), now);
        v.gain.gain.exponentialRampToValueAtTime(1e-4, now + fadeSec);
      }
      window.setTimeout(() => {
        for (const v of toStop) this.disposeBedVoice(v);
        ch.voices = ch.voices.filter((v) => !toStop.includes(v));
        this.notify();
      }, fadeSec * 1000 + 80);
    } else {
      this.teardownVoices(ch);
    }
  }

  // --- Ambient / Folder Browser Direct Playback ---

  isAmbientPlaying(path: string): boolean {
    const v = this.ambientVoices.get(path);
    return !!v && !v.fadingOut;
  }

  getPlayingAmbientPaths(): string[] {
    return Array.from(this.ambientVoices.keys()).filter((p) => !this.ambientVoices.get(p)?.fadingOut);
  }

  async toggleAmbient(
    path: string,
    name: string,
    pref: TrackPref,
    defaults: { fadeInMs: number; fadeOutMs: number; allowOverlap: boolean; exclusive: boolean }
  ): Promise<void> {
    if (this.isAmbientPlaying(path)) {
      const fadeOutMs = pref.fadeOutMs ?? defaults.fadeOutMs;
      this.stopAmbient(path, fadeOutMs);
      return;
    }

    await this.ensureRunning();

    if (defaults.exclusive || !defaults.allowOverlap) {
      const fadeOutMs = defaults.fadeOutMs;
      for (const otherPath of Array.from(this.ambientVoices.keys())) {
        if (otherPath !== path) {
          this.stopAmbient(otherPath, fadeOutMs);
        }
      }
    }

    // If a fading-out instance exists for the same path, clean it up immediately
    const existing = this.ambientVoices.get(path);
    if (existing) {
      this.cleanupAmbientVoice(path, existing);
    }

    let buffer: AudioBuffer;
    try {
      buffer = await this.getBuffer(path);
    } catch {
      new Notice(`Sovrynth Soundboard: could not play "${name}"`);
      return;
    }

    const gain = this.ctx.createGain();
    const targetVol = clamp(pref.volume ?? 1, 0, 1);
    const fadeInSec = Math.max(0, (pref.fadeInMs ?? defaults.fadeInMs) / 1000);
    const now = this.ctx.currentTime;

    if (fadeInSec > 0.02) {
      gain.gain.setValueAtTime(1e-4, now);
      gain.gain.exponentialRampToValueAtTime(Math.max(targetVol, 1e-4), now + fadeInSec);
    } else {
      gain.gain.setValueAtTime(targetVol, now);
    }
    gain.connect(this.ambienceMasterGain);

    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.loop = pref.loop ?? false;
    node.connect(gain);

    const voice: AmbientVoice = {
      path,
      name,
      buffer,
      node,
      gain,
      trackVolume: targetVol,
      loop: node.loop,
      fadingOut: false,
      fadeTimer: null,
    };

    node.addEventListener("ended", () => {
      const cur = this.ambientVoices.get(path);
      if (cur === voice) {
        this.cleanupAmbientVoice(path, voice);
        this.notify();
      }
    });

    this.ambientVoices.set(path, voice);
    node.start();
    this.notify();
  }

  stopAmbient(path: string, fadeOutMs = 0): void {
    const voice = this.ambientVoices.get(path);
    if (!voice) return;
    if (voice.fadeTimer !== null) {
      window.clearTimeout(voice.fadeTimer);
      voice.fadeTimer = null;
    }

    const fadeSec = Math.max(0, fadeOutMs / 1000);
    if (fadeSec > 0.02) {
      voice.fadingOut = true;
      const now = this.ctx.currentTime;
      const curVal = Math.max(voice.gain.gain.value, 1e-4);
      voice.gain.gain.cancelScheduledValues(now);
      voice.gain.gain.setValueAtTime(curVal, now);
      voice.gain.gain.exponentialRampToValueAtTime(1e-4, now + fadeSec);
      voice.fadeTimer = window.setTimeout(() => {
        if (this.ambientVoices.get(path) === voice) {
          this.cleanupAmbientVoice(path, voice);
          this.notify();
        }
      }, fadeOutMs + 60);
    } else {
      this.cleanupAmbientVoice(path, voice);
    }
    this.notify();
  }

  private cleanupAmbientVoice(path: string, voice: AmbientVoice): void {
    if (voice.fadeTimer !== null) {
      window.clearTimeout(voice.fadeTimer);
      voice.fadeTimer = null;
    }
    try {
      voice.node.stop();
      voice.node.disconnect();
    } catch {
      // ignore
    }
    try {
      voice.gain.disconnect();
    } catch {
      // ignore
    }
    if (this.ambientVoices.get(path) === voice) {
      this.ambientVoices.delete(path);
    }
  }

  setAmbientTrackVolume(path: string, vol: number): void {
    const voice = this.ambientVoices.get(path);
    if (!voice || voice.fadingOut) return;
    voice.trackVolume = clamp(vol, 0, 1);
    voice.gain.gain.setTargetAtTime(voice.trackVolume, this.ctx.currentTime, GAIN_TC);
  }

  setAmbientTrackLoop(path: string, loop: boolean): void {
    const voice = this.ambientVoices.get(path);
    if (!voice) return;
    voice.loop = loop;
    voice.node.loop = loop;
  }

  // --- Playlists (Sequential Playback) ---

  getActivePlaylist(): ActivePlaylistState | null {
    return this.activePlaylist;
  }

  async togglePlaylist(pl: PlaylistDef, fadeInMs = 1000, fadeOutMs = 1500): Promise<void> {
    if (this.activePlaylist && this.activePlaylist.playlistId === pl.id && !this.activePlaylist.fadingOut) {
      this.stopPlaylist(fadeOutMs);
      return;
    }

    if (pl.tracks.length === 0) {
      new Notice(`Sovrynth Soundboard: playlist "${pl.name}" has no tracks.`);
      return;
    }

    await this.ensureRunning();
    this.stopPlaylist(0);

    const state: ActivePlaylistState = {
      playlistId: pl.id,
      name: pl.name,
      tracks: [...pl.tracks],
      currentIndex: 0,
      loop: pl.loop,
      volume: clamp(pl.volume, 0, 1),
      node: null,
      gain: null,
      fadingOut: false,
      fadeTimer: null,
    };
    this.activePlaylist = state;
    await this.playPlaylistIndex(state, 0, fadeInMs);
  }

  private async playPlaylistIndex(state: ActivePlaylistState, idx: number, fadeInMs: number): Promise<void> {
    if (this.activePlaylist !== state || state.fadingOut) return;
    if (idx >= state.tracks.length) {
      if (state.loop && state.tracks.length > 0) {
        idx = 0;
      } else {
        this.stopPlaylist(0);
        return;
      }
    }

    state.currentIndex = idx;
    const trackPath = state.tracks[idx];
    let buffer: AudioBuffer;
    try {
      buffer = await this.getBuffer(trackPath);
    } catch {
      new Notice(`Sovrynth Soundboard: skipping missing track "${trackPath}"`);
      if (idx + 1 < state.tracks.length) {
        await this.playPlaylistIndex(state, idx + 1, 0);
      } else {
        this.stopPlaylist(0);
      }
      return;
    }

    if (this.activePlaylist !== state || state.fadingOut) return;

    const gain = this.ctx.createGain();
    const fadeSec = Math.max(0, fadeInMs / 1000);
    const now = this.ctx.currentTime;
    if (fadeSec > 0.02) {
      gain.gain.setValueAtTime(1e-4, now);
      gain.gain.exponentialRampToValueAtTime(Math.max(state.volume, 1e-4), now + fadeSec);
    } else {
      gain.gain.setValueAtTime(state.volume, now);
    }
    gain.connect(this.ambienceMasterGain);

    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.loop = false;
    node.connect(gain);

    state.node = node;
    state.gain = gain;

    node.addEventListener("ended", () => {
      if (this.activePlaylist === state && !state.fadingOut && state.node === node) {
        try {
          node.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
        state.node = null;
        state.gain = null;
        void this.playPlaylistIndex(state, state.currentIndex + 1, 300);
      }
    });

    node.start();
    this.notify();
  }

  stopPlaylist(fadeOutMs = 0): void {
    const state = this.activePlaylist;
    if (!state) return;

    if (state.fadeTimer !== null) {
      window.clearTimeout(state.fadeTimer);
      state.fadeTimer = null;
    }

    const fadeSec = Math.max(0, fadeOutMs / 1000);
    if (fadeSec > 0.02 && state.gain && state.node) {
      state.fadingOut = true;
      const now = this.ctx.currentTime;
      const curVal = Math.max(state.gain.gain.value, 1e-4);
      state.gain.gain.cancelScheduledValues(now);
      state.gain.gain.setValueAtTime(curVal, now);
      state.gain.gain.exponentialRampToValueAtTime(1e-4, now + fadeSec);
      state.fadeTimer = window.setTimeout(() => {
        if (this.activePlaylist === state) {
          this.cleanupPlaylistState(state);
          this.notify();
        }
      }, fadeOutMs + 60);
    } else {
      this.cleanupPlaylistState(state);
    }
    this.notify();
  }

  private cleanupPlaylistState(state: ActivePlaylistState): void {
    if (state.fadeTimer !== null) {
      window.clearTimeout(state.fadeTimer);
      state.fadeTimer = null;
    }
    try {
      if (state.node) {
        state.node.stop();
        state.node.disconnect();
      }
      if (state.gain) {
        state.gain.disconnect();
      }
    } catch {
      // ignore
    }
    if (this.activePlaylist === state) {
      this.activePlaylist = null;
    }
  }

  // --- Stop All ---

  stopAll(fadeOutMs = 0): void {
    // Stop mixer beds & one-shots
    this.stopQuick();
    for (let i = 0; i < 3; i++) {
      const ch = this.channels[i];
      if (ch) this.fadeOutAndStopChannel(ch, fadeOutMs / 1000);
    }
    // Stop all ambient voices
    for (const path of Array.from(this.ambientVoices.keys())) {
      this.stopAmbient(path, fadeOutMs);
    }
    // Stop active playlist
    this.stopPlaylist(fadeOutMs);
    this.notify();
  }

  // --- Buffer Cache ---

  async getBuffer(path: string): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(path);
    if (cached) return cached;

    const loading = this.bufferLoading.get(path);
    if (loading) return loading;

    const file = this.media.getFile(path);
    if (!file) throw new Error(`Missing audio file: ${path}`);

    const promise = (async () => {
      const bytes = await this.media.readBytes(file);
      const decoded = await this.ctx.decodeAudioData(bytes);
      this.bufferCache.set(path, decoded);
      this.bufferLoading.delete(path);
      return decoded;
    })();

    this.bufferLoading.set(path, promise);
    return promise;
  }

  async preloadPaths(paths: string[]): Promise<number> {
    let loaded = 0;
    for (const p of paths) {
      if (this.bufferCache.has(p)) continue;
      try {
        await this.getBuffer(p);
        loaded++;
      } catch {
        // skip broken files
      }
    }
    return loaded;
  }

  clearCache(): void {
    this.bufferCache.clear();
    this.bufferLoading.clear();
  }

  getCacheStats(): { count: number; approxMB: number } {
    let bytes = 0;
    for (const buf of this.bufferCache.values()) {
      bytes += buf.length * buf.numberOfChannels * 4;
    }
    return {
      count: this.bufferCache.size,
      approxMB: Math.round((bytes / (1024 * 1024)) * 10) / 10,
    };
  }

  private notify(): void {
    this.onStateChange?.();
  }

  dispose(): void {
    this.stopQuick();
    for (const ch of this.channels) this.teardownVoices(ch);
    for (const path of Array.from(this.ambientVoices.keys())) {
      const v = this.ambientVoices.get(path);
      if (v) this.cleanupAmbientVoice(path, v);
    }
    if (this.activePlaylist) {
      this.cleanupPlaylistState(this.activePlaylist);
    }
    this.clearCache();
    try {
      void this.ctx.close();
    } catch {
      // ignore
    }
  }
}
