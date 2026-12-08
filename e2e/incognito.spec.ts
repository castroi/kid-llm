import { expect, test } from '@playwright/test';

/*
 * In a parent's own use the top bar holds a third button, for an incognito chat. Every button
 * there stays a whole touch target (48 × 48) on the iPhone's width, and the chat's title keeps
 * some room. Nothing is sent to a provider.
 */

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem(
      'kid-llm.settings.v1',
      JSON.stringify({ provider: 'venice', models: { chat: 'test-model', math: 'test-model' }, systemPrompt: '', childName: '', dailyLimit: null, parentUse: true }),
    );
    localStorage.setItem('kid-llm.key.venice', 'not-a-real-key');
  });
  await page.reload();
});

test('every top-bar button is a whole touch target, inside the screen, and the title stays in the middle, in a parent’s own use', async ({ page }) => {
  const width = page.viewportSize()!.width;
  for (const name of ['השיחות שלי', 'מצב כהה', 'שיחה בסתר', 'שיחה חדשה']) {
    const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
    expect(box.width, name).toBeGreaterThanOrEqual(48);
    expect(box.height, name).toBeGreaterThanOrEqual(48);
    expect(box.x, name).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, name).toBeLessThanOrEqual(width);
  }
  // Two buttons on each side: the title keeps the room it has in her use, in the middle.
  const title = (await page.getByRole('heading', { level: 1 }).boundingBox())!;
  expect(title.width).toBeGreaterThanOrEqual(80);
  expect(Math.abs(title.x + title.width / 2 - width / 2)).toBeLessThanOrEqual(2);
});

test('the incognito button turns incognito on and off, and the note follows it', async ({ page }) => {
  const button = page.getByRole('button', { name: 'שיחה בסתר', exact: true });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.incognito-note')).toBeVisible();
  // Still a whole touch target while pressed.
  const box = (await button.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(48);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.incognito-note')).toHaveCount(0);
});
