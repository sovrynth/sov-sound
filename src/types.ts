export interface ChannelColor {
  name: string;
  accent: string;
  mid: string;
  light: string;
}

export const CHANNEL_PALETTE: ChannelColor[] = [
  { name: "Channel 1", accent: "#3b82f6", mid: "#2563eb", light: "#93c5fd" },
  { name: "Channel 2", accent: "#14b8a6", mid: "#0d9488", light: "#5eead4" },
  { name: "Channel 3", accent: "#8b5cf6", mid: "#7c3aed", light: "#c4b5fd" },
  { name: "Effect", accent: "#ef4444", mid: "#dc2626", light: "#fca5a5" },
];

export interface PadRef {
  path: string;
  name: string;
}

export interface Loadout {
  id: string;
  name: string;
  pads: (PadRef | null)[];
  quickPads: (PadRef | null)[];
}

export interface TrackPref {
  loop?: boolean;
  volume?: number; // 0..1
  fadeInMs?: number;
  fadeOutMs?: number;
}

export interface PlaylistDef {
  id: string;
  name: string;
  tracks: string[]; // vault paths
  loop: boolean;
  volume: number; // 0..1
}

export type SceneTransition = "smooth" | "sudden";
export type SceneUnselected = "keep" | "stop";
export type LayoutMode = "split" | "pads" | "ambient" | "recorder";

export interface ChannelFx {
  gain: number;    // 0.0 .. 2.0 (1.0 = unity)
  pan: number;     // -1.0 .. 1.0 (0 = center)
  drive: number;   // 0 .. 1 (0 = clean)
  low: number;     // -12 .. +12 dB
  mid: number;     // -12 .. +12 dB
  high: number;    // -12 .. +12 dB
  delay: number;   // 0 .. 1 wet send (short 180ms slap)
  reverb: number;  // 0 .. 1 wet send (procedural hall)
  echo: number;    // 0 .. 1 wet send (420ms feedback echo)
}

export function defaultChannelFx(): ChannelFx {
  return {
    gain: 1,
    pan: 0,
    drive: 0,
    low: 0,
    mid: 0,
    high: 0,
    delay: 0,
    reverb: 0,
    echo: 0,
  };
}

export interface RecorderPrefs {
  bedVolume: number;
  voiceVolume: number;
  loopBed: boolean;
  leadInSec: number;
  tailSec: number;
  fadeInMs: number;
  fadeOutMs: number;
  monitorBed: boolean;
  voiceClarity: boolean;
  autoDuck: boolean;
  duckDb: number;
  saveSubfolder: string;
  bedFx: ChannelFx;
  voiceFx: ChannelFx;
}

export interface SoundboardData {
  loadouts: Loadout[];
  activeLoadoutId: string;
  autoplay: boolean;
  scene: {
    transition: SceneTransition;
    unselected: SceneUnselected;
  };
  channelNames: string[];
  channelVolumes: number[];
  channelFx: ChannelFx[];
  masterVolume: number;
  ambienceVolume: number;
  rootFolder: string;
  includeRootFiles: boolean;
  extensions: string[];
  defaultFadeInMs: number;
  defaultFadeOutMs: number;
  allowOverlap: boolean;
  exclusivePlayback: boolean;
  layoutMode: LayoutMode;
  activeSubfolder: string; // "" = All
  trackPrefs: Record<string, TrackPref>;
  playlists: PlaylistDef[];
  recorder: RecorderPrefs;
  migratedFromLegacy: boolean;
}

export function emptyPadBank(): (PadRef | null)[] {
  return new Array(12).fill(null);
}

export function normalizePadBank(bank: unknown): (PadRef | null)[] {
  if (!Array.isArray(bank)) return emptyPadBank();
  const out: (PadRef | null)[] = bank.slice(0, 12).map((item) => {
    if (item && typeof item === "object" && typeof (item as PadRef).path === "string") {
      return {
        path: (item as PadRef).path,
        name: typeof (item as PadRef).name === "string" ? (item as PadRef).name : (item as PadRef).path,
      };
    }
    return null;
  });
  while (out.length < 12) out.push(null);
  return out;
}

