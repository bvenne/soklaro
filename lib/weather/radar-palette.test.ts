import { expect, it } from 'vitest';
import {
  precipitationPaletteIndex,
  RADAR_PALETTE_RGBA,
  RADAR_RAIN_PALETTE,
} from './radar-palette';

const rgba = (hex: string, alpha = 255) =>
  new Uint8ClampedArray([...Buffer.from(hex.slice(1), 'hex'), alpha]);

it('uses progressively darker blues as rainfall intensity increases', () => {
  const brightness = RADAR_RAIN_PALETTE.map((entry) => {
    const [r, g, b] = rgba(entry.color);
    expect(b).toBeGreaterThan(r);
    expect(b).toBeGreaterThan(g);
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  });
  for (let i = 1; i < brightness.length; i++)
    expect(brightness[i]).toBeLessThan(brightness[i - 1]);
});

it('maps Bright Sky precipitation_5 values to sequential blue palette indices', () => {
  expect(precipitationPaletteIndex(0)).toBe(0);
  expect(precipitationPaletteIndex(-1)).toBe(0);
  expect(precipitationPaletteIndex(Number.NaN)).toBe(0);
  expect(precipitationPaletteIndex(1)).toBe(1); // 0.12 mm/h -> 0.1-0.2
  expect(precipitationPaletteIndex(2)).toBe(2); // 0.24 mm/h -> 0.2-0.4
  expect(precipitationPaletteIndex(5)).toBe(3); // 0.60 mm/h -> 0.4-1
  expect(precipitationPaletteIndex(50)).toBe(7); // 6.0 mm/h -> 5-7.5
  expect(precipitationPaletteIndex(1500)).toBe(15); // 180 mm/h -> >=150
  expect(RADAR_PALETTE_RGBA[0]).toBe(0);
  expect(RADAR_PALETTE_RGBA.length).toBe(RADAR_RAIN_PALETTE.length + 1);
});
