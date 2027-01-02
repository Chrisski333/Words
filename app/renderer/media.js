// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Audio and video files in a document (ported from TextPAD's Media).
//
// A media file is shown in the text as a picture: a player bar for audio, the first frame of a
// video (or a drawn placeholder). The picture is <img data-media="id">; the file itself is kept
// in the MediaStore of the document and stored in .wsd/.txtp files as
//   <media><item id name video>base64</item></media>
// A double click on the picture (or "Play" on the Picture tab) opens a player over it.
//
// Since 0.5.5 as in Word, Writer and Pages:
//   - online videos (YouTube, Vimeo, Dailymotion or any https address, also from an embed code):
//     <img data-media-url="https://…"> with a drawn poster; played in the browser of the system,
//   - playback options on the picture: data-media-loop="loop|alternate" (repeat; back and forth for
//     videos), data-media-start / data-media-end (seconds: trimming), data-media-volume (0–100),
//     data-media-muted="1",
//   - a poster frame chosen from the video (posterOf(item, time)),
//   - recording audio (WebRecorder here on mobile; on the desktop the program records, recorder.rs).

export const MAX_MEDIA_SIZE = 40 * 1024 * 1024;
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'wma'];
export const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'avi', 'wmv', 'ogv'];

const MIME = {
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4',
  aac: 'audio/aac', opus: 'audio/ogg', wma: 'audio/x-ms-wma', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm',
  mkv: 'video/x-matroska', mov: 'video/quicktime', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', ogv: 'video/ogg',
};

// the playback options of a media picture (attributes kept by sanitize.js and the formats)
export const MEDIA_DATA = ['data-media-url', 'data-media-loop', 'data-media-start', 'data-media-end', 'data-media-volume', 'data-media-muted'];

function extensionOf(name) {
  return String(name).split('.').pop().toLowerCase();
}

export function isVideoFile(name) {
  return VIDEO_EXTENSIONS.includes(extensionOf(name));
}

export function mimeOf(name) {
  return MIME[extensionOf(name)] || 'application/octet-stream';
}

function toBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

