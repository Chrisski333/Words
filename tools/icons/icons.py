# Icon set for Words: 20x20 grid. Tokens: {fg} line colour, {ac} accent, {rd} red, {bg} paper fill.
S = 'fill="none" stroke="{fg}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"'
A = 'fill="none" stroke="{ac}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"'
PAGE = '<path d="M5 2.5h6.5l3.5 3.5v11.5H5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/><path d="M11.5 2.5V6H15" ' + S + '/>'
PAGE_PLAIN = '<rect x="4.5" y="2.5" width="11" height="15" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
LAND_PAGE = '<rect x="2.5" y="4.5" width="15" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
GRID = ('<rect x="2.5" y="3.5" width="15" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
        '<path d="M2.5 7.8h15M2.5 12.2h15M7.5 3.5v13M12.5 3.5v13" ' + S + '/>')
def txt(x, y, s, size, weight='normal', style='normal', col='{fg}', anchor='middle', deco=''):
    return (f'<text x="{x}" y="{y}" font-family="Segoe UI, Arial, sans-serif" font-size="{size}" '
            f'font-weight="{weight}" font-style="{style}" fill="{col}" text-anchor="{anchor}"{deco}>{s}</text>')
def lines(ys, x1, x2, attr=S):
    return ''.join(f'<path d="M{x1} {y}H{x2}" {attr}/>' for y in ys)

I = {}
# ---- file / backstage
I['new'] = PAGE + '<path d="M10 9.5v5M7.5 12h5" ' + A + '/>'
I['open'] = ('<path d="M2.5 15.5v-10a1 1 0 0 1 1-1h4l1.5 1.5h6a1 1 0 0 1 1 1v1.5" ' + S + '/>'
             '<path d="M2.5 15.5l2.3-6.2a1 1 0 0 1 .9-.6h11.4a.7.7 0 0 1 .7.9l-2 5.4a.8.8 0 0 1-.8.5z" fill="{ac}" fill-opacity=".25" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>')
I['save'] = ('<path d="M3.5 3.5h10.5l2.5 2.5v10.5h-13z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
             '<path d="M6.5 3.5v4h6v-4" ' + S + '/><rect x="6" y="11" width="8" height="5.5" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>')
I['saveas'] = I['save'] + '<path d="M12.5 18l5.5-5.5-1.8-1.8-5.5 5.5-.5 2.3z" fill="{bg}" stroke="{fg}" stroke-width="1.2" stroke-linejoin="round"/>'
I['pdf'] = PAGE + '<rect x="2.5" y="10" width="11" height="6" rx="1" fill="{rd}"/>' + txt(8, 14.8, 'PDF', 5, 'bold', col='#ffffff')
I['html'] = PAGE + '<rect x="2.5" y="10" width="11" height="6" rx="1" fill="{ac}"/>' + '<path d="M5.8 11.5l-1.6 1.5 1.6 1.5M10.2 11.5l1.6 1.5-1.6 1.5M8.8 11.2l-1.6 3.6" fill="none" stroke="#ffffff" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>'
I['settings'] = ('<circle cx="10" cy="10" r="2.6" ' + S + '/>'
                 '<path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" ' + S + '/>'
                 '<circle cx="10" cy="10" r="5.3" ' + S + '/>')
I['about'] = '<circle cx="10" cy="10" r="7.5" ' + S + '/><path d="M10 9v5" ' + A + '/><circle cx="10" cy="6.3" r=".9" fill="{ac}"/>'
I['quit'] = '<path d="M8 3.5H4.5v13H8" ' + S + '/><path d="M8 10h9M14 7l3 3-3 3" ' + A + '/>'
I['back'] = '<circle cx="10" cy="10" r="7.5" ' + S + '/><path d="M14 10H6.5M9.5 7l-3 3 3 3" ' + S + '/>'
I['home'] = '<path d="M3 9.5L10 3.5l7 6" ' + S + '/><path d="M5 8v8.5h3.8v-4.5h2.4v4.5H15V8" ' + S + '/>'
# ---- edit
I['undo'] = '<path d="M7 4.5L3.5 8 7 11.5" ' + S + '/><path d="M3.8 8h8.2a4.5 4.5 0 0 1 0 9H8" ' + S + '/>'
I['redo'] = '<path d="M13 4.5L16.5 8 13 11.5" ' + S + '/><path d="M16.2 8H8a4.5 4.5 0 0 0 0 9h4" ' + S + '/>'
CLIPBOARD = ('<path d="M7 3.5H4.5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1H9" ' + S + '/><path d="M13 3.5h2.5a1 1 0 0 1 1 1V8" ' + S + '/>'
             '<rect x="7" y="2" width="6" height="3" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
             '<rect x="10" y="9.5" width="7.5" height="8.5" rx="1" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>')
I['pastekeep'] = CLIPBOARD + '<path d="M12 15.5l1.5-4h.6l1.5 4M12.6 14h2.8" stroke="{ac}" stroke-width="1" fill="none"/><path d="M15.8 11.5h1v4" stroke="{rd}" stroke-width="1.2" fill="none"/>'
I['pastemerge'] = CLIPBOARD + '<path d="M11.8 12h4M11.8 14h4M11.8 16h2.5" ' + A + '/><path d="M5.5 9l2 1.5-2 1.5" stroke="{rd}" stroke-width="1.2" fill="none" stroke-linecap="round"/>'
I['pastetext'] = CLIPBOARD + txt(13.75, 16.5, 'A', 6.5, 'bold', col='{ac}')
I['cut'] = ('<circle cx="6" cy="14.5" r="2.5" ' + S + '/><circle cx="14" cy="14.5" r="2.5" ' + S + '/>'
            '<path d="M7.5 12.5L14.5 2.5M12.5 12.5L5.5 2.5" ' + A + '/>')
I['copy'] = ('<rect x="7" y="6" width="9.5" height="11.5" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
             '<path d="M13 6V3.5a1 1 0 0 0-1-1H4.5a1 1 0 0 0-1 1V13a1 1 0 0 0 1 1H7" ' + S + '/>')
I['paste'] = ('<path d="M7 3.5H4.5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1H9" ' + S + '/><path d="M13 3.5h2.5a1 1 0 0 1 1 1V8" ' + S + '/>'
              '<rect x="7" y="2" width="6" height="3" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<rect x="10" y="9.5" width="7.5" height="8.5" rx="1" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>' + lines([12.5, 15], 12, 15.5, A))
I['selectall'] = '<rect x="3" y="3" width="14" height="14" rx="1" fill="none" stroke="{fg}" stroke-width="1.3" stroke-dasharray="2 1.6"/>' + lines([7.5, 10, 12.5], 6, 14, A)
# ---- font
I['bold'] = txt(10, 15.5, 'B', 14, 'bold')
I['italic'] = txt(10.5, 15.5, 'I', 14, 'normal', 'italic')
I['underline'] = txt(10, 13.5, 'U', 12.5) + '<path d="M4.5 17h11" ' + A + '/>'
I['strike'] = txt(10, 14.5, 'ab', 11) + '<path d="M3 11h14" ' + A + '/>'
I['smallcaps'] = txt(7, 15, 'A', 12) + txt(14, 15, 'A', 8.5)
I['superscript'] = txt(7.5, 16, 'x', 12) + txt(15, 9, '2', 7.5, col='{ac}')
I['subscript'] = txt(7.5, 13.5, 'x', 12) + txt(15, 18, '2', 7.5, col='{ac}')
I['kerning'] = txt(10, 13, 'AV', 10) + '<path d="M4 16.5h12M6 15l-2 1.5L6 18M14 15l2 1.5-2 1.5" ' + A + '/>'
I['spacing'] = txt(10, 12.5, 'A B', 9.5) + '<path d="M3 16h14M5 14.5L3 16l2 1.5M15 14.5l2 1.5-2 1.5" ' + A + '/>'
I['textcolor'] = txt(10, 13.5, 'A', 13) + '<rect x="3.5" y="15.5" width="13" height="3" fill="{rd}"/>'
I['fontgrow'] = txt(8, 15.5, 'A', 13) + '<path d="M14 7l2.5-3 2.5 3" ' + A + '/>'
# ---- paragraph
I['alignleft'] = lines([4, 8, 12, 16], 3, 17) .replace('M3 8H17', 'M3 8H12').replace('M3 16H17', 'M3 16H12')
I['aligncenter'] = '<path d="M3 4h14M6 8h8M3 12h14M6 16h8" ' + S + '/>'
I['alignright'] = '<path d="M3 4h14M8 8h9M3 12h14M8 16h9" ' + S + '/>'
I['alignjustify'] = '<path d="M3 4h14M3 8h14M3 12h14M3 16h14" ' + S + '/>'
I['bullets'] = ('<circle cx="4" cy="5" r="1.4" fill="{ac}"/><circle cx="4" cy="10" r="1.4" fill="{ac}"/><circle cx="4" cy="15" r="1.4" fill="{ac}"/>'
                '<path d="M8 5h9M8 10h9M8 15h9" ' + S + '/>')
