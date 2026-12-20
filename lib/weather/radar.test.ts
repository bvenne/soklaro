import { afterEach, expect, it, vi } from 'vitest';
import {
  clearRadarCache,
  loadRadarFrames,
  mergeRadarFrames,
  nearestRadarFrame,
  nextRadarFrame,
  parseBrightSkyRadar,
  parseRadarReference,
  radarPrefetchFrames,
  radarRequestUrl,
  RADAR_WINDOW,
} from './radar';

afterEach(() => {
  clearRadarCache();
  vi.unstubAllGlobals();
});

it('parses Bright Sky observation and forecast records within the 4-hour window', () => {
  const now = Date.parse('2026-09-19T10:03:00Z');
  const obs = '2026-09-19T09:45:00+00:00';
  const ref = '2026-09-19T10:00:00+00:00';
  const fut = '2026-09-19T11:00:00+00:00';
  const tooOld = '2026-09-19T07:00:00+00:00';
  const frames = parseBrightSkyRadar(
    [
      { timestamp: fut, source: `RADARCOMP::RV::${ref}`, precipitation_5: 'fc' },
      { timestamp: obs, source: `RADARCOMP::RV::${obs}`, precipitation_5: 'ob' },
      { timestamp: tooOld, source: `RADARCOMP::RV::${tooOld}`, precipitation_5: 'old' },
      { timestamp: 'invalid', precipitation_5: 'bad' },
    ],
    now,
  );
  expect(frames).toEqual([
    {
      time: Date.parse(obs),
      reference: Date.parse(obs),
      forecast: false,
      compressed: 'ob',
    },
    {
      time: Date.parse(fut),
      reference: Date.parse(ref),
      forecast: true,
      compressed: 'fc',
    },
  ]);
  expect(nearestRadarFrame(frames, now - 20 * 60000)).toEqual(frames[0]);
  expect(nearestRadarFrame(frames, now + RADAR_WINDOW)).toBeUndefined();
  expect(nearestRadarFrame([], now)).toBeUndefined();
});

it('falls back to frame timestamp when source lacks a valid reference time', () => {
  const t = Date.parse('2026-09-19T10:00:00Z');
  expect(parseRadarReference('RADARCOMP::RV::2026-09-19T09:50:00Z', t)).toBe(
    Date.parse('2026-09-19T09:50:00Z'),
  );
  expect(parseRadarReference('invalid', t)).toBe(t);
  expect(parseRadarReference(undefined, t)).toBe(t);
});

it('builds privacy-preserving Germany-wide Bright Sky URLs aligned to 5 minutes', () => {
  const start = Date.parse('2026-10-08T08:03:12Z');
  const end = Date.parse('2026-10-08T10:01:05Z');
  const url = new URL(radarRequestUrl(start, end));
  expect(url.origin + url.pathname).toBe('https://api.brightsky.dev/radar');
  expect(url.searchParams.get('date')).toBe('2026-10-08T08:00:00.000Z');
  expect(url.searchParams.get('last_date')).toBe('2026-10-08T10:05:00.000Z');
  expect(url.searchParams.get('format')).toBe('compressed');
  expect(url.searchParams.has('lat')).toBe(false);
  expect(url.searchParams.has('lon')).toBe(false);
});

it('loads a fast initial slice first, then caches the full 4-hour timeline', async () => {
  const now = Date.now();
  const base = Math.floor(now / 300000) * 300000;
  const tObs = new Date(base - 20 * 60000).toISOString();
  const tFut = new Date(base + 30 * 60000).toISOString();
  const tRef = new Date(base).toISOString();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        radar: [
          { timestamp: tObs, source: `RADARCOMP::RV::${tObs}`, precipitation_5: 's1' },
        ],
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        radar: [
          { timestamp: tObs, source: `RADARCOMP::RV::${tObs}`, precipitation_5: 's2-obs' },
          { timestamp: tFut, source: `RADARCOMP::RV::${tRef}`, precipitation_5: 's2-fc' },
        ],
      }),
    });
  vi.stubGlobal('fetch', fetchMock);
  const partials: number[] = [];
  const frames = await loadRadarFrames(new AbortController().signal, {
    onPartial: (items) => partials.push(items.length),
  });
  expect(partials).toEqual([1]);
  expect(frames).toHaveLength(2);
  expect(frames[0].compressed).toBe('s2-obs');
  expect(frames[1].forecast).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);

  // Subsequent load within 5 minutes reuses cache without network traffic.
  const cached = await loadRadarFrames(new AbortController().signal);
  expect(cached).toHaveLength(2);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('merges, steps, loops and prefetches advertised frames without inventing gaps', () => {
  const now = 1_000_000;
  const frames = [0, 300000, 1200000].map((offset) => ({
    time: now + offset,
    reference: now + offset,
    forecast: false,
    compressed: String(offset),
  }));
  expect(mergeRadarFrames([frames[0]], [frames[2], frames[1]], now)).toEqual(frames);
  expect(nextRadarFrame(frames, frames[1].time)).toBe(frames[2]);
  expect(nextRadarFrame(frames, frames[2].time)).toBe(frames[0]);
  expect(nextRadarFrame([], 0)).toBeUndefined();
  expect(radarPrefetchFrames(frames, frames[1])).toEqual([frames[2], frames[0]]);
  expect(
    radarPrefetchFrames(frames, {
      time: 99,
      reference: 99,
      forecast: false,
      compressed: 'x',
    }),
  ).toEqual([]);
});
