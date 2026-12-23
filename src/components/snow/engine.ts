import {
  carve,
  columnWidth,
  deposit,
  isActive,
  settle,
  Surface,
  Surfaces,
  topAt,
} from "./surfaces";

const GRAVITY = 1500;
const MAX_THROW_SPEED = 2200;
const MAX_BALL_RADIUS = 24;
/** How close to the snow a press must be to pick some up */
const GRAB_RADIUS = 28;
/** Snow needed to form a ball, in px² */
const MIN_BALL_VOLUME = 40;
const BRUSH_RADIUS = 14;
const MAX_CLUMPS = 350;
/** How much higher than fallen flakes other snow can pile up, in px */
const LOOSE_HEADROOM = 2;
const BALL_HEADROOM = 60;

/** Pressing these does their own thing instead of picking up snow */
const INTERACTIVE =
  "a, button, input, textarea, select, label, summary, [role=button], [contenteditable], [data-snow-grab=off]";

interface Flake {
  x: number;
  y: number;
  r: number;
  speed: number;
  phase: number;
}

/** Loose snow; without volume it's just powder that fades away */
interface Clump {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  volume: number;
  life: number;
}

interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  volume: number;
}

const random = (min: number, max: number) => min + Math.random() * (max - min);
const ballRadius = (volume: number) =>
  Math.min(MAX_BALL_RADIUS, Math.max(5, Math.sqrt(volume / Math.PI)));
const MAX_BALL_VOLUME = Math.PI * MAX_BALL_RADIUS ** 2;

