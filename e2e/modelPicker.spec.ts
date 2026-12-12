import { expect, test, type Page } from '@playwright/test';

/*
 * The model picker of a parent's own chat at iPhone sizes: opened again, it shows the list it
 * had at once, and the list doesn't move or lose focus when the new one comes in the background.
 * PayPerQ's list takes no key, so the phone asks for it with a plain GET, answered here; Venice's
 * (which takes a key) is never asked for, since no Venice key is saved. What can be picked when,
 * and when the lists are forgotten, is covered by the unit tests.
 */

const ALPHA = { id: 'private/alpha', name: 'Alpha', type: 'chat', architecture: { input_modalities: ['text'] }, privacyLevel: 'e2e' };
const BETA = { id: 'beta/model', name: 'Beta', type: 'chat', architecture: { input_modalities: ['text', 'image'] } };

/**
 * A parent's own use with PayPerQ. Its list is answered at once the first time; later ones with
 * `later`, only when the test lets them.
 */
async function openParentChat(page: Page, later: object[] = [ALPHA, BETA]) {
  let calls = 0;
  let release: () => void = () => undefined;
  const released = new Promise<void>((done) => (release = done));
  await page.route('https://api.ppq.ai/v1/models**', async (route) => {
    calls += 1;
    const first = calls === 1;
    if (!first) await released;
    await route.fulfill({ json: { data: first ? [ALPHA, BETA] : later }, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      'kid-llm.settings.v1',
      JSON.stringify({ provider: 'payperq', models: { chat: 'test-model' }, systemPrompt: '', childName: '', dailyLimit: null, parentUse: true }),
    );
    localStorage.setItem('kid-llm.key.payperq', 'not-a-real-key');
  });
  await page.goto('/');
  await expect(page.getByLabel('הודעה')).toBeVisible();

  const modelButton = page.getByRole('button', { name: /^מודל:/ });
  const sheet = page.getByRole('dialog', { name: 'מודל לשיחה הזאת' });
  // The first opening loads the list; closed, then opened again while the new one is held back.
  await modelButton.tap();
  await expect(sheet.locator('.model-option', { hasText: 'private/alpha' })).not.toHaveAttribute('aria-disabled', 'true');
  await sheet.getByRole('button', { name: 'סגירה' }).tap();
  await expect(sheet).toBeHidden();
  await modelButton.tap();
  await expect.poll(() => calls).toBe(2);
  return { sheet, release };
}

test('opened again, the model picker shows its list at once, and the list stays put with its focus when the new one comes', async ({ page }) => {
  const { sheet, release } = await openParentChat(page);
  const alpha = sheet.locator('.model-option', { hasText: 'private/alpha' });
  // The kept list, at once, while the new one is on its way: seen, not yet pickable.
  await expect(alpha).toBeVisible();
  await expect(sheet.getByText('טוענים את רשימת המודלים…')).toHaveCount(0);
  await expect(alpha).toHaveAttribute('aria-disabled', 'true');
  // Measured after focusing: focus may scroll the sheet on a small screen.
  await alpha.focus();
  const before = (await alpha.boundingBox())!;

  release();
  await expect(alpha).not.toHaveAttribute('aria-disabled', 'true');
  const after = (await alpha.boundingBox())!;
  expect(after.y).toBe(before.y);
  await expect(alpha).toBeFocused();
  expect(after.height).toBeGreaterThanOrEqual(48);
  const filter = sheet.getByLabel('סינון לפי שם או תג');
  expect(await filter.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
});

test('when the new list no longer has the focused model, focus goes to the sheet, not to the filter', async ({ page }) => {
  const { sheet, release } = await openParentChat(page, [ALPHA]);
  const beta = sheet.locator('.model-option', { hasText: 'beta/model' });
  await beta.focus();
  release();
  await expect(beta).toHaveCount(0);
  await expect(sheet).toBeFocused();
  await expect(sheet.getByLabel('סינון לפי שם או תג')).not.toBeFocused();
});

test('a starred model is shown first from the next opening, and stays starred after the app is opened again', async ({ page }) => {
  const { sheet, release } = await openParentChat(page);
  release();
  const options = sheet.locator('.model-option .model-id');
  await expect(options).toHaveText(['private/alpha', 'beta/model']);
  const star = sheet.getByRole('button', { name: 'כוכב: beta/model' });
  const box = (await star.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(48);
  expect(box.height).toBeGreaterThanOrEqual(48);
  await star.tap();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  // Not moved from under the finger.
  await expect(options).toHaveText(['private/alpha', 'beta/model']);
  await sheet.getByRole('button', { name: 'סגירה' }).tap();

  await page.reload();
  await page.getByRole('button', { name: /^מודל:/ }).tap();
  await expect(options).toHaveText(['beta/model', 'private/alpha']);
  await expect(sheet.getByRole('button', { name: 'כוכב: beta/model' })).toHaveAttribute('aria-pressed', 'true');
});