function fromBase64(text) {
  const raw = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function xmlEscape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// The media files of a document by id (> 0).
export class MediaStore {
  constructor() {
    this.items = new Map();
  }

  get isEmpty() {
    return this.items.size === 0;
  }

  get(id) {
    return this.items.get(Number(id)) || null;
  }

  // item: {name, video, data: Uint8Array}; returns the new id.
  add(item) {
    const id = Math.max(0, ...this.items.keys()) + 1;
    this.items.set(id, { name: String(item.name).slice(0, 255), video: !!item.video, data: item.data });
    return id;
  }

  // The ids used by the pictures in an element.
  usedIds(root) {
    const ids = new Set();
    for (const img of root.querySelectorAll('img[data-media]')) if (this.items.has(Number(img.dataset.media))) ids.add(Number(img.dataset.media));
    return ids;
  }

  // The <media> element of the files that are used (ids: a set, or all when omitted).
  toXml(ids) {
    let out = '<media>';
    for (const [id, item] of this.items) {
      if (ids && !ids.has(id)) continue;
      out += `<item id="${id}" name="${xmlEscape(item.name)}" video="${item.video ? 1 : 0}">${toBase64(item.data)}</item>`;
    }
    return out + '</media>';
  }

  static fromElement(element) {
    const store = new MediaStore();
    for (const node of element.children) {
      if (node.localName !== 'item') continue;
      const id = Math.round(Number(node.getAttribute('id')));
      if (!(id > 0 && id <= 1000000)) continue;
      let data;
      try {
        data = fromBase64(node.textContent || '');
      } catch {
        continue;
      }
      if (!data.length || data.length > MAX_MEDIA_SIZE) continue;
      store.items.set(id, { name: (node.getAttribute('name') || '').slice(0, 255), video: node.getAttribute('video') === '1', data });
    }
    return store;
  }
}

// ---------------------------------------------------------------------------
// The picture in the text
// ---------------------------------------------------------------------------

function playSymbol(ctx, x, y, radius, background) {
  ctx.fillStyle = background;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(x - radius * 0.3, y - radius * 0.5);
  ctx.lineTo(x + radius * 0.55, y);
  ctx.lineTo(x - radius * 0.3, y + radius * 0.5);
  ctx.closePath();
  ctx.fill();
}

function elide(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  let a = Math.floor(text.length / 2);
  let b = a;
  while (a > 1 && ctx.measureText(text.slice(0, a) + '…' + text.slice(b)).width > width) {
    a -= 1;
    b += 1;
  }
  return text.slice(0, a) + '…' + text.slice(b);
}

// A drawn player: a bar for audio, a dark frame for a video without a picture.
function drawnPoster(item) {
  const [w, h] = item.video ? [480, 270] : [420, 56];
  const canvas = document.createElement('canvas');
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);
  ctx.fillStyle = item.video ? '#202020' : '#f1f3f4';
  ctx.strokeStyle = '#787878';
  ctx.beginPath();
  ctx.roundRect(0.5, 0.5, w - 1, h - 1, 10);
  ctx.fill();
  ctx.stroke();
  ctx.font = `${item.video ? 16 : 14}px "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  if (item.video) {
    playSymbol(ctx, w / 2, h / 2 - 12, 30, 'rgba(255,255,255,.24)');
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.fillText(elide(ctx, item.name, w - 24), w / 2, h - 29);
  } else {
    playSymbol(ctx, 28, 28, 16, '#00853a');
    ctx.fillStyle = '#282828';
    ctx.fillText(elide(ctx, item.name, w - 70), 56, 17);
    ctx.fillStyle = '#c8c8c8';
    ctx.beginPath();
    ctx.roundRect(56, 36, w - 72, 5, 2.5);
    ctx.fill();
  }
  return { src: canvas.toDataURL('image/png'), width: w, height: h };
}

// The first frame of a video with a play symbol, or null when it cannot be decoded.
function videoFrame(item, time = null) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([item.data], { type: mimeOf(item.name) }));
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 5000);
    video.addEventListener('error', () => finish(null));
    video.addEventListener('loadeddata', () => {
      const d = video.duration || 0;
      video.currentTime = time === null ? Math.min(0.5, d / 4) : Math.max(0, Math.min(Number.isFinite(d) && d > 0 ? d - 0.05 : time, time));
    });
    video.addEventListener('seeked', () => {
      if (!video.videoWidth) return finish(null);
      const scale = Math.min(1, 640 / video.videoWidth, 360 / video.videoHeight);
      const w = Math.round(video.videoWidth * scale);
      const h = Math.round(video.videoHeight * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, w, h);
      playSymbol(ctx, w / 2, h / 2, 34, 'rgba(0,0,0,.55)');
      finish({ src: canvas.toDataURL('image/png'), width: w, height: h });
    });
    video.src = url;
  });
}

// The picture of a media file: {src, width, height} (width and height in CSS pixels).
// time: the frame for the poster (seconds), else one near the start.
export async function posterOf(item, time = null) {
  if (item.video) {
    const frame = await videoFrame(item, time);
    if (frame) return frame;
  }
  return drawnPoster(item);
}

// ---------------------------------------------------------------------------
// Playback options
// ---------------------------------------------------------------------------

// {loop: '' | 'loop' | 'alternate', start, end (seconds, end 0 = to the end), volume (0–100), muted}
export function mediaOptions(img) {
  const d = img?.dataset || {};
  const num = (v, max) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(max, n) : 0;
  };
  const volume = d.mediaVolume === undefined || d.mediaVolume === '' ? 100 : Math.max(0, Math.min(100, Math.round(Number(d.mediaVolume) || 0)));
  return {
    loop: ['loop', 'alternate'].includes(d.mediaLoop) ? d.mediaLoop : '',
    start: num(d.mediaStart, 86400),
    end: num(d.mediaEnd, 86400),
    volume,
    muted: d.mediaMuted === '1',
  };
}

export function setMediaOptions(img, o) {
  const set = (key, value) => {
    if (value === '' || value === null || value === undefined || value === false) delete img.dataset[key];
    else img.dataset[key] = String(value);
  };
  set('mediaLoop', ['loop', 'alternate'].includes(o.loop) ? o.loop : '');
  set('mediaStart', o.start > 0 ? Math.round(o.start * 10) / 10 : '');
  set('mediaEnd', o.end > 0 && o.end > (o.start || 0) ? Math.round(o.end * 10) / 10 : '');
  set('mediaVolume', Number.isFinite(o.volume) && o.volume < 100 ? Math.max(0, Math.round(o.volume)) : '');
  set('mediaMuted', o.muted ? '1' : '');
}

// 83.5 → "1:23.5"; 3725 → "1:02:05"
export function formatTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s - h * 3600 - m * 60;
  const sec = (Math.round(rest * 10) / 10).toString().replace(/^(\d)(\.|$)/, '0$1$2');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// "1:23.5", "83.5", "1:02:05" → seconds (null when it is no time)
export function parseTime(text) {
  const parts = String(text ?? '').trim().replace(',', '.').split(':');
  if (!parts[0] || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return parts.length === 1 && parts[0] === '' ? 0 : null;
  return parts.reduce((sum, p) => sum * 60 + Number(p), 0);
}

// ---------------------------------------------------------------------------
// Online videos (Word: Insert → Online Video)
// ---------------------------------------------------------------------------

// The video of an address or an embed code (<iframe src="…">): {url, embed, provider, id} or null.
// Only https addresses are accepted.
export function parseOnlineVideo(text) {
  let input = String(text || '').trim();
  const frame = /<iframe[^>]*\ssrc\s*=\s*["']([^"']+)["']/i.exec(input);
  if (frame) input = frame[1].replace(/&amp;/g, '&');
  if (input.startsWith('//')) input = `https:${input}`;
  if (!/^https?:\/\//i.test(input)) input = `https://${input}`;
  let u;
  try {
    u = new URL(input);
  } catch {
    return null;
  }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const seconds = (v) => {
    const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(v || '');
    return m ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) : 0;
  };
  // YouTube
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (/^(youtube\.com|youtube-nocookie\.com|music\.youtube\.com)$/.test(host)) {
    id = u.searchParams.get('v') || (/^\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(u.pathname) || [])[1] || null;
  }
  if (id && /^[\w-]{6,20}$/.test(id)) {
    const start = seconds(u.searchParams.get('t') || u.searchParams.get('start'));
    return { provider: 'YouTube', id, start, url: `https://www.youtube.com/watch?v=${id}${start ? `&t=${start}s` : ''}`,
      embed: `https://www.youtube-nocookie.com/embed/${id}${start ? `?start=${start}` : ''}` };
  }
  // Vimeo
  const vimeo = host === 'vimeo.com' ? /^\/(?:video\/)?(\d{4,12})/.exec(u.pathname) : host === 'player.vimeo.com' ? /^\/video\/(\d{4,12})/.exec(u.pathname) : null;
  if (vimeo) return { provider: 'Vimeo', id: vimeo[1], start: 0, url: `https://vimeo.com/${vimeo[1]}`, embed: `https://player.vimeo.com/video/${vimeo[1]}` };
  // Dailymotion
  const dm = host === 'dai.ly' ? /^\/([a-z0-9]{5,12})/i.exec(u.pathname) : host === 'dailymotion.com' ? /^\/(?:embed\/)?video\/([a-z0-9]{5,12})/i.exec(u.pathname) : null;
  if (dm) return { provider: 'Dailymotion', id: dm[1], start: 0, url: `https://www.dailymotion.com/video/${dm[1]}`, embed: `https://www.dailymotion.com/embed/video/${dm[1]}` };
  // any other page or file
  const url = u.href;
  if (url.length > 2000) return null;
  return { provider: host, id: '', start: 0, url, embed: url };
}

