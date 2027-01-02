// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Picture tools: rotating, flipping and cropping change the picture itself (it is drawn again
// with a canvas); shapes are drawn as pictures (spec 5.4).

async function load(src) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

function output(canvas, src) {
  return /^data:image\/jpeg/.test(src) ? canvas.toDataURL('image/jpeg', 0.92) : canvas.toDataURL('image/png');
}

// Turns the picture by 90 degrees (clockwise when right is true); width and height swap.
export async function rotate(img, right) {
  const image = await load(img.src);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalHeight;
  canvas.height = image.naturalWidth;
  const ctx = canvas.getContext('2d');
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((right ? 90 : -90) * Math.PI / 180);
  ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
  const w = img.getAttribute('width');
  const h = img.getAttribute('height');
  img.src = output(canvas, img.src);
  if (w || h) {
    const width = Number(w) || img.width;
    const height = Number(h) || Math.round(width * image.naturalHeight / image.naturalWidth);
    img.setAttribute('width', String(Math.round(height)));
    img.setAttribute('height', String(Math.round(width)));
  }
}

export async function flip(img, horizontal) {
  const image = await load(img.src);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (horizontal) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  } else {
    ctx.translate(0, canvas.height);
    ctx.scale(1, -1);
  }
  ctx.drawImage(image, 0, 0);
  img.src = output(canvas, img.src);
}

// Cuts off the given percentages of each side.
export async function crop(img, { left, top, right, bottom }) {
  const image = await load(img.src);
  const W = image.naturalWidth;
  const H = image.naturalHeight;
  const x = Math.round(W * left / 100);
  const y = Math.round(H * top / 100);
  const w = Math.max(1, Math.round(W * (100 - left - right) / 100));
  const h = Math.max(1, Math.round(H * (100 - top - bottom) / 100));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(image, x, y, w, h, 0, 0, w, h);
  const displayWidth = Number(img.getAttribute('width')) || W;
  img.src = output(canvas, img.src);
  img.setAttribute('width', String(Math.max(1, Math.round(displayWidth * w / W))));
  img.removeAttribute('height');
}

