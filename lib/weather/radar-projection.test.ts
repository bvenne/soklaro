import { deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { RADAR_PALETTE_RGBA } from './radar-palette';
import {
  getRadarProjectionLut,
  inflateRadarGrid,
  latLonToRadolanPixel,
  paintPaletteToRgba,
  projectRadarToPaletteIndices,
  RADAR_GRID_HEIGHT,
  RADAR_GRID_WIDTH,
  RADAR_OVERLAY_HEIGHT,
  RADAR_OVERLAY_WIDTH,
} from './radar-projection';

it('maps Bright Sky WGS84 coordinates onto the 1200x1100 DWD RADOLAN grid accurately', () => {
  // Bright Sky reference for Hamburg (53.55, 9.99): global col ~543.01, row ~305.01 (edge-origin).
  const hamburg = latLonToRadolanPixel(53.55, 9.99);
  expect(hamburg.col).toBeCloseTo(543.01, 1);
  expect(hamburg.row).toBeCloseTo(305.01, 1);

  // Full Germany grid corners from Bright Sky metadata.
  const nw = latLonToRadolanPixel(55.86209, 1.4633);
  const se = latLonToRadolanPixel(45.68461, 16.58087);
  expect(nw.col).toBeCloseTo(0, 1);
  expect(nw.row).toBeCloseTo(0, 1);
  expect(se.col).toBeCloseTo(RADAR_GRID_WIDTH, 1);
  expect(se.row).toBeCloseTo(RADAR_GRID_HEIGHT, 1);
});

it('inflates compressed Bright Sky uint16 grids and projects them into blue RGBA pixels', async () => {
  const grid = new Uint16Array(RADAR_GRID_WIDTH * RADAR_GRID_HEIGHT);
  // Paint strong rainfall around central Germany (col ~550, row ~600) -> 50 * 0.12 = 6.0 mm/h (palette idx 7).
  for (let row = 580; row < 620; row++) {
    for (let col = 530; col < 570; col++) {
      grid[row * RADAR_GRID_WIDTH + col] = 50;
    }
  }
  const compressed = deflateSync(
    Buffer.from(grid.buffer, grid.byteOffset, grid.byteLength),
  ).toString('base64');

  const inflated = await inflateRadarGrid(compressed);
  expect(inflated.length).toBe(grid.length);
  expect(inflated[600 * RADAR_GRID_WIDTH + 550]).toBe(50);

  const lut = getRadarProjectionLut();
  expect(lut.length).toBe(RADAR_OVERLAY_WIDTH * RADAR_OVERLAY_HEIGHT);

  const indices = projectRadarToPaletteIndices(inflated, lut);
  const wetPixels = indices.filter((value) => value === 7).length;
  expect(wetPixels).toBeGreaterThan(200);
  // Outer corners of the Mercator rectangle lie outside the polar stereographic quad and remain transparent.
  expect(indices[0]).toBe(0);

  const rgbaBytes = new Uint8ClampedArray(indices.length * 4);
  const rgba32 = new Uint32Array(rgbaBytes.buffer);
  paintPaletteToRgba(indices, rgba32);
  const firstWet = indices.indexOf(7);
  expect(rgba32[firstWet]).toBe(RADAR_PALETTE_RGBA[7]);
  expect(rgbaBytes[firstWet * 4 + 3]).toBe(255);
  expect(rgbaBytes[3]).toBe(0);
});
