import { expect, it } from 'vitest';
import { hourSummary } from './hour-summary';
import { mockForecast } from './mock';
const hour = { ...mockForecast().hourly[0], weatherCode: 3, isDay: true, cloudCover: 98, sunshineDuration: 3600 };
it('shows sunshine through thick cloud for the Berlin example', () => {
  expect(hourSummary(hour)).toEqual({ code: 2, label: 'Sonne und Wolken' });
  expect(hourSummary({ ...hour, sunshineDuration: 943 })).toEqual({ code: 2, label: 'Sonne und Wolken' });
});
it('reserves the sun-only icon for long sunshine and little cloud', () => {
  expect(hourSummary({ ...hour, cloudCover: 10 }).code).toBe(0);
  expect(hourSummary({ ...hour, cloudCover: 40 }).code).toBe(1);
});
it('preserves night, missing data, short sunshine and hazardous weather', () => {
  for (const value of [{ isDay: false }, { sunshineDuration: undefined }, { sunshineDuration: 60 }]) {
    expect(hourSummary({ ...hour, ...value }).code).toBe(3);
  }
  for (const weatherCode of [45, 71, 66, 95, 99, 55, 65, 82]) {
    expect(hourSummary({ ...hour, weatherCode, precipitationProbability: 5, precipitation: 0.1 }).code).toBe(weatherCode);
  }
  expect(hourSummary({ ...hour, weatherCode: 61, precipitationProbability: 40, precipitation: 0.1 }).code).toBe(61);
  expect(hourSummary({ ...hour, weatherCode: 61, precipitationProbability: 10, precipitation: 0.5 }).code).toBe(61);
  expect(hourSummary({ ...hour, weatherCode: 61, precipitationProbability: Number.NaN, precipitation: 0 }).code).toBe(61);
});
it('falls back to sky conditions for light wet codes with very low probability and negligible rain', () => {
  for (const weatherCode of [51, 53, 61, 63, 80, 81]) {
    expect(hourSummary({ ...hour, weatherCode, precipitationProbability: 0, precipitation: 0.1, sunshineDuration: 0 })).toEqual({ code: 3, label: 'Bedeckt' });
  }
  expect(hourSummary({ ...hour, weatherCode: 51, precipitationProbability: 5, precipitation: 0.1, cloudCover: 60, sunshineDuration: 1800 })).toEqual({ code: 2, label: 'Sonne und Wolken' });
  expect(hourSummary({ ...hour, isDay: false, weatherCode: 61, precipitationProbability: 5, precipitation: 0.1, cloudCover: 40, sunshineDuration: 0 })).toEqual({ code: 1, label: 'Überwiegend klar' });
  expect(hourSummary({ ...hour, isDay: false, weatherCode: 80, precipitationProbability: 0, precipitation: 0, cloudCover: 10, sunshineDuration: 0 })).toEqual({ code: 0, label: 'Klar' });
});