// Draws a shape as a PNG picture. kind: rectangle | rounded | ellipse | triangle | diamond | star | arrow
export function drawShape({ kind, width, height, fill, fillColor, outline, outlineWidth }) {
  const scale = 2;  // sharp on high resolution screens and in print
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const lw = Math.max(0, outlineWidth);
  const x = lw / 2;
  const y = lw / 2;
  const w = width - lw;
  const h = height - lw;
  ctx.beginPath();
  switch (kind) {
    case 'rounded': {
      const r = Math.min(w, h) * 0.15;
      ctx.roundRect(x, y, w, h, r);
      break;
    }
    case 'ellipse':
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      break;
    case 'triangle':
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      break;
    case 'diamond':
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(x + w / 2, y + h);
      ctx.lineTo(x, y + h / 2);
      ctx.closePath();
      break;
    case 'star': {
      const cx = x + w / 2;
      const cy = y + h / 2;
      for (let i = 0; i < 10; i++) {
        const angle = -Math.PI / 2 + i * Math.PI / 5;
        const r = i % 2 === 0 ? 1 : 0.4;
        const px = cx + Math.cos(angle) * (w / 2) * r;
        const py = cy + Math.sin(angle) * (h / 2) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'arrow':
      ctx.moveTo(x, y + h * 0.3);
      ctx.lineTo(x + w * 0.6, y + h * 0.3);
      ctx.lineTo(x + w * 0.6, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(x + w * 0.6, y + h);
      ctx.lineTo(x + w * 0.6, y + h * 0.7);
      ctx.lineTo(x, y + h * 0.7);
      ctx.closePath();
      break;
    default:
      ctx.rect(x, y, w, h);
  }
  if (fill) {
    ctx.fillStyle = fillColor;
    ctx.fill();
  }
  if (lw > 0) {
    ctx.lineWidth = lw;
    ctx.strokeStyle = outline;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  return canvas.toDataURL('image/png');
}

// ---------------------------------------------------------------------------
// Adjustments (Word's Corrections, Color and Transparency; Pages' Adjust Image)
// ---------------------------------------------------------------------------
// The pixels are changed with a canvas; the result replaces the picture. The original of a
// picture is kept for the session so that "Reset picture" can bring it back.

const originals = new Map();  // src after a change → the original src

const originalSizes = new Map();  // src after a change that grew the picture → its size before

function remember(oldSrc, newSrc) {
  originals.set(newSrc, originals.get(oldSrc) || oldSrc);
  if (originalSizes.has(oldSrc)) originalSizes.set(newSrc, originalSizes.get(oldSrc));
  if (originalSizes.size > 40) originalSizes.delete(originalSizes.keys().next().value);
  // keep the memory small: only the last pictures
  if (originals.size > 40) originals.delete(originals.keys().next().value);
}

export function hasOriginal(img) {
  return originals.has(img.src);
}

export function resetPicture(img) {
  const original = originals.get(img.src);
  if (!original) return false;
  const size = originalSizes.get(img.src);
  if (size) {
    for (const [name, value] of [['width', size.width], ['height', size.height]]) {
      if (value === null) img.removeAttribute(name);
      else img.setAttribute(name, value);
    }
    img.style.width = size.styleWidth;
    img.style.height = size.styleHeight;
  }
  img.src = original;
  return true;
}

async function pixels(img) {
  const image = await load(img.src);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth || 1;
  canvas.height = image.naturalHeight || 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  return { canvas, ctx, data: ctx.getImageData(0, 0, canvas.width, canvas.height) };
}

function replace(img, canvas, png = false) {
  const old = img.src;
  img.src = png ? canvas.toDataURL('image/png') : output(canvas, old);
  remember(old, img.src);
}

// brightness and contrast: -100 … 100 (percent)
export async function adjust(img, { brightness = 0, contrast = 0 }) {
  const { canvas, ctx, data } = await pixels(img);
  const d = data.data;
  const b = brightness * 2.55;
  const c = (100 + contrast) / 100;
  const f = c * c;  // a curve as in Word: +40 % contrast is clearly stronger
  for (let i = 0; i < d.length; i += 4) {
    for (let k = 0; k < 3; k++) d[i + k] = Math.max(0, Math.min(255, (d[i + k] - 128) * f + 128 + b));
  }
  ctx.putImageData(data, 0, 0);
  replace(img, canvas);
}

// sharpen (amount > 0) or soften (amount < 0), -100 … 100 (percent): an unsharp mask with a
// 3×3 blur; softening mixes the blur in
export async function sharpen(img, amount) {
  const { canvas, ctx, data } = await pixels(img);
  const w = canvas.width;
  const h = canvas.height;
  const d = data.data;
  const src = new Uint8ClampedArray(d);
  const k = amount / 100;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(h - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(w - 1, Math.max(0, x + dx));
            sum += src[(yy * w + xx) * 4 + c];
          }
        }
        const blur = sum / 9;
        const v = src[i + c];
        d[i + c] = k > 0 ? v + (v - blur) * k * 2 : v + (blur - v) * -k;
      }
    }
  }
  ctx.putImageData(data, 0, 0);
  replace(img, canvas);
}