export function startSnow(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const root = document.documentElement;
  const listeners = new AbortController();
  const surfaces = new Surfaces();
  let width = 0;
  let height = 0;
  let flakes: Flake[] = [];
  let clumps: Clump[] = [];
  let balls: Ball[] = [];
  let held: Ball | null = null;

  let frame = 0;
  let last = 0;
  // Seconds of snowfall, which stops while the tab is in the background
  let time = 0;
  let scroll = window.scrollY;
  let needsScan = true;
  let lastScan = -1;

  const pointer = { x: -999, y: -999, moved: false, free: false };
  let trail: { x: number; y: number; t: number }[] = [];
  const brush = { x: -999, y: -999 };

  /* ---------- Setup ---------- */

  const createFlake = (y: number): Flake => {
    const r = random(0.9, 3);
    return {
      x: random(-20, width + 20),
      y,
      r,
      speed: 28 + r * 20 + random(0, 14),
      phase: random(0, Math.PI * 2),
    };
  };

  const resize = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const first = !width;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    const count = Math.min(220, Math.round((width * height) / 7000));
    flakes = flakes.slice(0, count);
    // The first flakes come in from above instead of popping up mid-air
    while (flakes.length < count)
      flakes.push(createFlake(random(first ? -height : 0, first ? 0 : height)));
    needsScan = true;
  };

  /* ---------- Loose snow ---------- */

  const addClump = (
    x: number,
    y: number,
    vx: number,
    vy: number,
    volume: number,
  ) => {
    if (clumps.length >= MAX_CLUMPS) return;
    clumps.push({
      x,
      y,
      vx,
      vy,
      volume,
      r: volume ? Math.min(6, Math.max(1.2, Math.sqrt(volume / 3))) : random(0.6, 1.8),
      life: volume ? 8 : random(0.3, 0.8),
    });
  };

  const puff = (x: number, y: number, amount: number, power: number) => {
    for (let i = 0; i < amount; i++)
      addClump(
        x,
        y,
        random(-power, power),
        random(-power, power * 0.3),
        0,
      );
  };

  const onSpill = (x: number, y: number, volume: number, dir: 1 | -1) =>
    addClump(x, y, dir * random(5, 30), random(0, 20), volume);

  /** Breaks a ball that hit something it can't rest on; the bits fall down */
  const burst = (ball: Ball, nx: number, ny: number) => {
    const pieces = Math.min(16, 5 + Math.round(ball.volume / 90));
    for (let i = 0; i < pieces; i++)
      addClump(
        ball.x + nx * 4,
        ball.y + ny * 4,
        nx * random(20, 160) + random(-70, 70),
        ny * random(20, 100) + random(-90, 40),
        ball.volume / pieces,
      );
    puff(ball.x, ball.y, 14, 160);
  };

  /* ---------- Simulation ---------- */

  const coveredByOverlay = (s: Surface, x: number, y: number) =>
    !s.fixed &&
    surfaces.list.some(
      (o) =>
        o.fixed &&
        o.el &&
        isActive(o) &&
        x > o.left &&
        x < o.left + o.width &&
        y > o.top &&
        y < o.top + o.height,
    );

  /** The highest surface crossed while falling from y0 to y1 */
  const landing = (x: number, y0: number, y1: number) => {
    let best: Surface | null = null;
    let bestTop = Infinity;
    for (const s of surfaces.list) {
      if (!isActive(s)) continue;
      const top = topAt(s, x);
      if (top === null || y0 > top + 3 || y1 < top || top >= bestTop) continue;
      if (coveredByOverlay(s, x, top)) continue;
      best = s;
      bestTop = top;
    }
    return best;
  };

  const stepFlakes = (dt: number, scrolled: number) => {
    const wind = Math.sin(time * 0.13) * 14 + Math.sin(time * 0.31) * 7;
    for (const flake of flakes) {
      flake.y -= scrolled;
      const y0 = flake.y;
      flake.y += flake.speed * dt;
      flake.x +=
        (wind * (flake.r / 2) + Math.sin(time * 1.1 + flake.phase) * 13) * dt;

      if (flake.x < -25) flake.x = width + 20;
      else if (flake.x > width + 25) flake.x = -20;

      const surface = scrolled ? null : landing(flake.x, y0, flake.y);
      if (surface) {
        deposit(surface, flake.x, flake.r * 15, 11, 0);
        Object.assign(flake, createFlake(random(-30, -5)));
      } else if (flake.y > height + 10) {
        Object.assign(flake, createFlake(scrolled < 0 ? random(-10, 60) : -10));
      } else if (scrolled > 0 && flake.y < -10) {
        // Scrolled off the top, come back where new content is showing up
        Object.assign(
          flake,
          createFlake(height - random(0, Math.min(scrolled, height))),
        );
      }
    }
  };

  const stepClumps = (dt: number, scrolled: number) => {
    clumps = clumps.filter((c) => {
      c.y -= scrolled;
      c.life -= dt;
      c.vy += GRAVITY * (c.volume ? 0.5 : 0.12) * dt;
      c.vx *= 1 - 1.2 * dt;
      const y0 = c.y;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      if (c.life <= 0 || c.x < -40 || c.x > width + 40 || c.y > height + 60)
        return false;
      if (!c.volume || c.vy <= 0) return true;

      const surface = landing(c.x, y0, c.y);
      if (!surface) return true;
      deposit(surface, c.x, c.volume, 7 + c.r, LOOSE_HEADROOM);
      return false;
    });
  };

  const inside = (s: Surface, x: number, y: number) =>
    x > s.left && x < s.left + s.width && y > s.top && y < s.top + s.height;

  /** Moves a ball a few px; returns true once it hit something */
  const moveBall = (ball: Ball, dx: number, dy: number) => {
    const x0 = ball.x;
    const y0 = ball.y;
    const foot = ballRadius(ball.volume) * 0.5;
    ball.x += dx;
    ball.y += dy;

    if (dy > 0) {
      const surface = landing(ball.x, y0 + foot, ball.y + foot);
      if (surface) {
        const r = ballRadius(ball.volume);
        deposit(surface, ball.x, ball.volume, r * 1.5, BALL_HEADROOM);
        puff(ball.x, ball.y, 10, 60 + Math.min(120, ball.vy * 0.1));
        return true;
      }
    }

    for (const s of surfaces.list) {
      // Balls thrown from within a box can leave it freely
      if (!s.solid || !s.el || s.height < 10 || !isActive(s)) continue;
      if (inside(s, x0, y0) || !inside(s, ball.x, ball.y)) continue;
      if (coveredByOverlay(s, ball.x, ball.y)) continue;
      // Skimmed the edge from above, the next step down lands on it
      if (y0 <= s.top) continue;

      const side = x0 <= s.left ? -1 : x0 >= s.left + s.width ? 1 : 0;
      ball.x = x0;
      ball.y = y0;
      burst(ball, side, side ? 0 : 1);
      return true;
    }

    if (ball.x < 0 || ball.x > width) {
      const side = ball.x < 0 ? 1 : -1;
      ball.x = Math.min(width - 1, Math.max(1, ball.x));
      burst(ball, side, 0);
      return true;
    }
    return ball.y > height + 100;
  };

  const stepBalls = (dt: number, scrolled: number) => {
    balls = balls.filter((ball) => {
      ball.y -= scrolled;
      ball.vy += GRAVITY * dt;
      const dx = ball.vx * dt;
      const dy = ball.vy * dt;
      // Short steps, so fast balls can't jump over thin surfaces
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 5));
      for (let i = 0; i < steps; i++)
        if (moveBall(ball, dx / steps, dy / steps)) return false;
      if (Math.random() < 0.4) puff(ball.x, ball.y, 1, 20);
      return true;
    });
  };

  const carveAll = (x: number, y: number, radius: number) => {
    let volume = 0;
    for (const s of surfaces.list)
      if (!coveredByOverlay(s, x, y)) volume += carve(s, x, y, radius);
    return volume;
  };

  const hasSnowNear = (x: number, y: number) =>
    surfaces.list.some((s) => {
      if (!isActive(s) || coveredByOverlay(s, x, y)) return false;
      const w = columnWidth(s);
      for (let i = 0; i < s.snow.length; i++) {
        if (s.snow[i] < 2) continue;
        const dx = s.left + (i + 0.5) * w - x;
        const bottom = s.top + s.base[i];
        const dy = y - Math.min(bottom, Math.max(bottom - s.snow[i], y));
        if (Math.hypot(dx, dy) < GRAB_RADIUS * 0.8) return true;
      }
      return false;
    });

  const stepPointer = (dt: number) => {
    if (held) {
      held.x = pointer.x;
      held.y = pointer.y;
      if (held.volume < MAX_BALL_VOLUME)
        held.volume = Math.min(
          MAX_BALL_VOLUME,
          held.volume +
            carveAll(held.x, held.y, ballRadius(held.volume) + 7),
        );
    } else if (pointer.moved && brush.x > -900) {
      const dx = pointer.x - brush.x;
      const dy = pointer.y - brush.y;
      const distance = Math.hypot(dx, dy);
      const speed = distance / Math.max(dt, 0.008);
      // Slow movements are gentle, so you can reach the snow to pick it up
      const radius = BRUSH_RADIUS * Math.min(1, Math.max(0, speed - 80) / 400);
      if (radius > 2) {
        const steps = Math.min(120, Math.ceil(distance / 6));
        const push = Math.min(speed, 900) * 0.28;
        for (let i = 1; i <= steps; i++) {
          const x = brush.x + (dx * i) / steps;
          const y = brush.y + (dy * i) / steps;
          const volume = carveAll(x, y, radius);
          if (volume < 1) continue;
          const vx = (dx / distance) * push;
          const vy = (dy / distance) * push;
          // Part of it is thrown around, the rest turns into powder
          addClump(
            x,
            y,
            vx + random(-30, 30),
            Math.min(vy, 0) - random(40, 130),
            volume * 0.35,
          );
          addClump(x, y, vx + random(-50, 50), vy - random(10, 90), 0);
        }
      }
    }

    if (pointer.moved) {
      root.style.cursor = held
        ? "grabbing"
        : pointer.free && hasSnowNear(pointer.x, pointer.y)
          ? "grab"
          : "";
    }
    brush.x = pointer.x;
    brush.y = pointer.y;
    pointer.moved = false;
  };

  /* ---------- Drawing ---------- */

  const drawSurface = (s: Surface) => {
    const { snow, base } = s;
    let max = 0;
    for (const h of snow) max = Math.max(max, h);
    if (max < 0.4 || s.alpha < 0.02) return;

    ctx.save();
    ctx.globalAlpha = Math.min(1, s.alpha);
    ctx.translate(s.left + s.width / 2, s.top + s.height / 2);
    ctx.rotate(s.angle);
    ctx.translate(-s.width / 2, -s.height / 2);

    const w = columnWidth(s);
    const end = snow.length - 1;
    ctx.beginPath();
    ctx.moveTo(0, base[0] + Math.min(1.5, snow[0]));
    ctx.lineTo(0, base[0] - snow[0] * 0.5);
    for (let i = 0; i < end; i++) {
      const y = base[i] - snow[i];
      const next = base[i + 1] - snow[i + 1];
      ctx.quadraticCurveTo((i + 0.5) * w, y, (i + 1) * w, (y + next) / 2);
    }
    ctx.lineTo(s.width, base[end] - snow[end] * 0.5);
    // Overlap the edge a little so the snow looks like it's sitting on it
    for (let i = end; i >= 0; i--)
      ctx.lineTo((i + 0.5) * w, base[i] + Math.min(1.5, snow[i]));
    ctx.closePath();

    const shade = ctx.createLinearGradient(0, -max, 0, 3);
    shade.addColorStop(0, "#ffffff");
    shade.addColorStop(0.45, "#eef4fc");
    shade.addColorStop(1, "#b9cbe2");
    ctx.fillStyle = shade;
    ctx.fill();
    ctx.restore();
  };

  const drawBall = (ball: Ball) => {
    const r = ballRadius(ball.volume);
    const shade = ctx.createRadialGradient(
      ball.x - r * 0.35,
      ball.y - r * 0.4,
      r * 0.1,
      ball.x,
      ball.y,
      r,
    );
    shade.addColorStop(0, "#ffffff");
    shade.addColorStop(0.6, "#e8f0fa");
    shade.addColorStop(1, "#a9bfda");
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, r, 0, Math.PI * 2);
    ctx.fill();
  };

  const draw = () => {
    ctx.clearRect(0, 0, width, height);

    // Snow on the page must not show through overlays in front of it
    ctx.save();
    ctx.beginPath();
    for (const s of surfaces.list) {
      if (!s.fixed || !s.el || !isActive(s)) continue;
      const hole = new Path2D();
      hole.rect(0, 0, width, height);
      hole.roundRect(s.left, s.top, s.width, s.height, s.radius);
      ctx.clip(hole, "evenodd");
    }
    for (const s of surfaces.list) if (!s.fixed && s.visible) drawSurface(s);
    ctx.restore();
    for (const s of surfaces.list) if (s.fixed && s.visible) drawSurface(s);

    ctx.fillStyle = "#ffffff";
    for (const flake of flakes) {
      ctx.globalAlpha = 0.25 + flake.r * 0.2;
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#eef4fc";
    for (const c of clumps) {
      ctx.globalAlpha = c.volume ? 1 : Math.min(0.9, c.life * 2);
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    balls.forEach(drawBall);
    if (held) drawBall(held);
  };

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(0.04, (now - (last || now)) / 1000);
    last = now;
    time += dt;

    if (needsScan && time - lastScan > 0.25) {
      needsScan = false;
      lastScan = time;
      surfaces.scan(time);
    }
    surfaces.measure(time, width, height);

    // Things in the air belong to the page, so they scroll along with it
    const scrolled = window.scrollY - scroll;
    scroll = window.scrollY;

    stepPointer(dt);
    stepFlakes(dt, scrolled);
    stepClumps(dt, scrolled);
    stepBalls(dt, scrolled);
    for (const s of surfaces.list) settle(s, onSpill);
    draw();
  };

  /* ---------- Input ---------- */

  const release = (thrown: boolean) => {
    if (!held) return;
    const now = performance.now();
    const recent = trail.filter((p) => now - p.t < 90);
    const first = recent[0];
    if (thrown && first) {
      const elapsed = Math.max(0.016, (now - first.t) / 1000);
      const vx = (pointer.x - first.x) / elapsed;
      const vy = (pointer.y - first.y) / elapsed;
      const scale = Math.min(1, MAX_THROW_SPEED / (Math.hypot(vx, vy) || 1));
      held.vx = vx * scale;
      held.vy = vy * scale;
    }
    balls.push(held);
    held = null;
    root.style.cursor = "";
  };

  const isFree = (target: EventTarget | null) =>
    !(target instanceof Element && target.closest(INTERACTIVE));

  const options = { signal: listeners.signal, passive: true };

  window.addEventListener(
    "pointermove",
    (e) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.moved = true;
      pointer.free = e.pointerType !== "touch" && isFree(e.target);
      trail.push({ x: e.clientX, y: e.clientY, t: performance.now() });
      if (trail.length > 40) trail = trail.slice(-20);
    },
    options,
  );

  window.addEventListener(
    "pointerdown",
    (e) => {
      pointer.x = brush.x = e.clientX;
      pointer.y = brush.y = e.clientY;
      // Fingers scroll the page, so picking up snow is for mice and pens
      if (held || e.button !== 0 || e.pointerType === "touch") return;
      if (!isFree(e.target) || !hasSnowNear(e.clientX, e.clientY)) return;

      const volume = carveAll(e.clientX, e.clientY, GRAB_RADIUS);
      if (volume < MIN_BALL_VOLUME) return;
      trail = [];
      held = {
        x: e.clientX,
        y: e.clientY,
        vx: 0,
        vy: 0,
        volume: Math.min(volume, MAX_BALL_VOLUME),
      };
      root.style.cursor = "grabbing";
    },
    options,
  );

  // Don't select text while carrying a snowball
  window.addEventListener("mousedown", (e) => held && e.preventDefault(), {
    signal: listeners.signal,
  });
  window.addEventListener("pointerup", () => release(true), options);
  window.addEventListener("pointercancel", () => release(false), options);
  window.addEventListener("blur", () => release(false), options);
  root.addEventListener(
    "pointerleave",
    () => {
      brush.x = brush.y = pointer.x = pointer.y = -999;
      release(false);
    },
    options,
  );

  const observer = new MutationObserver(() => {
    needsScan = true;
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Not window's resize event: scrollbars coming and going change the size too
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);

  resize();
  frame = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    resizeObserver.disconnect();
    listeners.abort();
    root.style.cursor = "";
  };
}
