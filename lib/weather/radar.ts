export const RADAR_URL = 'https://api.brightsky.dev/radar';
export const RADAR_WINDOW = 2 * 3600000;
const RADAR_STEP_MS = 5 * 60000;
const RADAR_CACHE_TTL_MS = 5 * 60000;

export type RadarFrame = {
  time: number;
  reference: number;
  forecast: boolean;
  compressed: string;
};

type BrightSkyRadarRecord = {
  timestamp?: unknown;
  source?: unknown;
  precipitation_5?: unknown;
};

/** Extracts the DWD model reference time from Bright Sky's `RADARCOMP::RV::<iso>` source tag. */
export function parseRadarReference(
  source: unknown,
  fallbackTime: number,
): number {
  if (typeof source !== 'string') return fallbackTime;
  const marker = source.lastIndexOf('::');
  if (marker < 0) return fallbackTime;
  const parsed = Date.parse(source.slice(marker + 2));
  return Number.isFinite(parsed) ? parsed : fallbackTime;
}

/** Parses Bright Sky radar records into chronological frames within ±2 hours of `now`. */
export function parseBrightSkyRadar(
  records: unknown,
  now: number,
): RadarFrame[] {
  if (!Array.isArray(records)) return [];
  const byTime = new Map<number, RadarFrame>();
  const minTime = now - RADAR_WINDOW;
  const maxTime = now + RADAR_WINDOW;
  for (const entry of records as BrightSkyRadarRecord[]) {
    if (
      !entry ||
      typeof entry.timestamp !== 'string' ||
      typeof entry.precipitation_5 !== 'string' ||
      !entry.precipitation_5
    ) {
      continue;
    }
    const time = Date.parse(entry.timestamp);
    if (!Number.isFinite(time) || time < minTime || time > maxTime) continue;
    const reference = parseRadarReference(entry.source, time);
    byTime.set(time, {
      time,
      reference,
      forecast: time > reference,
      compressed: entry.precipitation_5,
    });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function mergeRadarFrames(
  current: RadarFrame[],
  incoming: RadarFrame[],
  now: number,
): RadarFrame[] {
  const byTime = new Map<number, RadarFrame>();
  const minTime = now - RADAR_WINDOW;
  const maxTime = now + RADAR_WINDOW;
  for (const frame of [...current, ...incoming]) {
    if (frame.time >= minTime && frame.time <= maxTime) {
      byTime.set(frame.time, frame);
    }
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function nearestRadarFrame(
  frames: RadarFrame[],
  time: number,
): RadarFrame | undefined {
  const nearest = frames.reduce<RadarFrame | undefined>(
    (best, frame) =>
      !best || Math.abs(frame.time - time) < Math.abs(best.time - time)
        ? frame
        : best,
    undefined,
  );
  return nearest && Math.abs(nearest.time - time) <= 150000
    ? nearest
    : undefined;
}

export function radarRequestUrl(start: number, end: number): string {
  const alignedStart = Math.floor(start / RADAR_STEP_MS) * RADAR_STEP_MS;
  const alignedEnd = Math.ceil(end / RADAR_STEP_MS) * RADAR_STEP_MS;
  const params = new URLSearchParams({
    date: new Date(alignedStart).toISOString(),
    last_date: new Date(alignedEnd).toISOString(),
    format: 'compressed',
  });
  return `${RADAR_URL}?${params}`;
}

async function fetchRadarWindow(
  start: number,
  end: number,
  now: number,
  signal: AbortSignal,
): Promise<RadarFrame[]> {
  signal.throwIfAborted();
  const response = await fetch(radarRequestUrl(start, end), { signal });
  if (!response.ok) throw new Error('Radar unavailable');
  const payload = (await response.json()) as { radar?: unknown };
  signal.throwIfAborted();
  return parseBrightSkyRadar(payload.radar, now);
}

let cachedRadar: { frames: RadarFrame[]; expires: number } | null = null;

export function clearRadarCache(): void {
  cachedRadar = null;
}

/**
 * Two-stage loader for Bright Sky DWD radar:
 * 1) Fetches a small ~10-minute slice around `now - 20 min` (~0.25s) so the map appears immediately.
 * 2) Fetches the full ±2-hour window (all ~49 frames for Germany) and caches it for 5 minutes.
 */
export async function loadRadarFrames(
  signal: AbortSignal,
  options: {
    refresh?: boolean;
    onPartial?: (frames: RadarFrame[]) => void;
  } = {},
): Promise<RadarFrame[]> {
  signal.throwIfAborted();
  const now = Date.now();
  if (!options.refresh && cachedRadar && cachedRadar.expires > now) {
    const valid = mergeRadarFrames([], cachedRadar.frames, now);
    if (valid.length) return valid;
  }

  let partial: RadarFrame[] = [];
  try {
    partial = await fetchRadarWindow(
      now - 25 * 60000,
      now - 15 * 60000,
      now,
      signal,
    );
    if (partial.length) options.onPartial?.(partial);
  } catch (error) {
    if (signal.aborted) throw error;
    // Fall through to the full 4-hour window if the quick slice fails or is delayed.
  }

  try {
    const full = await fetchRadarWindow(
      now - RADAR_WINDOW,
      now + RADAR_WINDOW,
      now,
      signal,
    );
    const merged = mergeRadarFrames(partial, full, now);
    if (!merged.length) throw new Error('No radar observations');
    cachedRadar = { frames: merged, expires: Date.now() + RADAR_CACHE_TTL_MS };
    return merged;
  } catch (error) {
    if (signal.aborted) throw error;
    if (partial.length) return partial;
    throw error;
  }
}

export function nextRadarFrame(
  frames: RadarFrame[],
  current: number,
): RadarFrame | undefined {
  return frames.find((frame) => frame.time > current) ?? frames[0];
}

export function radarPrefetchFrames(
  frames: RadarFrame[],
  current: RadarFrame,
): RadarFrame[] {
  const index = frames.findIndex((frame) => frame.time === current.time);
  if (index < 0) return [];
  return [1, 2, 3, 4, -1]
    .map((offset) => frames[index + offset])
    .filter((frame): frame is RadarFrame => frame !== undefined);
}
