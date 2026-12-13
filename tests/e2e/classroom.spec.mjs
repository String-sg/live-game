// Browser end-to-end test: a teacher and two students on separate phones play a round,
// then a third student tries to open Alice's screen by copying her player id.
import { test, expect } from '@playwright/test';

test('a class plays a round, and copying a player id does not open their screen', async ({ browser }) => {
  const teacher = await (await browser.newContext()).newPage();
  await teacher.goto('/create');
  await teacher.getByPlaceholder('e.g. economics2024').fill(['local', 'only', 'teacher'].join('-'));
  await teacher.getByRole('button', { name: /Create Game/ }).click();
  await teacher.waitForURL(/\/teacher\/\d{6}$/);
  const pin = teacher.url().match(/(\d{6})$/)[1];

  async function joinAs(name) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`/?pin=${pin}`);
    await page.getByPlaceholder('Enter your name').fill(name);
    await page.getByRole('button', { name: /Join Game/ }).click();
    await page.waitForURL(new RegExp(`/play/${pin}$`));
    return { context, page };
  }
  const alice = await joinAs('Alice');
  const bob = await joinAs('Bob');
  // Joining is only open before the first round, so Mallory joins now.
  const mallory = await joinAs('Mallory');

  await teacher.getByRole('button', { name: /Start Round 1/ }).click();
  await expect(alice.page.getByText(/Willingness to/)).toBeVisible({ timeout: 15_000 });
  await expect(bob.page.getByText(/Willingness to/)).toBeVisible({ timeout: 15_000 });

  await alice.page.getByPlaceholder('Search by name…').fill('Bo');
  await alice.page.getByRole('button', { name: 'Bob', exact: true }).click();
  await alice.page.getByPlaceholder('e.g. 110').fill('100');
  await alice.page.getByRole('button', { name: /Send Trade Request/ }).click();
  await expect(alice.page.getByText(/Waiting for Bob to confirm/)).toBeVisible({ timeout: 15_000 });

  await bob.page.getByRole('button', { name: /Accept/ }).click({ timeout: 15_000 });
  await expect(bob.page.getByText('Trade Complete!')).toBeVisible({ timeout: 15_000 });
  await expect(alice.page.getByText('Trade Complete!')).toBeVisible({ timeout: 15_000 });

  // Mallory, a real player, swaps in Alice's player id (visible to everyone in the
  // public player list) while keeping her own token, and reloads.
  const list = await (await mallory.page.request.get(`/api/sessions/${pin}/players`)).json();
  const aliceId = list.players.find((p) => p.name === 'Alice').id;
  expect(JSON.stringify(list)).not.toMatch(/secret_value|role|token/);
  await mallory.page.evaluate(([p, id]) => localStorage.setItem(`player_${p}`, id), [pin, aliceId]);
  await mallory.page.reload();
  await expect(mallory.page.getByText('Session not found')).toBeVisible({ timeout: 15_000 });
  await expect(mallory.page.getByText(/Willingness to/)).toHaveCount(0);

  // A fresh phone with only Alice's id and no token gets nothing either.
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto('/');
  await stranger.evaluate(([p, id]) => localStorage.setItem(`player_${p}`, id), [pin, aliceId]);
  await stranger.goto(`/play/${pin}`);
  await expect(stranger.getByText('Session not found')).toBeVisible();
});