// mode: grayscale | sepia | washout | bw | saturation (with amount 0…3) | tint (with color)
export async function recolor(img, mode, value) {
  const { canvas, ctx, data } = await pixels(img);
  const d = data.data;
  let tint = null;
  if (mode === 'tint') {
    const n = parseInt(String(value || '#4472c4').slice(1), 16);
    tint = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    let out;
    switch (mode) {
      case 'grayscale': out = [y, y, y]; break;
      case 'sepia': out = [0.393 * r + 0.769 * g + 0.189 * b, 0.349 * r + 0.686 * g + 0.168 * b, 0.272 * r + 0.534 * g + 0.131 * b]; break;
      case 'washout': out = [r, g, b].map((v) => v * 0.35 + 165); break;
      case 'bw': out = y >= 128 ? [255, 255, 255] : [0, 0, 0]; break;
      case 'saturation': out = [r, g, b].map((v) => y + (v - y) * value); break;
      case 'tint': out = tint.map((t) => (y < 128 ? t * (y / 128) : t + (255 - t) * ((y - 128) / 127))); break;
      default: out = [r, g, b];
    }
    d[i] = Math.max(0, Math.min(255, out[0]));
    d[i + 1] = Math.max(0, Math.min(255, out[1]));
    d[i + 2] = Math.max(0, Math.min(255, out[2]));
  }
  ctx.putImageData(data, 0, 0);
  replace(img, canvas);
}

// ---------------------------------------------------------------------------
// Picture effects (Word's Picture Effects and Artistic Effects, Pages' shadow and reflection)
// ---------------------------------------------------------------------------
// Like the adjustments they are drawn into the pixels (PNG, so that the edges can be
// transparent); "Reset picture" brings the original back.

function newCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
}

// The size of an effect in pixels of the picture for a size in CSS pixels on the page.
function scaleOf(img, image) {
  const shown = img.width || Number(img.getAttribute('width')) || image.naturalWidth;
  return shown > 0 ? image.naturalWidth / shown : 1;
}

// A glow of a colour around the picture (size: CSS pixels, 0 removes nothing: reset does).
export async function glow(img, color = '#4472c4', size = 8) {
  const image = await load(img.src);
  const k = scaleOf(img, image);
  const pad = Math.ceil(size * k * 1.6);
  const w = image.naturalWidth;
  const h = image.naturalHeight;
  const { canvas, ctx } = newCanvas(w + pad * 2, h + pad * 2);
  ctx.shadowColor = color;
  ctx.shadowBlur = size * k;
  // several passes make the glow as strong as Word's
  for (let i = 0; i < 3; i++) ctx.drawImage(image, pad, pad);
  ctx.shadowColor = 'transparent';
  ctx.drawImage(image, pad, pad);
  growSize(img, (w + pad * 2) / w, (h + pad * 2) / h);
  replace(img, canvas, true);
}

// Soft edges: the picture fades out over size CSS pixels at its edges.
export async function softEdges(img, size = 10) {
  const { canvas, ctx, data } = await pixels(img);
  const image = { naturalWidth: canvas.width };
  const r = Math.max(1, size * scaleOf(img, image));
  const w = canvas.width;
  const h = canvas.height;
  const d = data.data;
  for (let y = 0; y < h; y++) {
    const dy = Math.min(y + 0.5, h - y - 0.5);
    for (let x = 0; x < w; x++) {
      const dist = Math.min(x + 0.5, w - x - 0.5, dy);
      if (dist >= r) continue;
      const t = dist / r;
      d[(y * w + x) * 4 + 3] *= t * t * (3 - 2 * t);
    }
  }
  ctx.putImageData(data, 0, 0);
  replace(img, canvas, true);
}

