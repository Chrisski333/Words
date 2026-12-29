// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// The layout of a PDF page for the conversion into a text document (convert.rs): finds text
// columns and tables in the lines of a page.
//
// The lines are cut into fragments where there is a wide gap (wider than about one em), and the
// fragments are grouped into rows (by their baseline). Going down the page, consecutive rows that
// share a vertical gap (a gutter that no fragment of these rows covers) form a region:
// - a region whose cells hold running text (long fragments with many characters) is a set of
//   text columns: each column becomes its own text, the columns a column section;
// - another region with at least two rows that have text in two or more cells is a table;
// - anything else stays plain text (paragraphs in the order of the content).
// List markers followed by a wide gap (a bullet or "1.") do not make a table.

use super::convert::Line;

#[derive(Clone, Copy)]
struct Frag {
    line: usize,
    start: usize,
    end: usize,
    left: f64,
    right: f64,
}

struct Row {
    lines: Vec<usize>,
    baseline: f64,
    size: f64,
}

pub(crate) enum Block {
    /// Lines in the order of the content.
    Plain(Vec<Line>),
    /// Text columns: the lines of each column, the column widths (points) and the gap.
    Columns { top: f64, columns: Vec<Vec<Line>>, widths: Vec<f64>, gap: f64 },
    /// A table: rows of cells, each cell its lines; the column widths (points).
    Table { top: f64, rows: Vec<Vec<Vec<Line>>>, widths: Vec<f64> },
}

const MAX_ROWS: usize = 400;

fn is_marker(text: &str) -> bool {
    let t = text.trim();
    let n = t.chars().count();
    if n == 0 || n > 4 {
        return false;
    }
    if n == 1 && "•‣◦▪–-*·■□●○➢►✓".contains(t) {
        return true;
    }
    let last = t.chars().last().unwrap();
    (last == '.' || last == ')') && t.chars().take(n - 1).all(|c| c.is_ascii_alphanumeric())
}

/// Cuts a line into fragments at gaps wider than min_gap (spaces are not part of a fragment).
fn fragments_of(index: usize, line: &Line, min_gap: f64, out: &mut Vec<Frag>) {
    let mut current: Option<Frag> = None;
    for (i, c) in line.chars.iter().enumerate() {
        if c.text.trim().is_empty() {
            continue;
        }
        let (l, r) = (c.origin.x, c.origin.x + c.advance.max(0.0));
        match &mut current {
            Some(f) if l - f.right <= min_gap => {
                f.end = i + 1;
                f.right = f.right.max(r);
            }
            _ => {
                if let Some(f) = current.take() {
                    out.push(f);
                }
                current = Some(Frag { line: index, start: i, end: i + 1, left: l, right: r });
            }
        }
    }
    if let Some(f) = current {
        out.push(f);
    }
}

/// A fragment as a line of its own.
fn frag_line(lines: &[Line], f: &Frag) -> Line {
    let source = &lines[f.line];
    let chars = source.chars[f.start..f.end].to_vec();
    let text = chars.iter().map(|c| c.text.as_str()).collect();
    Line { chars, left: f.left, right: f.right, baseline: source.baseline, size: source.size, text }
}

/// The gutters of a set of fragments: gaps of at least min_gap between the occupied intervals.
fn gutters(frags: &[&Frag], min_gap: f64) -> Vec<(f64, f64)> {
    let mut spans: Vec<(f64, f64)> = frags.iter().map(|f| (f.left, f.right)).collect();
    spans.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut out = Vec::new();
    let mut reach = f64::NEG_INFINITY;
    for (l, r) in spans {
        if reach.is_finite() && l - reach >= min_gap {
            out.push((reach, l));
        }
        reach = reach.max(r);
    }
    out
}

fn cell_of(f: &Frag, gutters: &[(f64, f64)]) -> usize {
    let centre = (f.left + f.right) / 2.0;
    gutters.iter().filter(|g| g.1 <= centre).count()
}

/// Gaps between the cells of a region (left, right).
type Gutters = Vec<(f64, f64)>;

