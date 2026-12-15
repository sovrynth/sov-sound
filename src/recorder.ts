import { ChannelFx, clamp } from "./types";

export interface MixRenderParams {
  bedBuffer: AudioBuffer | null;
  voiceBuffer: AudioBuffer | null;
  bedVolume: number;
  voiceVolume: number;
  loopBed: boolean;
  leadInSec: number;
  tailSec: number;
  fadeInMs: number;
  fadeOutMs: number;
  trimStartSec: number;
  trimEndSec: number;
  voiceClarity: boolean;
  autoDuck: boolean;
  duckDb: number;
  bedFx: ChannelFx;
  voiceFx: ChannelFx;
}

/**
 * Captures live microphone audio into a mono/stereo AudioBuffer using Web Audio.
 */
export class MicRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = 44100;
  private recording = false;
  private startTime = 0;

  isRecording(): boolean {
    return this.recording;
  }

  getElapsedSec(): number {
    return this.recording ? (performance.now() - this.startTime) / 1000 : 0;
  }

  getLevel(): number {
    if (!this.analyser || !this.recording) return 0;
    const buf = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      sum += buf[i] * buf[i];
    }
    return Math.min(1, Math.sqrt(sum / buf.length) * 3.2);
  }

  async start(deviceId?: string): Promise<void> {
    if (this.recording) return;

    const constraints: MediaStreamConstraints = {
      audio: deviceId
        ? {
            deviceId: { exact: deviceId },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          }
        : {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
    };

    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx();
    this.sampleRate = this.ctx.sampleRate;
    this.chunks = [];

    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;

    // ScriptProcessorNode is universally supported in Electron/Chromium for direct PCM capture
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
    this.processor.onaudioprocess = (ev) => {
      if (!this.recording) return;
      const input = ev.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(input));
    };

    // Route through a silent gain to destination so onaudioprocess fires without feedback
    const silentGain = this.ctx.createGain();
    silentGain.gain.value = 0;

    this.source.connect(this.analyser);
    this.source.connect(this.processor);
    this.processor.connect(silentGain);
    silentGain.connect(this.ctx.destination);

    this.recording = true;
    this.startTime = performance.now();
  }

  async stop(): Promise<AudioBuffer | null> {
    if (!this.recording) return null;
    this.recording = false;

    const totalLen = this.chunks.reduce((acc, c) => acc + c.length, 0);
    const sr = this.sampleRate;

    this.cleanup();

    if (totalLen === 0) return null;

    const outCtx = new OfflineAudioContext(1, totalLen, sr);
    const buffer = outCtx.createBuffer(1, totalLen, sr);
    const dest = buffer.getChannelData(0);
    let offset = 0;
    for (const chunk of this.chunks) {
      dest.set(chunk, offset);
      offset += chunk.length;
    }
    this.chunks = [];
    return buffer;
  }

  private cleanup(): void {
    try {
      this.processor?.disconnect();
      this.analyser?.disconnect();
      this.source?.disconnect();
    } catch {
      // ignore
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
    }
    this.processor = null;
    this.analyser = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
  }

  dispose(): void {
    this.recording = false;
    this.cleanup();
    this.chunks = [];
  }
}

/**
 * Computes total rendered mix duration in seconds.
 */
export function computeMixDuration(params: MixRenderParams): number {
  const voiceDur = params.voiceBuffer
    ? Math.max(0.1, params.trimEndSec - params.trimStartSec)
    : 0;

  if (params.voiceBuffer) {
    return Math.max(0.5, params.leadInSec + voiceDur + params.tailSec);
  }
  if (params.bedBuffer) {
    return Math.max(0.5, params.bedBuffer.duration);
  }
  return 0;
}

function makeDriveCurve(amount: number): Float32Array<ArrayBuffer> {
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

function createReverbImpulse(ctx: BaseAudioContext, durationSec: number, decay: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * durationSec);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
}

interface FxBuses {
  delayBus: DelayNode;
  echoBus: DelayNode;
  reverbBus: ConvolverNode;
}

