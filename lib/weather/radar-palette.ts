/** DWD interval order and labels, with a sequential blue presentation.
 * Source: DWD RV precipitation radar classes (mm/h).
 * These are display colours, not new precipitation measurements.
 */
export const RADAR_RAIN_PALETTE = [
  { color: '#c1e7ff', label: '0.1–0.2' },
  { color: '#a8daff', label: '0.2–0.4' },
  { color: '#8cccff', label: '0.4–1' },
  { color: '#70bbfc', label: '1–2' },
  { color: '#51a6f4', label: '2–3' },
  { color: '#3692e8', label: '3–5' },
  { color: '#237eda', label: '5–7.5' },
  { color: '#166bc8', label: '7.5–10' },
  { color: '#0d59b5', label: '10–15' },
  { color: '#074aa0', label: '15–30' },
  { color: '#063c8a', label: '30–45' },
  { color: '#073174', label: '45–75' },
  { color: '#08285f', label: '75–100' },
  { color: '#071f4b', label: '100–150' },
  { color: '#061739', label: '≥150' },
] as const;

const RADAR_MMH_UPPER_BOUNDS = [
  0.2, 0.4, 1, 2, 3, 5, 7.5, 10, 15, 30, 45, 75, 100, 150,
] as const;

type RGB = readonly [number, number, number];
const rgb = (hex: string): RGB => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

const paletteBytes = new Uint8Array((RADAR_RAIN_PALETTE.length + 1) * 4);
RADAR_RAIN_PALETTE.forEach((entry, index) => {
  const [r, g, b] = rgb(entry.color);
  const offset = (index + 1) * 4;
  paletteBytes[offset] = r;
  paletteBytes[offset + 1] = g;
  paletteBytes[offset + 2] = b;
  paletteBytes[offset + 3] = 255;
});
/** Endian-safe RGBA uint32 lookup table: index 0 is transparent, 1..15 match RADAR_RAIN_PALETTE. */
export const RADAR_PALETTE_RGBA = new Uint32Array(paletteBytes.buffer);

/** Maps Bright Sky's precipitation_5 value (0.01 mm per 5 min) to a palette index (0 = dry, 1..15). */
export function precipitationPaletteIndex(precip5: number): number {
  if (!Number.isFinite(precip5) || precip5 <= 0) return 0;
  const mmPerHour = precip5 * 0.12;
  for (let index = 0; index < RADAR_MMH_UPPER_BOUNDS.length; index++) {
    if (mmPerHour < RADAR_MMH_UPPER_BOUNDS[index]) return index + 1;
  }
  return RADAR_RAIN_PALETTE.length;
}