// A reflection below the picture (part: share of the height, 0.2 … 1; gap in CSS pixels).
export async function reflection(img, part = 0.5, gap = 2) {
  const image = await load(img.src);
  const k = scaleOf(img, image);
  const w = image.naturalWidth;
  const h = image.naturalHeight;
  const rh = Math.round(h * Math.max(0.1, Math.min(1, part)));
  const g = Math.round(gap * k);
  const { canvas, ctx } = newCanvas(w, h + g + rh);
  ctx.drawImage(image, 0, 0);
  // the mirrored picture, fading out
  const { canvas: m, ctx: mc } = newCanvas(w, rh);
  mc.save();
  mc.scale(1, -1);
  mc.drawImage(image, 0, -h);
  mc.restore();
  mc.globalCompositeOperation = 'destination-in';
  const grad = mc.createLinearGradient(0, 0, 0, rh);
  grad.addColorStop(0, 'rgba(0,0,0,0.5)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  mc.fillStyle = grad;
  mc.fillRect(0, 0, w, rh);
  ctx.drawImage(m, 0, h + g);
  growSize(img, 1, (h + g + rh) / h);
  replace(img, canvas, true);
}

// The shown size grows with the canvas (glow and reflection add room around the picture).
function growSize(img, fx, fy) {
  if (!originalSizes.has(img.src)) {
    originalSizes.set(img.src, { width: img.getAttribute('width'), height: img.getAttribute('height'),
      styleWidth: img.style.width, styleHeight: img.style.height });
  }
  const w = Number(img.getAttribute('width')) || parseFloat(img.style.width) || 0;
  const h = Number(img.getAttribute('height')) || parseFloat(img.style.height) || 0;
  if (w) {
    if (img.hasAttribute('width')) img.setAttribute('width', String(Math.round(w * fx)));
    else img.style.width = `${Math.round(w * fx)}px`;
  }
  if (h) {
    if (img.hasAttribute('height')) img.setAttribute('height', String(Math.round(h * fy)));
    else img.style.height = `${Math.round(h * fy)}px`;
  }
}

// Artistic effects: blur | pencil (a pencil sketch) | mosaic | posterize | emboss.
export async function artistic(img, kind, amount = 50) {
  const { canvas, ctx, data } = await pixels(img);
  const w = canvas.width;
  const h = canvas.height;
  const d = data.data;
  const src = new Uint8ClampedArray(d);
  const at = (x, y, c) => src[(Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4 + c];
  const luma = (x, y) => 0.299 * at(x, y, 0) + 0.587 * at(x, y, 1) + 0.114 * at(x, y, 2);
  switch (kind) {
    case 'blur': {
      // two box blurs (horizontal, vertical) come close to a Gaussian blur
      const r = Math.max(1, Math.round(Math.min(w, h) * amount / 2000));
      const tmp = new Float32Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          for (let c = 0; c < 4; c++) {
            let sum = 0;
            for (let i = -r; i <= r; i++) sum += at(x + i, y, c);
            tmp[(y * w + x) * 4 + c] = sum / (r * 2 + 1);
          }
        }
      }
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          for (let c = 0; c < 4; c++) {
            let sum = 0;
            for (let i = -r; i <= r; i++) sum += tmp[(Math.min(h - 1, Math.max(0, y + i)) * w + x) * 4 + c];
            d[(y * w + x) * 4 + c] = sum / (r * 2 + 1);
          }
        }
      }
      break;
    }
    case 'pencil': {
      // the edges (Sobel) as dark strokes on white paper
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const gx = luma(x + 1, y - 1) + 2 * luma(x + 1, y) + luma(x + 1, y + 1) - luma(x - 1, y - 1) - 2 * luma(x - 1, y) - luma(x - 1, y + 1);
          const gy = luma(x - 1, y + 1) + 2 * luma(x, y + 1) + luma(x + 1, y + 1) - luma(x - 1, y - 1) - 2 * luma(x, y - 1) - luma(x + 1, y - 1);
          const v = 255 - Math.min(255, Math.hypot(gx, gy) * (0.5 + amount / 100));
          const i = (y * w + x) * 4;
          d[i] = d[i + 1] = d[i + 2] = v;
        }
      }
      break;
    }
    case 'mosaic': {
      const size = Math.max(2, Math.round(Math.min(w, h) * amount / 1500));
      for (let by = 0; by < h; by += size) {
        for (let bx = 0; bx < w; bx += size) {
          const sum = [0, 0, 0, 0];
          let n = 0;
          for (let y = by; y < Math.min(h, by + size); y++) {
            for (let x = bx; x < Math.min(w, bx + size); x++) {
              for (let c = 0; c < 4; c++) sum[c] += src[(y * w + x) * 4 + c];
              n++;
            }
          }
          for (let y = by; y < Math.min(h, by + size); y++) {
            for (let x = bx; x < Math.min(w, bx + size); x++) {
              for (let c = 0; c < 4; c++) d[(y * w + x) * 4 + c] = sum[c] / n;
            }
          }
        }
      }
      break;
    }
    case 'posterize': {
      const levels = Math.max(2, Math.round(8 - amount / 20));
      const step = 255 / (levels - 1);
      for (let i = 0; i < d.length; i += 4) {
        for (let c = 0; c < 3; c++) d[i + c] = Math.round(d[i + c] / step) * step;
      }
      break;
    }
    case 'emboss': {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const v = 128 + (luma(x + 1, y + 1) - luma(x - 1, y - 1)) * (1 + amount / 50);
          const i = (y * w + x) * 4;
          d[i] = d[i + 1] = d[i + 2] = Math.max(0, Math.min(255, v));
        }
      }
      break;
    }
    default:
      return;
  }
  ctx.putImageData(data, 0, 0);
  replace(img, canvas);
}

