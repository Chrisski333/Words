// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The dialogs for audio and video (media.js): online video (Word), playback options with trimming
// (Pages "Edit Movie", Writer's media playback), poster frame (Word, Pages) and recording audio
// (Pages "Record Audio").

import { dialog, el, okCancel } from './ui.js';
import { t } from './i18n.js';
import { WebRecorder, formatTime, mimeOf, parseOnlineVideo, parseTime } from './media.js';

function field(label, input) {
  return el('label', { class: 'field' }, el('span', null, label), input);
}

function checkbox(label, checked) {
  const input = el('input', { type: 'checkbox' });
  input.checked = !!checked;
  return { input, node: el('label', { class: 'check' }, input, el('span', null, label)) };
}

// Online video: the address or the embed code and a title. Resolves with {info, title} or null.
export async function onlineVideoDialog() {
  const address = el('textarea', { rows: 3, cols: 52, autofocus: true, placeholder: 'https://www.youtube.com/watch?v=…' });
  const title = el('input', { type: 'text', maxlength: 200 });
  const status = el('p', { class: 'hint media-hint' }, t('Paste the address of the video or its embed code (YouTube, Vimeo, Dailymotion or another https address).'));
  const check = () => {
    const info = parseOnlineVideo(address.value);
    status.textContent = !address.value.trim()
      ? t('Paste the address of the video or its embed code (YouTube, Vimeo, Dailymotion or another https address).')
      : info ? `${t('Video:')} ${info.provider} – ${info.url}` : t('This is not an https address of a video.');
    status.classList.toggle('error', !!address.value.trim() && !info);
  };
  address.addEventListener('input', check);
  const content = el('div', { class: 'form-grid media-dialog' },
    field(t('Address or embed code:'), address), field(t('Title (optional):'), title), status,
    el('p', { class: 'hint' }, t('The video is played in your browser. Nothing is loaded before you play it.')));
  const ok = await dialog(t('Online video'), content, [{ label: t('Cancel'), value: null }, { label: t('Insert'), value: true, primary: true }], {
    validate: () => {
      check();
      return !!parseOnlineVideo(address.value);
    },
  });
  if (!ok) return null;
  return { info: parseOnlineVideo(address.value), title: title.value.trim() };
}

// Playback options of a media file, with a preview to choose the start and the end.
// item: {name, video, data}; options: mediaOptions(). Resolves with the new options or null.
export async function playbackDialog(item, options) {
  const url = URL.createObjectURL(new Blob([item.data], { type: mimeOf(item.name) }));
  const player = el(item.video ? 'video' : 'audio', { controls: true, class: 'media-preview', src: url });
  player.preload = 'metadata';
  const start = el('input', { type: 'text', value: formatTime(options.start), size: 9 });
  const end = el('input', { type: 'text', value: options.end ? formatTime(options.end) : '', size: 9, placeholder: t('End of the file') });
  const setStart = el('button', { type: 'button', class: 'btn', onclick: () => { start.value = formatTime(player.currentTime); } }, t('Current position'));
  const setEnd = el('button', { type: 'button', class: 'btn', onclick: () => { end.value = formatTime(player.currentTime); } }, t('Current position'));
  const length = el('span', { class: 'hint' });
  player.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(player.duration)) length.textContent = `${t('Length:')} ${formatTime(player.duration)}`;
  });
  const repeat = el('select', null, [['', t('None')], ['loop', t('Loop')], ...(item.video ? [['alternate', t('Back and forth')]] : [])]
    .map(([v, label]) => el('option', { value: v }, label)));
  repeat.value = options.loop && (item.video || options.loop === 'loop') ? options.loop : '';
  const volume = el('input', { type: 'range', min: 0, max: 100, step: 5, value: String(options.volume) });
  const volumeLabel = el('span', { class: 'hint' }, `${options.volume} %`);
  volume.addEventListener('input', () => {
    volumeLabel.textContent = `${volume.value} %`;
    player.volume = Number(volume.value) / 100;
  });
  player.volume = options.volume / 100;
  const mute = checkbox(t('Mute'), options.muted);
  mute.input.addEventListener('change', () => { player.muted = mute.input.checked; });
  player.muted = options.muted;
  const error = el('p', { class: 'hint error' });
  const content = el('div', { class: 'form-grid media-dialog' },
    player, length,
    el('div', { class: 'media-row' }, field(t('Start:'), start), setStart),
    el('div', { class: 'media-row' }, field(t('End:'), end), setEnd),
    field(t('Repeat:'), repeat),
    el('div', { class: 'media-row' }, field(t('Volume:'), volume), volumeLabel), mute.node, error);
  const read = () => {
    const s = parseTime(start.value);
    const e = end.value.trim() ? parseTime(end.value) : 0;
    if (s === null || e === null) {
      error.textContent = t('Enter times as minutes:seconds (for example 1:05).');
      return null;
    }
    if (e && e <= s) {
      error.textContent = t('The end must come after the start.');
      return null;
    }
    return { loop: repeat.value, start: s, end: e, volume: Number(volume.value), muted: mute.input.checked };
  };
  try {
    const ok = await dialog(t('Playback options'), content, okCancel(), { validate: () => read() !== null });
    return ok ? read() : null;
  } finally {
    player.pause();
    player.removeAttribute('src');
    player.load();
    URL.revokeObjectURL(url);
  }
}

