// Canvas artwork. Every scene is drawn from primitives on a fixed grid of marks.
const RED = '#E84D1C', CREAM = '#FCEBD2', AMBER = '#F5B841', GRAPHITE = '#3A3934';
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const mix = (a, b, k) => a + (b - a) * k;
const ease = k => 1 - (1 - clamp(k)) ** 3;
const smooth = (a, b, x) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };
const hash = n => { const x = Math.sin(n * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };

// Runs a scene only while it is on screen. A settled frame is always present.
function stage(canvas, scene, rest = 6) {
  const ctx = canvas.getContext('2d');
  let w = 0, h = 0, t = scene.startAtRest ? rest : 0, last = 0, frame = 0, visible = false;
  const paint = dt => {
    ctx.clearRect(0, 0, w, h);
    scene.draw(ctx, w, h, t, dt);
  };
  const tick = now => {
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 1 / 60);
    last = now;
    t += dt;
    paint(dt);
    frame = requestAnimationFrame(tick);
  };
  const update = () => {
    cancelAnimationFrame(frame);
    last = 0;
    if (reduced.matches) { t = rest; if (w) paint(Infinity); }
    else if (visible && w) frame = requestAnimationFrame(tick);
  };
  new ResizeObserver(() => {
    const box = canvas.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (!box.width || !box.height) return;
    w = Math.round(box.width);
    h = Math.round(box.height);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    scene.size?.(w, h);
    if (!visible || reduced.matches) { const keep = t; t = rest; paint(Infinity); t = keep; }
    else if (scene.startAtRest) paint(0);
    if (visible && !reduced.matches && !frame) update();
  }).observe(canvas);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update(); }).observe(canvas);
  reduced.addEventListener('change', update);
}

// Two halves of one torn receipt. The printed lines and the torn edge match when they meet.
export function receiptWave(canvas) {
  let cols = 0, rows = 0, px = 9, py = 16, big = 3.1, dot = 1.05, now, goal, near;
  const pointer = {x: -1e4, y: 0, force: 0};
  canvas.parentElement.addEventListener('pointermove', e => {
    const box = canvas.getBoundingClientRect();
    pointer.x = e.clientX - box.left;
    pointer.y = e.clientY - box.top;
    pointer.force = 1;
  });
  stage(canvas, {
    size(w, h) {
      const phone = w < 640;
      [px, py, big, dot] = phone ? [6.6, 12, 2.3, .85] : [9, 16, 3.15, 1.1];
      cols = Math.ceil(w / px) + 1;
      rows = Math.ceil(h / py) + 1;
      now = new Float32Array(cols * rows);
      goal = new Float32Array(cols * rows);
      near = new Float32Array(cols * rows);
    },
    draw(ctx, w, h, t, dt) {
      goal.fill(0);
      near.fill(-1e9);
      pointer.force *= dt === Infinity ? 0 : Math.exp(-dt * 1.4);
      const phone = w < 640, intro = ease(t / 2.6);
      const gap = mix(.5, .018 + .044 * (0.5 + 0.5 * Math.cos(t * .42 - 1.6)), intro);
      const U = Math.ceil(cols * 4), V = Math.ceil(rows * 2.4), lines = phone ? 21 : 42;
      for (let i = 0; i <= U; i++) {
        const u = i / U, s = u * 2 - 1, a = Math.abs(s), side = s < 0 ? -1 : 1;
        const wave = u * TAU * (phone ? 1.15 : 1.5) - t * .38;
        const swell = .30 + .70 * smooth(.05, .8, a);
        const twist = 1.16 * Math.sin(wave + .5) * swell;
        const tall = Math.cos(twist), deep = Math.sin(twist);
        const width = h * (phone ? mix(.25, .40, a) : mix(.30, .60, a ** 1.25));
        const cx = (u * 1.16 - .08) * w - Math.sin(wave - .6) * w * .055 * swell + side * gap * w * .5;
        const cy = h * (mix(phone ? .76 : .735, phone ? .62 : .575, smooth(.12, .95, a)) + .10 * swell * Math.cos(wave + .3)) - side * gap * h * .16;
        const lean = .30 + .30 * deep;
        const line = Math.floor(u * lines), inLine = u * lines - line < .46;
        const kind = hash(line * 3.7), blank = kind < .14, rule = kind > .9;
        const nameTo = .30 + .24 * hash(line + 50), sumFrom = .80 - .13 * hash(line + 90);
        const fold = Math.cos(wave + .5) * swell;
        for (let j = 0; j <= V; j++) {
          const v = j / V, tooth = (Math.abs(((v * 4) % 1) * 2 - 1) - .5) * .030;
          const torn = side < 0 ? .5 + tooth - u : u - .5 - tooth;
          if (torn < 0) continue;
          const q = v - .5;
          let x = cx + q * width * lean, y = cy - q * width * tall;
          const dx = x - pointer.x, dy = y - pointer.y, d = Math.hypot(dx, dy);
          if (pointer.force > .02 && d < 240) y += Math.sin(d * .045 - t * 7) * 16 * pointer.force * (1 - d / 240);
          const c = Math.round(x / px), r = Math.round(y / py);
          if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
          const edge = v < .03 || v > .97 || torn < .005;
          const z = q * deep + (edge ? .03 : 0), at = r * cols + c;
          if (z < near[at] - .03) continue;
          const print = inLine && !blank && (rule ? v > .12 && v < .88 : (v > .13 && v < nameTo) || (v > sumFrom && v < .88));
          const shade = fold + q * .7 > .70;
          const ink = edge || (shade ? !print : print);
          if (z > near[at] + .03 && !ink) goal[at] = .5;
          else goal[at] = Math.max(goal[at], ink ? 1 : .5);
          near[at] = Math.max(near[at], z);
        }
      }
      const k = dt === Infinity ? 1 : 1 - Math.exp(-dt * 11);
      ctx.fillStyle = RED;
      ctx.beginPath();
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const at = r * cols + c, target = goal[at] === 1 ? big : goal[at] ? dot : 0;
        now[at] += (target - now[at]) * k;
        if (now[at] < .3) continue;
        const x = c * px, y = r * py;
        ctx.moveTo(x + now[at], y);
        ctx.arc(x, y, now[at], 0, TAU);
      }
      ctx.fill();
    },
  }, 7);
}

