'use client';
import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  LocateFixed,
  Pause,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
import type * as Leaflet from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useLocale } from '@/lib/i18n/use-locale';
import {
  loadRadarFrames,
  nearestRadarFrame,
  nextRadarFrame,
  radarPrefetchFrames,
  RADAR_WINDOW,
  type RadarFrame,
} from '@/lib/weather/radar';
import {
  inflateRadarGrid,
  paintPaletteToRgba,
  projectRadarToPaletteIndices,
  RADAR_BOUNDS,
  RADAR_OVERLAY_HEIGHT,
  RADAR_OVERLAY_WIDTH,
} from '@/lib/weather/radar-projection';
import { RadarImageCache } from '@/lib/weather/radar-image-cache';
import type { Place } from '@/lib/weather/types';
import { RADAR_RAIN_PALETTE } from '@/lib/weather/radar-palette';

type DecodedRadarFrame = {
  indices: Uint8Array;
  bytes: number;
  dispose: () => void;
};

const frameKey = (frame: RadarFrame) => `${frame.time}:${frame.reference}`;

// Compressed frames stay tiny in RAM; decoded Mercator masks use a bounded LRU cache.
const compressedFrames = new Map<string, string>();
const frameCache = new RadarImageCache<DecodedRadarFrame>(
  async (key, signal) => {
    const compressed = compressedFrames.get(key);
    if (!compressed) throw new Error('Radar frame unavailable');
    const grid = await inflateRadarGrid(compressed, signal);
    const indices = projectRadarToPaletteIndices(grid);
    return {
      indices,
      bytes: indices.byteLength,
      dispose: () => {},
    };
  },
  16 * 1024 * 1024,
  2,
);

function syncCompressedFrames(frames: RadarFrame[]): void {
  const active = new Set<string>();
  for (const frame of frames) {
    const key = frameKey(frame);
    active.add(key);
    compressedFrames.set(key, frame.compressed);
  }
  for (const key of compressedFrames.keys()) {
    if (!active.has(key)) compressedFrames.delete(key);
  }
}

function createCanvasOverlay(
  L: typeof Leaflet,
  canvas: HTMLCanvasElement,
  bounds: Leaflet.LatLngBoundsExpression,
): Leaflet.ImageOverlay {
  const Overlay = L.ImageOverlay.extend({
    _initImage(this: {
      _image?: HTMLElement;
      _zoomAnimated?: boolean;
      options: Leaflet.ImageOverlayOptions;
      _updateZIndex?: () => void;
    }) {
      this._image = canvas;
      L.DomUtil.addClass(canvas, 'leaflet-image-layer');
      if (this._zoomAnimated)
        L.DomUtil.addClass(canvas, 'leaflet-zoom-animated');
      if (this.options.className)
        L.DomUtil.addClass(canvas, this.options.className);
      if (this.options.zIndex) this._updateZIndex?.();
    },
  }) as new (
    url: string,
    bounds: Leaflet.LatLngBoundsExpression,
    options?: Leaflet.ImageOverlayOptions,
  ) => Leaflet.ImageOverlay;
  return new Overlay('', bounds, { opacity: 0.76, interactive: false });
}

