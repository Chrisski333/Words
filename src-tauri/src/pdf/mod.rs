// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The own PDF engine of Words (no PDFium or other PDF library): reading, rendering, editing,
// saving and writing PDF files. Ported from the C++ PDF reader of TextPAD.

pub mod convert;
pub mod crypt;
pub mod editor;
pub mod embed;
pub mod export;
pub mod data;
pub mod document;
pub mod filters;
pub mod font;
pub mod function;
pub mod geom;
pub mod graphics;
pub mod icc;
pub mod jbig2;
pub mod layout;
pub mod loaded_font;
pub mod object;
pub mod path;
pub mod pdfa;
pub mod render;
pub mod saver;
pub mod tables;
