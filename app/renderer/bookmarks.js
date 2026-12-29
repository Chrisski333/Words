// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors

// The block with a bookmark: <p data-bookmark="name other">. Bookmarks come from DOCX, ODT and RTF
// files (internal links "#name") and are written back there.
export function bookmarkTarget(root, name) {
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    // keep the name
  }
  return [...root.querySelectorAll('[data-bookmark]')].find((e) => e.dataset.bookmark.split(' ').includes(decoded)) || null;
}

// Adds a bookmark name to a block.
export function addBookmark(block, name) {
  const clean = String(name).replace(/\s+/g, '_').slice(0, 120);
  if (!clean || !block?.dataset) return;
  const names = (block.dataset.bookmark || '').split(' ').filter(Boolean);
  if (!names.includes(clean)) names.push(clean);
  block.dataset.bookmark = names.join(' ');
}