enum Kind {
    Columns,
    Table,
}

fn classify(lines: &[Line], frags: &[&Frag], rows: &[&Row], gutters: &[(f64, f64)], frag_row: &dyn Fn(&Frag) -> usize) -> Option<Kind> {
    if gutters.is_empty() || rows.len() < 2 {
        return None;
    }
    let cells = gutters.len() + 1;
    let mut per_cell: Vec<Vec<&Frag>> = vec![Vec::new(); cells];
    for f in frags {
        per_cell[cell_of(f, gutters)].push(f);
    }
    if per_cell.iter().any(|c| c.is_empty()) {
        return None;
    }
    // list markers before the text: not a table
    if per_cell[0].iter().all(|f| is_marker(&frag_line(lines, f).text)) {
        return None;
    }
    // running text in every column: one fragment per column and row, mostly long lines
    let mut counts: std::collections::HashMap<(usize, usize), usize> = std::collections::HashMap::new();
    for f in frags {
        *counts.entry((frag_row(f), cell_of(f, gutters))).or_default() += 1;
    }
    let prose = cells <= 4
        && counts.values().all(|&n| n == 1)
        && rows.len() >= 4
        && per_cell.iter().all(|c| {
            let left = c.iter().map(|f| f.left).fold(f64::INFINITY, f64::min);
            let right = c.iter().map(|f| f.right).fold(f64::NEG_INFINITY, f64::max);
            let width = (right - left).max(1.0);
            let long = c.iter().filter(|f| f.right - f.left >= width * 0.6).count();
            let chars: usize = c.iter().map(|f| f.end - f.start).sum();
            c.len() >= 3 && long * 10 >= c.len() * 6 && chars >= c.len() * 15
        });
    if prose {
        return Some(Kind::Columns);
    }
    // rows with text in at least two cells
    let mut filled = vec![0usize; rows.len()];
    let mut seen: Vec<Vec<bool>> = vec![vec![false; cells]; rows.len()];
    for f in frags {
        let r = frag_row(f);
        let c = cell_of(f, gutters);
        if !seen[r][c] {
            seen[r][c] = true;
            filled[r] += 1;
        }
    }
    (filled.iter().filter(|&&n| n >= 2).count() >= 2).then_some(Kind::Table)
}