function createFxBuses(ctx: BaseAudioContext, dest: AudioNode): FxBuses {
  const delayBus = ctx.createDelay(1.0);
  delayBus.delayTime.value = 0.18;
  const delayTone = ctx.createBiquadFilter();
  delayTone.type = "lowpass";
  delayTone.frequency.value = 4500;
  delayBus.connect(delayTone);
  delayTone.connect(dest);

  const echoBus = ctx.createDelay(2.0);
  echoBus.delayTime.value = 0.42;
  const echoFb = ctx.createGain();
  echoFb.gain.value = 0.45;
  const echoTone = ctx.createBiquadFilter();
  echoTone.type = "lowpass";
  echoTone.frequency.value = 3000;
  echoBus.connect(echoTone);
  echoTone.connect(echoFb);
  echoFb.connect(echoBus);
  echoTone.connect(dest);

  const reverbBus = ctx.createConvolver();
  reverbBus.buffer = createReverbImpulse(ctx, 2.2, 2.4);
  const reverbOut = ctx.createGain();
  reverbOut.gain.value = 0.85;
  reverbBus.connect(reverbOut);
  reverbOut.connect(dest);

  return { delayBus, echoBus, reverbBus };
}

function connectChannelFxChain(
  ctx: BaseAudioContext,
  input: AudioNode,
  fx: ChannelFx,
  dest: AudioNode,
  buses: FxBuses
): void {
  const preGain = ctx.createGain();
  preGain.gain.value = clamp(fx.gain, 0, 2);

  const drive = ctx.createWaveShaper();
  drive.oversample = "2x";
  drive.curve = makeDriveCurve(fx.drive);

  const lowEq = ctx.createBiquadFilter();
  lowEq.type = "lowshelf";
  lowEq.frequency.value = 250;
  lowEq.gain.value = clamp(fx.low, -12, 12);

  const midEq = ctx.createBiquadFilter();
  midEq.type = "peaking";
  midEq.frequency.value = 1000;
  midEq.Q.value = 1.0;
  midEq.gain.value = clamp(fx.mid, -12, 12);

  const highEq = ctx.createBiquadFilter();
  highEq.type = "highshelf";
  highEq.frequency.value = 4000;
  highEq.gain.value = clamp(fx.high, -12, 12);

  const panner = ctx.createStereoPanner();
  panner.pan.value = clamp(fx.pan, -1, 1);

  input.connect(preGain);
  preGain.connect(drive);
  drive.connect(lowEq);
  lowEq.connect(midEq);
  midEq.connect(highEq);
  highEq.connect(panner);
  panner.connect(dest);

  if (fx.delay > 0.005) {
    const g = ctx.createGain();
    g.gain.value = clamp(fx.delay, 0, 1);
    panner.connect(g);
    g.connect(buses.delayBus);
  }
  if (fx.reverb > 0.005) {
    const g = ctx.createGain();
    g.gain.value = clamp(fx.reverb, 0, 1);
    panner.connect(g);
    g.connect(buses.reverbBus);
  }
  if (fx.echo > 0.005) {
    const g = ctx.createGain();
    g.gain.value = clamp(fx.echo, 0, 1);
    panner.connect(g);
    g.connect(buses.echoBus);
  }
}

/**
 * Schedules Bed + Voice onto either a live AudioContext or an OfflineAudioContext.
 */
