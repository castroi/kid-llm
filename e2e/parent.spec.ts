import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';

/*
 * The parent area at iPhone sizes, with the real storage and the real code hashing of the
 * browser. Nothing here calls the provider ("בדיקת חיבור" is covered by the unit tests).
 */

test('a parent chooses a code and sets the chat up; then she can write, and the area asks for the code again', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText("הצ'אט עוד לא מוכן. צריך שאבא או אמא יגדירו אותו.")).toBeVisible();

  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד חדש (4 עד 8 ספרות)').fill('2468');
  await page.getByLabel('שוב, לאימות').fill('2468');
  await page.getByRole('button', { name: 'שמירת הקוד' }).tap();

  await page.getByLabel('מפתח API').fill('not-a-real-key');
  await page.getByLabel('מודל למצב "שיחה"').fill('test-model');
  await page.getByLabel('שם הילדה').fill('נועה');
  await page.getByRole('button', { name: 'שמירה', exact: true }).tap();
  await expect(page.getByText('נשמר.', { exact: true })).toBeVisible();

  // Only a salted hash of the code is kept, and the key sits apart from the settings.
  const stored = await page.evaluate(() => ({
    pin: Object.keys(JSON.parse(localStorage.getItem('kid-llm.pin.v1') ?? '{}') as object).sort(),
    settings: localStorage.getItem('kid-llm.settings.v1') ?? '',
    key: localStorage.getItem('kid-llm.key.venice'),
  }));
  expect(stored.pin).toEqual(['hash', 'iterations', 'salt']);
  expect(stored.settings).not.toContain('not-a-real-key');
  expect(stored.key).toBe('not-a-real-key');

  await page.getByRole('button', { name: 'סיום' }).tap();
  await expect(page.getByRole('heading', { name: 'היי נועה, על מה נדבר היום?' })).toBeVisible();
  await page.getByLabel('הודעה').fill('שלום');
  await expect(page.getByRole('button', { name: 'שליחה' })).toBeEnabled();

  // Back in: the code is asked for, a wrong one keeps the settings closed, and the key is never shown.
  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד הורים', { exact: true }).fill('1111');
  await page.getByRole('button', { name: 'כניסה' }).tap();
  await expect(page.getByText('קוד שגוי.')).toBeVisible();
  await expect(page.getByLabel('מפתח API')).toHaveCount(0);

  await page.getByLabel('קוד הורים', { exact: true }).fill('2468');
  await page.getByRole('button', { name: 'כניסה' }).tap();
  await expect(page.getByLabel('מפתח API')).toHaveValue('');
  expect(await page.content()).not.toContain('not-a-real-key');
});

test('the parent area fits the phone: fields do not make Safari zoom, buttons are big enough, nothing sticks out', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד חדש (4 עד 8 ספרות)').fill('2468');
  await page.getByLabel('שוב, לאימות').fill('2468');
  await page.getByRole('button', { name: 'שמירת הקוד' }).tap();
  await expect(page.getByLabel('מפתח API')).toBeVisible();

  for (const field of await page.locator('input, select, textarea').all()) {
    const fontSize = await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(16);
  }
  for (const button of await page.getByRole('button').all()) {
    const size = (await button.boundingBox())!;
    expect(size.height).toBeGreaterThanOrEqual(48);
  }
  const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }));
  expect(widths.page).toBeLessThanOrEqual(widths.viewport);
});

/** How many chats the phone's own database holds. */
function chatsOnPhone(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('kid-llm');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const count = open.result.transaction('chats').objectStore('chats').count();
          count.onerror = () => reject(count.error);
          count.onsuccess = () => {
            open.result.close();
            resolve(count.result);
          };
        };
      }),
  );
}

