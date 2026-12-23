// Browser end-to-end test: two real Chromium players (host + guest via the invitation link) go
// through the lobby, garage, ready-up and a race, with visual checks that the 3D scene renders.

import { expect, test, type Page } from '@playwright/test';

/** Fraction of distinct colours and luminance spread of a screenshot, computed in the page. */
async function imageStats(page: Page) {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 160; c.height = 90;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0, 160, 90);
    const d = g.getImageData(0, 0, 160, 90).data;
    let sum = 0, sum2 = 0;
    const colours = new Set<number>();
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sum += l; sum2 += l * l;
      colours.add(((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4));
    }
    const n = d.length / 4;
    return { mean: sum / n, std: Math.sqrt(sum2 / n - (sum / n) ** 2), colours: colours.size };
  }, png);
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

test('host and guest play through lobby, garage and a race', async ({ browser }, info) => {
  test.setTimeout(300_000); // two pages rendering in software is slow
  // Two software-rendered (SwiftShader) pages at once: use the Low preset and a modest viewport.
  const opts = { viewport: { width: 960, height: 540 } };
  const hostCtx = await browser.newContext(opts);
  const guestCtx = await browser.newContext(opts);
  for (const c of [hostCtx, guestCtx]) await c.addInitScript(() => localStorage.setItem('UzbekRace:settings:v1', JSON.stringify({ graphics: 'low' })));
  const host = await hostCtx.newPage();
  const guest = await guestCtx.newPage();
  const hostErrors = watchErrors(host);
  const guestErrors = watchErrors(guest);

  // Main menu renders the city flyover.
  await host.goto('/');
  await host.getByTestId('name-input').fill('Host Nova');
  await expect(host.locator('.loading')).toHaveCount(0, { timeout: 60_000 });
  const menu = await imageStats(host);
  expect(menu.std).toBeGreaterThan(12);
  expect(menu.colours).toBeGreaterThan(80);
  await host.screenshot({ path: info.outputPath('01-menu.png') });

  // Create a room and read the invitation link.
  await host.getByTestId('create-room').click();
  await expect(host).toHaveURL(/\/r\/[\w-]+$/);
  const invite = await host.getByTestId('invite-url').inputValue();
  expect(invite).toMatch(/\/r\/[\w-]{16,32}$/);

  // Guest joins through the link.
  await guest.goto(new URL(invite).pathname);
  await guest.getByTestId('name-input').fill('Guest Kai');
  await guest.getByTestId('join-room').click();
  await expect(host.getByTestId('player-list').locator('li')).toHaveCount(2, { timeout: 15_000 });
  await expect(host.getByTestId('player-list')).toContainText('Guest Kai');

  // Guest buys an upgrade; the server-validated budget drops.
  await guest.getByTestId('open-garage').click();
  await guest.getByTestId('tab-performance').click();
  await guest.getByTestId('buy-ecu').click();
  await expect(guest.getByTestId('budget')).toContainText('9,200');
  await expect(guest.getByTestId('sell-ecu')).toBeVisible();
  await guest.screenshot({ path: info.outputPath('02-garage.png') });
  await guest.getByTestId('garage-ready').click();

  // Host readies and starts.
  await host.getByTestId('ready').click();
  await host.screenshot({ path: info.outputPath('03-lobby.png') });
  await host.getByTestId('start-race').click();
  await expect(host.getByTestId('speedo')).toBeVisible({ timeout: 15_000 });
  await expect(guest.getByTestId('speedo')).toBeVisible({ timeout: 15_000 });
  await expect(host.getByTestId('standings').locator('li')).toHaveCount(2, { timeout: 15_000 });

  // Wait for GO (cars are frozen during the countdown), then drive.
  // Intro flyover (2.5 s) + "3, 2, 1" (4 s); then hold the throttle and check the car moves.
  await host.waitForTimeout(8_000);
  await host.keyboard.down('KeyW');
  await expect.poll(async () => Number(await host.locator('.speed-num').innerText()), { timeout: 45_000, message: 'host car should pass 20 km/h after GO' }).toBeGreaterThan(20);
  await host.keyboard.up('KeyW');
  const race = await imageStats(host);
  expect(race.std).toBeGreaterThan(12);
  await host.screenshot({ path: info.outputPath('04-race-host.png') });
  await guest.screenshot({ path: info.outputPath('05-race-guest.png') });

  // Host ends the race from the pause menu; both return to the lobby.
  host.on('dialog', (d) => void d.accept());
  await host.keyboard.press('Escape');
  await host.getByRole('button', { name: 'End race (host)' }).click();
  await expect(host.getByTestId('player-list')).toBeVisible({ timeout: 15_000 });
  await expect(guest.getByTestId('player-list')).toBeVisible({ timeout: 15_000 });

  const real = (e: string[]) => e.filter((m) => !/WebGL|GPU stall|swiftshader|AudioContext/i.test(m));
  expect(real(hostErrors)).toEqual([]);
  expect(real(guestErrors)).toEqual([]);
  await hostCtx.close();
  await guestCtx.close();
});

test('invalid invitation shows a friendly message', async ({ page }) => {
  await page.goto('/r/AAAAAAAAAAAAAAAAAAAAAA');
  await expect(page.getByText(/does not exist/i)).toBeVisible({ timeout: 30_000 });
});