export function scheduleMixGraph(
  ctx: BaseAudioContext,
  dest: AudioNode,
  params: MixRenderParams,
  startTime: number
): { sources: AudioBufferSourceNode[]; totalDur: number } {
  const sources: AudioBufferSourceNode[] = [];
  const totalDur = computeMixDuration(params);
  if (totalDur <= 0) return { sources, totalDur: 0 };

  const buses = createFxBuses(ctx, dest);

  const voiceDur = params.voiceBuffer
    ? Math.max(0.1, params.trimEndSec - params.trimStartSec)
    : 0;

  // --- Channel A: Soundbed ---
  if (params.bedBuffer) {
    const bedSrc = ctx.createBufferSource();
    bedSrc.buffer = params.bedBuffer;
    bedSrc.loop = params.loopBed;

    const bedGain = ctx.createGain();
    const baseVol = clamp(params.bedVolume, 0, 1.5);
    const fadeInSec = Math.min(totalDur * 0.45, Math.max(0, params.fadeInMs / 1000));
    const fadeOutSec = Math.min(totalDur * 0.45, Math.max(0, params.fadeOutMs / 1000));

    // Envelope for fades + auto-ducking
    const duckRatio = params.autoDuck && params.voiceBuffer
      ? Math.pow(10, clamp(params.duckDb, -24, 0) / 20)
      : 1;
    const duckedVol = baseVol * duckRatio;

    if (fadeInSec > 0.01) {
      bedGain.gain.setValueAtTime(1e-4, startTime);
      bedGain.gain.linearRampToValueAtTime(baseVol, startTime + fadeInSec);
    } else {
      bedGain.gain.setValueAtTime(baseVol, startTime);
    }

    if (params.autoDuck && params.voiceBuffer && voiceDur > 0) {
      const voiceStart = startTime + params.leadInSec;
      const voiceEnd = voiceStart + voiceDur;
      const attack = 0.15;
      const release = 0.6;

      // Hold baseVol up to voiceStart (after fade-in completes)
      const holdTime = Math.max(startTime + fadeInSec, voiceStart);
      bedGain.gain.setValueAtTime(baseVol, holdTime);
      bedGain.gain.linearRampToValueAtTime(duckedVol, holdTime + attack);

      const releaseStart = Math.max(holdTime + attack, voiceEnd);
      bedGain.gain.setValueAtTime(duckedVol, releaseStart);
      if (releaseStart + release < startTime + totalDur - fadeOutSec) {
        bedGain.gain.linearRampToValueAtTime(baseVol, releaseStart + release);
      }
    }

    if (fadeOutSec > 0.01) {
      const fadeOutStart = Math.max(startTime + fadeInSec, startTime + totalDur - fadeOutSec);
      const preFadeVol =
        params.autoDuck && params.voiceBuffer && fadeOutStart <= startTime + params.leadInSec + voiceDur + 0.6
          ? duckedVol
          : baseVol;
      bedGain.gain.setValueAtTime(preFadeVol, fadeOutStart);
      bedGain.gain.linearRampToValueAtTime(0, startTime + totalDur);
    }

    bedSrc.connect(bedGain);
    connectChannelFxChain(ctx, bedGain, params.bedFx, dest, buses);
    bedSrc.start(startTime, 0, totalDur);
    sources.push(bedSrc);
  }

  // --- Channel B: Narrative / Voice ---
  if (params.voiceBuffer && voiceDur > 0) {
    const voiceSrc = ctx.createBufferSource();
    voiceSrc.buffer = params.voiceBuffer;

    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(clamp(params.voiceVolume, 0, 1.5), startTime);

    let tailNode: AudioNode = voiceSrc;
    if (params.voiceClarity) {
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 80;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 12;
      comp.ratio.value = 3;
      comp.attack.value = 0.01;
      comp.release.value = 0.2;

      tailNode.connect(hp);
      hp.connect(comp);
      tailNode = comp;
    }

    tailNode.connect(voiceGain);
    connectChannelFxChain(ctx, voiceGain, params.voiceFx, dest, buses);

    const safeOffset = clamp(params.trimStartSec, 0, Math.max(0, params.voiceBuffer.duration - 0.05));
    const safeDur = Math.min(voiceDur, params.voiceBuffer.duration - safeOffset);
    if (safeDur > 0.01) {
      voiceSrc.start(startTime + params.leadInSec, safeOffset, safeDur);
      sources.push(voiceSrc);
    }
  }

  return { sources, totalDur };
}

/**
 * Renders the 2-channel mix offline and encodes a 16-bit PCM WAV file.
 */
export async function renderMixToWav(params: MixRenderParams): Promise<ArrayBuffer> {
  const totalDur = computeMixDuration(params);
  if (totalDur <= 0) {
    throw new Error("Nothing to render — select a soundbed or record a narrative first.");
  }

  const sampleRate = 44100;
  const length = Math.ceil(totalDur * sampleRate);
  const offline = new OfflineAudioContext(2, length, sampleRate);

  // Soft limiter at master output to prevent digital clipping
  const limiter = offline.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.05;
  limiter.connect(offline.destination);

  scheduleMixGraph(offline, limiter, params, 0);
  const rendered = await offline.startRendering();
  return encodeWav(rendered);
}

/**
 * Pure TypeScript 16-bit PCM RIFF/WAV encoder (zero dependencies).
 */
export function encodeWav(buffer: AudioBuffer): ArrayBuffer {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // BitsPerSample
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = clamp(channels[c][i], -1, 1);
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return out;
}
