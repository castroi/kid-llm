import { expect, test, type Page } from '@playwright/test';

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

/** An incognito chat with one message in it. The call to the provider is stopped before it leaves; her message stays. */
async function incognitoWithMessage(page: Page) {
  await page.route('https://api.venice.ai/**', (route) => route.abort());
  await page.getByRole('button', { name: 'שיחה בסתר', exact: true }).click();
  await page.getByLabel('הודעה').fill('שאלה בסתר');
  await page.getByRole('button', { name: 'שליחה' }).click();
  await expect(page.getByRole('button', { name: 'לשמור ברשימת השיחות' })).toBeVisible();
}

async function expectWholeTargets(page: Page, names: string[]) {
  const width = page.viewportSize()!.width;
  for (const name of names) {
    const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
    expect(box.height, name).toBeGreaterThanOrEqual(48);
    expect(box.x, name).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, name).toBeLessThanOrEqual(width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test('the save button and both questions keep whole touch targets on the iPhone, one button under another', async ({ page }) => {
  await incognitoWithMessage(page);
  await expectWholeTargets(page, ['לשמור ברשימת השיחות']);

  // The note's question.
  await page.getByRole('button', { name: 'לשמור ברשימת השיחות' }).click();
  await expectWholeTargets(page, ['לשמור', 'ביטול']);
  const keep = (await page.getByRole('button', { name: 'לשמור', exact: true }).boundingBox())!;
  const cancelSave = (await page.getByRole('button', { name: 'ביטול', exact: true }).boundingBox())!;
  expect(cancelSave.y).toBeGreaterThanOrEqual(keep.y + keep.height);
  await page.getByRole('button', { name: 'ביטול', exact: true }).click();

  // The leave question: save, delete, cancel, one under another.
  await page.getByRole('button', { name: 'שיחה חדשה', exact: true }).click();
  const names = ['לשמור ברשימת השיחות', 'למחוק את השיחה', 'ביטול'];
  await expectWholeTargets(page, names);
  const boxes = await Promise.all(names.map(async (name) => (await page.getByRole('button', { name, exact: true }).boundingBox())!));
  expect(boxes[1].y).toBeGreaterThanOrEqual(boxes[0].y + boxes[0].height);
  expect(boxes[2].y).toBeGreaterThanOrEqual(boxes[1].y + boxes[1].height);
});

test('a saved incognito chat is in the list of chats', async ({ page }) => {
  await incognitoWithMessage(page);
  await page.getByRole('button', { name: 'לשמור ברשימת השיחות' }).click();
  await page.getByRole('button', { name: 'לשמור', exact: true }).click();
  const button = page.getByRole('button', { name: 'שיחה בסתר', exact: true });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(button).toBeFocused();
  await page.getByRole('button', { name: 'השיחות שלי' }).click();
  await expect(page.getByRole('dialog', { name: 'השיחות שלי' }).getByRole('button', { name: /^שאלה בסתר/ })).toBeVisible();
});