// A plate of marks. mark(x, y) returns 0 to 1 and the mark grows with it.
function plate(ctx, w, h, px, py, mark, tone = CREAM) {
  ctx.fillStyle = tone;
  for (let y = py / 2; y < h; y += py) for (let x = px / 2; x < w; x += px) {
    const k = mark(x, y);
    if (k < .06) continue;
    ctx.globalAlpha = .38 + .62 * k;
    const mw = mix(1.1, 2.6, k), mh = mix(1.1, 3.9, k);
    ctx.fillRect(x - mw / 2, y - mh / 2, mw, mh);
  }
  ctx.globalAlpha = 1;
}
const hoverState = canvas => {
  const state = {on: false, k: 0}, host = canvas.closest('article');
  for (const [name, on] of [['pointerenter', true], ['pointerleave', false], ['focusin', true], ['focusout', false]]) {
    host.addEventListener(name, () => { state.on = on; });
  }
  state.step = dt => { state.k += ((state.on ? 1 : 0) - state.k) * (dt === Infinity ? 1 : 1 - Math.exp(-dt * 6)); return state.k; };
  return state;
};

// One slab per rail. Height follows its share of volume. Hover removes the top payer.
export function ledgerStack(canvas) {
  const slabs = [[4, 0], [5, 0], [4, 1], [30, 1], [84, 1]];
  const hover = hoverState(canvas);
  stage(canvas, {draw(ctx, w, h, t, dt) {
    const k = hover.step(dt), a = w * .43, b = a * .36, cx = w / 2;
    const unit = (h - b * 2 - 8) / 212;
    let y = b + 5;
    const placed = slabs.map(([size, top], i) => {
      const lift = Math.sin(t * .9 - i * .7) * 3.2;
      const slab = {y: y + lift + (top ? k * 5 : -k * 2), size: size * unit, top};
      y += (size + 21) * unit;
      return slab;
    });
    plate(ctx, w, h, 4.7, 6.1, (x, yy) => {
      const dx = Math.abs(x - cx) / a;
      if (dx > 1) return 0;
      const reach = b * (1 - dx);
      for (const [i, slab] of placed.entries()) {
        const dy = yy - slab.y, fade = slab.top ? 1 - k * .86 : 1;
        if (Math.abs(dy) <= reach) {
          if (reach - Math.abs(dy) < 4.6) return fade;
          if (i === 0) {
            const e = ((x - cx) / (a * .40)) ** 2 + (dy / (b * .42)) ** 2;
            if (e < 1) return fade * (e > .72 || e < .22 ? 1 : .35);
          }
          const across = (dy / b - (x - cx) / a) * 5.5 + 40;
          return across % 1 < .24 ? .16 * fade : 0;
        }
        if (dy > reach && dy <= reach + Math.max(slab.size, 6)) {
          const glint = .5 + .5 * Math.sin(x * .034 + yy * .05 - t * 1.5);
          return fade * clamp((x < cx ? .74 : .40) + glint * .38);
        }
      }
      return 0;
    });
  }}, 2);
}

