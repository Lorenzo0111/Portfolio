/** Width in px of one column of a surface's snow heightmap */
const COLUMN = 4;
/** Narrower elements (dots, icons) don't hold snow */
const MIN_WIDTH = 36;
/** Anything lower than this is a line rather than a box */
const THIN = 8;
/** Steepest slope snow can hold before it slides, in px per px */
const REPOSE = 0.9;
/** How fast snow builds up on surfaces that are out of view, in px/s */
const OFFSCREEN_RATE = 0.2;

export interface Surface {
  /** null for the floor at the bottom of the viewport */
  el: HTMLElement | null;
  /** Stays in place while the page scrolls and covers what's behind it */
  fixed: boolean;
  /** Has a body that snowballs can hit, not just a line on top */
  solid: boolean;
  nested: boolean;
  /** Nearest ancestor that clips its content */
  clip: HTMLElement | null;
  radius: number;

  left: number;
  top: number;
  width: number;
  height: number;
  /** Rotation in radians around the centre */
  angle: number;
  opacity: number;
  /** Eased opacity the snow is drawn with */
  alpha: number;
  visible: boolean;
  covered: boolean;

  /** Snow height, resting line (rounded corners) and max height per column */
  snow: Float32Array;
  base: Float32Array;
  cap: Float32Array;
  settled: boolean;
  spill: [number, number];
  lastSeen: number;
}

export const columnWidth = (s: Surface) => s.width / s.snow.length;

/** Whether falling things can currently touch the surface */
export const isActive = (s: Surface) =>
  s.visible && s.opacity > 0.3 && Math.abs(s.angle) < 0.02;

/** Y of the top of the snow at x, or null when x is not over the surface */
export function topAt(s: Surface, x: number) {
  if (x < s.left || x >= s.left + s.width) return null;
  const i = Math.min(
    s.snow.length - 1,
    Math.floor((x - s.left) / columnWidth(s)),
  );
  return s.top + s.base[i] - s.snow[i];
}

function createSurface(
  el: HTMLElement | null,
  options: Partial<Surface>,
  now: number,
): Surface {
  return {
    el,
    fixed: false,
    solid: true,
    nested: false,
    clip: null,
    radius: 0,
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    angle: 0,
    opacity: 1,
    alpha: 0,
    visible: false,
    covered: false,
    snow: new Float32Array(0),
    base: new Float32Array(0),
    cap: new Float32Array(0),
    settled: true,
    spill: [0, 0],
    lastSeen: now,
    ...options,
  };
}

function maxSnow(s: Surface) {
  if (!s.el) return s.width < 640 ? 20 : 34;
  // Labels sit right above form fields, and tabs above dividers: keep them readable
  if (s.el.matches("input, textarea, select")) return 4;
  const limit = s.height < THIN ? 8 : 18;
  return Math.min(limit, 4 + s.width * 0.06) * (s.nested ? 0.6 : 1);
}

/** Sizes the heightmap, stretching the snow that's already there */
function layoutColumns(s: Surface) {
  const count = Math.max(2, Math.round(s.width / COLUMN));
  const previous = s.snow;
  s.snow = new Float32Array(count);
  s.base = new Float32Array(count);
  s.cap = new Float32Array(count);

  const max = maxSnow(s);
  const radius = Math.min(s.radius, s.width / 2, s.height / 2);
  const phase = Math.random() * 100;

  for (let i = 0; i < count; i++) {
    if (previous.length)
      s.snow[i] = previous[Math.floor((i / count) * previous.length)];

    const x = ((i + 0.5) / count) * s.width;
    const edge = radius - Math.min(x, s.width - x);
    if (edge > 0) s.base[i] = radius - Math.sqrt(radius ** 2 - edge ** 2);

    // Gentle drifts instead of a flat slab, and nothing on steep corners
    const drift =
      0.78 +
      0.14 * Math.sin(phase + x * 0.021) +
      0.08 * Math.sin(phase * 2 + x * 0.067);
    s.cap[i] = edge > radius * 0.7 ? 0 : max * drift;
  }
  s.settled = false;
}

const isTransparent = (color: string) =>
  color === "transparent" || /[,/]\s*0(\.0+)?\)$/.test(color);

function classify(style: CSSStyleDeclaration) {
  if (style.display === "inline" || style.display === "contents") return null;
  const clipsText = style.backgroundClip === "text";
  const filled =
    !clipsText &&
    (!isTransparent(style.backgroundColor) || style.backgroundImage !== "none");
  const border = (side: "Top" | "Left") =>
    parseFloat(style[`border${side}Width`]) > 0 &&
    style[`border${side}Style`] !== "none" &&
    !isTransparent(style[`border${side}Color`]);

  if (filled) return { solid: true };
  return border("Top") ? { solid: border("Left") } : null;
}

