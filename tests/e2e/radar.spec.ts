import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';

const corsHeaders = { 'access-control-allow-origin': '*' };

function makeCompressedGrid(value = 50): string {
  const grid = new Uint16Array(1100 * 1200);
  for (let row = 280; row < 340; row++) {
    for (let col = 520; col < 580; col++) {
      grid[row * 1100 + col] = value;
    }
  }
  return deflateSync(
    Buffer.from(grid.buffer, grid.byteOffset, grid.byteLength),
  ).toString('base64');
}

const sampleGridA = makeCompressedGrid(50); // 6.0 mm/h -> #237eda
const sampleGridB = makeCompressedGrid(5); // 0.6 mm/h -> #8cccff

async function mockRadar(page: Page, delayFull = false) {
  await page.addInitScript(() => {
    localStorage.setItem('soklaro:geolocation-default', 'false');
    localStorage.setItem('soklaro:pwa-install-prompt-seen', 'true');
  });
  const reference = Math.floor(Date.now() / 300000) * 300000;
  const start = reference - 2 * 3600000;
  const end = reference + 2 * 3600000;
  const iso = (time: number) => new Date(time).toISOString();
  const allRecords: Array<{
    timestamp: string;
    source: string;
    precipitation_5: string;
  }> = [];
  for (let time = start; time <= end; time += 300000) {
    const ref = time > reference ? reference : time;
    allRecords.push({
      timestamp: iso(time),
      source: `RADARCOMP::RV::${iso(ref)}`,
      precipitation_5: time > reference ? sampleGridB : sampleGridA,
    });
  }
  const requests: string[] = [];
  let releaseFull!: () => void;
  const fullReady = new Promise<void>((resolve) => {
    releaseFull = resolve;
  });

  await page.route(
    /api\.open-meteo\.com|geocoding-api\.open-meteo\.com|commons\.wikimedia\.org|tile\.openstreetmap\.org/,
    (route) => route.abort(),
  );
  await page.route('https://api.brightsky.dev/radar**', async (route) => {
    const url = new URL(route.request().url());
    requests.push(url.href);
    const from = Date.parse(url.searchParams.get('date') ?? '');
    const to = Date.parse(url.searchParams.get('last_date') ?? '');
    const isFull = to - from > 30 * 60000;
    if (delayFull && isFull) await fullReady;
    const subset = allRecords.filter((record) => {
      const t = Date.parse(record.timestamp);
      return t >= from && t <= to;
    });
    await route.fulfill({
      status: 200,
      headers: corsHeaders,
      contentType: 'application/json',
      body: JSON.stringify({ radar: subset }),
    });
  });
  return { requests, reference, releaseFull };
}

async function waitForRadar(page: Page) {
  await expect(page.locator('.leaflet-image-layer')).toHaveCount(1);
  await expect(page.locator('.radar-map-status')).not.toHaveClass(/is-loading/);
}

test('loads Bright Sky radar only on demand, reuses cached frames and never sends user coordinates', async ({
  page,
}) => {
  const { requests } = await mockRadar(page);
  await page.goto('/app');
  await expect(page.locator('.radar-trigger')).toBeVisible();
  expect(requests).toEqual([]);
  await page.locator('.radar-trigger').click();
  await waitForRadar(page);
  await expect(page.locator('.leaflet-tile').first()).toHaveAttribute(
    'src',
    /tile[.]openstreetmap[.]org\/9\//,
  );
  for (const href of requests) {
    const url = new URL(href);
    expect(url.searchParams.has('lat')).toBe(false);
    expect(url.searchParams.has('lon')).toBe(false);
  }
  const initialTime = await page.locator('.radar-map-status').innerText();
  await page.locator('.radar-playback-options button').last().click();
  await expect(page.locator('.radar-map-status')).not.toHaveText(initialTime);
  await waitForRadar(page);
  await page.locator('.radar-playback-options button').first().click();
  await expect(page.locator('.radar-map-status')).toHaveText(initialTime);
  const countAfterStep = requests.length;
  await page.locator('.radar-header button').click();
  await page.waitForTimeout(300);
  expect(requests).toHaveLength(countAfterStep);
  // Reopening within 5 minutes uses cached Bright Sky data with zero extra requests.
  await page.locator('.radar-trigger').click();
  await waitForRadar(page);
  expect(requests).toHaveLength(countAfterStep);
});

test('shows the initial radar frame immediately while the full forecast loads in the background', async ({
  page,
}) => {
  const { reference, releaseFull } = await mockRadar(page, true);
  await page.goto('/app');
  await page.locator('.radar-trigger').click();
  await waitForRadar(page);
  const label = await page
    .locator('.radar-map-status>span')
    .first()
    .innerText();
  await page.locator('.radar-range input').evaluate(
    (element, target) => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(element, String(target));
      element.dispatchEvent(new Event('input', { bubbles: true }));
    },
    reference + 60 * 60000,
  );
  await expect(page.locator('.radar-map-status')).toHaveClass(/is-loading/);
  await expect(page.locator('.radar-map-status>span').first()).toHaveText(
    label,
  );
  releaseFull();
  await expect(page.locator('.radar-map-status>span').first()).not.toHaveText(
    label,
  );
  await waitForRadar(page);
});

test('recovers from a radar error through refresh instead of remaining stuck loading', async ({
  page,
}) => {
  await mockRadar(page);
  let fail = true;
  await page.route('https://api.brightsky.dev/radar**', async (route) => {
    if (fail)
      await route.fulfill({
        status: 503,
        headers: corsHeaders,
        contentType: 'text/plain',
        body: 'Unavailable',
      });
    else await route.fallback();
  });
  await page.goto('/app');
  await page.locator('.radar-trigger').click();
  await expect(page.locator('.radar-map-status')).not.toHaveClass(/is-loading/);
  await expect(page.locator('.leaflet-image-layer')).toHaveCount(0);
  fail = false;
  await page.locator('.radar-controls>button').last().click();
  await waitForRadar(page);
});

test('paints Bright Sky precipitation onto the canvas in soklaro blue while keeping dry areas transparent', async ({
  page,
}) => {
  await mockRadar(page);
  await page.goto('/app');
  await page.locator('.radar-trigger').click();
  await waitForRadar(page);
  const result = await page
    .locator('canvas.leaflet-image-layer')
    .evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const context = canvas.getContext('2d')!;
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let bluePixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === 35 && data[i + 1] === 126 && data[i + 2] === 218 && data[i + 3] === 255) {
          bluePixels++;
        }
      }
      return { cornerAlpha: data[3], bluePixels };
    });
  expect(result.cornerAlpha).toBe(0);
  expect(result.bluePixels).toBeGreaterThan(100);
  await page.locator('.radar-notes summary').click();
  await expect(page.locator('.radar-blue-legend li')).toHaveCount(15);
});