I['numbers'] = (txt(4, 7, '1', 5.5, 'bold', col='{ac}') + txt(4, 12, '2', 5.5, 'bold', col='{ac}') + txt(4, 17, '3', 5.5, 'bold', col='{ac}')
                + '<path d="M8 5h9M8 10h9M8 15h9" ' + S + '/>')
I['indentmore'] = '<path d="M3 4h14M9 8h8M9 12h8M3 16h14" ' + S + '/><path d="M3 7.5l3 2.5-3 2.5" ' + A + '/>'
I['indentless'] = '<path d="M3 4h14M9 8h8M9 12h8M3 16h14" ' + S + '/><path d="M6 7.5L3 10l3 2.5" ' + A + '/>'
I['growfont'] = txt(7, 17, 'A', 15, 'bold') + '<path d="M13.5 6.5L16 3.5l2.5 3" ' + A + '/>'
I['shrinkfont'] = txt(7, 17, 'A', 11, 'bold') + '<path d="M13.5 3.5L16 6.5l2.5-3" ' + A + '/>'
I['changecase'] = txt(6.5, 16, 'A', 13, 'bold') + txt(14.5, 16, 'a', 10, 'bold', col='{ac}')
I['clearformat'] = (txt(7, 15, 'A', 13, 'bold')
                    + '<path d="M11 17.5l5.5-5.5 2 2-3.5 3.5z" fill="{rd}" fill-opacity=".85" stroke="{rd}" stroke-width="1" stroke-linejoin="round"/>'
                    + '<path d="M10.5 17.5h7" ' + S + '/>')
I['sort'] = (txt(6.5, 8.5, 'A', 7, 'bold') + txt(6.5, 17.5, 'Z', 7, 'bold')
             + '<path d="M14 3v13.5M11.5 14l2.5 2.8 2.5-2.8" ' + A + '/>')
I['linespacing'] = '<path d="M9 5h8M9 10h8M9 15h8" ' + S + '/><path d="M4.5 3v14M2.8 4.8L4.5 3l1.7 1.8M2.8 15.2l1.7 1.8 1.7-1.8" ' + A + '/>'
I['spacebefore'] = '<path d="M9 9h8M9 13h8M9 17h8" ' + S + '/><path d="M4.5 3v8M2.8 4.8L4.5 3l1.7 1.8M2.8 9.2l1.7 1.8 1.7-1.8" ' + A + '/><path d="M3 3h14" ' + S + '/>'
I['spaceafter'] = '<path d="M9 3h8M9 7h8M9 11h8" ' + S + '/><path d="M4.5 9v8M2.8 10.8L4.5 9l1.7 1.8M2.8 15.2l1.7 1.8 1.7-1.8" ' + A + '/><path d="M3 17h14" ' + S + '/>'
# ---- view
I['read'] = ('<path d="M10 5.5C8 4 5.5 3.8 2.5 4.3v11c3-.5 5.5-.3 7.5 1.2 2-1.5 4.5-1.7 7.5-1.2v-11c-3-.5-5.5-.3-7.5 1.2z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
             '<path d="M10 5.5v11" ' + S + '/>' + lines([7.5, 10], 4.5, 8, A) + lines([7.5, 10], 12, 15.5, A))
I['print'] = PAGE + lines([9, 11.5, 14], 7.5, 12.5, A)
I['web'] = ('<circle cx="10" cy="10" r="7.5" ' + S + '/><ellipse cx="10" cy="10" rx="3.2" ry="7.5" ' + S + '/>'
            '<path d="M2.5 10h15M3.8 6h12.4M3.8 14h12.4" ' + A + '/>')
I['outline'] = ('<path d="M3 4.5h6M6 10h6M9 15.5h8" ' + S + '/><circle cx="3.5" cy="4.5" r="0" ' + S + '/>'
                '<path d="M4 6v4h1.5M7 11.5v4h1.5" ' + A + '/>')
I['code'] = '<path d="M7 5.5L2.5 10 7 14.5M13 5.5l4.5 4.5-4.5 4.5" ' + S + '/><path d="M11.5 3.5l-3 13" ' + A + '/>'
# ---- insert
I['table'] = GRID + '<rect x="3.15" y="4.15" width="13.7" height="3.65" fill="{ac}" fill-opacity=".35"/>'
I['image'] = ('<rect x="2.5" y="3.5" width="15" height="13" rx="1.2" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<circle cx="7" cy="7.8" r="1.6" fill="{rd}"/><path d="M3 15l4.5-4.5 3 3 2.5-2.5 4.5 4.5" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>')
I['shape'] = ('<rect x="2.5" y="8" width="9" height="9" rx=".8" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<circle cx="12.5" cy="7.5" r="5" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3"/>')
I['toc'] = PAGE + '<path d="M7 8.5h4M7 11.5h6M7 14.5h4" ' + S + '/>' + '<path d="M11.5 8.5h1.5M13.5 14.5h0" stroke="{ac}" stroke-width="1.3" stroke-linecap="round" stroke-dasharray=".3 1.5"/>'
I['toc'] = PAGE + '<path d="M7 8.5h3.5M7 11.5h3.5M7 14.5h3.5" ' + S + '/><path d="M11.5 8.5h1.5M11.5 11.5h1.5M11.5 14.5h1.5" ' + A + '/>'
I['header'] = PAGE_PLAIN + '<rect x="6" y="4.3" width="8" height="2.6" rx=".5" fill="{ac}"/>' + lines([10, 12.5, 15], 7, 13)
I['footer'] = PAGE_PLAIN + lines([5.5, 8, 10.5], 7, 13) + '<rect x="6" y="13.1" width="8" height="2.6" rx=".5" fill="{ac}"/>'
I['pagenumber'] = PAGE_PLAIN + lines([5.5, 8], 7, 13) + txt(10, 15.8, '#', 6.5, 'bold', col='{ac}')
I['footnote'] = PAGE_PLAIN + lines([5.5, 8], 7, 13) + '<path d="M7 11h3" ' + S + '/>' + txt(9, 16, '¹', 6, 'bold', col='{ac}') + lines([14.5], 10.5, 13, A)
I['footnote'] = PAGE_PLAIN + lines([5.5, 8], 7, 13) + '<path d="M6.5 11.3h3" stroke="{fg}" stroke-width=".9"/>' + txt(7.5, 15.5, '1', 4.5, 'bold', col='{ac}') + lines([14], 9.5, 13, A)
I['endnote'] = PAGE_PLAIN + lines([5.5, 8, 10.5], 7, 13) + txt(7.5, 15.5, 'i', 4.5, 'bold', col='{ac}') + lines([14], 9.5, 13, A)
I['noteoptions'] = txt(5, 9, '1', 7, 'bold', col='{ac}') + txt(5, 17, '2', 7, 'bold', col='{ac}') + '<path d="M9 6.5h8M9 14.5h8" ' + S + '/><circle cx="13" cy="6.5" r="1.4" fill="{bg}" stroke="{fg}" stroke-width="1.2"/><circle cx="15" cy="14.5" r="1.4" fill="{bg}" stroke="{fg}" stroke-width="1.2"/>'
I['rotateleft'] = '<rect x="7" y="8" width="9.5" height="9" rx=".8" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M4 9.5V7a3.5 3.5 0 0 1 3.5-3.5h3" ' + A + '/><path d="M2.3 7.8L4 9.5l1.7-1.7" ' + A + '/>'
I['rotateright'] = '<rect x="3.5" y="8" width="9.5" height="9" rx=".8" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M16 9.5V7a3.5 3.5 0 0 0-3.5-3.5h-3" ' + A + '/><path d="M14.3 7.8L16 9.5l1.7-1.7" ' + A + '/>'
I['fliph'] = '<path d="M10 2.5v15" stroke="{fg}" stroke-width="1.2" stroke-dasharray="1.5 1.5"/><path d="M8 5v10L2.5 15z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/><path d="M12 5v10h5.5z" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>'
I['flipv'] = '<path d="M2.5 10h15" stroke="{fg}" stroke-width="1.2" stroke-dasharray="1.5 1.5"/><path d="M5 8h10L5 2.5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/><path d="M5 12h10L5 17.5z" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>'
I['crop'] = '<path d="M5.5 2.5v12h12" ' + S + '/><path d="M2.5 5.5h12v12" ' + A + '/>'
# ---- table tools
def gridsmall(extra):
    return ('<rect x="3.5" y="5.5" width="13" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
            '<path d="M3.5 11h13M10 5.5v11" ' + S + '/>' + extra)