/** Cumulative opacity and rotation, including every ancestor */
function inspect(el: HTMLElement) {
  let opacity = 1;
  let angle = 0;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (node === el && style.visibility === "hidden") opacity = 0;
    opacity *= parseFloat(style.opacity);
    if (style.transform !== "none") {
      const matrix = new DOMMatrixReadOnly(style.transform);
      angle += Math.atan2(matrix.b, matrix.a);
    }
  }
  return { opacity, angle };
}

/**
 * Finds everything on the page that snow can rest on by looking at what's
 * painted: any box with a background or a top border counts. Opt an element
 * and its children out with `data-snow="off"`.
 */
export class Surfaces {
  list: Surface[] = [];
  readonly floor: Surface;
  private byElement = new Map<HTMLElement, Surface>();
  private frame = 0;

  constructor() {
    this.floor = createSurface(null, { fixed: true, alpha: 1 }, 0);
  }

  scan(now: number) {
    const found = new Map<HTMLElement, Surface>();
    const removed: Surface[] = [];
    for (const [el, surface] of this.byElement)
      if (!el.isConnected) removed.push(surface);

    const visit = (
      el: Element,
      parent: Surface | null,
      fixed: boolean,
      clip: HTMLElement | null,
    ) => {
      if (!(el instanceof HTMLElement) || el.dataset.snow === "off") return;
      const style = getComputedStyle(el);
      if (style.display === "none") return;
      fixed ||= style.position === "fixed";

      let surface = parent;
      const kind = classify(style);
      if (kind) {
        const rect = el.getBoundingClientRect();
        const pr = parent?.el?.getBoundingClientRect();
        // Layers filling their parent share its top edge, count them once
        const duplicate =
          pr &&
          Math.abs(rect.top - pr.top) < 6 &&
          (rect.width > pr.width * 0.7 || pr.height < THIN);

        if (!duplicate && (rect.width >= MIN_WIDTH || !rect.width)) {
          const options = {
            ...kind,
            fixed,
            clip,
            nested: !!parent,
            radius: parseFloat(style.borderTopLeftRadius) || 0,
          };
          surface =
            this.byElement.get(el) ??
            this.inherit(removed, rect, el) ??
            createSurface(el, options, now);
          Object.assign(surface, options);
          found.set(el, surface);
        }
      }

      // Overlays (chat, consent) only get snow on top, their content is clean
      if (fixed && surface) return;
      if (style.overflowY !== "visible" && el !== document.body) clip = el;
      for (const child of el.children) visit(child, surface, fixed, clip);
    };

    for (const child of document.body.children) visit(child, null, false, null);
    this.byElement = found;
    // Fixed ones last, so they are drawn on top
    this.list = [
      ...[...found.values()].sort((a, b) => Number(a.fixed) - Number(b.fixed)),
      this.floor,
    ];
  }

  /** Keeps the snow when React swaps an element for one in the same place */
  private inherit(removed: Surface[], rect: DOMRect, el: HTMLElement) {
    const i = removed.findIndex(
      (s) =>
        s.snow.length > 0 &&
        Math.abs(s.left - rect.left) < 8 &&
        Math.abs(s.top - rect.top) < 8 &&
        Math.abs(s.width - rect.width) < 8,
    );
    if (i < 0) return null;
    const [surface] = removed.splice(i, 1);
    surface.el = el;
    return surface;
  }

  /** Another surface (e.g. the front card of a deck) hides the top edge */
  private isCovered(s: Surface) {
    if (!s.el || s.fixed) return false;
    const stack = document.elementsFromPoint(s.left + s.width / 2, s.top + 2);
    for (const hit of stack) {
      if (hit.contains(s.el) || s.el.contains(hit)) return false;
      const surface = this.byElement.get(hit as HTMLElement);
      if (surface && surface.opacity > 0.3) return true;
    }
    return false;
  }

