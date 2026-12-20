import {
  precipitationPaletteIndex,
  RADAR_PALETTE_RGBA,
} from './radar-palette';

export const RADAR_GRID_WIDTH = 1100;
export const RADAR_GRID_HEIGHT = 1200;
export const RADAR_OVERLAY_WIDTH = 720;
export const RADAR_OVERLAY_HEIGHT = 780;
export const RADAR_BOUNDS = {
  south: 45.68,
  west: 1.46,
  north: 55.87,
  east: 18.74,
} as const;

// DWD RV 1200x1100 grid in WGS84 polar stereographic (km, north-up origin at pixel edge).
const RAD = Math.PI / 180;
const WGS84_A_KM = 6378.137;
const WGS84_F = 1 / 298.257223563;
const WGS84_E = Math.sqrt(2 * WGS84_F - WGS84_F * WGS84_F);
const PHI_C = 60 * RAD;
const LON_0 = 10;
const RADOLAN_X0 = -543.696835217764;
const RADOLAN_Y0 = -3622.088861931002;

function stereographicT(phi: number): number {
  const sinPhi = Math.sin(phi);
  return (
    Math.tan(Math.PI / 4 - phi / 2) /
    Math.pow((1 - WGS84_E * sinPhi) / (1 + WGS84_E * sinPhi), WGS84_E / 2)
  );
}

const M_C =
  Math.cos(PHI_C) / Math.sqrt(1 - WGS84_E * WGS84_E * Math.sin(PHI_C) ** 2);
const T_C = stereographicT(PHI_C);

/** Projects WGS84 coordinates into DWD RADOLAN 1200x1100 grid indices (0-based top-left). */
export function latLonToRadolanPixel(
  lat: number,
  lon: number,
): { col: number; row: number } {
  const phi = lat * RAD;
  const lambda = (lon - LON_0) * RAD;
  const rho = (WGS84_A_KM * M_C * stereographicT(phi)) / T_C;
  const x = rho * Math.sin(lambda);
  const y = -rho * Math.cos(lambda);
  return {
    col: x - RADOLAN_X0,
    row: RADOLAN_Y0 - y,
  };
}

let cachedLut: Int32Array | null = null;

/** Precomputes a Mercator-to-RADOLAN pixel lookup table once per session. */
export function getRadarProjectionLut(): Int32Array {
  if (cachedLut) return cachedLut;
  const width = RADAR_OVERLAY_WIDTH;
  const height = RADAR_OVERLAY_HEIGHT;
  const lut = new Int32Array(width * height);
  const mercNorth = Math.log(Math.tan(Math.PI / 4 + (RADAR_BOUNDS.north * RAD) / 2));
  const mercSouth = Math.log(Math.tan(Math.PI / 4 + (RADAR_BOUNDS.south * RAD) / 2));

  const rhos = new Float64Array(height);
  for (let py = 0; py < height; py++) {
    const mercY = mercNorth - ((py + 0.5) / height) * (mercNorth - mercSouth);
    const phi = 2 * Math.atan(Math.exp(mercY)) - Math.PI / 2;
    rhos[py] = (WGS84_A_KM * M_C * stereographicT(phi)) / T_C;
  }

  const sinLambda = new Float64Array(width);
  const cosLambda = new Float64Array(width);
  for (let px = 0; px < width; px++) {
    const lon =
      RADAR_BOUNDS.west +
      ((px + 0.5) / width) * (RADAR_BOUNDS.east - RADAR_BOUNDS.west);
    const lambda = (lon - LON_0) * RAD;
    sinLambda[px] = Math.sin(lambda);
    cosLambda[px] = Math.cos(lambda);
  }

  for (let py = 0; py < height; py++) {
    const rho = rhos[py];
    const rowOffset = py * width;
    for (let px = 0; px < width; px++) {
      const col = Math.floor(rho * sinLambda[px] - RADOLAN_X0);
      const row = Math.floor(RADOLAN_Y0 + rho * cosLambda[px]);
      lut[rowOffset + px] =
        col >= 0 && col < RADAR_GRID_WIDTH && row >= 0 && row < RADAR_GRID_HEIGHT
          ? row * RADAR_GRID_WIDTH + col
          : -1;
    }
  }

  cachedLut = lut;
  return lut;
}

/** Inflates Bright Sky's base64 zlib-compressed uint16 little-endian precipitation grid. */
export async function inflateRadarGrid(
  compressedBase64: string,
  signal?: AbortSignal,
): Promise<Uint16Array> {
  signal?.throwIfAborted();
  const binary = atob(compressedBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(bytes).then(() => writer.close());
  const buffer = await new Response(stream.readable).arrayBuffer();
  await writePromise;
  signal?.throwIfAborted();
  return new Uint16Array(buffer, 0, Math.floor(buffer.byteLength / 2));
}

/** Projects a RADOLAN precipitation grid into compact palette-index bytes (0..15). */
export function projectRadarToPaletteIndices(
  grid: Uint16Array,
  lut: Int32Array = getRadarProjectionLut(),
): Uint8Array {
  const indices = new Uint8Array(lut.length);
  const limit = grid.length;
  for (let index = 0; index < lut.length; index++) {
    const source = lut[index];
    if (source < 0 || source >= limit) continue;
    const value = grid[source];
    if (value === 0) continue;
    indices[index] = precipitationPaletteIndex(value);
  }
  return indices;
}

/** Paints palette indices onto an ImageData's 32-bit RGBA view in < 1 ms. */
export function paintPaletteToRgba(
  indices: Uint8Array,
  rgba32: Uint32Array,
): void {
  const length = Math.min(indices.length, rgba32.length);
  for (let index = 0; index < length; index++) {
    rgba32[index] = RADAR_PALETTE_RGBA[indices[index]];
  }
}