PLUS = lambda x, y: f'<circle cx="{x}" cy="{y}" r="3.3" fill="{{ac}}"/><path d="M{x} {y-1.7}v3.4M{x-1.7} {y}h3.4" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>'
CROSS = lambda x, y: f'<circle cx="{x}" cy="{y}" r="3.3" fill="{{rd}}"/><path d="M{x-1.2} {y-1.2}l2.4 2.4M{x+1.2} {y-1.2}l-2.4 2.4" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>'
I['rowabove'] = '<rect x="3.5" y="8.5" width="13" height="9" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M3.5 13h13M10 8.5v9" ' + S + '/>' + PLUS(10, 4)
I['rowbelow'] = '<rect x="3.5" y="2.5" width="13" height="9" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M3.5 7h13M10 2.5v9" ' + S + '/>' + PLUS(10, 16)
I['colleft'] = '<rect x="8.5" y="3.5" width="9" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M8.5 10h9M13 3.5v13" ' + S + '/>' + PLUS(4, 10)
I['colright'] = '<rect x="2.5" y="3.5" width="9" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M2.5 10h9M7 3.5v13" ' + S + '/>' + PLUS(16, 10)
I['deleterow'] = gridsmall('<rect x="4.1" y="6.1" width="11.8" height="4.3" fill="{rd}" fill-opacity=".3"/>') + CROSS(15.5, 15.5)
I['deletecol'] = gridsmall('<rect x="4.1" y="6.1" width="5.3" height="9.8" fill="{rd}" fill-opacity=".3"/>') + CROSS(15.5, 15.5)
I['merge'] = ('<rect x="2.5" y="4.5" width="15" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<path d="M10 4.5v2.5M10 13v2.5" ' + S + '/><path d="M4.5 10h3.5M6.5 8.3L8.2 10 6.5 11.7M15.5 10H12M13.5 8.3L11.8 10l1.7 1.7" ' + A + '/>')
I['split'] = ('<rect x="2.5" y="4.5" width="15" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<path d="M10 4.5v11" ' + S + '/><path d="M8 10H4.5M6.2 8.3L4.5 10l1.7 1.7M12 10h3.5M13.8 8.3l1.7 1.7-1.7 1.7" ' + A + '/>')
I['cellcolor'] = ('<path d="M4 9.5l5.5-5.5 5.5 5.5-5.5 5.5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M16 11.5c.9 1.3 1.4 2.2 1.4 2.8a1.4 1.4 0 0 1-2.8 0c0-.6.5-1.5 1.4-2.8z" fill="{ac}"/><rect x="2.5" y="16" width="15" height="2.5" fill="{ac}"/>')
I['bordercolor'] = ('<rect x="3" y="3" width="11" height="10" fill="none" stroke="{fg}" stroke-width="1.2" stroke-dasharray="1.6 1.4"/>'
                    '<path d="M8 12.5l7-7 1.8 1.8-7 7-2.3.5z" fill="{bg}" stroke="{fg}" stroke-width="1.2" stroke-linejoin="round"/><rect x="2.5" y="16" width="15" height="2.5" fill="{rd}"/>')