export default function RainRadar({
  place,
  onClose,
}: {
  place: Place;
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const leaflet = useRef<typeof Leaflet | null>(null);
  const overlayLayer = useRef<Leaflet.ImageOverlay | null>(null);
  const canvasSurface = useRef<{
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D;
    imageData: ImageData;
    rgba32: Uint32Array;
  } | null>(null);
  const [ready, setReady] = useState(false);
  const [times, setTimes] = useState<RadarFrame[]>([]);
  const [loadingTimeline, setLoadingTimeline] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [target, setTarget] = useState(() => Date.now() - 20 * 60000);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [baseError, setBaseError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [displayed, setDisplayed] = useState<RadarFrame | null>(null);
  const [speed, setSpeed] = useState(750);
  const [dragging, setDragging] = useState(false);
  const outside =
    place.latitude < 47 ||
    place.latitude > 55 ||
    place.longitude < 5.5 ||
    place.longitude > 15.5;
  const initialZoom = outside ? 7 : 9;
  const selected = nearestRadarFrame(times, target);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const overflow = document.body.style.overflow;
    const element = dialog.current;
    element?.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      element?.close();
      document.body.style.overflow = overflow;
      previous?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    void import('leaflet')
      .then((L) => {
        if (disposed || !container.current) return;
        leaflet.current = L;
        const instance = L.map(container.current, {
          minZoom: 5,
          maxZoom: 12,
        }).setView(
          outside ? [51, 10] : [place.latitude, place.longitude],
          initialZoom,
        );
        map.current = instance;
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution:
            '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
          maxZoom: 19,
          keepBuffer: 1,
          updateWhenIdle: true,
          updateWhenZooming: false,
        })
          .on('tileerror', () => setBaseError(true))
          .addTo(instance);
        if (!outside)
          L.circleMarker([place.latitude, place.longitude], {
            radius: 7,
            color: '#fff',
            weight: 3,
            fillColor: '#173e43',
            fillOpacity: 1,
          })
            .addTo(instance)
            .bindTooltip(() => {
              const label = document.createElement('span');
              label.textContent = place.name;
              return label;
            });

        const canvas = document.createElement('canvas');
        canvas.width = RADAR_OVERLAY_WIDTH;
        canvas.height = RADAR_OVERLAY_HEIGHT;
        const context = canvas.getContext('2d');
        if (context) {
          const imageData = context.createImageData(
            RADAR_OVERLAY_WIDTH,
            RADAR_OVERLAY_HEIGHT,
          );
          canvasSurface.current = {
            canvas,
            context,
            imageData,
            rgba32: new Uint32Array(imageData.data.buffer),
          };
        }
        instance.invalidateSize();
        setReady(true);
      })
      .catch(() => {
        setError(true);
        setBusy(false);
      });
    return () => {
      disposed = true;
      frameCache.stop();
      overlayLayer.current?.remove();
      overlayLayer.current = null;
      canvasSurface.current = null;
      map.current?.remove();
      map.current = null;
    };
  }, [place.latitude, place.longitude, place.name, outside, initialZoom]);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    let active = true;
    setLoadingTimeline(true);
    loadRadarFrames(controller.signal, {
      refresh: retry > 0,
      onPartial: (partial) => {
        if (!active) return;
        syncCompressedFrames(partial);
        setTimes(partial);
        setNow(Date.now());
      },
    })
      .then((frames) => {
        if (!active) return;
        syncCompressedFrames(frames);
        setTimes(frames);
        setNow(Date.now());
        setLoadingTimeline(false);
      })
      .catch(() => {
        if (!active) return;
        setLoadingTimeline(false);
        setError(true);
        setBusy(false);
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timeout);
    };
  }, [retry]);

  useEffect(() => {
    const instance = map.current;
    const L = leaflet.current;
    const surface = canvasSurface.current;
    if (!ready || !instance || !L || !surface) return;
    if (!selected) {
      if (loadingTimeline) {
        setBusy(true);
        return;
      }
      overlayLayer.current?.remove();
      overlayLayer.current = null;
      frameCache.stop();
      let active = true;
      queueMicrotask(() => {
        if (!active) return;
        setDisplayed(null);
        setBusy(false);
      });
      return () => {
        active = false;
      };
    }

    const key = frameKey(selected);
    const neighbours = radarPrefetchFrames(times, selected).map(frameKey);
    frameCache.retainRequests(new Set([key, ...neighbours]));
    let active = true;

    const paint = (decoded: DecodedRadarFrame) => {
      paintPaletteToRgba(decoded.indices, surface.rgba32);
      surface.context.putImageData(surface.imageData, 0, 0);
      if (!overlayLayer.current) {
        const layer = createCanvasOverlay(L, surface.canvas, [
          [RADAR_BOUNDS.south, RADAR_BOUNDS.west],
          [RADAR_BOUNDS.north, RADAR_BOUNDS.east],
        ]);
        layer.addTo(instance);
        overlayLayer.current = layer;
      }
      frameCache.pin(key);
      setDisplayed(selected);
      setError(false);
      setBusy(false);
      if (!dragging) {
        for (const nextKey of neighbours) {
          void frameCache.load(nextKey).catch(() => {});
        }
      }
    };

    const cached = frameCache.peek(key);
    if (cached) {
      paint(cached);
      return;
    }

    setBusy(true);
    setError(false);
    void frameCache
      .load(key, true)
      .then((decoded) => {
        if (!active) return;
        paint(decoded);
      })
      .catch((failure: unknown) => {
        if (!active) return;
        if (failure instanceof DOMException && failure.name === 'AbortError') {
          setBusy(false);
          return;
        }
        setError(true);
        setBusy(false);
        setPlaying(false);
      });

    return () => {
      active = false;
    };
  }, [selected, ready, retry, times, dragging, loadingTimeline]);

  useEffect(() => {
    if (!playing || busy || error || !displayed || times.length < 2) return;
    const timer = window.setTimeout(() => {
      const next = nextRadarFrame(times, displayed.time);
      if (next) setTarget(next.time);
    }, speed);
    return () => clearTimeout(timer);
  }, [playing, busy, error, times, displayed, speed]);

  useEffect(() => {
    const pause = () => {
      if (document.hidden) {
        setPlaying(false);
        frameCache.retainRequests(new Set());
      }
    };
    document.addEventListener('visibilitychange', pause);
    return () => document.removeEventListener('visibilitychange', pause);
  }, []);

  const timeLabel = (time: number) =>
    new Intl.DateTimeFormat(locale, {
      timeZone: place.timezone || 'Europe/Berlin',
      hour: '2-digit',
      minute: '2-digit',
    }).format(time);
  const latestObservation = times
    .filter((frame) => !frame.forecast)
    .at(-1)?.time;
  const stale =
    latestObservation !== undefined && now - latestObservation > 30 * 60000;
  const hasForecast = times.some((frame) => frame.forecast && frame.time > now);
  const stepFrame = (direction: -1 | 1) => {
    setPlaying(false);
    const index = times.indexOf(selected ?? times[0]);
    const frame =
      times[Math.max(0, Math.min(times.length - 1, index + direction))];
    if (frame) setTarget(frame.time);
  };

  return (
    <dialog
      className="radar-dialog"
      ref={dialog}
      aria-labelledby="radar-title"
      onCancel={onClose}
    >
      <header className="radar-header">
        <div>
          <h2 id="radar-title">{t('Regenradar')}</h2>
          <p>
            {outside ? t('Deutschland') : place.name} ·{' '}
            {t('Verlauf & Vorhersage')}
          </p>
        </div>
        <button
          type="button"
          className="radar-button"
          onClick={onClose}
          aria-label={t('Radar schließen')}
        >
          <X aria-hidden="true" />
        </button>
      </header>
      <div className="radar-map-wrap">
        <div
          className="radar-map"
          ref={container}
          aria-label={t('Niederschlagskarte')}
        />
        <button
          type="button"
          className="radar-center radar-button"
          aria-label={t('Karte zentrieren')}
          onClick={() =>
            map.current?.setView(
              outside ? [51, 10] : [place.latitude, place.longitude],
              initialZoom,
            )
          }
        >
          <LocateFixed aria-hidden="true" />
        </button>
        <output
          className={`radar-map-status${busy ? ' is-loading' : ''}`}
          aria-live="polite"
        >
          {displayed && (
            <span>
              {t(displayed.forecast ? 'Vorhersage' : 'Messung')}{' '}
              <strong>{timeLabel(displayed.time)}</strong>
            </span>
          )}
          {error ? (
            <span>
              {t('Radardaten nicht verfügbar. Bitte erneut versuchen.')}
            </span>
          ) : busy ? (
            <span>
              {t(
                displayed
                  ? 'Nächstes Radarbild wird geladen …'
                  : 'Radardaten werden geladen …',
              )}
            </span>
          ) : (
            !displayed && (
              <span>
                {t('Für diesen Zeitpunkt sind keine Radardaten verfügbar.')}
              </span>
            )
          )}
        </output>
      </div>
      <div className="radar-controls">
        <button
          type="button"
          className="radar-button radar-play"
          disabled={!times.length || error}
          onClick={() => {
            if (!selected && times.length) setTarget(times[0].time);
            setPlaying((value) => !value);
          }}
          aria-label={playing ? t('Pause') : t('Abspielen')}
        >
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        </button>
        <div className="radar-timeline">
          <div className="radar-range">
            <input
              type="range"
              min={now - RADAR_WINDOW}
              max={now + RADAR_WINDOW}
              step={300000}
              value={Math.max(
                now - RADAR_WINDOW,
                Math.min(now + RADAR_WINDOW, target),
              )}
              disabled={!times.length}
              aria-label={t('Radarzeit')}
              aria-valuetext={timeLabel(selected?.time ?? target)}
              onPointerDown={() => setDragging(true)}
              onPointerUp={() => setDragging(false)}
              onPointerCancel={() => setDragging(false)}
              onBlur={() => setDragging(false)}
              onChange={(event) => {
                setPlaying(false);
                setTarget(Number(event.target.value));
              }}
            />
            <span className="radar-now-tick" aria-hidden="true" />
          </div>
          <div className="radar-time-labels">
            <span>{timeLabel(now - RADAR_WINDOW)}</span>
            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                setTarget(now);
              }}
            >
              {t('Jetzt')}
              <small>{timeLabel(now)}</small>
            </button>
            <span>{timeLabel(now + RADAR_WINDOW)}</span>
          </div>
        </div>
        <button
          type="button"
          className="radar-button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(false);
            setPlaying(false);
            setTarget(Date.now() - 20 * 60000);
            setRetry((value) => value + 1);
          }}
          aria-label={t('Radar aktualisieren')}
        >
          <RefreshCw aria-hidden="true" />
        </button>
      </div>
      <div className="radar-playback-options">
        <div>
          <button
            type="button"
            className="radar-button"
            disabled={!times.length}
            onClick={() => stepFrame(-1)}
            aria-label={t('Vorheriges Radarbild')}
          >
            <ChevronLeft aria-hidden="true" />
          </button>
          <span>{timeLabel(selected?.time ?? target)}</span>
          <button
            type="button"
            className="radar-button"
            disabled={!times.length}
            onClick={() => stepFrame(1)}
            aria-label={t('Nächstes Radarbild')}
          >
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
        <label htmlFor="radar-speed">
          {t('Tempo')}
          <select
            id="radar-speed"
            value={speed}
            onChange={(event) => setSpeed(Number(event.target.value))}
          >
            <option value={1100}>{t('Langsam')}</option>
            <option value={750}>{t('Normal')}</option>
            <option value={350}>{t('Schnell')}</option>
          </select>
        </label>
      </div>
      <div className="radar-notes">
        {!busy && !loadingTimeline && !error && !hasForecast && (
          <p>{t('Aktuell ist keine Radarvorhersage verfügbar.')}</p>
        )}
        {outside && (
          <p>
            {t(
              'Für diesen Ort sind keine DWD-Radardaten verfügbar. Die Karte zeigt Deutschland.',
            )}
          </p>
        )}
        {stale && (
          <p>{t('Die letzte Radarmessung ist älter als 30 Minuten.')}</p>
        )}
        {baseError && (
          <p>
            {t('Die Hintergrundkarte konnte nicht vollständig geladen werden.')}
          </p>
        )}
        <details>
          <summary>{t('Niederschlagslegende & Hinweise')}</summary>
          <div className="radar-blue-legend">
            <p>{t('Niederschlagsintensität (mm/h)')}</p>
            <ul
              aria-label={t(
                'Blaue Niederschlagsskala: hell = schwach, dunkel = stark',
              )}
            >
              {RADAR_RAIN_PALETTE.map((entry) => (
                <li key={entry.source}>
                  <span
                    style={{ backgroundColor: entry.color }}
                    aria-hidden="true"
                  />
                  <span>
                    {entry.label.replaceAll('.', locale === 'de' ? ',' : '.')}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <p>
            {t(
              'Messungen und Radarvorhersage bis etwa zwei Stunden voraus. Abdeckung: Deutschland und Grenzregionen. Die Vorhersage wird mit zunehmendem Abstand unsicherer. Ungefärbte Flächen können auch fehlende Messdaten bedeuten.',
            )}
          </p>
        </details>
        <p>
          ©{' '}
          <a
            href="https://www.dwd.de/DE/service/copyright/copyright_node.html"
            target="_blank"
            rel="noreferrer"
          >
            Deutscher Wetterdienst
          </a>{' '}
          ·{' '}
          <a
            href="https://creativecommons.org/licenses/by/4.0/"
            target="_blank"
            rel="noreferrer"
          >
            CC BY 4.0
          </a>{' '}
          ·{' '}
          <a
            href="https://brightsky.dev/"
            target="_blank"
            rel="noreferrer"
          >
            Bright Sky
          </a>{' '}
          · {t('Kartendarstellung angepasst')} ·{' '}
          {/* oxlint-disable-next-line nextjs/no-html-link-for-pages -- Shared with the standalone Capacitor build, without the Next router. */}
          <a href="./privacy/">{t('Datenschutz')}</a>
        </p>
      </div>
    </dialog>
  );
}