// The poster frame of a video: a frame chosen with the slider, or a picture from a file.
// Resolves with {time} or {file: true} or null.
export async function posterFrameDialog(item) {
  const url = URL.createObjectURL(new Blob([item.data], { type: mimeOf(item.name) }));
  const video = el('video', { class: 'media-preview', src: url, muted: true });
  video.preload = 'auto';
  video.muted = true;
  const slider = el('input', { type: 'range', min: 0, max: 1000, step: 1, value: 0 });
  const time = el('span', { class: 'hint' }, formatTime(0));
  const seek = () => {
    if (!Number.isFinite(video.duration)) return;
    video.currentTime = video.duration * Number(slider.value) / 1000;
    time.textContent = formatTime(video.currentTime);
  };
  slider.addEventListener('input', seek);
  video.addEventListener('loadedmetadata', () => {
    video.currentTime = Math.min(0.5, (video.duration || 0) / 4);
    slider.value = String(Math.round(video.currentTime / (video.duration || 1) * 1000));
    time.textContent = formatTime(video.currentTime);
  });
  const content = el('div', { class: 'form-grid media-dialog' },
    el('p', { class: 'hint' }, t('Choose the frame that the document shows for the video.')), video,
    el('div', { class: 'media-row' }, slider, time));
  try {
    const result = await dialog(t('Poster frame'), content, [
      { label: t('Cancel'), value: null },
      { label: t('Image from file...'), value: 'file' },
      { label: t('Use this frame'), value: 'frame', primary: true },
    ], { wide: true });
    if (result === 'file') return { file: true };
    return result === 'frame' ? { time: video.currentTime } : null;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

// Recording audio. recorder: {start(), level(), stop() → {data, extension} | null}.
// Resolves with {data, extension} or null.
export async function recordDialog(recorder) {
  const button = el('button', { type: 'button', class: 'btn record-button' }, `● ${t('Record')}`);
  const time = el('span', { class: 'record-time' }, formatTime(0).replace(/\.\d$/, ''));
  const meter = el('div', { class: 'record-meter' }, el('div', { class: 'record-level' }));
  const status = el('p', { class: 'hint' }, t('Click Record and speak. Click Stop when you are done.'));
  const preview = el('audio', { controls: true, class: 'media-preview', hidden: true });
  let state = 'idle';
  let result = null;
  let timer = 0;
  let previewUrl = null;
  const poll = async () => {
    if (state !== 'recording') return;
    try {
      const l = await recorder.level();
      time.textContent = formatTime(l.seconds).replace(/\.\d$/, '');
      meter.firstChild.style.width = `${Math.round(Math.min(1, Math.sqrt(l.level || 0)) * 100)}%`;
      if (l.full) {
        status.textContent = t('The maximum length was reached.');
        await stop();
        return;
      }
    } catch {
      // the level is only a display
    }
    timer = setTimeout(poll, 120);
  };
  const stop = async () => {
    if (state !== 'recording') return;
    state = 'stopping';
    clearTimeout(timer);
    button.disabled = true;
    try {
      result = await recorder.stop();
    } catch (e) {
      status.textContent = String(e?.message || e);
      result = null;
    }
    button.disabled = false;
    meter.firstChild.style.width = '0';
    state = 'idle';
    button.textContent = `● ${t('Record again')}`;
    if (result?.data?.length) {
      status.textContent = t('Recorded. Click Insert to add it to the document.');
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(new Blob([result.data], { type: mimeOf(`x.${result.extension}`) }));
      preview.src = previewUrl;
      preview.hidden = false;
    } else {
      status.textContent = t('Nothing was recorded.');
    }
  };
  button.addEventListener('click', async () => {
    if (state === 'recording') {
      await stop();
      return;
    }
    if (state !== 'idle') return;
    preview.hidden = true;
    preview.pause();
    try {
      state = 'starting';
      await recorder.start();
    } catch (e) {
      state = 'idle';
      status.textContent = `${t('The microphone could not be used.')} (${String(e?.message || e)})`;
      return;
    }
    state = 'recording';
    result = null;
    button.textContent = `■ ${t('Stop')}`;
    status.textContent = t('Recording…');
    poll();
  });
  const content = el('div', { class: 'form-grid media-dialog record-dialog' },
    el('div', { class: 'media-row' }, button, time), meter, status, preview);
  try {
    const ok = await dialog(t('Record audio'), content, [{ label: t('Cancel'), value: null }, { label: t('Insert'), value: true, primary: true }], {
      validate: () => state === 'idle' && !!result?.data?.length,
    });
    return ok ? result : null;
  } finally {
    if (state === 'recording') await stop();
    clearTimeout(timer);
    preview.pause();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }
}

// The recorder of this system: the program (desktop) or the web view (mobile).
export function systemRecorder(ws) {
  let web = null;
  return {
    async start() {
      try {
        await ws.audioRecordStart();
        web = null;
      } catch (e) {
        if (!/unsupported/.test(String(e)) || !WebRecorder.available) throw e;
        web = new WebRecorder();
        await web.start();
      }
    },
    level: () => (web ? web.level() : ws.audioRecordLevel()),
    async stop() {
      if (web) return web.stop();
      const data = await ws.audioRecordStop();
      return data?.length ? { data, extension: 'wav' } : null;
    },
  };
}