// A drawn poster of an online video (the picture of the video is not loaded: no request is made
// before the video is played).
export function onlinePoster(info, title = '') {
  const w = 480;
  const h = 270;
  const canvas = document.createElement('canvas');
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);
  const colors = { YouTube: '#c4302b', Vimeo: '#1ab7ea', Dailymotion: '#0066dc' };
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#2b2b2b');
  grad.addColorStop(1, '#141414');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, 10);
  ctx.fill();
  playSymbol(ctx, w / 2, h / 2 - 10, 34, colors[info.provider] || 'rgba(255,255,255,.28)');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 16px "Segoe UI", system-ui, sans-serif';
  ctx.fillText(elide(ctx, title || info.provider, w - 32), w / 2, h - 52);
  ctx.fillStyle = '#b8b8b8';
  ctx.font = '12px "Segoe UI", system-ui, sans-serif';
  ctx.fillText(elide(ctx, info.url.replace(/^https:\/\/(www\.)?/, ''), w - 32), w / 2, h - 30);
  // the globe: an online video
  ctx.strokeStyle = '#d0d0d0';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(w - 26, 26, 11, 0, Math.PI * 2);
  ctx.ellipse(w - 26, 26, 5, 11, 0, 0, Math.PI * 2);
  ctx.moveTo(w - 37, 26);
  ctx.lineTo(w - 15, 26);
  ctx.stroke();
  return { src: canvas.toDataURL('image/png'), width: w, height: h };
}

// ---------------------------------------------------------------------------
// Recording audio in the web view (Android, iOS; the desktop records in the program)
// ---------------------------------------------------------------------------

export class WebRecorder {
  static get available() {
    return typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'].find((x) => MediaRecorder.isTypeSupported?.(x)) || '';
    this.recorder = new MediaRecorder(this.stream, type ? { mimeType: type } : undefined);
    this.chunks = [];
    this.recorder.ondataavailable = (e) => { if (e.data?.size) this.chunks.push(e.data); };
    this.recorder.start(500);
    this.started = performance.now();
    // the level from an analyser
    try {
      this.context = new AudioContext();
      this.analyser = this.context.createAnalyser();
      this.context.createMediaStreamSource(this.stream).connect(this.analyser);
      this.buffer = new Float32Array(this.analyser.fftSize);
    } catch {
      this.analyser = null;
    }
  }

