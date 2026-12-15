import { clamp } from "./types";

export interface FaderOptions {
  value: number;
  color: string;
  onInput: (val: number) => void;
  onCommit?: (val: number) => void;
}

export function renderVerticalFader(parent: HTMLElement, opts: FaderOptions): void {
  const wrap = parent.createDiv({ cls: "sovsb-fader" });
  const track = wrap.createDiv({ cls: "sovsb-fader-track" });
  const fill = track.createDiv({ cls: "sovsb-fader-fill" });
  const thumb = track.createDiv({ cls: "sovsb-fader-thumb" });

  fill.style.backgroundColor = opts.color;
  thumb.style.borderColor = opts.color;

  let val = clamp(opts.value, 0, 1);

  const sync = () => {
    const pct = (val * 100).toFixed(1) + "%";
    fill.style.height = pct;
    thumb.style.bottom = `calc(${pct} - 6px)`;
  };
  sync();

  const valFromY = (clientY: number) => {
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) return val;
    return clamp((rect.bottom - clientY) / rect.height, 0, 1);
  };

  let dragging = false;

  wrap.addEventListener("pointerdown", (e) => {
    dragging = true;
    wrap.setPointerCapture(e.pointerId);
    val = valFromY(e.clientY);
    sync();
    opts.onInput(val);
    e.preventDefault();
  });

  wrap.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    val = valFromY(e.clientY);
    sync();
    opts.onInput(val);
  });

  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    try {
      wrap.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    opts.onCommit?.(val);
  };

  wrap.addEventListener("pointerup", endDrag);
  wrap.addEventListener("pointercancel", endDrag);

  wrap.addEventListener(
    "wheel",
    (e) => {
      val = clamp(val - Math.sign(e.deltaY) * 0.04, 0, 1);
      sync();
      opts.onInput(val);
      opts.onCommit?.(val);
      e.preventDefault();
    },
    { passive: false }
  );
}