export function makeId(prefix = "id"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createLoadout(name: string): Loadout {
  return {
    id: makeId("l"),
    name,
    pads: emptyPadBank(),
    quickPads: emptyPadBank(),
  };
}

export const DEFAULT_DATA: SoundboardData = {
  loadouts: [
    {
      id: "default",
      name: "Default",
      pads: emptyPadBank(),
      quickPads: emptyPadBank(),
    },
  ],
  activeLoadoutId: "default",
  autoplay: true,
  scene: {
    transition: "smooth",
    unselected: "keep",
  },
  channelNames: CHANNEL_PALETTE.map((c) => c.name),
  channelVolumes: [0.8, 0.8, 0.8, 0.8],
  channelFx: [defaultChannelFx(), defaultChannelFx(), defaultChannelFx(), defaultChannelFx()],
  masterVolume: 1,
  ambienceVolume: 1,
  rootFolder: "Soundboard",
  includeRootFiles: true,
  extensions: ["mp3", "ogg", "wav", "m4a", "flac", "aac"],
  defaultFadeInMs: 2500,
  defaultFadeOutMs: 2500,
  allowOverlap: true,
  exclusivePlayback: false,
  layoutMode: "split",
  activeSubfolder: "",
  trackPrefs: {},
  playlists: [],
  recorder: {
    bedVolume: 0.75,
    voiceVolume: 1.0,
    loopBed: true,
    leadInSec: 2,
    tailSec: 3,
    fadeInMs: 2000,
    fadeOutMs: 3000,
    monitorBed: true,
    voiceClarity: true,
    autoDuck: true,
    duckDb: -9,
    saveSubfolder: "Narratives",
    bedFx: defaultChannelFx(),
    voiceFx: defaultChannelFx(),
  },
  migratedFromLegacy: false,
};

export function normalizeData(raw: Partial<SoundboardData> | null | undefined): SoundboardData {
  const d: SoundboardData = {
    ...DEFAULT_DATA,
    ...(raw ?? {}),
    scene: {
      ...DEFAULT_DATA.scene,
      ...(raw?.scene ?? {}),
    },
    trackPrefs: { ...(raw?.trackPrefs ?? {}) },
    playlists: Array.isArray(raw?.playlists) ? raw.playlists : [],
    recorder: {
      ...DEFAULT_DATA.recorder,
      ...(raw?.recorder ?? {}),
      bedFx: { ...defaultChannelFx(), ...(raw?.recorder?.bedFx ?? {}) },
      voiceFx: { ...defaultChannelFx(), ...(raw?.recorder?.voiceFx ?? {}) },
    },
    extensions: Array.isArray(raw?.extensions) && raw.extensions.length > 0
      ? raw.extensions
      : [...DEFAULT_DATA.extensions],
  };

  if (!Array.isArray(d.loadouts) || d.loadouts.length === 0) {
    d.loadouts = [{ id: "default", name: "Default", pads: emptyPadBank(), quickPads: emptyPadBank() }];
  }
  for (const l of d.loadouts) {
    l.pads = normalizePadBank(l.pads);
    l.quickPads = normalizePadBank(l.quickPads);
  }
  if (!d.loadouts.some((l) => l.id === d.activeLoadoutId)) {
    d.activeLoadoutId = d.loadouts[0].id;
  }

  if (!Array.isArray(d.channelNames) || d.channelNames.length !== 4) {
    d.channelNames = CHANNEL_PALETTE.map((c) => c.name);
  }
  if (!Array.isArray(d.channelVolumes) || d.channelVolumes.length !== 4) {
    d.channelVolumes = [0.8, 0.8, 0.8, 0.8];
  }
  if (!Array.isArray(d.channelFx) || d.channelFx.length !== 4) {
    d.channelFx = [defaultChannelFx(), defaultChannelFx(), defaultChannelFx(), defaultChannelFx()];
  } else {
    d.channelFx = d.channelFx.map((fx) => ({ ...defaultChannelFx(), ...(fx ?? {}) }));
  }

  return d;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}