  /** Follows the elements around: scrolling, animations, fades */
  measure(now: number, viewWidth: number, viewHeight: number) {
    this.frame++;

    this.list.forEach((s, index) => {
      if (!s.el) {
        const resized = s.width !== viewWidth;
        Object.assign(s, {
          left: 0,
          top: viewHeight,
          width: viewWidth,
          height: 100,
          visible: true,
        });
        if (resized) layoutColumns(s);
        return;
      }

      const rect = s.el.getBoundingClientRect();
      const clip = s.clip?.getBoundingClientRect();
      const inView =
        rect.width >= MIN_WIDTH &&
        rect.bottom > 0 &&
        rect.top < viewHeight + 40 &&
        rect.right > 0 &&
        rect.left < viewWidth &&
        (!clip || (rect.top >= clip.top - 1 && rect.top < clip.bottom));

      if (!inView) {
        s.visible = false;
        s.alpha = 0;
        return;
      }

      const { offsetWidth, offsetHeight } = s.el;
      const transformed =
        Math.abs(rect.width - offsetWidth) > 1.5 ||
        Math.abs(rect.height - offsetHeight) > 1.5;
      const appeared = !s.visible;
      s.visible = true;

      // Reading styles is the expensive part, so take turns unless it's moving
      const refresh = appeared || (this.frame + index) % 6 === 0;
      if (refresh || transformed || s.angle) {
        const { opacity, angle } = inspect(s.el);
        s.opacity = opacity;
        s.angle = Math.abs(angle) < 0.005 ? 0 : angle;
      }

      // The bounding box of a rotated element is bigger than the element
      s.width = s.angle ? offsetWidth : rect.width;
      s.height = s.angle ? offsetHeight : rect.height;
      s.left = rect.left + (rect.width - s.width) / 2;
      s.top = rect.top + (rect.height - s.height) / 2;

      if (refresh) s.covered = this.isCovered(s);
      if (s.covered) s.opacity = 0;

      const expected = s.width / COLUMN;
      if (Math.abs(s.snow.length - expected) > Math.max(2, expected * 0.15))
        layoutColumns(s);

      if (appeared) {
        const gain = (now - s.lastSeen) * OFFSCREEN_RATE;
        for (let i = 0; i < s.snow.length; i++)
          s.snow[i] = Math.max(s.snow[i], Math.min(s.cap[i], s.snow[i] + gain));
        s.settled = false;
      }
      s.lastSeen = now;
      s.alpha += (s.opacity - s.alpha) * (appeared ? 1 : 0.35);
    });
  }
}

/** Adds snow around x, letting it pile up to `headroom` px above the cap */
export function deposit(
  s: Surface,
  x: number,
  volume: number,
  spread: number,
  headroom: number,
) {
  const w = columnWidth(s);
  const from = Math.max(0, Math.floor((x - spread - s.left) / w));
  const to = Math.min(
    s.snow.length - 1,
    Math.floor((x + spread - s.left) / w),
  );
  const weight = (i: number) =>
    Math.max(0.05, 1 - (Math.abs(s.left + (i + 0.5) * w - x) / spread) ** 2);

  let total = 0;
  for (let i = from; i <= to; i++) total += weight(i);
  if (!total) return;

  for (let i = from; i <= to; i++) {
    const next = s.snow[i] + (volume * weight(i)) / total / w;
    s.snow[i] = Math.max(s.snow[i], Math.min(next, s.cap[i] + headroom));
  }
  s.settled = false;
}

/** Cuts a circle out of the snow and returns how much was removed */
export function carve(s: Surface, x: number, y: number, radius: number) {
  if (
    !isActive(s) ||
    x + radius < s.left ||
    x - radius > s.left + s.width ||
    y + radius < s.top - 90 ||
    y - radius > s.top + s.radius
  )
    return 0;

  const w = columnWidth(s);
  const from = Math.max(0, Math.floor((x - radius - s.left) / w));
  const to = Math.min(
    s.snow.length - 1,
    Math.floor((x + radius - s.left) / w),
  );
  let volume = 0;
  for (let i = from; i <= to; i++) {
    const dx = s.left + (i + 0.5) * w - x;
    if (Math.abs(dx) >= radius || !s.snow[i]) continue;
    const half = Math.sqrt(radius ** 2 - dx ** 2);
    const bottom = s.top + s.base[i];
    const cut =
      Math.min(bottom, y + half) - Math.max(bottom - s.snow[i], y - half);
    if (cut <= 0) continue;
    s.snow[i] = Math.max(0, s.snow[i] - cut);
    volume += cut * w;
  }
  if (volume) s.settled = false;
  return volume;
}

/** Lets steep snow slide down; what falls off an edge is handed to `onSpill` */
export function settle(
  s: Surface,
  onSpill: (x: number, y: number, volume: number, dir: 1 | -1) => void,
) {
  if (s.settled || !s.visible) return;
  const { snow, base } = s;
  const w = columnWidth(s);
  const limit = REPOSE * w;
  const last = snow.length - 1;
  let moved = 0;

  const slide = (from: number, to: number) => {
    const excess = snow[from] - base[from] - (snow[to] - base[to]) - limit;
    if (excess <= 0) return;
    const amount = Math.min(excess * 0.4, snow[from]);
    snow[from] -= amount;
    snow[to] += amount;
    moved = Math.max(moved, amount);
  };

  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < last; i++) {
      slide(i, i + 1);
      slide(i + 1, i);
    }
    if (!s.el) continue;
    [0, last].forEach((i, side) => {
      const amount = (snow[i] - limit) * 0.3;
      if (amount <= 0) return;
      snow[i] -= amount;
      s.spill[side] += amount * w;
      moved = Math.max(moved, amount);
    });
  }

  s.spill.forEach((volume, side) => {
    if (volume < 24) return;
    s.spill[side] = 0;
    onSpill(
      side ? s.left + s.width + 3 : s.left - 3,
      s.top + base[side ? last : 0],
      volume,
      side ? 1 : -1,
    );
  });
  s.settled = moved < 0.01;
}