// Removes the background (Word's "Remove Background", Pages' "Instant Alpha" for a plain
// background): the area of colours like those at the edges of the picture, reached from the
// edges, becomes transparent; its border is softened a little.
export async function removeBackground(img, tolerance = 40) {
  const { canvas, ctx, data } = await pixels(img);
  const w = canvas.width;
  const h = canvas.height;
  const d = data.data;
  // the colour of the background: the most frequent colour on the edges (in steps of 16)
  const counts = new Map();
  const edge = [];
  for (let x = 0; x < w; x++) edge.push([x, 0], [x, h - 1]);
  for (let y = 1; y < h - 1; y++) edge.push([0, y], [w - 1, y]);
  for (const [x, y] of edge) {
    const i = (y * w + x) * 4;
    if (d[i + 3] < 16) continue;
    const key = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (!counts.size) return false;
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const bg = [((top >> 8) & 15) * 16 + 8, ((top >> 4) & 15) * 16 + 8, (top & 15) * 16 + 8];
  const dist = (i) => Math.hypot(d[i] - bg[0], d[i + 1] - bg[1], d[i + 2] - bg[2]);
  const tol = tolerance + 12;
  // flood fill from the edges
  const seen = new Uint8Array(w * h);
  const stack = [];
  for (const [x, y] of edge) {
    const p = y * w + x;
    if (!seen[p] && dist(p * 4) <= tol) {
      seen[p] = 1;
      stack.push(p);
    }
  }
  let removed = 0;
  while (stack.length) {
    const p = stack.pop();
    removed++;
    const x = p % w;
    const y = (p - x) / w;
    for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) {
      if (q < 0 || seen[q] || dist(q * 4) > tol) continue;
      seen[q] = 1;
      stack.push(q);
    }
  }
  if (!removed || removed > w * h * 0.98) return false;
  for (let p = 0; p < w * h; p++) {
    if (seen[p]) {
      d[p * 4 + 3] = 0;
      continue;
    }
    // pixels next to the removed area: partly transparent by their likeness to the background
    const x = p % w;
    const near = (x > 0 && seen[p - 1]) || (x < w - 1 && seen[p + 1]) || (p >= w && seen[p - w]) || (p < w * (h - 1) && seen[p + w]);
    if (near) d[p * 4 + 3] = Math.min(d[p * 4 + 3], Math.max(0, Math.min(255, (dist(p * 4) - tol) * 6 + 96)));
  }
  ctx.putImageData(data, 0, 0);
  replace(img, canvas, true);
  return true;
}

// Transparency of the whole picture (0 … 100 %): stored in the pixels (PNG).
export async function setTransparency(img, percent) {
  const { canvas, ctx, data } = await pixels(img);
  const d = data.data;
  const keep = 1 - Math.max(0, Math.min(100, percent)) / 100;
  for (let i = 3; i < d.length; i += 4) d[i] = Math.round(d[i] * keep);
  ctx.putImageData(data, 0, 0);
  replace(img, canvas, true);
}

