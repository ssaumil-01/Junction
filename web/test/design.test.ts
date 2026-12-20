import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/styles/tokens.css', 'utf8');
const tokens = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
const light = tokens(css.slice(css.indexOf(':root {'), css.indexOf("[data-theme='dark']")));
const dark = { ...light, ...tokens(css.slice(css.indexOf("[data-theme='dark']"))) };

const lum = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i]!, 0);
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe.each([['light', light], ['dark', dark]])('%s colours', (_, c) => {
  const text: [string, string][] = [
    ...['bg', 'paper', 'surface'].flatMap((b): [string, string][] => [['ink', b], ['muted', b], ['primary', b]]),
    ...['ok', 'tight', 'risk', 'idle'].flatMap((s): [string, string][] => [[`${s}-ink`, `${s}-bg`], [`${s}-ink`, 'paper']]),
    ['on-primary', 'primary'], ['on-primary', 'primary-press'], ['on-header', 'header'], ['header-soft', 'header'], ['header-accent', 'header'],
  ];
  it.each(text)('%s on %s can be read (4.5:1)', (fg, bg) => expect(ratio(c[fg]!, c[bg]!)).toBeGreaterThanOrEqual(4.5));
  it.each([['line', 'paper'], ['focus', 'bg'], ['ok-mark', 'paper'], ['risk-mark', 'paper'], ['idle-mark', 'paper']])('%s on %s can be seen (3:1)', (fg, bg) =>
    expect(ratio(c[fg]!, c[bg]!)).toBeGreaterThanOrEqual(3));
});

it('no emojis on any screen or in any alert', () => {
  for (const f of [...globSync('src/**/*.{ts,tsx,css,json}'), '../api/src/lib/notify.ts', 'index.html']) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\p{Extended_Pictographic}|[\u2713\uFE0F]/u);
});