// Both address strings as a halftone coin. The halves drift apart where the roles disagree.
export function addressField(canvas, listed, onchain) {
  const cell = [6.7, 10.4], levels = 6;
  const digits = '0123456789abcdef', lines = [listed, onchain].map(v => v.slice(2));
  const hover = hoverState(canvas);
  let atlas = null;
  const cut = () => {
    const dpr = 2;
    atlas = document.createElement('canvas');
    atlas.width = digits.length * cell[0] * dpr;
    atlas.height = levels * cell[1] * dpr;
    const g = atlas.getContext('2d');
    g.scale(dpr, dpr);
    g.fillStyle = CREAM;
    g.font = '600 9.4px "JetBrains Mono"';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let l = 0; l < levels; l++) for (let i = 0; i < digits.length; i++) {
      g.globalAlpha = [.10, .22, .40, .62, .84, 1][l];
      g.fillText(digits[i], (i + .5) * cell[0], (l + .54) * cell[1]);
    }
  };
  document.fonts.load('600 9.4px "JetBrains Mono"').then(cut);
  stage(canvas, {draw(ctx, w, h, t, dt) {
    if (!atlas) cut();
    const k = hover.step(dt), R = Math.min(w * .43, h * .47), cx = w / 2, cy = h * .5;
    const slip = mix(18 + 15 * Math.sin(t * .55), 0, k);
    const [cw, ch] = cell;
    for (let r = 0; r * ch < h; r++) {
      const y = (r + .5) * ch, upper = y < cy, text = lines[upper ? 0 : 1], off = upper ? -slip : slip;
      if (Math.abs(y - cy) < ch * .55 && k < .9) continue;
      for (let c = 0; c * cw < w; c++) {
        const x = (c + .5) * cw, dx = (x - cx - off) / R, dy = (y - cy) / R, d = Math.hypot(dx, dy);
        const ring = Math.sin(d * 15 - t * 1.6 + Math.sin(dx * 3.2 + t * .5) * 1.4 + (upper ? 0 : (1 - k) * 1.6));
        let v;
        if (d < 1) {
          const ball = .30 + .60 * clamp(.62 - dx * .42 - dy * .5);
          v = d > .955 ? .95 : clamp(ball * (.62 + .55 * ring) + .24);
        } else v = clamp(.17 - (d - 1) * .4 + ring * .05, 0, .3);
        const level = Math.min(levels - 1, Math.floor(v * levels));
        if (v < .09) continue;
        const digit = parseInt(text[(c + r * 7) % 40], 16);
        ctx.drawImage(atlas, digit * cw * 2, level * ch * 2, cw * 2, ch * 2, c * cw, r * ch, cw, ch);
      }
    }
  }}, 3);
}

// The same ellipse determines the paths, the spacing of the type's engraved
// bands and both apsides. Project its long axis on a slight incline.
function orbitPlate(w, h) {
  const a = .46 * w, b = .405 * h, e = .54, focus = w / 2 - a * e, tilt = .42 * h / w;
  const path = angle => {
    const x = focus + a * (e + Math.cos(angle));
    return [x, h / 2 + b * Math.sin(angle) - tilt * (x - w / 2)];
  };
  // Solve the ellipse equation for scale at a given glyph center.
  const contour = (x, y) => {
    const u = (x - focus) / a, v = (y - h / 2 + tilt * (x - w / 2)) / b;
    return (Math.sqrt(u * u + (1 - e * e) * v * v) - e * u) / (1 - e * e);
  };
  return {path, contour};
}

function surface(w, h) {
  const sheet = document.createElement('canvas');
  sheet.width = 2 * w;
  sheet.height = 2 * h;
  const g = sheet.getContext('2d');
  g.scale(2, 2);
  return g;
}

