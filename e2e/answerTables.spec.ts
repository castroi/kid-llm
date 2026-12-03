import { expect, test, type Page } from '@playwright/test';

/* A table in the model's answer at iPhone sizes: what layout only a browser can show. What becomes a table is covered by the unit tests. */

/** Words with no spaces, so the columns can't get narrower than them and the table must be wider than the phone. */
const LONG = 'אבגדהוזחטיכלמנסעפצקרשת';

const WIDE_TABLE = [
  '| נושא | עמודה 1 | עמודה 2 | עמודה 3 | עמודה 4 |',
  '|---|---|---|---|---|',
  `| שורה | C++ | 3 + 5 = 8 | ${LONG} | ${LONG} |`,
].join('\n');

/** Opens the app as hers, with one saved chat whose answer is `answer`, and shows that chat. */
async function openChat(page: Page, answer: string) {
  await page.addInitScript(() => {
    localStorage.setItem(
      'kid-llm.settings.v1',
      JSON.stringify({ provider: 'venice', models: { chat: 'test-model' }, systemPrompt: '', childName: '', dailyLimit: null }),
    );
    localStorage.setItem('kid-llm.key.venice', 'not-a-real-key');
  });
  await page.goto('/');
  await expect(page.getByLabel('הודעה')).toBeVisible();
  await page.evaluate(
    (answer) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('kid-llm');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('chats', 'readwrite');
          tx.objectStore('chats').put({
            id: 'tables',
            title: 'שפות',
            mode: 'chat',
            createdAt: 1,
            updatedAt: 2,
            messages: [
              { id: 'q', role: 'user', text: 'תכיני לי טבלה', at: 1, mode: 'chat' },
              { id: 'a', role: 'assistant', text: answer, at: 2, mode: 'chat' },
            ],
          });
          tx.onerror = () => reject(tx.error);
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    answer,
  );
  await page.getByRole('button', { name: 'השיחות שלי' }).tap();
  await page.getByRole('dialog', { name: 'השיחות שלי' }).getByRole('button', { name: 'שפות', exact: true }).tap();
  await expect(page.getByText('תכיני לי טבלה')).toBeVisible();
}

test('a wide table scrolls sideways inside its own box, and the page does not', async ({ page }) => {
  await openChat(page, WIDE_TABLE);
  const box = page.getByRole('region', { name: 'טבלה' });
  const table = box.getByRole('table');
  await expect(table).toHaveAttribute('dir', 'rtl');
  const { scrollWidth, clientWidth } = await box.evaluate((element) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
  expect(scrollWidth).toBeGreaterThan(clientWidth);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await box.focus();
  await expect(box).toBeFocused();
});

test('cells line up by the table, keep their own order, and are big enough to read', async ({ page }) => {
  await openChat(page, WIDE_TABLE);
  const table = page.getByRole('table');
  const english = table.getByRole('cell', { name: 'C++' });
  await expect(english).toHaveCSS('text-align', 'right');
  await expect(english).toHaveCSS('font-size', '15px');
  await expect(english).toHaveText('C++');
  await expect(table.getByRole('columnheader', { name: 'נושא' })).toHaveCSS('text-align', 'right');
  // A right-to-left table: its first column is on the right.
  const first = (await table.getByRole('columnheader', { name: 'נושא' }).boundingBox())!;
  const second = (await table.getByRole('columnheader', { name: 'עמודה 1' }).boundingBox())!;
  expect(first.x).toBeGreaterThan(second.x);
});