// Word's "Set Transparent Color": the colour at x, y (fractions of the picture) and similar
// colours become transparent.
export async function setTransparentColor(img, fx, fy, tolerance = 24) {
  const { canvas, ctx, data } = await pixels(img);
  const d = data.data;
  const x = Math.max(0, Math.min(canvas.width - 1, Math.floor(fx * canvas.width)));
  const y = Math.max(0, Math.min(canvas.height - 1, Math.floor(fy * canvas.height)));
  const o = (y * canvas.width + x) * 4;
  const [r0, g0, b0] = [d[o], d[o + 1], d[o + 2]];
  for (let i = 0; i < d.length; i += 4) {
    if (Math.abs(d[i] - r0) <= tolerance && Math.abs(d[i + 1] - g0) <= tolerance && Math.abs(d[i + 2] - b0) <= tolerance) d[i + 3] = 0;
  }
  ctx.putImageData(data, 0, 0);
  replace(img, canvas, true);
}

function shapePath(ctx, kind, w, h) {
  ctx.beginPath();
  switch (kind) {
    case 'ellipse': ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); break;
    case 'rounded': {
      const r = Math.min(w, h) * 0.12;
      ctx.roundRect ? ctx.roundRect(0, 0, w, h, r) : ctx.rect(0, 0, w, h);
      break;
    }
    case 'triangle': ctx.moveTo(w / 2, 0); ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath(); break;
    case 'diamond': ctx.moveTo(w / 2, 0); ctx.lineTo(w, h / 2); ctx.lineTo(w / 2, h); ctx.lineTo(0, h / 2); ctx.closePath(); break;
    case 'hexagon': ctx.moveTo(w * 0.25, 0); ctx.lineTo(w * 0.75, 0); ctx.lineTo(w, h / 2); ctx.lineTo(w * 0.75, h); ctx.lineTo(w * 0.25, h); ctx.lineTo(0, h / 2); ctx.closePath(); break;
    default: ctx.rect(0, 0, w, h);
  }
}

// Crop to shape: the picture outside the shape becomes transparent.
export async function cropToShape(img, kind) {
  const image = await load(img.src);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth || 1;
  canvas.height = image.naturalHeight || 1;
  const ctx = canvas.getContext('2d');
  shapePath(ctx, kind, canvas.width, canvas.height);
  ctx.clip();
  ctx.drawImage(image, 0, 0);
  replace(img, canvas, true);
}

// Compress: the picture at the given resolution (pixels per inch of its size in the document);
// pictures without transparency become JPEG.
export async function compress(img, ppi = 150, quality = 0.85) {
  const image = await load(img.src);
  const displayWidth = Number(img.getAttribute('width')) || img.width || image.naturalWidth;
  const targetWidth = Math.max(1, Math.round(displayWidth / 96 * ppi));
  const scale = Math.min(1, targetWidth / (image.naturalWidth || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let opaque = true;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] < 255) {
      opaque = false;
      break;
    }
  }
  const before = img.src.length;
  const src = opaque ? canvas.toDataURL('image/jpeg', quality) : canvas.toDataURL('image/png');
  if (src.length >= before) return { before, after: before };
  if (!img.getAttribute('width')) img.setAttribute('width', String(Math.round(displayWidth)));
  const old = img.src;
  img.src = src;
  remember(old, src);
  return { before, after: src.length };
}

// ---------------------------------------------------------------------------
// Picture styles: border, rounded corners and shadow (CSS on the picture)
// ---------------------------------------------------------------------------