// Each stamp occupies whole pixels on the 2x source. Measure the actual ink
// of each character so that the dash and the @ share a center.
function monumentAtlas(cw, ch, colors = [GRAPHITE, RED, CREAM]) {
  const chars = '-:=+*#@';
  const g = surface(cw * chars.length, ch * colors.length);
  g.font = `800 ${cw * 1.6}px "JetBrains Mono"`;
  for (const [i, char] of [...chars].entries()) {
    const m = g.measureText(char);
    const x = (i + .5) * cw - (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2;
    const y = ch / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    colors.forEach((color, row) => {
      g.fillStyle = color;
      g.fillText(char, x, y + row * ch);
    });
  }
  return (ctx, glyph, row, x, y) => ctx.drawImage(g.canvas, glyph * cw * 2, row * ch * 2, cw * 2, ch * 2,
    Math.round(2 * x - cw) / 2, Math.round(2 * y - ch) / 2, cw, ch);
}

// The wordmark and the red orbit that passes behind it. Both are as tall as the monument band.
function monumentLayers(w, h, orbit) {
  const cw = clamp(Math.round(w / 240), 3, 7), ch = Math.round(cw * 1.32);
  const stamp = monumentAtlas(cw, ch), trail = surface(w, h), word = surface(w, h);
  const pitch = w < 640 ? .145 : .095;
  // Walk the orbit at approximately constant screen-space intervals.
  const beads = [];
  let remaining = 0, previous = orbit.path(0);
  trail.globalAlpha = .9;
  for (let t = 0; t < TAU; t += 1 / w) {
    const [x, y] = orbit.path(t);
    remaining -= Math.hypot(x - previous[0], y - previous[1]);
    previous = [x, y];
    if (remaining > 0) continue;
    remaining += cw * 1.15;
    beads.push([x, y]);
    stamp(trail, beads.length % 4 ? 0 : 2, 1, x, y);
  }

  const mask = surface(w, h), face = '800 120px Geist', name = 'APSIDAL';
  mask.font = face;
  mask.letterSpacing = '-2px';
  const m = mask.measureText(name);
  const sx = w * .866 / (m.actualBoundingBoxLeft + m.actualBoundingBoxRight);
  const sy = Math.min(h * .70, w * .135 + 18) / (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent);
  mask.translate(w / 2, h / 2);
  mask.scale(sx, sy);
  const x0 = (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2;
  const y0 = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
  mask.fillStyle = RED;
  mask.fillText(name, x0, y0);
  // The letters with a clearance around them. The orbit and the field both stop there.
  const letters = (ctx, dy = 0) => {
    ctx.save();
    ctx.translate(w / 2, dy + h / 2);
    ctx.scale(sx, sy);
    ctx.font = face;
    ctx.letterSpacing = mask.letterSpacing;
    ctx.lineWidth = 2 * cw / sx;
    ctx.fillText(name, x0, y0);
    ctx.strokeText(name, x0, y0);
    ctx.restore();
  };
  trail.globalCompositeOperation = 'destination-out';
  trail.globalAlpha = 1;
  letters(trail);
  const cols = Math.ceil(w / cw), rows = Math.ceil(h / ch);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = w / 2 + (c - (cols - 1) / 2) * cw, y = h / 2 + (r - (rows - 1) / 2) * ch;
    const band = (orbit.contour(x, y) - 1) / pitch;
    const ridge = .5 + .5 * Math.cos(TAU * band);
    const grain = hash(r * cols + c);
    const density = ridge * .25 + grain * .25 + .5 * (.5 + .5 * Math.sin(1.7 * band));
    const glyph = density < .17 ? 3 : density < .28 ? 4 : density < .60 ? 5 : 6;
    stamp(word, glyph, 1, x, y);
    if (ridge > .75) {
      word.globalAlpha = (ridge - .75) * (1.45 + 1.35 * Math.cos(1.7 * band));
      stamp(word, glyph, 2, x, y);
      word.globalAlpha = 1;
    }
  }
  word.globalCompositeOperation = 'destination-in';
  word.drawImage(mask.canvas, 0, 0, w, h);
  word.globalCompositeOperation = 'destination-over';
  word.globalAlpha = cw < 5 ? .23 : .085;
  word.drawImage(mask.canvas, 0, 0, w, h);
  word.globalAlpha = 1;
  word.globalCompositeOperation = 'source-over';
  word.setTransform(mask.getTransform());
  word.font = face;
  word.letterSpacing = mask.letterSpacing;
  word.lineWidth = .75 / sx;
  word.strokeStyle = RED;
  word.strokeText(name, x0, y0);
  const cap = sy * (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) / 2;
  return {word: word.canvas, trail: trail.canvas, letters, beads, crown: h / 2 - cap, foot: h / 2 + cap};
}

// Recursive 8 by 8 ordered dither, 0 to 1. Each step keeps a subset of the marks in the step below it.
const bayer = (x, y) => {
  let v = 0;
  for (let bit = 0; bit < 3; bit++) {
    const a = x >> bit & 1, b = y >> bit & 1;
    v += ((a ^ b) * 2 + b) << 2 * (2 - bit);
  }
  return (v + .5) / 64;
};

// Every line of copy in the footer, measured against the canvas.
function copyBoxes(footer, origin) {
  const boxes = [], range = document.createRange(), walk = document.createTreeWalker(footer, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    if (!walk.currentNode.data.trim() || walk.currentNode.parentElement.closest('.sr-only')) continue;
    range.selectNodeContents(walk.currentNode);
    boxes.push(...range.getClientRects());
  }
  for (const el of footer.querySelectorAll('svg, .foot-status, a[target]')) boxes.push(el.getBoundingClientRect());
  return boxes.map(b => [b.left - origin.left, b.top - origin.top, b.right - origin.left, b.bottom - origin.top]);
}

// The character field behind the footer. It is full at the wordmark and loses marks, weight
// and light every 50px on the way up until nothing is left at the top edge. Copy stays on plain ground.
function orbitField(w, h, top, band, layers, orbit, copy) {
  const phone = w < 640, cw = phone ? 6 : 8, ch = phone ? 8 : 10, pitch = phone ? .34 : .26;
  const cols = Math.ceil(w / cw), rows = Math.ceil((top + band) / ch);
  const field = surface(w, h), stamp = monumentAtlas(cw, ch, [GRAPHITE]);
  const crown = top + layers.crown, foot = top + layers.foot;
  const rise = 50, steps = Math.ceil(crown / rise), fall = (band - layers.foot) / 3, inset = (w - cols * cw) / 2;
  // One pixel per cell. Any cell the letters or the red orbit touch stays empty, so no mark is cut.
  const taken = document.createElement('canvas');
  taken.width = cols;
  taken.height = rows;
  const g = taken.getContext('2d', {willReadFrequently: true});
  g.setTransform(1 / cw, 0, 0, 1 / ch, -inset / cw, 0);
  layers.letters(g, top);
  for (const [x, y] of layers.beads) g.fillRect(x - cw / 2, top + y - ch / 2, cw, ch);
  const ink = g.getImageData(0, 0, cols, rows).data, marks = Array.from({length: steps}, () => []);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (ink[(r * cols + c) * 4 + 3] > 24) continue;
    const x = inset + (c + .5) * cw, y = (r + .5) * ch;
    const step = Math.max(0, Math.ceil((crown - y) / rise));
    const left = y > foot ? 1 - Math.ceil((y - foot) / fall) / 4 : 1 - step / steps;
    if (left <= 0) continue;
    let gap = 99;
    for (const [x0, y0, x1, y1] of copy) gap = Math.min(gap, Math.hypot(Math.max(x0 - x, x - x1, 0), Math.max(y0 - y, y - y1, 0)));
    if (gap < 12) continue;
    const ridge = .5 + .5 * Math.cos(TAU * (orbit.contour(x, y - top) - 1) / pitch);
    const rank = bayer(c, r) / (left ** 1.7 * (.45 + .55 * ridge) * smooth(4, 30, gap));
    if (rank < 1) marks[step].push({rank, x, y, light: mix(.45, 1, left), glyph: Math.floor(4.9 * left * (.35 + .65 * ridge))});
  }
  // Copy takes more room in some steps than in others. Hold the ink of each one below the step under it.
  const weight = [1, 1, 2, 2, 2];
  let room = Infinity;
  for (const [step, list] of marks.entries()) {
    let used = 0;
    for (const {x, y, light, glyph} of list.sort((a, b) => a.rank - b.rank)) {
      if (used + weight[glyph] > room) break;
      used += weight[glyph];
      field.globalAlpha = light;
      stamp(field, glyph, 0, x, y);
    }
    // The letters share the first step, so its own marks set no limit.
    if (step) room = used * .8;
  }
  return field.canvas;
}