test('"delete all chats" really empties the phone\'s database', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('הודעה')).toBeVisible();
  // A chat put straight into the app's own database, as a finished conversation would be.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('kid-llm');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('chats', 'readwrite');
          tx.objectStore('chats').put({
            id: 'seed',
            title: 'שיחה לבדיקה',
            mode: 'chat',
            createdAt: 1,
            updatedAt: 1,
            messages: [{ id: 'm1', role: 'user', text: 'שלום', at: 1, mode: 'chat' }],
          });
          tx.onerror = () => reject(tx.error);
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
  );
  expect(await chatsOnPhone(page)).toBe(1);

  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד חדש (4 עד 8 ספרות)').fill('2468');
  await page.getByLabel('שוב, לאימות').fill('2468');
  await page.getByRole('button', { name: 'שמירת הקוד' }).tap();
  await page.getByRole('button', { name: 'מחיקת כל השיחות' }).tap();
  await page.getByRole('button', { name: 'כן, למחוק הכול' }).tap();
  await expect(page.getByText('כל השיחות, הערות הזיכרון והרישום של מה שנשלח לכלים נמחקו מהאייפון.')).toBeVisible();
  expect(await chatsOnPhone(page)).toBe(0);
});

test("a parent switches the app to their own use: it is saved, the chat screen says so, and switching back removes it", async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד חדש (4 עד 8 ספרות)').fill('2468');
  await page.getByLabel('שוב, לאימות').fill('2468');
  await page.getByRole('button', { name: 'שמירת הקוד' }).tap();

  // A child's phone until a parent says otherwise.
  const box = page.getByRole('checkbox', { name: 'האפליקציה בשימוש של ילדה' });
  await expect(box).toBeChecked();
  // "שמירה" is on the screen as the settings open, without scrolling down to it.
  await expect(page.getByRole('button', { name: 'שמירה', exact: true })).toBeInViewport();
  // An empty status takes no room but stays a live region VoiceOver can hear change.
  const emptyStatus = page.locator('.save-bar [role="status"]');
  expect(await emptyStatus.evaluate((el) => getComputedStyle(el).display)).not.toBe('none');
  // A longer explanation is folded under its own title, a full touch target, and opens with a tap.
  const fold = page.getByText('מצב "חיפוש": לאן מה שהיא כותבת מגיע');
  await expect(page.getByText(/גם למנוע חיפוש/)).toBeHidden();
  expect((await fold.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await fold.tap();
  await expect(page.getByText(/גם למנוע חיפוש/)).toBeVisible();
  // The whole row is the touch target, and the built-in instructions can be opened and read.
  const row = (await page.locator('label.check').filter({ hasText: 'האפליקציה בשימוש של ילדה' }).boundingBox())!;
  expect(row.height).toBeGreaterThanOrEqual(48);
  const summary = page.getByText('הנחיות הבטיחות המובנות, כפי שהן נשלחות');
  expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await summary.tap();
  await expect(page.getByText('You are talking with a child.', { exact: false })).toBeVisible();
  const viewport = page.viewportSize()!;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

  await box.uncheck();
  const warning = page.getByText(/המודל עונה כמו למבוגר/);
  await expect(warning).toBeVisible();
  expect(await warning.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(15);
  // Saved at once, without "save".
  await expect(page.getByText('נשמר: מצב הורים.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (JSON.parse(localStorage.getItem('kid-llm.settings.v1') ?? '{}') as { parentUse?: unknown }).parentUse)).toBe(true);

  await page.getByRole('button', { name: 'סיום' }).tap();
  const notice = page.getByRole('note');
  await expect(notice).toHaveText('מצב הורים: הנחיות הבטיחות לילדים כבויות.');
  expect(await notice.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(15);
  const strip = (await notice.boundingBox())!;
  expect(strip.x).toBeGreaterThanOrEqual(0);
  expect(strip.x + strip.width).toBeLessThanOrEqual(viewport.width);
  // The message box is still on the screen under it.
  await expect(page.getByRole('button', { name: 'שליחה' })).toBeInViewport();
  // It survives closing and opening the app.
  await page.reload();
  await expect(page.getByRole('note')).toHaveText('מצב הורים: הנחיות הבטיחות לילדים כבויות.');

  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד הורים', { exact: true }).fill('2468');
  await page.getByRole('button', { name: 'כניסה' }).tap();
  await expect(box).not.toBeChecked();
  await box.check();
  await expect(page.getByText('נשמר: האפליקציה בשימוש של ילדה.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('kid-llm.settings.v1') ?? '')).not.toContain('parentUse');
  await page.getByRole('button', { name: 'סיום' }).tap();
  await expect(page.getByRole('note')).toHaveCount(0);
});

test('the parent area ends with the version of the app and a link to its commit; the chat screen has no such link', async ({ page }) => {
  await page.goto('/');
  // Her screen never links out of the app.
  await expect(page.getByRole('link', { name: 'GitHub' })).toHaveCount(0);

  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  // Not before a code was chosen.
  await expect(page.getByRole('link', { name: 'GitHub' })).toHaveCount(0);
  await page.getByLabel('קוד חדש (4 עד 8 ספרות)').fill('2468');
  await page.getByLabel('שוב, לאימות').fill('2468');
  await page.getByRole('button', { name: 'שמירת הקוד' }).tap();

  const link = page.getByRole('link', { name: 'GitHub' });
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeVisible();
  // Built from a git checkout it names its commit; either way it points into the repository only.
  expect(await link.getAttribute('href')).toMatch(/^https:\/\/github\.com\/castroi\/kid-llm(\/commit\/[0-9a-f]{40})?$/);
  expect(await link.getAttribute('rel')).toBe('noopener noreferrer');
  await expect(page.locator('.version')).toContainText(/גרסה\s*(dev|[0-9a-f]{7})/);
  // CI always builds from a git checkout, so there the build must know its commit and its date:
  // a build that silently lost them ("dev") fails here instead of reaching the phone.
  if (process.env.CI) {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    expect(await link.getAttribute('href')).toBe(`https://github.com/castroi/kid-llm/commit/${head}`);
    const parts = page.locator('.version p bdi');
    await expect(parts).toHaveCount(2);
    await expect(parts.nth(0)).toHaveText(head.slice(0, 7));
    await expect(parts.nth(1)).toHaveText(/\d/);
  }

  const viewport = page.viewportSize()!;
  const size = (await link.boundingBox())!;
  expect(size.height).toBeGreaterThanOrEqual(48);
  expect(size.width).toBeGreaterThanOrEqual(48);
  expect(size.x).toBeGreaterThanOrEqual(0);
  expect(size.x + size.width).toBeLessThanOrEqual(viewport.width);
  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(pageWidth).toBeLessThanOrEqual(viewport.width);
});

test("a parent writes one system prompt for her and one for a parent, and the phone keeps them apart", async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד חדש (4 עד 8 ספרות)').fill('2468');
  await page.getByLabel('שוב, לאימות').fill('2468');
  await page.getByRole('button', { name: 'שמירת הקוד' }).tap();

  const picker = page.getByLabel('למי ההנחיות שבתיבה');
  const textBox = page.getByLabel('הנחיות מערכת (System prompt)');
  // One list and one text box: on a child's phone it starts on her text.
  await expect(picker).toHaveValue('child');
  await textBox.fill('KID-ONLY words');
  await picker.selectOption('parent');
  await expect(textBox).toHaveValue('');
  await textBox.fill('ADULT-ONLY words');
  await picker.selectOption('child');
  await expect(textBox).toHaveValue('KID-ONLY words');

  // Big enough not to make Safari zoom, and to tap.
  expect(await picker.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  expect((await picker.boundingBox())!.height).toBeGreaterThanOrEqual(48);

  await page.getByRole('button', { name: 'שמירה', exact: true }).tap();
  await expect(page.getByText('נשמר.', { exact: true })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('kid-llm.settings.v1') ?? '{}') as Record<string, unknown>);
  expect(saved.systemPrompt).toBe('KID-ONLY words');
  expect(saved.parentSystemPrompt).toBe('ADULT-ONLY words');
  expect(saved).not.toHaveProperty('parentUse');

  // Back in after closing: each text is where it was written.
  await page.getByRole('button', { name: 'סיום' }).tap();
  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד הורים', { exact: true }).fill('2468');
  await page.getByRole('button', { name: 'כניסה' }).tap();
  await expect(textBox).toHaveValue('KID-ONLY words');
  await picker.selectOption('parent');
  await expect(textBox).toHaveValue('ADULT-ONLY words');
});

test('a parent sees the tool servers, turns a tool on, and a server outside the tools domain is refused', async ({ page }) => {
  // The code first: settings found without a code would be cleared when one is chosen.
  await page.goto('/');
  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד חדש (4 עד 8 ספרות)').fill('2468');
  await page.getByLabel('שוב, לאימות').fill('2468');
  await page.getByRole('button', { name: 'שמירת הקוד' }).tap();
  await expect(page.getByLabel('מפתח API')).toBeVisible();
  // The area asks each server whether its tools changed as it opens; these can't be reached.
  await page.route(/^https:\/\/[^/]+\.foondy\.uk\//, (route) => route.abort());
  // A server added before, with its tools already loaded.
  await page.evaluate(() => {
    localStorage.setItem(
      'kid-llm.settings.v1',
      JSON.stringify({
        provider: 'venice',
        models: { chat: 'test-model' },
        systemPrompt: '',
        childName: '',
        dailyLimit: null,
        toolServers: [
          { url: 'https://transit-mcp.foondy.uk/mcp', tools: [{ name: 'directions', description: 'Train and bus routes', parameters: { type: 'object', properties: {} } }], on: [] },
          // Long names with nowhere to break, as a server may give them.
          { url: `https://${'long'.repeat(12)}.foondy.uk/mcp`, tools: [{ name: 'get_next_departures_for_a_station_or_stop_by_identifier', description: '', parameters: { type: 'object', properties: {} } }], on: [], audience: 'parent' },
        ],
        skills: [{ id: 'skill-1', name: 'סיכום', description: '', body: 'Summarise.' }],
      }),
    );
  });
  await page.reload();
  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('button', { name: 'אזור הורים' }).tap();
  await page.getByLabel('קוד הורים').fill('2468');
  await page.getByRole('button', { name: 'כניסה' }).tap();
  await expect(page.getByLabel('מפתח API')).toBeVisible();

  const card = page.locator('section', { has: page.getByRole('heading', { name: 'כלים (מצב "כלים")' }) });
  await expect(card.getByText('https://transit-mcp.foondy.uk/mcp')).toBeVisible();
  const tool = card.getByRole('checkbox', { name: /directions/ });
  await expect(tool).not.toBeChecked();
  await tool.tap();
  await page.getByRole('button', { name: 'שמירה', exact: true }).tap();
  await expect(page.getByText('נשמר.', { exact: true })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('kid-llm.settings.v1') ?? '{}') as { toolServers?: { on: string[] }[] });
  expect(saved.toolServers?.[0].on).toEqual(['directions']);

  await page.getByLabel('כתובת של שרת כלים (MCP)').fill('https://busnearby-mcp-9sc1.onrender.com/mcp');
  await page.getByRole('button', { name: 'הוספת השרת וטעינת הכלים' }).tap();
  await expect(card.getByText(/הכתובת צריכה להתחיל ב-https:\/\/ ולהיות על foondy\.uk/)).toBeVisible();
  // The settings scroll in their own box: that box must not slide sideways either.
  const widths = await page.evaluate(() => [document.documentElement, document.querySelector('.parent-body')!].map((el) => el.scrollWidth - el.clientWidth));
  expect(Math.max(...widths)).toBeLessThanOrEqual(0);
});