export const PICTURE_STYLES = {
  none: {},
  simpleFrame: { border: '2px solid #000000' },
  thinFrame: { border: '1px solid #7f7f7f' },
  whiteFrame: { border: '6px solid #ffffff', shadow: '3px 3px 6px rgba(0, 0, 0, 0.45)' },
  thickFrame: { border: '8px solid #000000' },
  rounded: { radius: 16 },
  roundedFrame: { radius: 16, border: '3px solid #404040' },
  softShadow: { shadow: '4px 4px 8px rgba(0, 0, 0, 0.4)' },
  roundedShadow: { radius: 16, shadow: '4px 4px 8px rgba(0, 0, 0, 0.4)' },
  oval: { radius: '50%' },
  ovalFrame: { radius: '50%', border: '3px solid #404040' },
  accentFrame: { border: '4px solid #2b579a' },
};

export function applyPictureStyle(img, id) {
  const s = PICTURE_STYLES[id] || {};
  img.style.removeProperty('border');
  img.style.removeProperty('border-radius');
  img.style.removeProperty('box-shadow');
  if (s.border) img.style.border = s.border;
  if (s.radius) img.style.borderRadius = typeof s.radius === 'number' ? `${s.radius}px` : s.radius;
  if (s.shadow) img.style.boxShadow = s.shadow;
  if (!img.getAttribute('style')) img.removeAttribute('style');
}

// The style of a picture: {border: {width, style, color} | null, radius (px, or -1 for an ellipse), shadow: bool}
export function pictureStyleOf(img) {
  const s = img.style;
  const width = parseFloat(s.borderTopWidth || s.borderWidth);
  const border = s.borderTopStyle && s.borderTopStyle !== 'none' && width > 0
    ? { width, style: s.borderTopStyle, color: s.borderTopColor || '#000000' } : null;
  const r = s.borderTopLeftRadius || s.borderRadius || '';
  const radius = r.endsWith('%') ? (parseFloat(r) >= 50 ? -1 : 0) : parseFloat(r) || 0;
  const shadow = !!s.boxShadow && s.boxShadow !== 'none';
  return { border, radius, shadow, any: !!(border || radius || shadow) };
}

// The picture with its style drawn into the pixels (for formats without these effects):
// resolves with {src, width, height} (display size including border and shadow) or null.
export async function bakePictureStyle(img) {
  const st = pictureStyleOf(img);
  if (!st.any) return null;
  const image = await load(img.getAttribute('src'));
  const W = Number(img.getAttribute('width')) || image.naturalWidth;
  const H = Number(img.getAttribute('height')) || Math.round(W * image.naturalHeight / (image.naturalWidth || 1));
  const scale = Math.max(1, Math.min(4, (image.naturalWidth || W) / W));
  const bw = st.border ? st.border.width : 0;
  const sh = st.shadow ? 8 : 0;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((W + 2 * bw + sh) * scale);
  canvas.height = Math.round((H + 2 * bw + sh) * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const outer = (x, y, w, h) => {
    ctx.beginPath();
    if (st.radius === -1) ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (st.radius && ctx.roundRect) ctx.roundRect(x, y, w, h, st.radius + bw);
    else ctx.rect(x, y, w, h);
  };
  if (st.shadow) {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 4;
    outer(0, 0, W + 2 * bw, H + 2 * bw);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
  }
  if (bw) {
    outer(0, 0, W + 2 * bw, H + 2 * bw);
    ctx.fillStyle = st.border.color;
    ctx.fill();
  }
  ctx.save();
  ctx.beginPath();
  if (st.radius === -1) ctx.ellipse(bw + W / 2, bw + H / 2, W / 2, H / 2, 0, 0, Math.PI * 2);
  else if (st.radius && ctx.roundRect) ctx.roundRect(bw, bw, W, H, st.radius);
  else ctx.rect(bw, bw, W, H);
  ctx.clip();
  ctx.drawImage(image, bw, bw, W, H);
  ctx.restore();
  return { src: canvas.toDataURL('image/png'), width: Math.round(W + 2 * bw + sh), height: Math.round(H + 2 * bw + sh) };
}
