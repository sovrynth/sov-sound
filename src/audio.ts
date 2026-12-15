import { Notice } from "obsidian";
import { MediaLibrary } from "./media";
import { ChannelFx, PadRef, PlaylistDef, SceneTransition, SceneUnselected, TrackPref, clamp, defaultChannelFx } from "./types";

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
  input: GainNode;
  preGain: GainNode;
  drive: WaveShaperNode;
  lowEq: BiquadFilterNode;
  midEq: BiquadFilterNode;
  highEq: BiquadFilterNode;
  panner: StereoPannerNode;
  gain: GainNode;
  delaySend: GainNode;
  reverbSend: GainNode;
  echoSend: GainNode;
  analyser: AnalyserNode;
  userVolume: number;
  isMuted: boolean;
  fx: ChannelFx;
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

  constructor(
    private media: MediaLibrary,
    initialChannelVolumes?: number[],
    masterVol = 1,
    ambienceVol = 1,
    initialChannelFx?: ChannelFx[]
  ) {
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

    // Shared Delay bus (180ms crisp slap)
    const delayBus = this.ctx.createDelay(1.0);
    delayBus.delayTime.value = 0.18;
    const delayTone = this.ctx.createBiquadFilter();
    delayTone.type = "lowpass";
    delayTone.frequency.value = 4500;
    delayBus.connect(delayTone);
    delayTone.connect(this.masterGain);

    // Shared Echo bus (420ms repeating feedback)
    const echoBus = this.ctx.createDelay(2.0);
    echoBus.delayTime.value = 0.42;
    const echoFb = this.ctx.createGain();
    echoFb.gain.value = 0.45;
    const echoTone = this.ctx.createBiquadFilter();
    echoTone.type = "lowpass";
    echoTone.frequency.value = 3000;
    echoBus.connect(echoTone);
    echoTone.connect(echoFb);
    echoFb.connect(echoBus);
    echoTone.connect(this.masterGain);

    // Shared Reverb bus (procedural 2.2s stereo hall IR)
    const reverbBus = this.ctx.createConvolver();
    reverbBus.buffer = this.createReverbImpulse(2.2, 2.4);
    const reverbOut = this.ctx.createGain();
    reverbOut.gain.value = 0.85;
    reverbBus.connect(reverbOut);
    reverbOut.connect(this.masterGain);

    for (let i = 0; i < 4; i++) {
      const vol = clamp(initialChannelVolumes?.[i] ?? 0.8, 0, 1);
      const fx: ChannelFx = { ...defaultChannelFx(), ...(initialChannelFx?.[i] ?? {}) };

      const input = this.ctx.createGain();
      const preGain = this.ctx.createGain();
      preGain.gain.value = clamp(fx.gain, 0, 2);

      const drive = this.ctx.createWaveShaper();
      drive.oversample = "2x";
      drive.curve = this.makeDriveCurve(fx.drive);

      const lowEq = this.ctx.createBiquadFilter();
      lowEq.type = "lowshelf";
      lowEq.frequency.value = 250;
      lowEq.gain.value = clamp(fx.low, -12, 12);

      const midEq = this.ctx.createBiquadFilter();
      midEq.type = "peaking";
      midEq.frequency.value = 1000;
      midEq.Q.value = 1.0;
      midEq.gain.value = clamp(fx.mid, -12, 12);

      const highEq = this.ctx.createBiquadFilter();
      highEq.type = "highshelf";
      highEq.frequency.value = 4000;
      highEq.gain.value = clamp(fx.high, -12, 12);

      const panner = this.ctx.createStereoPanner();
      panner.pan.value = clamp(fx.pan, -1, 1);

      const gain = this.ctx.createGain();
      gain.gain.value = vol;

      const delaySend = this.ctx.createGain();
      delaySend.gain.value = clamp(fx.delay, 0, 1);

      const reverbSend = this.ctx.createGain();
      reverbSend.gain.value = clamp(fx.reverb, 0, 1);

      const echoSend = this.ctx.createGain();
      echoSend.gain.value = clamp(fx.echo, 0, 1);

      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.6;

      input.connect(preGain);
      preGain.connect(drive);
      drive.connect(lowEq);
      lowEq.connect(midEq);
      midEq.connect(highEq);
      highEq.connect(panner);
      panner.connect(gain);

      gain.connect(this.masterGain);
      gain.connect(analyser);
      gain.connect(delaySend);
      delaySend.connect(delayBus);
      gain.connect(reverbSend);
      reverbSend.connect(reverbBus);
      gain.connect(echoSend);
      echoSend.connect(echoBus);

      this.channels.push({
        input,
        preGain,
        drive,
        lowEq,
        midEq,
        highEq,
        panner,
        gain,
        delaySend,
        reverbSend,
        echoSend,
        analyser,
        userVolume: vol,
        isMuted: false,
        fx,
        voices: [],
      });
    }
  }

  private makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
    const k = clamp(amount, 0, 1) * 80;
    const n = 256;
    const curve = new Float32Array(new ArrayBuffer(n * 4));
    if (k <= 0.01) {
      for (let i = 0; i < n; i++) {
        curve[i] = (i * 2) / (n - 1) - 1;
      }
      return curve;
    }
    const deg = Math.PI / 180;
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
    }
    return curve;
  }

  private createReverbImpulse(durationSec: number, decay: number): AudioBuffer {
    const rate = this.ctx.sampleRate;
    const length = Math.floor(rate * durationSec);
    const impulse = this.ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
      }
    }
    return impulse;
  }

  getChannelFx(channel: number): ChannelFx {
    return this.channels[channel]?.fx ?? defaultChannelFx();
  }

  setChannelFx(channel: number, patch: Partial<ChannelFx>): void {
    const ch = this.channels[channel];
    if (!ch) return;
    ch.fx = { ...ch.fx, ...patch };
    const t = this.ctx.currentTime;
    if (patch.gain !== undefined) {
      ch.preGain.gain.setTargetAtTime(clamp(ch.fx.gain, 0, 2), t, GAIN_TC);
    }
    if (patch.pan !== undefined) {
      ch.panner.pan.setTargetAtTime(clamp(ch.fx.pan, -1, 1), t, GAIN_TC);
    }
    if (patch.drive !== undefined) {
      ch.drive.curve = this.makeDriveCurve(ch.fx.drive);
    }
    if (patch.low !== undefined) {
      ch.lowEq.gain.setTargetAtTime(clamp(ch.fx.low, -12, 12), t, GAIN_TC);
    }
    if (patch.mid !== undefined) {
      ch.midEq.gain.setTargetAtTime(clamp(ch.fx.mid, -12, 12), t, GAIN_TC);
    }
    if (patch.high !== undefined) {
      ch.highEq.gain.setTargetAtTime(clamp(ch.fx.high, -12, 12), t, GAIN_TC);
    }
    if (patch.delay !== undefined) {
      ch.delaySend.gain.setTargetAtTime(clamp(ch.fx.delay, 0, 1), t, GAIN_TC);
    }
    if (patch.reverb !== undefined) {
      ch.reverbSend.gain.setTargetAtTime(clamp(ch.fx.reverb, 0, 1), t, GAIN_TC);
    }
    if (patch.echo !== undefined) {
      ch.echoSend.gain.setTargetAtTime(clamp(ch.fx.echo, 0, 1), t, GAIN_TC);
    }
  }

  resetChannelFx(channel: number): void {
    this.setChannelFx(channel, defaultChannelFx());
  }

  hasActiveFx(channel: number): boolean {
    const fx = this.channels[channel]?.fx;
    if (!fx) return false;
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
    const voice = await this.createBedVoice(ref, ch.input);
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
    src.connect(ch.input);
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
        const nextVoice = await this.createBedVoice(incoming, ch.input);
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
