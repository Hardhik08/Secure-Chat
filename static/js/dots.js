// Text that exists only as movement.
//
// The canvas is a grid of random dots. Dots outside the letters drift right,
// dots inside the letters drift left. Both sets are equally random, so any
// single frame (a screenshot) is plain noise with no trace of the letters.
//
// Two rules keep that true:
//   1. The letter mask is snapped to the dot grid, with no soft edges.
//   2. Both layers move by whole dots, so their grids always line up.

const FONT = '"Atkinson Next", system-ui, sans-serif';

const REFRESH = 0.2; // share of dots replaced per step

let seed = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
function random32() {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return seed >>> 0;
}
const randomBit = () => (random32() >>> 15) & 1;
const randomInt = (max) => Math.floor((random32() / 2 ** 32) * max);

function rgba(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0xff << 24) | ((n & 0xff) << 16) | (n & 0xff00) | (n >> 16);
}

// The part of `text` still to be read once `lines` (one screen of it) is done.
export function remainder(text, lines) {
  let left = lines.join("").replace(/\s+/g, "").length;
  let i = 0;
  for (; left > 0 && i < text.length; i++) if (!/\s/.test(text[i])) left--;
  return text.slice(i).trim();
}

export class DotField {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.maskCtx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    this.dot = options.dot ?? 2; // CSS pixels per dot
    this.speed = options.speed ?? 20; // steps per second. Faster than about 30, the
    // dots are replaced before the eye can follow them and the text turns to flicker.
    this.textSize = options.textSize ?? 0; // CSS pixels, 0 = fit to the width
    this.bottomInset = options.bottomInset ?? 0; // share of the height to leave free
    this.dark = rgba(options.dark ?? "#5F7DC4");
    this.light = rgba(options.light ?? "#E3EAF8");
    this.lines = [];
    this.onLayout = null; // called when the size changes and text must be re-laid
    this.running = false;
    this.offset = 0;

    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    document.fonts.load(`800 40px "Atkinson Next"`).then(() => this.relayout());
  }

  resize() {
    const box = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const pixels = Math.max(1, Math.round(this.dot * dpr)); // screen pixels per dot
    this.unit = pixels / dpr;
    const cols = Math.max(8, Math.ceil(box.width / this.unit));
    const rows = Math.max(8, Math.ceil(box.height / this.unit));
    if (cols === this.cols && rows === this.rows) return;

    this.cols = cols;
    this.rows = rows;
    this.canvas.width = cols;
    this.canvas.height = rows;
    this.canvas.style.width = `${cols * this.unit}px`;
    this.canvas.style.height = `${rows * this.unit}px`;
    this.maskCtx.canvas.width = cols;
    this.maskCtx.canvas.height = rows;

    this.image = this.ctx.createImageData(cols, rows);
    this.pixels = new Uint32Array(this.image.data.buffer);
    this.mask = new Uint8Array(cols * rows);
    this.back = Uint8Array.from({ length: cols * rows }, randomBit);
    this.front = Uint8Array.from({ length: cols * rows }, randomBit);
    this.offset = 0;
    this.relayout();
  }

  relayout() {
    if (this.onLayout) this.onLayout();
    else this.show(this.lines);
    this.draw();
  }

  fontSize() {
    const width = this.cols * this.unit;
    const size = this.textSize || Math.min(92, Math.max(46, width / 9));
    return size / this.unit;
  }

  setFont() {
    this.maskCtx.font = `800 ${this.fontSize()}px ${FONT}`;
    if ("letterSpacing" in this.maskCtx) {
      this.maskCtx.letterSpacing = `${(this.fontSize() * 0.03).toFixed(2)}px`;
    }
  }

  // Split text into screens; each screen is a list of lines.
  layout(text) {
    this.setFont();
    const max = this.cols * 0.92;
    const fits = (s) => this.maskCtx.measureText(s).width <= max;
    const lines = [];
    let line = "";
    for (let word of text.split(/\s+/).filter(Boolean)) {
      if (line && fits(`${line} ${word}`)) {
        line += ` ${word}`;
        continue;
      }
      if (line) lines.push(line);
      while (!fits(word)) {
        const chars = Array.from(word);
        let cut = chars.length - 1;
        while (cut > 1 && !fits(chars.slice(0, cut).join(""))) cut--;
        if (cut < 1) break;
        lines.push(chars.slice(0, cut).join(""));
        word = chars.slice(cut).join("");
      }
      line = word;
    }
    if (line) lines.push(line);

    const usable = this.rows * (1 - this.bottomInset) * 0.94;
    const perScreen = Math.max(1, Math.floor(usable / (this.fontSize() * 1.06)));
    const screens = [];
    for (let i = 0; i < lines.length; i += perScreen) screens.push(lines.slice(i, i + perScreen));
    return screens;
  }

  show(lines) {
    this.lines = lines;
    const { maskCtx: ctx, cols, rows } = this;
    ctx.clearRect(0, 0, cols, rows);
    if (!lines.length) {
      this.mask.fill(0);
      return;
    }
    this.setFont();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const step = this.fontSize() * 1.06;
    const middle = (rows * (1 - this.bottomInset)) / 2;
    lines.forEach((line, i) => {
      ctx.fillText(line, cols / 2, middle + (i - (lines.length - 1) / 2) * step);
    });
    const alpha = ctx.getImageData(0, 0, cols, rows).data;
    for (let i = 0; i < this.mask.length; i++) this.mask[i] = alpha[i * 4 + 3] > 127 ? 1 : 0;
    ctx.clearRect(0, 0, cols, rows);
  }

  clear() {
    this.show([]);
  }

  advance() {
    const { cols, rows, back, front } = this;
    this.offset = (this.offset + 1) % cols;
    // The column entering each layer gets fresh dots, so nothing ever repeats.
    const enterBack = (cols - this.offset) % cols;
    const enterFront = (cols - 1 + this.offset) % cols;
    for (let y = 0; y < rows; y++) {
      back[y * cols + enterBack] = randomBit();
      front[y * cols + enterFront] = randomBit();
    }
    // Swap some dots at random. A slow camera smears moving dots into streaks
    // that stop at the letter edges; this breaks the streaks up everywhere.
    for (let i = back.length * REFRESH; i > 0; i--) {
      back[randomInt(back.length)] = randomBit();
      front[randomInt(front.length)] = randomBit();
    }
  }

  draw() {
    const { cols, rows, mask, back, front, pixels, offset, dark, light } = this;
    for (let y = 0, i = 0; y < rows; y++) {
      const row = y * cols;
      let b = (cols - offset) % cols;
      let f = offset;
      for (let x = 0; x < cols; x++, i++) {
        pixels[i] = (mask[i] ? front[row + f] : back[row + b]) ? dark : light;
        if (++b === cols) b = 0;
        if (++f === cols) f = 0;
      }
    }
    this.ctx.putImageData(this.image, 0, 0);
  }

  start() {
    if (this.running) return;
    this.running = true;
    let last = performance.now();
    let owed = 0; // steps due but not yet taken
    const tick = (now) => {
      if (!this.running) return;
      owed = Math.min(3, owed + (Math.max(0, now - last) * this.speed) / 1000);
      last = now;
      // The small allowance keeps the rhythm even when a frame lands a hair early.
      const steps = Math.floor(owed + 0.05);
      if (steps > 0) {
        owed -= steps;
        for (let i = 0; i < steps; i++) this.advance();
        this.draw();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
  }
}