export async function apsidalMonument(canvas) {
  const fonts = await Promise.all([document.fonts.load('800 120px Geist'), document.fonts.load('800 12px "JetBrains Mono"')]);
  if (fonts.some(faces => !faces.length)) return;
  const rest = 4.2;
  const footer = canvas.closest('footer'), zone = footer.querySelector('.foot-monument');
  let layers, field, orbit, top = 0, h = 0, px = 0, py = 0, power = 0, inside = false;
  // The canvas takes no pointer events, so the empty band under the wordmark listens for it.
  zone.addEventListener('pointermove', event => {
    const box = zone.getBoundingClientRect();
    px = event.clientX - box.left;
    py = event.clientY - box.top;
    inside = true;
  });
  for (const type of ['pointerleave', 'pointercancel']) zone.addEventListener(type, () => { inside = false; });
  stage(canvas, {
    startAtRest: true,
    size(w, full) {
      const origin = canvas.getBoundingClientRect(), band = zone.getBoundingClientRect();
      top = Math.round(band.top - origin.top);
      h = Math.round(band.height);
      orbit = orbitPlate(w, h);
      layers = monumentLayers(w, h, orbit);
      field = orbitField(w, full, top, h, layers, orbit, copyBoxes(footer, origin));
    },
    // Everything below is drawn from the top of the monument band, h pixels tall.
    draw(ctx, w, full, t, dt) {
      ctx.save();
      ctx.translate(0, top);
      const time = t - rest, cx = w * (-.13 + .30 * Math.sin(time * .24)), cy = -h * .72;
      const light = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(w * .615, h * 1.22) * 1.42);
      light.addColorStop(.46, CREAM + '00');
      light.addColorStop(.58, CREAM + '55');
      light.addColorStop(.68, CREAM);
      light.addColorStop(.72, CREAM);
      light.addColorStop(.83, CREAM + '55');
      light.addColorStop(.96, CREAM + '00');
      ctx.drawImage(layers.word, 0, 0, w, h);
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = light;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'destination-over';
      ctx.drawImage(layers.trail, 0, 0, w, h);
      ctx.drawImage(field, 0, -top, w, full);

      power = dt === Infinity ? 0 : mix(power, inside ? 1 : 0, 1 - Math.exp(-dt * (inside ? 10 : 4)));
      if (power > .005) {
        const radius = Math.min(w * .28, 180);
        const aperture = ctx.createRadialGradient(px, py, 0, px, py, radius);
        aperture.addColorStop(0, CREAM);
        aperture.addColorStop(.45, CREAM + '88');
        aperture.addColorStop(.65 + .1 * Math.sin(time * 3), RED + '66');
        aperture.addColorStop(1, RED + '00');
        ctx.globalCompositeOperation = 'source-atop';
        ctx.globalAlpha = power;
        ctx.fillStyle = aperture;
        ctx.fillRect(px - radius, py - radius, 2 * radius, 2 * radius);
        ctx.globalAlpha = 1;
      }
      ctx.globalCompositeOperation = 'source-over';
      for (const offset of [0, Math.PI]) {
        const [x, y] = orbit.path(time * .15 + offset);
        const r = (w < 640 ? 2.5 : 4) + .35 * Math.sin(t * 2 + offset);
        const halo = ctx.createRadialGradient(x, y, 0, x, y, 6 * r);
        halo.addColorStop(0, RED + '88');
        halo.addColorStop(.48, RED + '32');
        halo.addColorStop(1, RED + '00');
        ctx.fillStyle = halo;
        ctx.fillRect(x - 6 * r, y - 6 * r, 12 * r, 12 * r);
        ctx.fillStyle = RED;
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
        ctx.strokeStyle = RED + 'A0';
        ctx.beginPath(); ctx.arc(x, y, 2 * r, 0, TAU); ctx.stroke();
      }
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#111111';
      ctx.fillRect(0, -top, w, full);
      ctx.restore();
    },
  }, rest);
}