I['borderwidth'] = '<path d="M3 4.5h14" stroke="{fg}" stroke-width=".8"/><path d="M3 8.5h14" stroke="{fg}" stroke-width="1.5"/><path d="M3 13h14" stroke="{ac}" stroke-width="2.4"/><path d="M3 17.5h14" stroke="{fg}" stroke-width="1.5" stroke-dasharray="1 1.4"/>'
I['colwidth'] = '<path d="M3 3v14M17 3v14" ' + S + '/><path d="M6 10h8M8 8l-2 2 2 2M12 8l2 2-2 2" ' + A + '/>'
I['rowheight'] = '<path d="M3 3h14M3 17h14" ' + S + '/><path d="M10 6v8M8 8l2-2 2 2M8 12l2 2 2-2" ' + A + '/>'
I['exporttable'] = ('<rect x="2.5" y="4.5" width="11" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                    '<path d="M2.5 10h11M8 4.5v11" ' + S + '/><path d="M11 10h7M15.5 7.5L18 10l-2.5 2.5" ' + A + '/>')
# ---- layout
I['portrait'] = PAGE_PLAIN + lines([6.5, 9, 11.5, 14], 7, 13, A)
I['landscape'] = LAND_PAGE + lines([7.5, 10, 12.5], 5, 15, A)
I['margins'] = PAGE_PLAIN + '<rect x="7" y="5" width="6" height="10" fill="none" stroke="{ac}" stroke-width="1.1" stroke-dasharray="1.4 1.2"/>'
I['pagesize'] = ('<rect x="3" y="4.5" width="8.5" height="12" rx=".8" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                 '<rect x="9" y="2.5" width="8" height="10" rx=".8" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>')
I['pagesetup'] = PAGE_PLAIN + '<rect x="7" y="5" width="6" height="10" fill="none" stroke="{fg}" stroke-width="1" stroke-dasharray="1.3 1.1"/><circle cx="14.5" cy="14.5" r="3.4" fill="{ac}"/><circle cx="14.5" cy="14.5" r="1.1" fill="#ffffff"/>'
I['styles'] = txt(8, 12, 'A', 11, 'bold') + txt(14.5, 12, 'a', 9, col='{ac}') + '<path d="M3 15.5h14M3 18h9" ' + S + '/>'
I['zoomin'] = '<path d="M5 10h10M10 5v10" ' + S + '/>'
I['zoomout'] = '<path d="M5 10h10" ' + S + '/>'
I['collapse'] = '<path d="M5 12.5L10 7.5l5 5" ' + S + '/>'
I['expand'] = '<path d="M5 7.5L10 12.5l5-5" ' + S + '/>'
I['chevrondown'] = '<path d="M6 8l4 4 4-4" ' + S + '/>'
# ---- PDF pages
I['find'] = '<circle cx="8.5" cy="8.5" r="5" ' + S + '/><path d="M12.3 12.3l4.7 4.7" ' + A + '/>'
I['fitwidth'] = (PAGE_PLAIN + '<path d="M2 10h16M4.5 8l-2.5 2 2.5 2M15.5 8l2.5 2-2.5 2" ' + A + '/>')
I['totext'] = (PAGE + lines([9.5, 12, 14.5], 7, 13, A))
I['textedit'] = (txt(7, 13, 'T', 11, 'bold') + '<path d="M11.5 17.5l5.5-5.5-1.8-1.8-5.5 5.5-.4 2.2z" fill="{bg}" stroke="{ac}" stroke-width="1.2" stroke-linejoin="round"/>')
I['textadd'] = (txt(7, 13, 'T', 11, 'bold') + '<path d="M15 9.5v7M11.5 13h7" ' + A + '/>')
I['highlight'] = ('<rect x="2.5" y="11.5" width="15" height="5" rx="1" fill="{ac}" fill-opacity=".35"/>'
                  '<path d="M7 13.5l2.5-9h1l2.5 9M8 10.5h4" ' + S + '/>')
I['note'] = ('<path d="M3.5 3.5h13v9l-4 4h-9z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
             '<path d="M12.5 16.5v-4h4" ' + S + '/>' + lines([7, 9.8], 6, 14, A))
I['eraser'] = ('<path d="M8.5 16.5l-4.5-4.5 7.5-7.5 6 6-6 6z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
               '<path d="M6.5 9.5l6 6" ' + S + '/><path d="M8.5 16.5h9" ' + A + '/>')
I['textdelete'] = (txt(7, 13, 'T', 11, 'bold') + '<path d="M12 10.5l5 5M17 10.5l-5 5" stroke="{rd}" stroke-width="1.5" stroke-linecap="round"/>')
I['pageinsert'] = (PAGE_PLAIN + '<path d="M10 7v6M7 10h6" ' + A + '/>')
I['pagedelete'] = (PAGE_PLAIN + '<path d="M7.5 7.5l5 5M12.5 7.5l-5 5" stroke="{rd}" stroke-width="1.5" stroke-linecap="round"/>')
I['pageup'] = (PAGE_PLAIN + '<path d="M10 13.5v-7M7 9l3-3 3 3" ' + A + '/>')
I['pagedown'] = (PAGE_PLAIN + '<path d="M10 6.5v7M7 11l3 3 3-3" ' + A + '/>')
I['printer'] = ('<path d="M6 7.5V3h8v4.5" ' + S + '/>'
                '<rect x="2.5" y="7.5" width="15" height="6.5" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<rect x="6" y="11.5" width="8" height="5.5" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>'
                '<circle cx="14.8" cy="10" r=".8" fill="{ac}"/>')
I['properties'] = (PAGE + '<circle cx="10" cy="12" r="3" ' + A + '/><path d="M10 10.8v2.6" ' + A + '/>')

I['pointer'] = ('<path d="M5.5 3v12.5l3.2-3 2.3 5 2-.9-2.3-5h4.3z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>')
I['imagemove'] = ('<rect x="2.5" y="4.5" width="10" height="8" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                  '<path d="M4 11l2.5-3 2 2 1.3-1.5L11.5 11" ' + S + '/>'
                  '<path d="M12 12l5 5M17 13.5V17h-3.5" ' + A + '/>')
I['imagedelete'] = ('<rect x="2.5" y="4.5" width="11" height="9" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                    '<path d="M4 12l2.5-3 2 2 1.3-1.5L12 12" ' + S + '/>'
                    '<path d="M13 13l4.5 4.5M17.5 13L13 17.5" stroke="{rd}" stroke-width="1.5" stroke-linecap="round"/>')
I['pdfacheck'] = (PAGE + '<rect x="2.5" y="10" width="11" height="6" rx="1" fill="{ac}"/>' + txt(8, 14.8, 'PDF/A', 4, 'bold', col='#ffffff'))
I['form'] = ('<rect x="2.5" y="3.5" width="15" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
             '<rect x="5" y="6.5" width="10" height="3" rx=".5" ' + A + '/><rect x="5" y="11.5" width="3" height="3" rx=".5" ' + S + '/>'
             '<path d="M10 13h5" ' + S + '/>')

LIGHT = {'fg': '#424242', 'ac': '#009933', 'rd': '#D13438', 'bg': '#FFFFFF'}
DARK = {'fg': '#D6D6D6', 'ac': '#00CC66', 'rd': '#F1707B', 'bg': '#2B2B2B'}
def svg(name, colors):
    body = I[name]
    for k, v in colors.items():
        body = body.replace('{' + k + '}', v)
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20">' + body + '</svg>'
I['outline'] = ('<rect x="2.5" y="3" width="3" height="3" rx=".6" fill="{ac}"/><path d="M8 4.5h9" ' + S + '/>'
                '<rect x="5.5" y="8.5" width="3" height="3" rx=".6" fill="{ac}"/><path d="M11 10h6" ' + S + '/>'
                '<rect x="5.5" y="14" width="3" height="3" rx=".6" fill="{ac}"/><path d="M11 15.5h6" ' + S + '/>')
I['bold'] = txt(10, 15.5, 'B', 14, 'bold')
# The program icon (AUTEVICO Bureau Words), drawn on a 10000 x 10000 grid scaled to 20 x 20
# (the icons for the systems are made by tools/app_icons.py from the same drawing).
I['app'] = ('<defs><linearGradient id="ws-app-gradient" gradientUnits="userSpaceOnUse" x1="1460" y1="1468" x2="8531" y2="8539">'
            '<stop offset="0" stop-color="#009933"/><stop offset="1" stop-color="#00CC66"/></linearGradient></defs>'
            '<g transform="scale(0.002)">'
            '<rect width="10000" height="10000" rx="2500" fill="url(#ws-app-gradient)"/>'
            '<polygon fill="#FFFFFF" points="5496.2,7503.8 6296.2,7503.8 6771.2,6553.8 7246.2,5603.8 7721.2,6553.8 8196.2,7503.8 '
            '8996.2,7503.8 8996.2,2503.8 8196.2,2503.8 8196.2,5903.8 8121.2,5753.8 7246.2,4003.8 6371.2,5753.8 6296.2,5903.8 '
            '6296.2,2503.8 5496.2,2503.8"/>'
            '<rect fill="#FFFFFF" x="1250" y="2500" width="3125" height="1250"/>'
            '<rect fill="#FFFFFF" x="1250" y="4375" width="3125" height="1250"/>'
            '<rect fill="#FFFFFF" x="1250" y="6250" width="3125" height="1250"/></g>')
I['zoom'] = '<circle cx="8.5" cy="8.5" r="5.5" ' + S + '/><path d="M12.5 12.5l5 5" ' + S + '/><path d="M6 8.5h5" ' + A + '/>'
I['fontdialog'] = (txt(8, 13, 'A', 12) + '<rect x="11.5" y="11.5" width="6" height="6" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.1"/>'
                   '<path d="M13.3 13.3l2.6 2.6M15.9 13.9v2h-2" ' + A + '/>')
I['multilevel'] = (txt(4, 6.5, '1', 5, 'bold', col='{ac}') + '<path d="M7.5 4.5h10" ' + S + '/>'
                   + txt(7.5, 12, 'a', 5, 'bold', col='{ac}') + '<path d="M10.5 10h7" ' + S + '/>'
                   + txt(11, 17.5, 'i', 5, 'bold', col='{ac}') + '<path d="M13.5 15.5h4" ' + S + '/>')
# ---- layout engine features (text wrapping, table header rows, cell alignment)
I['wrap'] = ('<rect x="2.5" y="4" width="7" height="7" rx="1" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>'
             + lines([4.5, 7.5, 10.5], 12, 17.5) + lines([14, 17], 2.5, 17.5))
I['wrapinline'] = (lines([5, 16], 2.5, 17.5) + '<path d="M2.5 11H5.5M14.5 11H17.5" ' + S + '/>'
                   '<rect x="7" y="8" width="6" height="6" rx="1" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>')
I['wrapleft'] = I['wrap']
I['wrapright'] = ('<rect x="10.5" y="4" width="7" height="7" rx="1" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>'
                  + lines([4.5, 7.5, 10.5], 2.5, 8) + lines([14, 17], 2.5, 17.5))
I['headerrow'] = (GRID + '<rect x="2.5" y="3.5" width="15" height="4.3" fill="{ac}" fill-opacity=".35"/>'
                  '<path d="M14 11.5l1.8 1.8L18 10.5" ' + A + '/>')
I['valigntop'] = ('<rect x="3.5" y="3" width="13" height="14" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>' + lines([6, 8.5], 6, 14, A))
I['valignmiddle'] = ('<rect x="3.5" y="3" width="13" height="14" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>' + lines([8.8, 11.2], 6, 14, A))
I['valignbottom'] = ('<rect x="3.5" y="3" width="13" height="14" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>' + lines([11.5, 14], 6, 14, A))
I['wrapbehind'] = ('<rect x="5" y="5" width="10" height="10" rx="1" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>'
                   + lines([4, 8, 12, 16], 2.5, 17.5))
I['wrapfront'] = (lines([4, 8, 12, 16], 2.5, 17.5) +
                  '<rect x="5" y="5" width="10" height="10" rx="1" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>'
                  '<rect x="5" y="5" width="10" height="10" rx="1" fill="{ac}" fill-opacity=".3"/>')
# ---- columns, comments, speech
I['columns'] = (PAGE_PLAIN + lines([5.5, 8, 10.5, 13, 15.5], 6.5, 9.3) + lines([5.5, 8, 10.5, 13, 15.5], 10.7, 13.5))
BUBBLE = '<path d="M3 4.5h14a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9l-3.5 3v-3H3a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
I['comment'] = BUBBLE + '<path d="M10 7v5M7.5 9.5h5" ' + A + '/>'
I['comments'] = BUBBLE + lines([8, 11], 5.5, 14.5, A)
I['commentdelete'] = BUBBLE + '<path d="M8 7.5l4 4M12 7.5l-4 4" stroke="{rd}" stroke-width="1.4" stroke-linecap="round"/>'
I['commentprev'] = BUBBLE + '<path d="M11.5 7l-2.5 2.5 2.5 2.5" ' + A + '/>'
I['commentnext'] = BUBBLE + '<path d="M8.5 7l2.5 2.5-2.5 2.5" ' + A + '/>'
# ---- track changes
REVPAGE = PAGE + lines([7.5], 7, 13)
I['trackchanges'] = REVPAGE + '<path d="M7 11h4" stroke="{rd}" stroke-width="1.3"/><path d="M7 14h6" ' + A + '/><path d="M7 15.3h6" stroke="{ac}" stroke-width=".8"/><path d="M12.5 18.5l5-5-1.6-1.6-5 5-.4 2z" fill="{bg}" stroke="{fg}" stroke-width="1.1" stroke-linejoin="round"/>'
I['accept'] = REVPAGE + '<path d="M9 13.5l2.5 2.5 5-5.5" stroke="#2e9a44" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'
I['reject'] = REVPAGE + '<path d="M10 10.5l5.5 5.5M15.5 10.5L10 16" stroke="{rd}" stroke-width="1.8" fill="none" stroke-linecap="round"/>'
I['changeprev'] = REVPAGE + '<path d="M13.5 10.5l-3 3 3 3" ' + A + '/>'
I['changenext'] = REVPAGE + '<path d="M9.5 10.5l3 3-3 3" ' + A + '/>'
I['textbox'] = ('<rect x="2.5" y="4" width="15" height="12" rx=".8" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              + txt(7.3, 13.2, 'A', 7.5, 'bold', col='{ac}') + lines([8, 10.5, 13], 10.5, 15))
I['equation'] = (txt(10, 15.5, 'π', 15, 'normal', 'italic', col='{ac}') + '<path d="M3 4.5h14" ' + S + '/>')
I['markup'] = REVPAGE + '<path d="M7 11h6" stroke="{rd}" stroke-width="1.3"/><path d="M6.5 10.5l7 1" stroke="{rd}" stroke-width=".9"/><path d="M7 14.5h6" ' + A + '/><path d="M7 15.8h6" stroke="{ac}" stroke-width=".8"/>'
I['commentreply'] = BUBBLE + '<path d="M12.5 11.5v-1a2 2 0 0 0-2-2H7.5M9.5 6.5l-2 2 2 2" ' + A + '/>'
I['commentdone'] = BUBBLE + '<path d="M7 9.5l2 2 4-4" ' + A + '/>'
I['commentreopen'] = BUBBLE + '<path d="M12.5 9.5a2.5 2.5 0 1 1-1-2M11.5 5.8v1.9h-1.9" ' + A + '/>'

# Reference management (bibliography.js)
I['sources'] = ('<rect x="3" y="3.5" width="3.5" height="13" rx=".5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<rect x="7.5" y="3.5" width="3.5" height="13" rx=".5" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3"/>'
                '<path d="M12.6 5.2l3.2-.9 2.7 11.6-3.2.9z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>')
I['citation'] = (lines([5, 9, 13], 3, 10) + '<path d="M3 17h7" ' + S + '/>'
                 + '<path d="M12.5 9.5c0-2 .8-3.3 2.3-4M12.5 9.5h2v2.3h-2zM15.8 9.5c0-2 .8-3.3 2.3-4M15.8 9.5h2v2.3h-2z" fill="{ac}" stroke="{ac}" stroke-width="1.1" stroke-linejoin="round"/>')
I['bibliography'] = (PAGE_PLAIN + '<path d="M7 5.5h6" ' + A + '/>' + lines([8.5, 11.5, 14.5], 7, 13)
                     + '<path d="M8.3 10h4.7M8.3 13h4.7" stroke="{fg}" stroke-width=".9" stroke-linecap="round"/>')
I['updatefields'] = ('<path d="M15.5 8a6 6 0 0 0-11-1.5" ' + A + '/><path d="M4.2 3.5v3.3h3.3" ' + A + '/>'
                     '<path d="M4.5 12a6 6 0 0 0 11 1.5" ' + A + '/><path d="M15.8 16.5v-3.3h-3.3" ' + A + '/>')

I['readaloud'] = ('<path d="M3 8h3l4-3.5v11L6 12H3z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M13 7.5a3.5 3.5 0 0 1 0 5M15 5.5a6.3 6.3 0 0 1 0 9" ' + A + '/>')
# ---- proofing
# a globe with a speech letter: the language of the text
I['language'] = ('<circle cx="8.5" cy="8.5" r="6" ' + S + '/><path d="M2.5 8.5h12M8.5 2.5c-2.2 2.4-2.2 9.6 0 12M8.5 2.5c2.2 2.4 2.2 9.6 0 12" ' + S + '/>'
                 '<rect x="11" y="11" width="7.5" height="7" rx="1.2" fill="{ac}"/>' + txt(14.75, 17, 'A', 6, 'bold', col='#ffffff'))
# a book with two arrows: the thesaurus (synonyms)
I['thesaurus'] = ('<path d="M3.5 4.5c2-1 4.5-1 6.5.5v12c-2-1.5-4.5-1.5-6.5-.5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M10 5c2-1.5 4.5-1.5 6.5-.5v12c-2-1-4.5-1-6.5.5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M5.3 8.5h2.8M6.8 7l1.4 1.5-1.4 1.5M14.7 12.5h-2.8M13.2 11l-1.4 1.5 1.4 1.5" ' + A + '/>')
I['spelling'] = (txt(9.5, 10.5, 'abc', 7.5, 'bold') +
                 '<path d="M3 14.5l1.5 1.5 1.5-1.5 1.5 1.5 1.5-1.5 1.5 1.5 1.5-1.5 1.5 1.5 1.5-1.5 1.5 1.5" fill="none" stroke="{rd}" stroke-width="1.2" stroke-linejoin="round"/>')
I['nextissue'] = (txt(7, 9.5, 'ab', 6.5, 'bold') + '<path d="M2.5 13h9" stroke="{rd}" stroke-width="1.2" stroke-dasharray="1.5 1"/>'
                  '<path d="M13 7.5l4 3.5-4 3.5" ' + A + '/>')
I['language'] = ('<circle cx="10" cy="10" r="7" ' + S + '/><path d="M3 10h14M10 3c-2.5 2-2.5 12 0 14M10 3c2.5 2 2.5 12 0 14" ' + S + '/>')
# ---- citations and bibliography
I['citation'] = (txt(6.5, 12, '“', 13, 'bold', col='{ac}') + '<path d="M10 7h7M10 10h7M10 13h5" ' + S + '/>'
                 + txt(14.5, 18, 'S.', 5, 'bold'))
I['sources'] = ('<rect x="2.5" y="4" width="3.5" height="13" rx=".5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<rect x="6.5" y="3" width="3.5" height="14" rx=".5" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.3"/>'
                '<path d="M11.2 5.2l3.4-.9 2.9 12.2-3.4.9z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>')
I['bibliography'] = PAGE + '<path d="M7 9h6M7 12h6M7 15h4" ' + S + '/>' + '<path d="M6.8 8.2v1.6M6.8 11.2v1.6M6.8 14.2v1.6" ' + A + '/>'
I['update'] = ('<path d="M15.5 8a6 6 0 0 0-10.7-2.2M4.5 12a6 6 0 0 0 10.7 2.2" ' + S + '/>'
               '<path d="M4.3 2.8v3.4h3.4M15.7 17.2v-3.4h-3.4" ' + A + '/>')
# ---- media
I['media'] = ('<rect x="2.5" y="4.5" width="15" height="11" rx="1.5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
              '<path d="M8.5 7.5v5l4-2.5z" fill="{ac}" stroke="{ac}" stroke-width="1.1" stroke-linejoin="round"/>'
              '<path d="M2.5 13h15" ' + S + '/>')
I['dictate'] = ('<rect x="7.5" y="2.5" width="5" height="9" rx="2.5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<path d="M5 9.5a5 5 0 0 0 10 0M10 14.5v3M7.5 17.5h5" ' + A + '/>')
I['pagebreak'] = ('<path d="M5 2.5h10v5H5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M5 12.5h10v5H5z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
                  '<path d="M2.5 10h15" stroke="{ac}" stroke-width="1.3" stroke-dasharray="1.6 1.2"/>')
I['play'] = '<circle cx="10" cy="10" r="7.5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M8.2 6.6v6.8l5.4-3.4z" fill="{ac}" stroke="{ac}" stroke-width="1" stroke-linejoin="round"/>'
# ---- formatting of 0.5.1
# the paragraph dialog: lines with an arrow into the corner
I['paragraph'] = lines([4.5, 8, 11.5], 3, 17) + '<path d="M3 15h7" ' + S + '/><path d="M13 13l4 4M14.5 17H17v-2.5" ' + A + '/>'
# the paragraph mark (show/hide formatting marks)
I['pilcrow'] = ('<path d="M9 3.5h7M11.5 3.5v13M14.5 3.5v13" ' + S + '/>'
                '<path d="M11.5 3.5H8.5a3.3 3.3 0 0 0 0 6.6h3" fill="{fg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>')
# a large initial letter beside lines
I['dropcap'] = (txt(6, 12.5, 'A', 12, 'bold', col='{ac}') + lines([4, 7.5, 11], 12, 17.5) + lines([14.5, 17.5], 2.5, 17.5))
# borders of a paragraph: dashed box with a solid bottom line
I['borders'] = ('<rect x="3" y="3" width="14" height="14" fill="none" stroke="{fg}" stroke-width="1" stroke-dasharray="1.2 1.6"/>'
                '<path d="M10 3v14M3 10h14" fill="none" stroke="{fg}" stroke-width="1" stroke-dasharray="1.2 1.6"/>'
                '<path d="M2.5 17h15" stroke="{ac}" stroke-width="2" stroke-linecap="round"/>')
# a page with a colour fill (page colour)
I['pagecolor'] = ('<rect x="4.5" y="2.5" width="11" height="15" rx="1" fill="{ac}" fill-opacity=".35" stroke="{fg}" stroke-width="1.3"/>'
                  + lines([6.5, 9.5, 12.5], 7, 13))
# a page with a border inside its edge
I['pageborders'] = (PAGE_PLAIN + '<rect x="6.5" y="4.5" width="7" height="11" fill="none" stroke="{ac}" stroke-width="1.3"/>')
# a page with diagonal text (watermark)
I['watermark'] = (PAGE_PLAIN + '<g transform="rotate(-50 10 10)">' + txt(10, 12, 'ABC', 5.5, 'bold', col='{ac}') + '</g>')
# a word broken by a hyphen (hyphenation)
I['hyphenation'] = (lines([5, 9], 3, 17) + '<path d="M3 13h9" ' + S + '/><path d="M13.5 13h3" ' + A + '/>' + '<path d="M3 17h6" ' + S + '/>')
# text with effects: an outlined A with a shadow
I['texteffects'] = (txt(11, 16.5, 'A', 15, 'bold', col='{ac}', deco=' opacity=".45"')
                    + txt(10, 15.5, 'A', 15, 'bold', col='{bg}', deco=' stroke="{fg}" stroke-width=".9"'))

# 0.5.2: notes, lists, LaTeX
I['nextnote'] = PAGE_PLAIN + lines([5.5, 8], 7, 13) + txt(8, 15.5, '1', 4.5, 'bold', col='{ac}') + '<path d="M11 13.5h4.5M13.8 11.8l1.7 1.7-1.7 1.7" ' + A + '/>'
I['convertnotes'] = '<path d="M3.5 6.5h9M10 4l2.5 2.5L10 9M16.5 13.5h-9M10 11l-2.5 2.5L10 16" ' + A + '/>' + txt(4.5, 17.5, '1', 5, 'bold', col='{fg}') + txt(15.5, 8.5, 'i', 5, 'bold', col='{fg}')
I['moveup'] = lines([5, 9], 8, 17) + '<rect x="7.5" y="12" width="10" height="4" rx=".6" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.1"/><path d="M4 15V5M1.8 7.2L4 5l2.2 2.2" ' + A + '/>'
I['movedown'] = '<rect x="7.5" y="4" width="10" height="4" rx=".6" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.1"/>' + lines([11, 15], 8, 17) + '<path d="M4 5v10M1.8 12.8L4 15l2.2-2.2" ' + A + '/>'
I['unnumbered'] = txt(4.5, 8, '1.', 5.5, 'bold', col='{ac}') + lines([6], 9, 17) + lines([10.5, 14.5], 9, 17)
I['latex'] = PAGE_PLAIN + txt(10, 13.5, 'TeX', 5.2, 'bold', col='{ac}')
# ---- 0.5.3: tables
BOX = '<rect x="3" y="3" width="14" height="14" fill="none" stroke="{fg}" stroke-width=".8" stroke-dasharray="1 1.2"/><path d="M10 3v14M3 10h14" fill="none" stroke="{fg}" stroke-width=".8" stroke-dasharray="1 1.2"/>'
def bord(d):
    return BOX + f'<path d="{d}" fill="none" stroke="{{ac}}" stroke-width="1.8" stroke-linecap="square"/>'
I['borderall'] = bord('M3 3h14v14H3zM10 3v14M3 10h14')
I['borderoutside'] = bord('M3 3h14v14H3z')
I['borderinside'] = bord('M10 3v14M3 10h14')
I['bordernone'] = BOX
I['bordertop'] = bord('M3 3h14')
I['borderbottom'] = bord('M3 17h14')
I['borderleft'] = bord('M3 3v14')
I['borderright'] = bord('M17 3v14')
I['borderinsideh'] = bord('M3 10h14')
I['borderinsidev'] = bord('M10 3v14')
I['tableproperties'] = GRID + '<circle cx="14.5" cy="14.5" r="3.6" fill="{bg}" stroke="{ac}" stroke-width="1.3"/><circle cx="14.5" cy="14.5" r="1.2" fill="{ac}"/>'
I['tablestyles'] = ('<rect x="2.5" y="3.5" width="15" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                    '<rect x="3.1" y="4.1" width="13.8" height="3.6" fill="{ac}"/><rect x="3.1" y="10.9" width="13.8" height="2.8" fill="{ac}" fill-opacity=".3"/>'
                    '<path d="M2.5 7.8h15M2.5 13.7h15M7.5 7.8v8.7M12.5 7.8v8.7" ' + S + '/>')
I['distributerows'] = ('<rect x="3.5" y="2.5" width="13" height="15" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                       '<path d="M3.5 7.5h13M3.5 12.5h13" ' + S + '/><path d="M10 3.8v2.4M10 8.8v2.4M10 13.8v2.4" ' + A + '/>')
I['distributecols'] = ('<rect x="2.5" y="3.5" width="15" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                       '<path d="M7.5 3.5v13M12.5 3.5v13" ' + S + '/><path d="M3.8 10h2.4M8.8 10h2.4M13.8 10h2.4" ' + A + '/>')
I['splittable'] = ('<rect x="3.5" y="2.5" width="13" height="6" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                   '<rect x="3.5" y="11.5" width="13" height="6" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                   '<path d="M10 2.5v6M10 11.5v6" ' + S + '/><path d="M1.5 10h17" stroke="{ac}" stroke-width="1.3" stroke-dasharray="1.5 1.2"/>')
I['deletetable'] = GRID + CROSS(15, 15)
I['texttotable'] = lines([4, 7, 10], 2.5, 9) + '<path d="M10.5 7h3M12.3 5.3L14 7l-1.7 1.7" ' + A + '/>' + gridsmall('').replace('x="3.5" y="5.5" width="13" height="11"', 'x="9.5" y="9.5" width="8" height="8"').replace('M3.5 11h13M10 5.5v11', 'M9.5 13.5h8M13.5 9.5v8')
I['tabletotext'] = ('<rect x="2.5" y="2.5" width="8" height="8" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M2.5 6.5h8M6.5 2.5v8" ' + S + '/>'
                    '<path d="M11.5 6.5h3M13.3 4.8L15 6.5l-1.7 1.7" ' + A + '/>' + lines([12.5, 15, 17.5], 7, 17.5))
I['formula'] = GRID.replace('M2.5 7.8h15M2.5 12.2h15M7.5 3.5v13M12.5 3.5v13', 'M2.5 7.8h15M7.5 3.5v4.3M12.5 3.5v4.3') + txt(10, 15.3, 'fx', 7, 'bold', 'italic', col='{ac}')
I['caption'] = ('<rect x="3.5" y="2.5" width="13" height="9" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<path d="M4.5 10.5l3.5-3.5 2.5 2.5 2-2 3 3" fill="none" stroke="{ac}" stroke-width="1.1"/>' + lines([14.5], 3.5, 16.5, A) + lines([17.2], 3.5, 12))
I['tableoffigures'] = PAGE + '<rect x="7" y="7" width="3" height="2.4" fill="{ac}" fill-opacity=".5"/><rect x="7" y="11" width="3" height="2.4" fill="{ac}" fill-opacity=".5"/>' + lines([8.2, 12.2], 11, 13.5) + lines([15.5], 7, 13.5)
I['autofit'] = ('<rect x="2.5" y="4.5" width="15" height="11" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                '<path d="M10 4.5v11" ' + S + '/><path d="M4.5 10h3.5M6.2 8.3L8 10l-1.8 1.7M15.5 10H12M13.8 8.3L12 10l1.8 1.7" ' + A + '/>')
I['autofitcontents'] = ('<rect x="5.5" y="5.5" width="9" height="9" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>' + lines([8.5, 11.5], 7, 13, A)
                        + '<path d="M2 10h2M16 10h2" ' + S + '/>')
I['autofitwindow'] = ('<path d="M2.5 3v14M17.5 3v14" ' + S + '/><rect x="4.5" y="5.5" width="11" height="9" rx="1" fill="{bg}" stroke="{ac}" stroke-width="1.3"/>'
                      '<path d="M4.5 10h11" ' + A + '/>')
# ---- 0.5.3: pictures
PIC = ('<rect x="2.5" y="3.5" width="12" height="11" rx="1.2" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
       '<path d="M3 13l3.5-3.5 2.5 2.5 2-2 3 3" fill="none" stroke="{fg}" stroke-width="1.1" stroke-linejoin="round"/>')
SUN = lambda cx, cy: (f'<circle cx="{cx}" cy="{cy}" r="2.2" fill="{{ac}}"/>' +
                      ''.join(f'<path d="M{cx + 3.4*dx:.2f} {cy + 3.4*dy:.2f}l{1.3*dx:.2f} {1.3*dy:.2f}" {A}/>' for dx, dy in [(1,0),(-1,0),(0,1),(0,-1),(.7,.7),(-.7,.7),(.7,-.7),(-.7,-.7)]))
I['corrections'] = PIC + SUN(14.5, 14.5)
I['brightnessup'] = SUN(10, 10) + txt(17, 6, '+', 7, 'bold', col='{fg}')
I['brightnessdown'] = SUN(10, 10) + txt(17, 6, '−', 7, 'bold', col='{fg}')
I['contrastup'] = '<circle cx="10" cy="10" r="6" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M10 4a6 6 0 0 1 0 12z" fill="{fg}"/>' + txt(17.5, 6, '+', 7, 'bold', col='{ac}')
I['contrastdown'] = '<circle cx="10" cy="10" r="6" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><path d="M10 4a6 6 0 0 1 0 12z" fill="{fg}" fill-opacity=".4"/>' + txt(17.5, 6, '−', 7, 'bold', col='{ac}')
I['sharpen'] = '<path d="M10 3l6 14H4z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="miter"/><path d="M10 7l3 7H7z" fill="{ac}"/>'
I['soften'] = '<circle cx="10" cy="10" r="6.5" fill="{ac}" fill-opacity=".25"/><circle cx="10" cy="10" r="4.5" fill="{ac}" fill-opacity=".45"/><circle cx="10" cy="10" r="2.5" fill="{ac}"/>'
I['picturecolor'] = PIC + '<circle cx="13" cy="13" r="2.4" fill="#e04040"/><circle cx="16" cy="13" r="2.4" fill="#40a040" fill-opacity=".85"/><circle cx="14.5" cy="15.6" r="2.4" fill="#4060e0" fill-opacity=".85"/>'
I['grayscale'] = '<rect x="3" y="4" width="14" height="12" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/><rect x="3.6" y="4.6" width="4.3" height="10.8" fill="#333333"/><rect x="7.9" y="4.6" width="4.3" height="10.8" fill="#888888"/>'
I['transparency'] = ('<rect x="2.5" y="2.5" width="15" height="15" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                     '<path d="M2.5 2.5h5v5h-5zM12.5 2.5h5v5h-5zM7.5 7.5h5v5h-5zM2.5 12.5h5v5h-5zM12.5 12.5h5v5h-5z" fill="{fg}" fill-opacity=".35"/>')
I['transparentcolor'] = PIC + '<path d="M13 17l5-5M16.5 10.5l2 2-1 1-2-2z" ' + A + '/>'
# ---- 0.5.4: picture effects
I['pictureeffects'] = ('<rect x="1.5" y="2.5" width="14" height="12" rx="2" fill="{ac}" fill-opacity=".3"/>' + PIC
                       + '<path d="M15.5 12.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" fill="{ac}"/>')
I['artisticeffects'] = (PIC + '<path d="M11.5 17.5l6-6-1.5-1.5-6 6-.5 2z" fill="{bg}" stroke="{ac}" stroke-width="1.2" stroke-linejoin="round"/>')
I['softedges'] = ('<rect x="3" y="4" width="14" height="12" rx="1" fill="{ac}" fill-opacity=".15"/>'
                  '<rect x="4.5" y="5.5" width="11" height="9" rx="1" fill="{ac}" fill-opacity=".3"/><rect x="6.5" y="7.5" width="7" height="5" fill="{ac}"/>')
I['reflection'] = ('<rect x="4.5" y="2.5" width="11" height="8" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                   '<path d="M5 12.5h10v3H5z" fill="{fg}" fill-opacity=".3"/><path d="M5 16h10v1.5H5z" fill="{fg}" fill-opacity=".12"/>')
I['removebackground'] = ('<path d="M2.5 2.5h5v5h-5zM12.5 2.5h5v5h-5zM7.5 7.5h5v5h-5zM2.5 12.5h5v5h-5zM12.5 12.5h5v5h-5z" fill="{fg}" fill-opacity=".2"/>'
                         '<path d="M10 4c2.5 0 4 2 4 4.5S12 14 10 16c-2-2-4-5-4-7.5S7.5 4 10 4z" fill="{ac}" stroke="{fg}" stroke-width="1"/>')
I['picturestyles'] = ('<rect x="2.5" y="2.5" width="15" height="15" rx="3" fill="{ac}" fill-opacity=".25"/>'
                      '<rect x="4.5" y="4.5" width="11" height="10" rx="2" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                      '<path d="M5 13l3-3 2 2 2-2 3 3" fill="none" stroke="{fg}" stroke-width="1.1"/>')
I['cropshape'] = '<path d="M5.5 2.5v12h12" ' + S + '/><path d="M2.5 5.5h12v12" ' + S + '/><ellipse cx="10" cy="10" rx="3.8" ry="3" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.2"/>'
I['shapeellipse'] = '<ellipse cx="10" cy="10" rx="7.5" ry="5.5" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>'
I['shaperounded'] = '<rect x="2.5" y="4.5" width="15" height="11" rx="3" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>'
I['shapetriangle'] = '<path d="M10 3l7.5 13.5h-15z" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>'
I['shapediamond'] = '<path d="M10 2.5l7.5 7.5-7.5 7.5L2.5 10z" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>'
I['shapehexagon'] = '<path d="M6 3.5h8l4 6.5-4 6.5H6L2 10z" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3" stroke-linejoin="round"/>'
I['alttext'] = PIC + '<rect x="9.5" y="11" width="9" height="6.5" rx="1" fill="{ac}"/>' + txt(14, 16, 'Alt', 4.6, 'bold', col='#ffffff')
I['compress'] = PIC + '<path d="M17.5 9v-4M15.5 7l2 2 2-2M17.5 11v4M15.5 13l2-2 2 2" ' + A + '/>'
I['resetpicture'] = PIC + '<path d="M18 13.5a3.5 3.5 0 1 1-1-2.5" ' + A + '/><path d="M17.5 9v2.3h-2.3" ' + A + '/>'
I['changepicture'] = PIC + '<path d="M12.5 15.5h5M15.5 13.5l2 2-2 2M17.5 11.5h-5M14.5 9.5l-2 2 2 2" ' + A + '/>'
I['savepicture'] = PIC + '<rect x="11" y="10.5" width="7.5" height="7.5" rx=".8" fill="{ac}"/><rect x="12.6" y="10.5" width="4.3" height="2.5" fill="#ffffff"/>'
I['wrapblock'] = (lines([4], 2.5, 17.5) + '<rect x="6" y="6.5" width="8" height="7" rx="1" fill="{ac}" fill-opacity=".3" stroke="{ac}" stroke-width="1.3"/>' + lines([16], 2.5, 17.5))
I['position'] = ('<rect x="2.5" y="2.5" width="15" height="15" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                 '<rect x="7" y="7" width="6" height="6" rx=".8" fill="{ac}" fill-opacity=".35" stroke="{ac}" stroke-width="1.2"/>' + lines([5], 5, 15) + lines([15], 5, 15))
# ---- 0.5.5: audio and video
SPK = '<path d="M3 8h2.5L9 5v10l-3.5-3H3z" fill="{bg}" stroke="{fg}" stroke-width="1.3" stroke-linejoin="round"/>'
I['onlinevideo'] = ('<rect x="2.5" y="4.5" width="12" height="9" rx="1.5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                    '<path d="M7 7v4l3.3-2z" fill="{ac}"/>'
                    '<circle cx="14.5" cy="14.5" r="3.5" fill="{bg}" stroke="{ac}" stroke-width="1.1"/>'
                    '<path d="M11 14.5h7M14.5 11c-1.6 2-1.6 5 0 7M14.5 11c1.6 2 1.6 5 0 7" fill="none" stroke="{ac}" stroke-width=".9"/>')
I['recordaudio'] = ('<rect x="6.5" y="2.5" width="5" height="9" rx="2.5" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                    '<path d="M4 9.5a5 5 0 0 0 10 0M9 14.5v3M6.5 17.5h5" ' + S + '/><circle cx="16" cy="4.5" r="2.5" fill="#e04040"/>')
I['trim'] = ('<rect x="2.5" y="6.5" width="15" height="7" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
             '<path d="M6.5 6.5v7M13.5 6.5v7" stroke="{ac}" stroke-width="2"/><path d="M6.5 4v2.5M13.5 4v2.5M6.5 13.5V16M13.5 13.5V16" ' + A + '/>')
I['loop'] = '<path d="M5 8.5a4 4 0 0 1 4-4h4.5M15 11.5a4 4 0 0 1-4 4H6.5" ' + S + '/><path d="M11.5 2.5l2 2-2 2M8.5 13.5l-2 2 2 2" ' + A + '/>'
I['backforth'] = '<path d="M3 7h12M17 13H5" ' + S + '/><path d="M13 4.5L15.5 7 13 9.5M7 10.5L4.5 13 7 15.5" ' + A + '/>'
I['mute'] = SPK + '<path d="M12 7.5l5 5M17 7.5l-5 5" ' + A + '/>'
I['volume'] = SPK + '<path d="M11.5 7.5a3.5 3.5 0 0 1 0 5M13.5 5.5a6.5 6.5 0 0 1 0 9" ' + A + '/>'
I['posterframe'] = ('<rect x="2.5" y="3.5" width="15" height="13" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                    '<path d="M2.5 6.5h15M2.5 13.5h15M5.5 3.5v3M9.5 3.5v3M13.5 3.5v3M5.5 13.5v3M9.5 13.5v3M13.5 13.5v3" ' + S + '/>'
                    '<path d="M8.5 8.2v3.6l3-1.8z" fill="{ac}"/>')
# text direction in table cells: a cell with letters turned by 90 degrees and an arrow
I['textdirection'] = ('<rect x="2.5" y="2.5" width="15" height="15" rx="1" fill="{bg}" stroke="{fg}" stroke-width="1.3"/>'
                      + '<text x="0" y="0" transform="translate(9 10) rotate(90)" font-family="Arial, sans-serif" font-size="7" font-weight="bold" text-anchor="middle" dominant-baseline="central" fill="{fg}">A</text>'
                      + '<path d="M13.5 5.5v9M11.5 12.5l2 2 2-2" ' + A + '/>')
