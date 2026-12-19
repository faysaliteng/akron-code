#!/usr/bin/env python3
"""Draw the README comparison radar as two SVGs (dark and light themes).

  python3 scripts/compare-chart.py   ->  docs/screenshots/compare-{dark,light}.svg

Scores are the Akron team's own hands-on assessment (0-5); edit SCORES below.
"""
import math
import os

AXES = [
    'Model & subscription choice',
    'Agents & multi-agent',
    'Browser & computer use',
    'IDE depth',
    'Tab completion',
    'Long sessions & token cost',
    'Calm, clear output',
    'Maturity & trust',
    'Local, offline & privacy',
    'Built-in studios & VMs',
]

# name, colour, scores (same order as AXES). Re-rated 12 Dec 2026 after hand tests of 1.8.7:
# Akron loses points where it is behind (no VS Code extensions, Tab not benchmarked, unsigned builds).
SCORES = [
    ('Akron Code 1.8', '#10b981', [5, 5, 5, 4, 3, 4, 4, 2, 5, 5]),
    ('Cursor', '#a78bfa', [4, 4, 3, 5, 5, 4, 4, 5, 2, 1]),
    ('GitHub Copilot', '#60a5fa', [4, 4, 2, 5, 5, 3, 4, 5, 2, 1]),
    ('Windsurf', '#f59e0b', [4, 4, 2, 5, 4, 3, 4, 4, 2, 1]),
    ('Antigravity', '#38bdf8', [3, 5, 4, 4, 4, 4, 4, 3, 2, 1]),
    ('Claude Code', '#f472b6', [1, 5, 4, 2, 0, 5, 5, 5, 3, 1]),
    ('Codex', '#e5e7eb', [1, 4, 2, 2, 0, 4, 5, 4, 3, 1]),
]

THEMES = {
    'dark': dict(bg='#0b1412', panel='#0f1d1a', grid='#22413a', text='#e6f4ef', sub='#8fb5aa'),
    'light': dict(bg='#ffffff', panel='#f5faf8', grid='#d3e6df', text='#0b2e25', sub='#4b6b62'),
}

W, H = 1320, 660
CX, CY, R = 440, 360, 195


def pt(i, v, r=R):
    a = -math.pi / 2 + 2 * math.pi * i / len(AXES)
    return CX + math.cos(a) * r * v / 5, CY + math.sin(a) * r * v / 5


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;')


def svg(theme):
    t = THEMES[theme]
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="-apple-system,Segoe UI,Helvetica,Arial,sans-serif">']
    o.append(f'<rect width="{W}" height="{H}" rx="18" fill="{t["bg"]}"/>')
    o.append(f'<text x="40" y="44" font-size="22" font-weight="700" fill="{t["text"]}">How Akron Code compares</text>')
    o.append(f'<text x="40" y="68" font-size="13" fill="{t["sub"]}">0–5 per area · the Akron team\'s hands-on assessment after testing 1.8.7, Dec 2026 · corrections welcome</text>')
    for lvl in range(1, 6):  # grid rings
        ring = ' '.join('%.1f,%.1f' % pt(i, lvl) for i in range(len(AXES)))
        o.append(f'<polygon points="{ring}" fill="none" stroke="{t["grid"]}" stroke-width="1"/>')
    for i, name in enumerate(AXES):  # spokes and labels
        x, y = pt(i, 5)
        o.append(f'<line x1="{CX}" y1="{CY}" x2="{x:.1f}" y2="{y:.1f}" stroke="{t["grid"]}"/>')
        lx, ly = pt(i, 5.75)
        anchor = 'middle' if abs(lx - CX) < 20 else ('start' if lx > CX else 'end')
        o.append(f'<text x="{lx:.1f}" y="{ly + 4:.1f}" font-size="13" font-weight="600" text-anchor="{anchor}" fill="{t["text"]}">{esc(name)}</text>')
    for idx, (name, col, sc) in enumerate(reversed(SCORES)):  # competitors under, Akron on top
        poly = ' '.join('%.1f,%.1f' % pt(i, v) for i, v in enumerate(sc))
        is_akron = idx == len(SCORES) - 1
        o.append(f'<polygon points="{poly}" fill="{col}" fill-opacity="{0.28 if is_akron else 0.06}" stroke="{col}" stroke-width="{3 if is_akron else 1.6}" stroke-linejoin="round"/>')
        if is_akron:
            for i, v in enumerate(sc):
                x, y = pt(i, v)
                o.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4.5" fill="{col}"/>')
    # legend + totals
    lx, ly = 890, 150
    o.append(f'<rect x="{lx - 24}" y="{ly - 40}" width="400" height="{len(SCORES) * 50 + 40}" rx="14" fill="{t["panel"]}"/>')
    o.append(f'<text x="{lx}" y="{ly - 12}" font-size="13" font-weight="700" fill="{t["sub"]}">TOTAL (out of {5 * len(AXES)})</text>')
    for j, (name, col, sc) in enumerate(SCORES):
        y = ly + 22 + j * 50
        total = sum(sc)
        o.append(f'<rect x="{lx}" y="{y - 13}" width="14" height="14" rx="4" fill="{col}"/>')
        o.append(f'<text x="{lx + 24}" y="{y}" font-size="15" font-weight="{700 if j == 0 else 500}" fill="{t["text"]}">{esc(name)}</text>')
        bw = 300 * total / (5 * len(AXES))
        o.append(f'<rect x="{lx}" y="{y + 10}" width="300" height="8" rx="4" fill="{t["grid"]}"/>')
        o.append(f'<rect x="{lx}" y="{y + 10}" width="{bw:.1f}" height="8" rx="4" fill="{col}"/>')
        o.append(f'<text x="{lx + 312}" y="{y + 18}" font-size="13" font-weight="700" fill="{t["text"]}">{total}</text>')
    stats = [('1,575', 'models'), ('97', 'platforms'), ('530', 'connectors'), ('7', 'CLI agents')]
    sx, sy = lx - 24, ly + len(SCORES) * 50 + 30
    for k, (num, lab) in enumerate(stats):
        x = sx + k * 102
        o.append(f'<rect x="{x}" y="{sy}" width="94" height="64" rx="12" fill="{t["panel"]}"/>')
        o.append(f'<text x="{x + 47}" y="{sy + 30}" font-size="20" font-weight="800" text-anchor="middle" fill="#10b981">{num}</text>')
        o.append(f'<text x="{x + 47}" y="{sy + 50}" font-size="11.5" text-anchor="middle" fill="{t["sub"]}">{lab}</text>')
    o.append('</svg>')
    return '\n'.join(o)


if __name__ == '__main__':
    out = os.path.join(os.path.dirname(__file__), '..', 'docs', 'screenshots')
    for th in THEMES:
        with open(os.path.join(out, f'compare-{th}.svg'), 'w') as f:
            f.write(svg(th))
    print('wrote compare-dark.svg and compare-light.svg')