// Bench instrument. The trace is the delay model. Holding crosses immediate recomputation on day 56.
export function bench(canvas) {
  const px = 3.75, py = 5.1;
  const source = document.createElement('canvas'), g = source.getContext('2d', {willReadFrequently: true});
  let cols = 0, rows = 0, base = null, box = null;
  const tone = level => { g.fillStyle = `rgb(${Math.round(level * 255)},0,0)`; };
  const face = (level, ...points) => {
    tone(level);
    g.beginPath();
    points.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y));
    g.fill();
  };
  const slab = (level, x, y, w, h, r) => { tone(level); g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
  stage(canvas, {
    size(w, h) {
      cols = Math.ceil(w / px);
      rows = Math.ceil(h / py);
      source.width = cols;
      source.height = rows;
      g.setTransform(1 / px, 0, 0, 1 / py, 0, 0);
      tone(0); g.fillRect(0, 0, w, h);
      const m = w * .085, bw = w - m * 2, bh = h * .69, top = 4, end = top + bh;
      // Case: lit rim, body shaded from left to right, dark right and bottom edges.
      slab(1, m, top, bw, bh, 16);
      slab(.5, m + 5, top + 6, bw - 6, bh - 7, 13);
      const body = g.createLinearGradient(m, top, m + bw, end);
      body.addColorStop(0, 'rgb(118,0,0)'); body.addColorStop(.55, 'rgb(66,0,0)'); body.addColorStop(1, 'rgb(26,0,0)');
      g.fillStyle = body; g.beginPath(); g.roundRect(m + 5, top + 6, bw - 13, bh - 15, 12); g.fill();
      // Recessed screen: each side of the bezel catches a different amount of light.
      const x0 = m + bw * .05, y0 = top + bh * .085, x1 = m + bw * .735, y1 = top + bh * .9, d = 15, e = 13;
      slab(0, x0 - 5, y0 - 6, x1 - x0 + 10, y1 - y0 + 12, 8);
      face(.2, [x0, y0], [x1, y0], [x1 - d, y0 + e], [x0 + d, y0 + e]);
      face(.42, [x0, y0], [x0 + d, y0 + e], [x0 + d, y1 - e], [x0, y1]);
      face(.78, [x1, y0], [x1, y1], [x1 - d, y1 - e], [x1 - d, y0 + e]);
      face(1, [x0, y1], [x0 + d, y1 - e], [x1 - d, y1 - e], [x1, y1]);
      slab(0, x0 + d, y0 + e, x1 - x0 - d * 2, y1 - y0 - e * 2, 5);
      box = {x: x0 + d, y: y0 + e, w: x1 - x0 - d * 2, h: y1 - y0 - e * 2};
      // Control column: vents, two knobs, one row of keys.
      const kx = m + bw * .785, kw = bw * .16;
      for (let i = 0; i < 5; i++) slab(i < 3 ? 1 : .7, kx, top + bh * .1 + i * py * 2, kw, py, 0);
      for (let i = 0; i < 2; i++) {
        const cy = top + bh * (.47 + i * .235), cx = kx + kw / 2, r = Math.min(21, kw / 2);
        tone(0); g.beginPath(); g.arc(cx + 2, cy + 3, r + 4, 0, TAU); g.fill();
        tone(.96); g.beginPath(); g.arc(cx, cy, r, 0, TAU); g.fill();
        tone(.36); g.beginPath(); g.arc(cx + 2.5, cy + 3.5, r - 5, 0, TAU); g.fill();
        tone(1); g.fillRect(cx - 2, cy - r, 4.5, r);
      }
      for (let i = 0; i < 3; i++) slab(.9, kx + i * kw / 3, end - bh * .13, kw / 3 - 4, py * 2, 0);
      slab(.95, m + 22, end + 1, 34, py * 1.6, 0); slab(.95, w - m - 56, end + 1, 34, py * 1.6, 0);
      const ky = end + 17, kh = h - ky - 3;
      face(1, [m + 2, ky], [w - m - 2, ky], [w - m + 20, ky + kh], [m - 20, ky + kh]);
      face(.12, [m + 6, ky + 5], [w - m - 6, ky + 5], [w - m + 12, ky + kh - 6], [m - 12, ky + kh - 6]);
      base = g.getImageData(0, 0, cols, rows).data;
      Object.assign(box, {ky, kh, m});
    },
    draw(ctx, w, h, t) {
      if (!base) return;
      const {ky, kh, m} = box, beat = Math.floor(t * 3), scan = box.y + (t * 26 % (box.h + 40));
      plate(ctx, w, h, px, py, (x, y) => {
        const c = Math.floor(x / px), r = Math.floor(y / py), k = base[(r * cols + c) * 4] / 255;
        if (y > ky + 8 && y < ky + kh - 7) {
          const p = (y - ky) / kh, reach = 1 + p * .1, u = (x - w / 2) / reach + w / 2;
          if (u < m + 10 || u > w - m - 10) return k;
          const row = Math.floor((y - ky - 6) / (py * 2)), slot = (u + row * 6) / 14.2, key = Math.floor(slot), id = key * 7 + row * 31;
          if (slot - key < .24) return .1;
          return hash(id + beat * 13) > .955 ? 1 : .34 + .5 * hash(id + 5);
        }
        if (x > box.x && x < box.x + box.w && y > box.y && y < box.y + box.h) {
          const glass = Math.hypot((x - box.x) / box.w - .5, (y - box.y) / box.h - .5);
          return .07 + .34 * clamp((glass - .43) * 3.4) + .2 * clamp(1 - Math.abs(y - scan) / 9);
        }
        return k * (.93 + .07 * Math.sin(y * .22 - t * 3));
      });
      // Trace
      const left = box.x + 16, right = box.x + box.w - 14, floor = box.y + box.h - 17, high = box.y + 17;
      const X = day => mix(left, right, (day - 1) / 89), Y = v => mix(floor, high, v / 90);
      const sweep = 1 + 89 * clamp((t % 7) / 4.6);
      ctx.strokeStyle = CREAM;
      ctx.globalAlpha = .8;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([2, 4]);
      ctx.beginPath(); ctx.moveTo(left, Y(55.6)); ctx.lineTo(right, Y(55.6)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(X(1), Y(1)); ctx.lineTo(X(sweep), Y(sweep)); ctx.stroke();
      ctx.fillStyle = AMBER;
      ctx.fillRect(X(sweep) - 4.5, Y(sweep) - 4.5, 9, 9);
      if (sweep > 56) {
        ctx.strokeStyle = AMBER;
        ctx.lineWidth = 1.6;
        const s = 8 + 3 * (.5 + .5 * Math.sin(t * 4));
        ctx.strokeRect(X(56) - s, Y(55.8) - s, s * 2, s * 2);
      }
    },
  }, 5.2);
}

// Real transaction hashes behind a padlock. The shackle closes after each checked row.
export function vault(canvas, hashes) {
  const step = 17;
  stage(canvas, {draw(ctx, w, h, t) {
    ctx.font = '500 11.5px "JetBrains Mono"';
    ctx.textBaseline = 'middle';
    const rows = Math.ceil(h / step) + 1, scroll = t * 9, first = Math.floor(scroll / step), cx = w / 2, cy = h * .52;
    const active = Math.floor(rows * .5 + 3 * Math.sin(t * .7));
    for (let r = 0; r <= rows; r++) {
      const n = first + r, text = hashes[((n % hashes.length) + hashes.length) % hashes.length];
      const y = r * step - (scroll % step) + step / 2, near = 1 - clamp(Math.abs(y - cy) / (h * .56));
      const wide = mix(.55, 1, hash(n)), from = 18 + hash(n + 9) * 30;
      ctx.fillStyle = CREAM;
      ctx.globalAlpha = (r === active ? .74 : .17 + .2 * near) * smooth(0, 26, y) * smooth(0, 26, h - y);
      ctx.fillText(text.slice(0, Math.floor(wide * (w - from - 16) / 6.9)), from, y);
    }
    ctx.globalAlpha = 1;
    const cycle = t % 4.2, open = smooth(2.5, 2.9, cycle) * (1 - smooth(3.7, 3.85, cycle));
    const bw = 104, bh = 78, x = cx - bw / 2, y = cy - 18, lift = open * 13;
    const clear = ctx.createRadialGradient(cx, cy, 62, cx, cy, 118);
    clear.addColorStop(0, RED);
    clear.addColorStop(1, 'rgba(232, 77, 28, 0)');
    ctx.fillStyle = clear;
    ctx.fillRect(cx - 120, cy - 120, 240, 240);
    ctx.strokeStyle = AMBER;
    ctx.lineWidth = 13;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(cx - 25, y + 6); ctx.lineTo(cx - 25, y - 20 - lift);
    ctx.arc(cx, y - 20 - lift, 25, Math.PI, TAU);
    ctx.lineTo(cx + 25, y + 6 - open * 21);
    ctx.stroke();
    ctx.fillStyle = AMBER;
    ctx.beginPath(); ctx.roundRect(x, y, bw, bh, 9); ctx.fill();
    ctx.fillStyle = RED;
    ctx.beginPath(); ctx.arc(cx, y + 32, 8.5, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.roundRect(cx - 3.6, y + 34, 7.2, 20, 3); ctx.fill();
  }}, 1);
}

// Integer cells handed from one row to the next with nothing left over.
export function blocks(canvas) {
  const order = [[1, 1], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1], [0, 0], [1, 0], [2, 0], [2, 3], [1, 3], [0, 3]];
  stage(canvas, {draw(ctx, w, h, t) {
    const bw = Math.min(82, w * .235), bh = 35, gx = 10, gy = 10;
    const x0 = (w - bw * 3 - gx * 2) / 2, y0 = (h - bh * 4 - gy * 3) / 2;
    const turn = t / 1.15, index = Math.floor(turn), k = turn - index;
    const heat = new Map();
    for (let i = 0; i < 3; i++) {
      const at = order[((index - i) % 12 + 12) % 12];
      heat.set(at.join(), i === 0 ? smooth(0, .25, k) : i === 1 ? 1 : 1 - smooth(0, .4, k));
    }
    for (let c = 0; c < 3; c++) for (let r = 0; r < 4; r++) {
      const x = x0 + c * (bw + gx), y = y0 + r * (bh + gy), v = heat.get([c, r].join()) ?? 0;
      ctx.fillStyle = CREAM;
      ctx.beginPath(); ctx.roundRect(x, y, bw, bh, 6); ctx.fill();
      if (!v) continue;
      ctx.globalAlpha = v;
      ctx.fillStyle = AMBER;
      ctx.beginPath(); ctx.roundRect(x, y, bw, bh, 6); ctx.fill();
      ctx.fillStyle = '#fff';
      const newest = order[index % 12].join() === [c, r].join();
      const slide = newest ? smooth(.2, .9, k) : 1;
      ctx.beginPath(); ctx.roundRect(x + 6 + slide * (bw - 35), y + 6, 23, 23, 4.5); ctx.fill();
      ctx.globalAlpha = 1;
    }
  }}, 4.0);
}

// A receipt path climbs a fixed grid of nodes.
export function nodePath(canvas) {
  const walk = [[1, 4.6], [1, 3], [0, 2], [1, 1], [2, 1], [3, 2], [4, 2], [5, 1], [4, 0], [3, 0], [2, 1], [2, 2], [3, 3], [2, 4.6]];
  stage(canvas, {draw(ctx, w, h, t) {
    const sx = Math.min(57, (w - 70) / 5), sy = Math.min(58, (h - 70) / 3.4), x0 = (w - sx * 5) / 2, y0 = (h - sy * 3) / 2;
    const at = ([c, r]) => [x0 + c * sx, y0 + r * sy];
    const loop = walk.length - 1, run = (t * .95) % (loop + 1.4), head = Math.min(loop, run);
    const seg = Math.min(loop - 1, Math.floor(head)), part = smooth(0, .78, head - seg);
    const [ax, ay] = at(walk[seg]), [bx, by] = at(walk[seg + 1]);
    const hx = mix(ax, bx, part), hy = mix(ay, by, part), tail = Math.max(0, seg - 3);
    ctx.fillStyle = AMBER;
    for (let c = 0; c < 6; c++) for (let r = 0; r < 4; r++) {
      const [x, y] = at([c, r]), pulse = 5 + .8 * Math.sin(t * 2 - c * .8 - r);
      ctx.beginPath(); ctx.roundRect(x - pulse, y - pulse, pulse * 2, pulse * 2, 3); ctx.fill();
    }
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(...at(walk[tail]));
    for (let i = tail + 1; i <= seg; i++) ctx.lineTo(...at(walk[i]));
    ctx.lineTo(hx, hy);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    for (let i = tail + 1; i <= seg; i++) { const [x, y] = at(walk[i]); if (y < h - 10) { ctx.beginPath(); ctx.arc(x, y, 7.5, 0, TAU); ctx.fill(); } }
    ctx.fillStyle = '#FF9A3D';
    ctx.beginPath();
    for (let i = 0; i < 6; i++) ctx.lineTo(hx + Math.cos(i * TAU / 6) * 27, hy + Math.sin(i * TAU / 6) * 27);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.roundRect(hx - 6, hy - 6, 12, 12, 3.5); ctx.fill();
  }}, 4.1);
}

// One dot per payment in block order. The set stays in view while the workbench changes.
export function paymentMatrix(canvas, payments, onPick) {
  const columns = 25;
  let size = new Float32Array(payments.length), state = () => 1, pitch = 7, hover = -1, width = 0;
  const ctx = canvas.getContext('2d');
  let frame = 0;
  const paint = () => {
    const dpr = Math.min(2, devicePixelRatio || 1), rows = Math.ceil(payments.length / columns);
    pitch = width / columns;
    const height = rows * pitch;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.aspectRatio = width + ' / ' + height;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    let moving = false;
    for (const [i, row] of payments.entries()) {
      const goal = state(row), gap = goal - size[i];
      size[i] = reduced.matches || Math.abs(gap) < .02 ? goal : size[i] + gap * .2;
      if (size[i] !== goal) moving = true;
      const x = (i % columns + .5) * pitch, y = (Math.floor(i / columns) + .5) * pitch, r = pitch * mix(.11, .36, size[i]);
      const checked = row.status === 'rpc_verified';
      ctx.beginPath();
      ctx.arc(x, y, i === hover ? pitch * .5 : r, 0, TAU);
      // Rows from a live sync have one source so far and stay hollow.
      if (row.status === 'indexer_live' && size[i] >= .3 && i !== hover) {
        ctx.lineWidth = pitch * .17;
        ctx.strokeStyle = RED;
        ctx.stroke();
        continue;
      }
      ctx.fillStyle = size[i] < .3 ? '#B9B6AB' : i === hover || !checked ? '#111111' : RED;
      ctx.fill();
    }
    frame = moving ? requestAnimationFrame(paint) : 0;
  };
  const redraw = () => { if (!frame && width) frame = requestAnimationFrame(paint); };
  new ResizeObserver(() => { width = canvas.clientWidth; redraw(); }).observe(canvas);
  canvas.addEventListener('pointermove', e => {
    const box = canvas.getBoundingClientRect();
    const c = Math.floor((e.clientX - box.left) / pitch), r = Math.floor((e.clientY - box.top) / pitch), i = r * columns + c;
    hover = c >= 0 && c < columns && i >= 0 && i < payments.length ? i : -1;
    onPick(payments[hover]);
    redraw();
  });
  canvas.addEventListener('pointerleave', () => { hover = -1; onPick(); redraw(); });
  return {
    keep(next) { state = next; redraw(); },
    load(rows) { const old = size; payments = rows; size = new Float32Array(rows.length); size.set(old.subarray(0,rows.length)); hover = -1; redraw(); },
  };
}
