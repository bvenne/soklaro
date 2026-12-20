import type { WeatherPoint } from './types';
import { interpretWmo } from './wmo';

function skyCodeFromCloudCover(cloudCover: number): 0 | 1 | 2 | 3 {
  if (!Number.isFinite(cloudCover) || cloudCover > 80) return 3;
  if (cloudCover > 50) return 2;
  if (cloudCover > 20) return 1;
  return 0;
}

export function hourSummary(hour: WeatherPoint) {
  const condition = interpretWmo(hour.weatherCode);
  // Open-Meteo's deterministic weather_code can report trace drizzle/rain even when ensemble probability is near zero.
  const unlikelyLightWet = ['drizzle', 'rain', 'showers'].includes(condition.kind)
    && condition.severity === 'normal'
    && Number.isFinite(hour.precipitationProbability)
    && hour.precipitationProbability < 20
    && (!Number.isFinite(hour.precipitation) || hour.precipitation < 0.5);
  const effectiveCode = unlikelyLightWet ? skyCodeFromCloudCover(hour.cloudCover) : hour.weatherCode;
  const effectiveCondition = unlikelyLightWet ? interpretWmo(effectiveCode) : condition;
  const fallback = { code: effectiveCode, label: effectiveCondition.label };
  const seconds = hour.sunshineDuration;
  // Preserve night icons, missing data, fog and all precipitation/hazard codes.
  if (!hour.isDay || seconds == null || !Number.isFinite(seconds)
    || !['clear', 'mostly-clear', 'partly-cloudy', 'overcast'].includes(effectiveCondition.kind)) return fallback;
  const minutes = Math.max(0, Math.min(60, seconds / 60));
  // Display thresholds: do not equate sunshine through cloud with cloudless sky.
  if (minutes >= 5) {
    if (minutes >= 45 && hour.cloudCover <= 20) return { code: 0, label: 'Sonnig' };
    if (minutes >= 30 && hour.cloudCover <= 50) return { code: 1, label: 'Überwiegend sonnig' };
    return { code: 2, label: 'Sonne und Wolken' };
  }
  return fallback;
}