pub(crate) fn analyse(lines: Vec<Line>) -> Vec<Block> {
    if lines.is_empty() {
        return Vec::new();
    }
    // rows by baseline
    let mut order: Vec<usize> = (0..lines.len()).collect();
    order.sort_by(|&a, &b| lines[a].baseline.total_cmp(&lines[b].baseline));
    let mut rows: Vec<Row> = Vec::new();
    for i in order {
        let l = &lines[i];
        if let Some(row) = rows.last_mut() {
            if (l.baseline - row.baseline).abs() < row.size.max(l.size).max(1.0) * 0.4 {
                row.lines.push(i);
                row.size = row.size.max(l.size);
                continue;
            }
        }
        rows.push(Row { lines: vec![i], baseline: l.baseline, size: l.size });
    }
    if rows.len() > MAX_ROWS {
        return vec![Block::Plain(lines)];
    }
    let mut row_of_line = vec![0usize; lines.len()];
    let mut frags: Vec<Vec<Frag>> = Vec::with_capacity(rows.len());
    for (r, row) in rows.iter().enumerate() {
        let mut out = Vec::new();
        for &i in &row.lines {
            row_of_line[i] = r;
            fragments_of(i, &lines[i], (lines[i].size * 1.1).max(4.0), &mut out);
        }
        frags.push(out);
    }
    let frag_row = |f: &Frag| row_of_line[f.line];

    // regions, top down
    let mut regions: Vec<(usize, usize, Kind, Gutters)> = Vec::new();
    let mut start = 0;
    while start < rows.len() {
        let mut end = start;
        let mut best: Option<(usize, Kind, Gutters)> = None;
        while end < rows.len() {
            let set: Vec<&Frag> = frags[start..=end].iter().flatten().collect();
            let size = rows[start..=end].iter().map(|r| r.size).fold(0.0, f64::max).max(1.0);
            // a paragraph gap that is very large ends a region
            if end > start && rows[end].baseline - rows[end - 1].baseline > size * 4.0 {
                break;
            }
            let g = gutters(&set, size);
            if g.is_empty() {
                break;
            }
            let region_rows: Vec<&Row> = rows[start..=end].iter().collect();
            let shifted = |f: &Frag| frag_row(f) - start;
            match classify(&lines, &set, &region_rows, &g, &shifted) {
                Some(kind) => {
                    // text columns do not run on into a table (the first rows of text columns can look like a
                    // table: that turns into columns)
                    let switched = match (&best, &kind) {
                        (Some((_, Kind::Columns, _)), Kind::Table) => true,
                        (Some((_, Kind::Table, old)), Kind::Table) => g.len() < old.len(),
                        _ => false,
                    };
                    if switched {
                        break;
                    }
                    best = Some((end, kind, g));
                }
                None if matches!(best, Some((_, Kind::Columns, _))) => break,
                None => {}
            }
            end += 1;
        }
        // Text below the columns that is as narrow as the first column looks like part of it: in
        // the order of the content it comes after the other columns.
        if let Some((last, Kind::Columns, g)) = &mut best {
            let later = frags[start..=*last].iter().flatten().filter(|f| cell_of(f, g) > 0).map(|f| f.line).max().unwrap_or(0);
            while *last > start + 3 && frags[*last].iter().all(|f| cell_of(f, g) == 0 && f.line > later) {
                *last -= 1;
            }
        }
        match best {
            Some((last, kind, g)) => {
                regions.push((start, last, kind, g));
                start = last + 1;
            }
            None => start += 1,
        }
    }

    // blocks: plain text between the regions keeps the order of the content
    let mut blocks = Vec::new();
    let mut taken = vec![false; lines.len()];
    let mut next_row = 0;
    let mut lines_opt: Vec<Option<Line>> = Vec::new();
    let plain = |from: usize, to: usize, taken: &mut Vec<bool>, blocks: &mut Vec<Block>, lines_opt: &mut Vec<Option<Line>>| {
        let mut ids: Vec<usize> = rows[from..to].iter().flat_map(|r| r.lines.iter().copied()).collect();
        if ids.is_empty() {
            return;
        }
        ids.sort();
        let mut out = Vec::new();
        for i in ids {
            taken[i] = true;
            if let Some(l) = lines_opt[i].take() {
                out.push(l);
            }
        }
        blocks.push(Block::Plain(out));
    };
    // fragments are copied out of the lines before the lines are moved into plain blocks
    let mut region_blocks: Vec<Block> = Vec::new();
    for (first, last, kind, g) in &regions {
        let set: Vec<&Frag> = frags[*first..=*last].iter().flatten().collect();
        let cells = g.len() + 1;
        let mut lefts = vec![f64::INFINITY; cells];
        let mut rights = vec![f64::NEG_INFINITY; cells];
        for f in &set {
            let c = cell_of(f, g);
            lefts[c] = lefts[c].min(f.left);
            rights[c] = rights[c].max(f.right);
        }
        let widths: Vec<f64> = (0..cells).map(|c| (rights[c] - lefts[c]).max(1.0)).collect();
        let top = rows[*first].baseline - rows[*first].size;
        match kind {
            Kind::Columns => {
                let mut columns: Vec<Vec<Line>> = vec![Vec::new(); cells];
                for f in &set {
                    columns[cell_of(f, g)].push(frag_line(&lines, f));
                }
                for c in &mut columns {
                    c.sort_by(|a, b| a.baseline.total_cmp(&b.baseline).then(a.left.total_cmp(&b.left)));
                }
                let gap = g.iter().map(|(a, b)| b - a).sum::<f64>() / g.len() as f64;
                region_blocks.push(Block::Columns { top, columns, widths, gap });
            }
            Kind::Table => {
                let mut table: Vec<Vec<Vec<Line>>> = Vec::new();
                let mut previous_baseline = f64::NEG_INFINITY;
                for r in *first..=*last {
                    let row = &rows[r];
                    let mut row_frags: Vec<&Frag> = frags[r].iter().collect();
                    row_frags.sort_by(|a, b| a.left.total_cmp(&b.left));
                    let has_first = row_frags.iter().any(|f| cell_of(f, g) == 0);
                    let new_row = table.is_empty() || has_first || row.baseline - previous_baseline > row.size * 1.6;
                    if new_row {
                        table.push(vec![Vec::new(); cells]);
                    }
                    let current = table.last_mut().unwrap();
                    for f in row_frags {
                        current[cell_of(f, g)].push(frag_line(&lines, f));
                    }
                    previous_baseline = row.baseline;
                }
                region_blocks.push(Block::Table { top, rows: table, widths });
            }
        }
    }
    lines_opt.extend(lines.into_iter().map(Some));
    for ((first, last, _, _), block) in regions.iter().zip(region_blocks) {
        plain(next_row, *first, &mut taken, &mut blocks, &mut lines_opt);
        for row in &rows[*first..=*last] {
            for &i in &row.lines {
                taken[i] = true;
            }
        }
        blocks.push(block);
        next_row = last + 1;
    }
    plain(next_row, rows.len(), &mut taken, &mut blocks, &mut lines_opt);
    blocks
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::geom::Point;
    use crate::pdf::render::TextChar;

    fn line(x: f64, y: f64, text: &str) -> Line {
        let mut chars = Vec::new();
        let mut pos = x;
        for ch in text.chars() {
            let c = TextChar {
                text: ch.to_string(),
                origin: Point { x: pos, y },
                bbox: Default::default(),
                advance: 5.0,
                font_size: 10.0,
                angle: 0.0,
                color: [0, 0, 0, 255],
                font: None,
                run: -1,
                glyph: -1,
            };
            pos += 5.0;
            chars.push(c);
        }
        Line { chars, left: x, right: pos, baseline: y, size: 10.0, text: text.into() }
    }

    fn kinds(blocks: &[Block]) -> String {
        blocks
            .iter()
            .map(|b| match b {
                Block::Plain(l) => format!("P{}", l.len()),
                Block::Columns { columns, .. } => format!("C{}", columns.len()),
                Block::Table { rows, widths, .. } => format!("T{}x{}", rows.len(), widths.len()),
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[test]
    fn columns_table_and_text() {
        let mut lines = vec![line(50.0, 50.0, "A heading over the whole width of the page")];
        // two columns of running text (each line its own content line, as in most files)
        for i in 0..8 {
            let y = 80.0 + i as f64 * 12.0;
            lines.push(line(50.0, y, "Left column text with words"));
            lines.push(line(210.0, y, "Right column text with more words"));
        }
        // a table: three columns of short cells
        for i in 0..4 {
            let y = 200.0 + i as f64 * 12.0;
            lines.push(line(50.0, y, &format!("Item {i}")));
            lines.push(line(150.0, y, "12"));
            lines.push(line(250.0, y, "3,50"));
        }
        lines.push(line(50.0, 270.0, "Closing text across the page width again"));
        // a list: markers and a wide gap are not a table
        lines.push(line(50.0, 290.0, "•"));
        lines.push(line(70.0, 290.0, "First point"));
        lines.push(line(50.0, 302.0, "•"));
        lines.push(line(70.0, 302.0, "Second point"));
        let blocks = analyse(lines);
        assert_eq!(kinds(&blocks), "P1 C2 T4x3 P5");
        if let Block::Columns { columns, .. } = &blocks[1] {
            assert_eq!(columns[0].len(), 8);
            assert!(columns[1][0].text.starts_with("Right"));
        }
    }

    #[test]
    fn plain_page() {
        let lines: Vec<Line> = (0..10).map(|i| line(50.0, 50.0 + i as f64 * 12.0, "Just a normal paragraph line of text")).collect();
        assert_eq!(kinds(&analyse(lines)), "P10");
    }
}