  level() {
    let peak = 0;
    if (this.analyser) {
      this.analyser.getFloatTimeDomainData(this.buffer);
      for (const v of this.buffer) peak = Math.max(peak, Math.abs(v));
    }
    return { level: peak, seconds: (performance.now() - this.started) / 1000, recording: true, full: false };
  }

  // {data: Uint8Array, extension}
  async stop() {
    if (!this.recorder) return null;
    const stopped = new Promise((resolve) => { this.recorder.onstop = resolve; });
    this.recorder.stop();
    await stopped;
    for (const track of this.stream.getTracks()) track.stop();
    this.context?.close();
    const type = this.recorder.mimeType || 'audio/webm';
    const blob = new Blob(this.chunks, { type });
    this.recorder = null;
    return { data: new Uint8Array(await blob.arrayBuffer()), extension: /mp4/.test(type) ? 'm4a' : /ogg/.test(type) ? 'ogg' : 'webm' };
  }
}

// ---------------------------------------------------------------------------
// The player
// ---------------------------------------------------------------------------

export class MediaPlayer {
  constructor() {
    this.box = null;
    this.url = null;
    this.onKey = (event) => {
      if (event.key === 'Escape') this.close();
    };
  }

  // Plays a media file over its picture, with the playback options of the picture.
  open(img, item, options = mediaOptions(img)) {
    this.close();
    const rect = img.getBoundingClientRect();
    this.url = URL.createObjectURL(new Blob([item.data], { type: mimeOf(item.name) }));
    const player = document.createElement(item.video ? 'video' : 'audio');
    player.controls = true;
    player.volume = options.volume / 100;
    player.muted = options.muted;
    player.src = this.url;
    this.follow(player, options, !!item.video);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'media-close';
    close.textContent = '×';
    close.addEventListener('click', () => this.close());
    this.box = document.createElement('div');
    this.box.className = 'media-player' + (item.video ? ' video' : '');
    this.box.append(player, close);
    const width = Math.max(rect.width, item.video ? 240 : 300);
    this.box.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - width - 4))}px`;
    this.box.style.top = `${Math.max(4, rect.top)}px`;
    this.box.style.width = `${width}px`;
    if (item.video) player.style.height = `${Math.max(rect.height, 135)}px`;
    document.body.append(this.box);
    document.addEventListener('keydown', this.onKey, true);
    player.focus();
  }

  get isOpen() {
    return !!this.box;
  }

  // start and end (trimmed), repeat, back and forth (videos: played backwards by stepping)
  follow(player, o, video) {
    const start = o.start || 0;
    const end = () => (o.end > start ? Math.min(o.end, player.duration || o.end) : player.duration || Infinity);
    let backwards = false;
    let timer = 0;
    const playFromStart = () => {
      player.currentTime = start;
      player.play().catch(() => {});
    };
    player.addEventListener('loadedmetadata', () => playFromStart(), { once: true });
    const atEnd = () => {
      if (o.loop === 'loop') playFromStart();
      else if (o.loop === 'alternate' && video) {
        player.pause();
        backwards = true;
        const step = () => {
          if (!this.box || !backwards) return;
          const t = player.currentTime - 1 / 25;
          if (t <= start) {
            backwards = false;
            playFromStart();
            return;
          }
          player.currentTime = t;
          timer = setTimeout(step, 40);
        };
        step();
      } else if (o.loop === 'alternate') playFromStart();
      else player.pause();
    };
    player.addEventListener('timeupdate', () => {
      if (!backwards && !player.paused && player.currentTime >= end() - 0.05 && o.end > start) atEnd();
    });
    player.addEventListener('ended', () => { if (!backwards) atEnd(); });
    player.addEventListener('play', () => {
      backwards = false;
      clearTimeout(timer);
      if (player.currentTime < start - 0.1 || player.currentTime >= end() - 0.05) player.currentTime = start;
    });
    this.stopFollow = () => clearTimeout(timer);
  }

  close() {
    if (!this.box) return;
    this.stopFollow?.();
    const player = this.box.querySelector('audio, video');
    player.pause();
    player.removeAttribute('src');
    player.load();
    this.box.remove();
    this.box = null;
    URL.revokeObjectURL(this.url);
    this.url = null;
    document.removeEventListener('keydown', this.onKey, true);
  }
}
