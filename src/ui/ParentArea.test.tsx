import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASELINE_PROMPT, DATE_LINE_RULE, FILE_BASELINE, FILE_BASELINE_PARENT, IMAGE_BASELINE, SEARCH_BASELINE, SEARCH_BASELINE_PARENT, TIME_LINE_RULE } from '../ai/baseline';
import type { ModelInfo } from '../../packages/llm-providers/src/models';
import { AiError } from '../../packages/llm-providers/src/providers';
import { appVersion } from '../core/version';
import { fakeParent, type FakePhone } from '../test/fakeParent';
import { MAX_SHOWN_MODELS } from './ModelField';
import { IDLE_CLOSE_MS, ParentArea } from './ParentArea';

const KEY = 'sk-parent-secret';

function open(initial: Partial<FakePhone> = {}, check?: () => Promise<string | null>) {
  const { parent, phone } = fakeParent(initial, check);
  const onClose = vi.fn();
  const onChatsDeleted = vi.fn();
  render(<ParentArea parent={parent} onClose={onClose} onChatsDeleted={onChatsDeleted} />);
  return { phone, onClose, onChatsDeleted };
}

/** Opens the area on a phone whose parent already chose the code 2468. */
async function openSettings(initial: Partial<FakePhone> = {}, check?: () => Promise<string | null>) {
  const opened = open({ pin: '2468', ...initial }, check);
  await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
  await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
  await screen.findByRole('heading', { name: 'חיבור' });
  return opened;
}

const settingsShown = () => screen.queryByLabelText('מפתח API') !== null;

describe("the parent's code", () => {
  it('asks a first-time parent to choose a code before showing any setting', async () => {
    const { phone } = open();
    expect(screen.getByRole('heading', { name: 'בחירת קוד הורים' })).toBeInTheDocument();
    expect(settingsShown()).toBe(false);

    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '2468');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'שמירת הקוד' }));

    await screen.findByLabelText('מפתח API');
    expect(phone.pin).toBe('2468');
  });

  it('refuses a code that is too short or typed differently the second time', async () => {
    const { phone } = open();
    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '12');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '12');
    await userEvent.click(screen.getByRole('button', { name: 'שמירת הקוד' }));
    expect(screen.getByText('הקוד צריך להיות 4 עד 8 ספרות.')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '34');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '35');
    await userEvent.click(screen.getByRole('button', { name: 'שמירת הקוד' }));
    expect(screen.getByText('שני הקודים לא זהים.')).toBeInTheDocument();
    expect(phone.pin).toBeNull();
    expect(settingsShown()).toBe(false);
  });

  it('takes digits only', async () => {
    open();
    const field = screen.getByLabelText('קוד חדש (4 עד 8 ספרות)') as HTMLInputElement;
    await userEvent.type(field, '1a2-3 4');
    expect(field.value).toBe('1234');
  });

  it('shows the code and the key as dots without using a password field, which Safari would offer to save', async () => {
    await openSettings({ apiKey: KEY });
    await userEvent.click(screen.getByRole('button', { name: 'שינוי קוד הורים' }));
    for (const label of ['מפתח API', 'הקוד הנוכחי', 'קוד חדש (4 עד 8 ספרות)', 'שוב, לאימות']) {
      const field = screen.getByLabelText(label) as HTMLInputElement;
      expect(field.type, label).toBe('text');
      expect(field, label).toHaveClass('secret');
      expect(field.autocomplete, label).toBe('off');
    }
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it('starts from nothing when the code is missing but a key and settings are still on the phone', async () => {
    const { phone } = open({ apiKey: KEY, settings: { provider: 'venice', models: { chat: 'm', search: '', math: '', draw: '', tools: '' }, systemPrompt: 'Be kind.', childName: 'נועה', dailyLimit: 5 } });
    expect(screen.getByText('לא נמצא קוד הורים באייפון הזה. בחירת קוד חדש תמחק את המפתח ואת ההגדרות השמורים.')).toBeInTheDocument();
    // Nothing is removed until a new code is really chosen.
    expect(phone.apiKey).toBe(KEY);

    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '9999');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '9999');
    await userEvent.click(screen.getByRole('button', { name: 'שמירת הקוד' }));
    await screen.findByLabelText('מפתח API');
    expect(phone.apiKey).toBe('');
    expect(phone.settings.systemPrompt).toBe('');
    expect(phone.settings.dailyLimit).toBeNull();
    expect((screen.getByLabelText('שם הילדה') as HTMLInputElement).value).toBe('');
  });

  it('gives no such warning on a phone that was never set up', () => {
    open();
    expect(screen.queryByText(/לא נמצא קוד הורים/)).not.toBeInTheDocument();
  });

  it('keeps the settings closed after a wrong code and opens them with the right one', async () => {
    const { phone } = open({ pin: '2468' });
    await userEvent.type(screen.getByLabelText('קוד הורים'), '1111');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    expect(await screen.findByText('קוד שגוי.')).toBeInTheDocument();
    expect(settingsShown()).toBe(false);
    expect((screen.getByLabelText('קוד הורים') as HTMLInputElement).value).toBe('');

    await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    await screen.findByLabelText('מפתח API');
    expect(phone.tried).toEqual(['1111', '2468']);
  });

  it('says how long to wait when it is locked, and stays closed even for the right code', async () => {
    open({ pin: '2468', lockedMs: 5 * 60_000 });
    expect(screen.getByText('יותר מדי ניסיונות. אפשר לנסות שוב בעוד 5 דקות.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    expect(await screen.findByText('יותר מדי ניסיונות. אפשר לנסות שוב בעוד 5 דקות.')).toBeInTheDocument();
    expect(settingsShown()).toBe(false);
  });

  it('closes by itself when the app goes to the background', async () => {
    const { onClose } = await openSettings();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    }
  });

  it('does not change the code without the current one', async () => {
    const { phone } = await openSettings();
    await userEvent.click(screen.getByRole('button', { name: 'שינוי קוד הורים' }));
    await userEvent.type(screen.getByLabelText('הקוד הנוכחי'), '0000');
    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '135790');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '135790');
    await userEvent.click(screen.getByRole('button', { name: 'החלפת הקוד' }));
    expect(await screen.findByText('הקוד הנוכחי שגוי.')).toBeInTheDocument();
    expect(phone.pin).toBe('2468');
  });

  describe('left open', () => {
    afterEach(() => vi.useRealTimers());

    it('closes after a few minutes with no touch, and a touch starts the wait again', () => {
      vi.useFakeTimers();
      const { onClose } = open({ pin: '2468' });
      vi.advanceTimersByTime(IDLE_CLOSE_MS - 1000);
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.pointerDown(screen.getByLabelText('קוד הורים'));
      vi.advanceTimersByTime(IDLE_CLOSE_MS - 1000);
      expect(onClose).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('does not count an empty current code as a try', async () => {
    const { phone } = await openSettings();
    const triesSoFar = phone.tried.length;
    await userEvent.click(screen.getByRole('button', { name: 'שינוי קוד הורים' }));
    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '135790');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '135790');
    await userEvent.click(screen.getByRole('button', { name: 'החלפת הקוד' }));
    expect(screen.getByText('צריך להזין את הקוד הנוכחי.')).toBeInTheDocument();
    expect(phone.tried).toHaveLength(triesSoFar);
    expect(phone.pin).toBe('2468');
  });

  it('closes at once when wrong current codes lock it', async () => {
    const { phone, onClose } = await openSettings();
    await userEvent.click(screen.getByRole('button', { name: 'שינוי קוד הורים' }));
    phone.lockedMs = 60_000; // the wrong try below is the one that locks it
    await userEvent.type(screen.getByLabelText('הקוד הנוכחי'), '0000');
    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '135790');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '135790');
    await userEvent.click(screen.getByRole('button', { name: 'החלפת הקוד' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(phone.pin).toBe('2468');
  });

  it('lets the parent change the code', async () => {
    const { phone } = await openSettings();
    await userEvent.click(screen.getByRole('button', { name: 'שינוי קוד הורים' }));
    await userEvent.type(screen.getByLabelText('הקוד הנוכחי'), '2468');
    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '135790');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '135790');
    await userEvent.click(screen.getByRole('button', { name: 'החלפת הקוד' }));
    expect(await screen.findByText('קוד ההורים הוחלף.')).toBeInTheDocument();
    expect(phone.pin).toBe('135790');
  });
});

describe('the API key', () => {
  it('never shows a saved key, only that there is one', async () => {
    await openSettings({ apiKey: KEY });
    const field = screen.getByLabelText('מפתח API') as HTMLInputElement;
    expect(field.value).toBe('');
    expect(field.placeholder).toBe('מפתח שמור. הקלדה תחליף אותו');
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('leaves the saved key alone when nothing was typed, and replaces it with a typed one', async () => {
    const { phone } = await openSettings({ apiKey: KEY });
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(screen.getByText('נשמר.')).toBeInTheDocument();
    expect(phone.apiKey).toBe(KEY);

    await userEvent.type(screen.getByLabelText('מפתח API'), ' sk-new ');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.apiKey).toBe('sk-new');
    // Once saved it is gone from the screen.
    expect((screen.getByLabelText('מפתח API') as HTMLInputElement).value).toBe('');
  });

  it('removes the key on request', async () => {
    const { phone } = await openSettings({ apiKey: KEY });
    await userEvent.click(screen.getByRole('button', { name: 'מחיקת המפתח' }));
    expect(phone.apiKey).toBe('');
    expect(screen.queryByRole('button', { name: 'מחיקת המפתח' })).not.toBeInTheDocument();
  });

  it('checks the connection with the typed key, or the saved one when nothing was typed', async () => {
    const { phone } = await openSettings({ apiKey: KEY });
    await userEvent.click(screen.getByRole('button', { name: 'בדיקת חיבור' }));
    expect(await screen.findByText('החיבור תקין.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('מפתח API'), 'sk-typed');
    await userEvent.click(screen.getByRole('button', { name: 'בדיקת חיבור' }));
    expect(phone.checkedWith).toEqual(['', 'sk-typed']);
    // A check saves nothing.
    expect(phone.apiKey).toBe(KEY);
  });

  it('makes no check when there is no key at all', async () => {
    const { phone } = await openSettings();
    await userEvent.click(screen.getByRole('button', { name: 'בדיקת חיבור' }));
    expect(screen.getByText('צריך להזין מפתח קודם.')).toBeInTheDocument();
    expect(phone.checkedWith).toEqual([]);
  });

  it("tells the parent why a key does not work, with the provider's own message", async () => {
    await openSettings({ apiKey: KEY }, () => Promise.reject(new AiError('no-credit', '402 Insufficient balance')));
    await userEvent.click(screen.getByRole('button', { name: 'בדיקת חיבור' }));
    expect(await screen.findByText('נגמרה היתרה בחשבון אצל הספק.')).toBeInTheDocument();
    expect(screen.getByText('402 Insufficient balance')).toBeInTheDocument();
  });

  it("keeps the provider's message on the screen only: nothing is stored, and it is gone when the area is opened again", async () => {
    localStorage.clear();
    sessionStorage.clear();
    const { parent } = fakeParent({ pin: '2468', apiKey: KEY }, () => Promise.reject(new AiError('unauthorized', '401 key rejected for this request')));
    const first = render(<ParentArea parent={parent} onClose={() => undefined} onChatsDeleted={() => undefined} />);
    await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    await userEvent.click(await screen.findByRole('button', { name: 'בדיקת חיבור' }));
    expect(await screen.findByText('401 key rejected for this request')).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    first.unmount();
    render(<ParentArea parent={parent} onClose={() => undefined} onChatsDeleted={() => undefined} />);
    await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    await screen.findByLabelText('מפתח API');
    expect(screen.queryByText('401 key rejected for this request')).not.toBeInTheDocument();
  });

  it('survives a check that fails in an unexpected way', async () => {
    await openSettings({ apiKey: KEY }, () => Promise.reject(new Error('boom')));
    await userEvent.click(screen.getByRole('button', { name: 'בדיקת חיבור' }));
    expect(await screen.findByText('התקבלה תשובה לא צפויה מהספק.')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('boom');
  });
});

describe('the settings', () => {
  it("lists why her messages failed lately, and nothing when none did", async () => {
    await openSettings({ sendProblems: ["not-verified: PayPerQ's enclave, chain: a certificate is not signed by the one before it"] });
    expect(screen.getByText(/למה הודעות לא נשלחו לאחרונה/)).toBeInTheDocument();
    expect(screen.getByText("not-verified: PayPerQ's enclave, chain: a certificate is not signed by the one before it")).toBeInTheDocument();
    cleanup();
    await openSettings();
    expect(screen.queryByText(/למה הודעות לא נשלחו לאחרונה/)).not.toBeInTheDocument();
  });

  it('shows what is saved and saves what the parent changes', async () => {
    const { phone } = await openSettings({
      settings: { provider: 'venice', models: { chat: 'old-chat', search: '', math: '', draw: 'keep-draw', tools: '' }, systemPrompt: 'Be kind.', childName: 'נועה', dailyLimit: 30 },
    });
    expect((screen.getByLabelText('מודל למצב "שיחה"') as HTMLInputElement).value).toBe('old-chat');
    expect((screen.getByLabelText('מספר הודעות מרבי ביום') as HTMLInputElement).value).toBe('30');

    await userEvent.clear(screen.getByLabelText('מודל למצב "שיחה"'));
    await userEvent.type(screen.getByLabelText('מודל למצב "שיחה"'), 'new-chat');
    await userEvent.type(screen.getByLabelText('מודל למצב "חשבון"'), 'new-math');
    await userEvent.clear(screen.getByLabelText('הנחיות מערכת (System prompt)'));
    await userEvent.type(screen.getByLabelText('הנחיות מערכת (System prompt)'), 'Short answers.');
    await userEvent.clear(screen.getByLabelText('שם הילדה'));
    await userEvent.type(screen.getByLabelText('שם הילדה'), 'מאיה');
    await userEvent.clear(screen.getByLabelText('מספר הודעות מרבי ביום'));
    await userEvent.type(screen.getByLabelText('מספר הודעות מרבי ביום'), '50');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));

    expect(screen.getByText('נשמר.')).toBeInTheDocument();
    expect(phone.settings).toEqual({
      provider: 'venice',
      // A mode that isn't offered yet keeps what it had.
      models: { chat: 'new-chat', search: '', math: 'new-math', draw: 'keep-draw', tools: '' },
      systemPrompt: 'Short answers.',
      childName: 'מאיה',
      dailyLimit: 50,
    });
  });

  it('lets the parent name a model for files, and says what leaves the phone when she attaches one', async () => {
    const { phone } = await openSettings();
    expect(screen.getByLabelText('מודל לתמונות ולקבצים שהיא מצרפת')).toHaveValue('');
    expect(screen.getByText(/ריק = היא לא יכולה לצרף קבצים/)).toBeInTheDocument();
    expect(screen.getByText(/מה שרואים בה נשלח כמו שהוא: פנים, שם על דף עבודה, כתובת/)).toBeInTheDocument();
    expect(screen.getByText(/מסמך נשלח כמו שהוא, עם כל מה שכתוב בו וגם מה שלא רואים בו: שם מי שכתב אותו, הערות, שינויים שנמחקו ותמונות שבתוכו/)).toBeInTheDocument();
    expect(screen.getByText(/היא יכולה לצרף להודעה כמה קבצים: עד 5 מסמכים \(PDF או Word\), ותמונות כמה שהמודל קורא בהודעה אחת, עד 5/)).toBeInTheDocument();
    expect(screen.getByText(/ושוב כולם עם כל הודעה שבאה אחריה באותה שיחה, עד שהיא מצרפת קבצים אחרים; כל שליחה כזאת עולה כסף, וכל קובץ מוסיף למחיר\. כל עוד יש קובץ בשיחה, כל השיחה נשלחת למודל הזה ולא למודל של המצב/)).toBeInTheDocument();
    expect(screen.getByText(/השמות שלה לקבצים לא נשלחים: הספק מקבל רק מספר לכל קובץ/)).toBeInTheDocument();
    expect(screen.getByText(/אחרי שבועיים נשאר מכל תמונה רק עותק קטן, ומכל מסמך רק הסוג שלו, והשמות נמחקים/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('מודל לתמונות ולקבצים שהיא מצרפת'), 'vision-model');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.fileModel).toBe('vision-model');
    // Typed by hand, with no list to ask: how many pictures it reads is not known.
    expect(phone.settings.fileModelImages).toBeUndefined();
  });

  it('offers a model for every mode, and says what each one sends', async () => {
    await openSettings();
    expect(screen.getByLabelText('מודל למצב "חשבון"')).toBeInTheDocument();
    expect(screen.getByLabelText('מודל למצב "חיפוש"')).toBeInTheDocument();
    expect(screen.getByText(/במצב "חיפוש" מה שהיא כותבת במצב הזה נשלח, דרך הספק, גם למנוע חיפוש/)).toBeInTheDocument();
    expect(screen.getByText(/את האתרים האלה האפליקציה והנחיות הבטיחות לא בודקות: מה שמסנן אותם הוא רק "זמן מסך" של האייפון/)).toBeInTheDocument();
    expect(screen.getByLabelText('מודל למצב "ציור"')).toBeInTheDocument();
    expect(screen.getByText(/במצב "ציור" נשלח לספק רק מה שהיא ביקשה לצייר, עם סינון תוכן למבוגרים\. האפליקציה שומרת את התמונות רק באייפון הזה; בלחיצה ארוכה על תמונה היא יכולה לשמור או לשתף אותה בעצמה/)).toBeInTheDocument();
  });

  it('offers PayPerQ, clears the model choices when the provider changes, and offers no drawing with it', async () => {
    const { phone } = await openSettings({
      settings: { provider: 'venice', models: { chat: 'venice-chat', search: 'venice-search', math: 'venice-math', draw: 'venice-draw', tools: 'venice-tools' }, fileModel: 'venice-eyes', fileModelImages: 3, e2ee: ['venice-chat'], zdr: ['venice-chat'], uncensored: ['venice-math'], functionCalling: ['venice-tools'], systemPrompt: '', childName: '', dailyLimit: null },
    });
    expect(screen.getByRole('option', { name: 'PayPerQ' })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'payperq');
    // Every mode's model is cleared, not only the one on the screen first.
    for (const label of ['מודל למצב "שיחה"', 'מודל למצב "חיפוש"', 'מודל למצב "חשבון"', 'מודל לתמונות ולקבצים שהיא מצרפת']) expect(screen.getByLabelText(label)).toHaveValue('');
    expect(screen.getByLabelText('מודל למצב "כלים"')).toHaveValue('');
    expect(screen.queryByLabelText('מודל למצב "ציור"')).toBeNull();
    expect(screen.getByText(/מצב "ציור" לא זמין עם PayPerQ/)).toBeInTheDocument();
    expect(screen.getByLabelText('ספק AI')).toHaveAccessibleDescription(/בחירת המודלים נוקתה\. שום דבר לא נשמר עד שלוחצים "שמירה"/);
    // The amount is in its own left-to-right span, so the paragraph is matched by its whole text.
    const searchCost = screen.getByText((_, element) => element?.tagName === 'P' && /ב-PayPerQ כל חיפוש עולה בנוסף כ-USD 0\.02 \(מנוע Exa\)/.test(element.textContent ?? ''));
    expect(searchCost.querySelector('bdi[dir="ltr"]')).toHaveTextContent('USD 0.02');
    await userEvent.type(screen.getByLabelText('מודל למצב "שיחה"'), 'openai/gpt-test');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.provider).toBe('payperq');
    expect(phone.settings.models).toEqual({ chat: 'openai/gpt-test', search: '', math: '', draw: '', tools: '' });
    expect(phone.settings.fileModel).toBeUndefined();
    expect(phone.settings.fileModelImages).toBeUndefined();
    // No tag Venice gave is carried over to another provider's model.
    expect(phone.settings.e2ee).toBeUndefined();
    expect(phone.settings.zdr).toBeUndefined();
    expect(phone.settings.uncensored).toBeUndefined();
    expect(phone.settings.functionCalling).toBeUndefined();
  });

  it('loads PayPerQ\'s list with no key, and offers no connection check, which it has not', async () => {
    const ppqModels: ModelInfo[] = [{ id: 'openai/gpt-x', name: 'GPT X', kind: 'text', privacy: 'private', uncensored: false, tee: false, e2ee: false, webSearch: true, vision: false, functionCalling: false, maxImages: 1, price: null }];
    const { phone } = await openSettings({ models: ppqModels });
    expect(phone.listedWith).toEqual([]);
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'payperq');
    await screen.findByText(/נטענו 1 מודלים מהספק/);
    expect(phone.listedWith).toEqual(['']);
    expect(screen.queryByRole('button', { name: 'בדיקת חיבור' })).toBeNull();
    expect(screen.getByText(/אצל PayPerQ אין בדיקת מפתח\. כדאי לשלוח הודעת בדיקה אחת/)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'venice');
    expect(screen.getByRole('button', { name: 'בדיקת חיבור' })).toBeInTheDocument();
  });

  it('brings back the saved choices when the saved provider is picked again', async () => {
    const { phone } = await openSettings({
      settings: { provider: 'venice', models: { chat: 'venice-chat', search: 'venice-search', math: '', draw: 'venice-draw', tools: '' }, fileModel: 'venice-eyes', e2ee: ['venice-chat'], zdr: ['venice-chat'], systemPrompt: '', childName: '', dailyLimit: null },
    });
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'payperq');
    expect(screen.getByLabelText('מודל למצב "שיחה"')).toHaveValue('');
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'venice');
    expect(screen.getByLabelText('מודל למצב "שיחה"')).toHaveValue('venice-chat');
    expect(screen.getByLabelText('מודל למצב "חיפוש"')).toHaveValue('venice-search');
    expect(screen.getByLabelText('מודל לתמונות ולקבצים שהיא מצרפת')).toHaveValue('venice-eyes');
    expect(screen.getByLabelText('ספק AI')).toHaveAccessibleDescription(/בחירת המודלים השמורה של Venice AI חזרה/);
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.models.draw).toBe('venice-draw');
    expect(phone.settings.e2ee).toEqual(['venice-chat']);
    expect(phone.settings.zdr).toEqual(['venice-chat']);
  });

  it('shows no answer of a connection check once the provider was changed meanwhile', async () => {
    let finish: (note: string | null) => void = () => undefined;
    await openSettings({ apiKey: KEY }, () => new Promise((resolve) => (finish = resolve)));
    await userEvent.click(screen.getByRole('button', { name: 'בדיקת חיבור' }));
    expect(screen.getByText('בודק...')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'payperq');
    expect(screen.queryByText('בודק...')).toBeNull();
    await act(async () => finish(null));
    expect(screen.queryByText(/החיבור תקין/)).toBeNull();
  });

  it('never shows the list of the provider it switched away from', async () => {
    const veniceModels: ModelInfo[] = [{ id: 'venice-only', name: 'Venice Only', kind: 'text', privacy: 'private', uncensored: false, tee: false, e2ee: false, webSearch: false, vision: false, functionCalling: false, maxImages: 1, price: null }];
    let finish: (models: ModelInfo[]) => void = () => undefined;
    const venicePending = new Promise<ModelInfo[]>((resolve) => (finish = resolve));
    const { parent } = fakeParent({ pin: '2468', apiKey: KEY });
    parent.listModels = (provider) => (provider === 'venice' ? venicePending : Promise.resolve([]));
    render(<ParentArea parent={parent} onClose={vi.fn()} onChatsDeleted={vi.fn()} />);
    await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    expect(await screen.findByText('טוען את רשימת המודלים...')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'payperq');
    await screen.findByText(/נטענו 0 מודלים מהספק/);
    await act(async () => finish(veniceModels));
    expect(screen.getByText(/נטענו 0 מודלים מהספק/)).toBeInTheDocument();
    expect(screen.queryByText(/נטענו 1 מודלים/)).toBeNull();
  });

  it('warns under a field whose model the app would never call there, and says why for each case', async () => {
    await openSettings();
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'payperq');
    await userEvent.type(screen.getByLabelText('מודל למצב "שיחה"'), 'perplexity/sonar');
    expect(screen.getByLabelText('מודל למצב "שיחה"')).toHaveAccessibleDescription(/מחפש ברשת בכל הודעה.*המצב הזה לא זמין לה/);
    await userEvent.type(screen.getByLabelText('מודל למצב "חיפוש"'), 'perplexity/sonar');
    expect(screen.getByLabelText('מודל למצב "חיפוש"')).not.toHaveAccessibleDescription(/מחפש ברשת בכל הודעה/);
    await userEvent.type(screen.getByLabelText('מודל למצב "חשבון"'), 'auto');
    expect(screen.getByLabelText('מודל למצב "חשבון"')).toHaveAccessibleDescription(/auto בוחר בכל פעם מודל אחר/);
    await userEvent.type(screen.getByLabelText('מודל לתמונות ולקבצים שהיא מצרפת'), 'perplexity/sonar');
    expect(screen.getByLabelText('מודל לתמונות ולקבצים שהיא מצרפת')).toHaveAccessibleDescription(/היא לא יכולה לצרף קבצים עד שבוחרים מודל אחר/);
  });

  it("warns under a field whose name isn't a model's call name, which the app never calls", async () => {
    await openSettings();
    await userEvent.type(screen.getByLabelText('מודל למצב "שיחה"'), 'model a');
    expect(screen.getByLabelText('מודל למצב "שיחה"')).toHaveAccessibleDescription(/זה לא שם של מודל.*המצב הזה לא זמין לה עד שמתקנים את השם או בוחרים מודל אחר/);
    await userEvent.type(screen.getByLabelText('מודל למצב "חשבון"'), 'מודל');
    expect(screen.getByLabelText('מודל למצב "חשבון"')).toHaveAccessibleDescription(/זה לא שם של מודל/);
    await userEvent.type(screen.getByLabelText('מודל למצב "חיפוש"'), 'openrouter/auto\u200b');
    expect(screen.getByLabelText('מודל למצב "חיפוש"')).toHaveAccessibleDescription(/זה לא שם של מודל/);
    await userEvent.type(screen.getByLabelText('מודל לתמונות ולקבצים שהיא מצרפת'), 'vision model');
    expect(screen.getByLabelText('מודל לתמונות ולקבצים שהיא מצרפת')).toHaveAccessibleDescription(/זה לא שם של מודל.*היא לא יכולה לצרף קבצים עד שמתקנים את השם/);
    // A bad name in the tools field gets only this warning, not the function-calling hint too.
    await userEvent.type(screen.getByLabelText('מודל למצב "כלים"'), 'tool model');
    expect(screen.getByLabelText('מודל למצב "כלים"')).toHaveAccessibleDescription(/זה לא שם של מודל/);
    expect(screen.queryByText(/לא מסמן את המודל הזה כיודע להפעיל כלים/)).toBeNull();
  });

  it('trims a name before judging it: spaces around a good name bring no warning', async () => {
    await openSettings();
    await userEvent.type(screen.getByLabelText('מודל למצב "שיחה"'), ' model-a ');
    expect(screen.getByLabelText('מודל למצב "שיחה"')).not.toHaveAccessibleDescription(/זה לא שם של מודל/);
  });

  it("says PayPerQ's receipt is shown in a parent's own use, and is PayPerQ's word", async () => {
    await openSettings();
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'payperq');
    expect(await screen.findByText(/לפני כל הודעה ל-PayPerQ האפליקציה בודקת בטלפון את הסביבה המוגנת של PayPerQ/)).toHaveTextContent('אם הבדיקה לא עוברת, ההודעה לא נשלחת בכלל.');
    expect(screen.getByText(/לפני כל הודעה ל-PayPerQ/)).toHaveTextContent('בתוך הסביבה ההודעה נפתחת ועוברת לספק של המודל, שרואה אותה');
    expect(screen.getByText(/לפני כל הודעה ל-PayPerQ/)).toHaveTextContent('מסומנת "מוצפן עד PayPerQ"');
    expect(await screen.findByText(/במצב הורים, הכפתור "הקבלה של PayPerQ" מתחת לתשובה מראה אותה/)).toHaveTextContent('עם כל הודעה נשלח מזהה אקראי (שלא אומר עליה כלום). קבלה שמגיעה בתוך התשובה המוצפנת ומחזירה אותו נכתבה, לפי הקוד של PayPerQ, בתוך הסביבה שהאפליקציה בדקה ודווקא לבקשה הזו; בלי המזהה אין לדעת מי כתב אותה, כי הסביבה מעבירה בתוך התשובה גם שורות מהספק של המודל. החלון אומר מה מהשניים. את החתימה על הקבלה האפליקציה לא בודקת. הקבלה לא נכנסת לגיבוי.');
  });

  it('means no limit when the daily limit is left empty, and refuses a limit of zero', async () => {
    const { phone } = await openSettings({ settings: { provider: 'venice', models: { chat: '', search: '', math: '', draw: '', tools: '' }, systemPrompt: '', childName: '', dailyLimit: 30 } });
    const limit = screen.getByLabelText('מספר הודעות מרבי ביום');
    await userEvent.clear(limit);
    await userEvent.type(limit, '0');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    const error = screen.getByText('מספר ההודעות ביום צריך להיות בין 1 ל-1000, או ריק ללא הגבלה.');
    // Shown and read with the field, which takes focus; the bar says what kept it from saving.
    expect(limit).toHaveAttribute('aria-invalid', 'true');
    expect(limit).toHaveAttribute('aria-describedby', error.id);
    expect(limit).toHaveFocus();
    expect(screen.getByText('לא נשמר: צריך לתקן את מספר ההודעות ביום.')).toBeInTheDocument();
    expect(phone.settings.dailyLimit).toBe(30);

    await userEvent.clear(limit);
    expect(limit).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText(/מספר ההודעות ביום צריך להיות/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.dailyLimit).toBeNull();
  });

  it('says so when the phone refuses to save', async () => {
    const { phone } = await openSettings();
    phone.refuses = true;
    await userEvent.type(screen.getByLabelText('מפתח API'), 'sk-new');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(screen.getByText('לא נשמר. ייתכן שהאחסון בדפדפן חסום או מלא.')).toBeInTheDocument();
    // The typed key stays so the parent doesn't have to paste it again.
    expect((screen.getByLabelText('מפתח API') as HTMLInputElement).value).toBe('sk-new');
  });

  it('tells the parent what leaves the phone and what does not', async () => {
    await openSettings();
    expect(screen.getByText('מוצג רק בברכת הפתיחה. לא נשלח לספק.')).toBeInTheDocument();
    expect(screen.getByText(/נשלחות לספק עם כל הודעה, אחרי הנחיות הבטיחות המובנות/)).toBeInTheDocument();
    expect(screen.getByText(/המפתח נשמר רק באייפון הזה/)).toBeInTheDocument();
  });
});

describe('the two system prompts', () => {
  const KID = 'KID-ONLY words for her';
  const ADULT = 'ADULT-ONLY words for a parent';
  const both = { provider: 'venice' as const, models: { chat: 'm', search: '', math: '', draw: '', tools: '' }, systemPrompt: KID, parentSystemPrompt: ADULT, childName: '', dailyLimit: null };
  const picker = () => screen.getByLabelText('למי ההנחיות שבתיבה') as HTMLSelectElement;
  const textBox = () => screen.getByLabelText('הנחיות מערכת (System prompt)') as HTMLTextAreaElement;
  const childBox = () => screen.getByRole('checkbox', { name: 'האפליקציה בשימוש של ילדה' }) as HTMLInputElement;
  const save = () => userEvent.click(screen.getByRole('button', { name: 'שמירה' }));

  it("offers her text and a parent's in one list, shows one of them in one text box, and says where each one goes", async () => {
    await openSettings({ settings: both });
    expect(Array.from(picker().options).map((option) => [option.value, option.textContent])).toEqual([
      ['child', 'לילדה'],
      ['parent', 'להורים (מצב הורים)'],
    ]);
    // On a child's phone the box starts on her text.
    expect(picker().value).toBe('child');
    expect(textBox().value).toBe(KID);
    expect(screen.getAllByLabelText('הנחיות מערכת (System prompt)')).toHaveLength(1);
    expect(screen.getByText(/ההנחיות לילדה: נשלחות לספק עם כל הודעה, אחרי הנחיות הבטיחות המובנות, רק כשהאפליקציה בשימוש של ילדה\. במצב הורים הן לא נשלחות/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(ADULT);

    await userEvent.selectOptions(picker(), 'parent');
    expect(textBox().value).toBe(ADULT);
    expect(textBox().maxLength).toBe(4000);
    expect(screen.getAllByLabelText('הנחיות מערכת (System prompt)')).toHaveLength(1);
    expect(screen.getByText(/ההנחיות להורים: נשלחות לספק רק במצב הורים/)).toBeInTheDocument();
    expect(screen.getByText(/הן אף פעם לא נשלחות עם הודעה שלה/)).toBeInTheDocument();
    expect(screen.queryByText(/ההנחיות לילדה: נשלחות לספק/)).not.toBeInTheDocument();
    expect(textBox().value).not.toContain('KID-ONLY');
  });

  it("starts on a parent's text on a phone that is in a parent's own use", async () => {
    await openSettings({ settings: { ...both, parentUse: true } });
    expect(picker().value).toBe('parent');
    expect(textBox().value).toBe(ADULT);
    await userEvent.selectOptions(picker(), 'child');
    expect(textBox().value).toBe(KID);
  });

  it('changes only the text that is chosen, and saves both, each in its own field', async () => {
    const { phone } = await openSettings({ settings: both });
    await userEvent.clear(textBox());
    await userEvent.type(textBox(), 'New words for her.');
    await userEvent.selectOptions(picker(), 'parent');
    // The other text is as it was saved.
    expect(textBox().value).toBe(ADULT);
    await userEvent.type(textBox(), ' And more.');
    // Going back and forth loses nothing that was typed.
    await userEvent.selectOptions(picker(), 'child');
    expect(textBox().value).toBe('New words for her.');
    await userEvent.selectOptions(picker(), 'parent');
    expect(textBox().value).toBe(`${ADULT} And more.`);
    // Nothing reached the phone before "save".
    expect(phone.settings).toEqual(both);
    await save();
    expect(screen.getByText('נשמר.')).toBeInTheDocument();
    expect(phone.settings.systemPrompt).toBe('New words for her.');
    expect(phone.settings.parentSystemPrompt).toBe(`${ADULT} And more.`);
  });

  it("writes a parent's text on a phone that had only hers, and leaves hers as it was", async () => {
    const { phone } = await openSettings({ settings: { ...both, parentSystemPrompt: undefined } });
    await userEvent.selectOptions(picker(), 'parent');
    expect(textBox().value).toBe('');
    await userEvent.type(textBox(), 'Be brief.');
    await save();
    expect(phone.settings.systemPrompt).toBe(KID);
    expect(phone.settings.parentSystemPrompt).toBe('Be brief.');
  });

  it("saves no field for a parent's text that was emptied, and leaves hers as it was", async () => {
    const { phone } = await openSettings({ settings: both });
    await userEvent.selectOptions(picker(), 'parent');
    await userEvent.clear(textBox());
    await save();
    expect(phone.settings.parentSystemPrompt).toBeUndefined();
    expect(JSON.stringify(phone.settings)).not.toContain('parentSystemPrompt');
    expect(phone.settings.systemPrompt).toBe(KID);

    // Emptying hers leaves a parent's as it was.
    await userEvent.selectOptions(picker(), 'child');
    await userEvent.clear(textBox());
    await userEvent.selectOptions(picker(), 'parent');
    await userEvent.type(textBox(), ADULT);
    await save();
    expect(phone.settings.systemPrompt).toBe('');
    expect(phone.settings.parentSystemPrompt).toBe(ADULT);
  });

  it('moves no text from one field to the other when the app changes hands', async () => {
    const { phone } = await openSettings({ settings: both });
    await userEvent.click(childBox());
    expect(childBox().checked).toBe(false);
    // The text box stays on the text that was chosen; the switch does not choose for the parent.
    expect(picker().value).toBe('child');
    expect(textBox().value).toBe(KID);
    expect(screen.getByText(/נשלחות רק ההנחיות שכתבת להורים \(למטה\) והתאריך של היום/)).toBeInTheDocument();
    expect(screen.getByText(/ההנחיות שכתבת לילדה לא נשלחות במצב הזה/)).toBeInTheDocument();
    await save();
    expect(phone.settings).toMatchObject({ parentUse: true, systemPrompt: KID, parentSystemPrompt: ADULT });

    await userEvent.click(childBox());
    await save();
    expect(phone.settings.parentUse).toBeUndefined();
    expect(phone.settings).toMatchObject({ systemPrompt: KID, parentSystemPrompt: ADULT });
  });

  it('tells the parent of a child\'s phone that her text goes after the built-in lines, and a parent\'s does not go', async () => {
    await openSettings({ settings: both });
    expect(screen.getByText(/ואחריהן ההנחיות שכתבת לילדה\. בלי סימון אלה ואלה לא נשלחות/)).toBeInTheDocument();
    expect(screen.getByText(/יש שתי הנחיות מערכת נפרדות, אחת לילדה ואחת להורים/)).toBeInTheDocument();
  });
});

describe('who uses the app', () => {
  const box = () => screen.getByRole('checkbox', { name: 'האפליקציה בשימוש של ילדה' }) as HTMLInputElement;
  const save = () => userEvent.click(screen.getByRole('button', { name: 'שמירה' }));

  it("is a child on a phone where nothing else was saved, and saving keeps it that way", async () => {
    const { phone } = await openSettings();
    expect(box().checked).toBe(true);
    expect(screen.getByText(/מסומן: עם כל הודעה נשלחות לספק הנחיות הבטיחות המובנות לילדים/)).toBeInTheDocument();
    expect(screen.queryByText(/המודל עונה כמו למבוגר/)).not.toBeInTheDocument();
    await save();
    expect(phone.settings.parentUse).toBeUndefined();
  });

  it('sits at the top of the settings, before the connection', async () => {
    await openSettings();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(headings.slice(0, 2)).toEqual(['מי משתמש באפליקציה', 'חיבור']);
  });

  it('warns as soon as it is unticked, and saves the parent\'s own use at once, without "save"', async () => {
    const { phone } = await openSettings();
    await userEvent.click(box());
    expect(box().checked).toBe(false);
    expect(screen.getByText(/הנחיות הבטיחות לילדים לא נשלחות, והמודל עונה כמו למבוגר/)).toBeInTheDocument();
    expect(screen.getByText(/חשוב לסמן אותה\s+לפני שהאייפון חוזר לילדה\. התיבה נשמרת מיד/)).toBeInTheDocument();
    // The parent is told what else goes, where these chats are kept and shown, and that it doesn't end by itself.
    expect(screen.getByText(/ובחיפוש או עם קובץ מצורף גם השורות הקבועות שמופיעות ברשימה למטה/)).toBeInTheDocument();
    expect(screen.getByText(/שיחות במצב הזה נשמרות באייפון, מסומנות "הורים" ומוצגות רק במצב הזה:\s+הן לא מופיעות ברשימת השיחות שלה/)).toBeInTheDocument();
    expect(screen.getByText(/מה שנכתב כאן בתוך שיחה שלה לא נשמר \(רק קריאות לכלים נרשמות, בכרטיס "מה נשלח לכלים"\)\. "מחיקת כל השיחות" מוחקת גם אותן/)).toBeInTheDocument();
    expect(screen.getByText(/המצב הזה לא מסתיים מעצמו/)).toBeInTheDocument();
    expect(screen.getByText(/מגבלת ההודעות היומית חלה גם כאן/)).toBeInTheDocument();
    // Saved already, and said so next to the box.
    expect(phone.settings.parentUse).toBe(true);
    expect(screen.getByText('נשמר: מצב הורים.')).toBeInTheDocument();
  });

  it("shows a saved parent's own use, and goes back to a child as soon as it is ticked again", async () => {
    const { phone } = await openSettings({
      settings: { provider: 'venice', models: { chat: 'm', search: '', math: '', draw: '', tools: '' }, systemPrompt: '', childName: '', dailyLimit: null, parentUse: true },
    });
    expect(box().checked).toBe(false);
    expect(screen.getByText(/המודל עונה כמו למבוגר/)).toBeInTheDocument();
    await userEvent.click(box());
    expect(box().checked).toBe(true);
    expect(phone.settings.parentUse).toBeUndefined();
    expect(JSON.stringify(phone.settings)).not.toContain('parentUse');
    expect(screen.getByText('נשמר: האפליקציה בשימוש של ילדה.')).toBeInTheDocument();
  });

  it('saves only who uses the app: nothing else typed on the screen goes with it', async () => {
    const saved = { provider: 'venice' as const, models: { chat: 'm', search: '', math: '', draw: '', tools: '' }, systemPrompt: 'Be kind.', childName: '', dailyLimit: 5 };
    const { phone } = await openSettings({ settings: saved });
    await userEvent.type(screen.getByLabelText('שם הילדה'), 'נועה');
    // A daily limit that "save" would refuse does not stop the switch.
    await userEvent.clear(screen.getByLabelText('מספר הודעות מרבי ביום'));
    await userEvent.type(screen.getByLabelText('מספר הודעות מרבי ביום'), '0');
    await userEvent.type(screen.getByLabelText('מפתח API'), KEY);
    await userEvent.click(box());
    expect(phone.settings).toEqual({ ...saved, parentUse: true });
    expect(phone.apiKey).toBe('');
    // The rest stays on the screen, to be saved or not.
    expect((screen.getByLabelText('שם הילדה') as HTMLInputElement).value).toBe('נועה');
    await userEvent.click(box());
    expect(phone.settings).toEqual(saved);
  });

  it('says when the phone refused to save it, and leaves the box as it was', async () => {
    const { phone } = await openSettings();
    phone.refuses = true;
    await userEvent.click(box());
    expect(box().checked).toBe(true);
    expect(screen.getByText('לא נשמר. ייתכן שהאחסון בדפדפן חסום או מלא.')).toBeInTheDocument();
    expect(phone.settings.parentUse).toBeUndefined();
  });

  it('keeps what the switch saved when "save" is pressed afterwards', async () => {
    const { phone } = await openSettings();
    await userEvent.click(box());
    await userEvent.type(screen.getByLabelText('שם הילדה'), 'נועה');
    await save();
    expect(phone.settings).toMatchObject({ parentUse: true, childName: 'נועה' });
  });

  it('shows the built-in instructions word for word, as they are sent', async () => {
    await openSettings();
    expect(screen.getByText('הנחיות הבטיחות המובנות, כפי שהן נשלחות')).toBeInTheDocument();
    // Everything the app itself adds, for a child and in a parent's own use: nothing is sent that isn't shown here.
    for (const lines of [BASELINE_PROMPT, SEARCH_BASELINE, FILE_BASELINE, IMAGE_BASELINE, SEARCH_BASELINE_PARENT, FILE_BASELINE_PARENT]) {
      const shown = screen.getByText(lines);
      expect(shown).toHaveAttribute('dir', 'ltr');
      expect(shown.closest('details')).not.toBeNull();
    }
    // The date line changes every day; it is shown as it would be sent now.
    expect(screen.getByText((text) => /^The time in Israel now is \d{2}:\d{2} \(24-hour clock\)\. /.test(text) && text.endsWith(TIME_LINE_RULE))).toBeInTheDocument();
    const date = screen.getByText((text) => /^Today is \w+, \d{1,2} \w+ \d{4} \(day \d{1,2}, month \d{1,2}, year \d{4}\), Israel time\. /.test(text) && text.endsWith(DATE_LINE_RULE));
    expect(date).toHaveAttribute('dir', 'ltr');
    expect(date.closest('details')).not.toBeNull();
  });

  it('is not on the screen before the code is entered', () => {
    open({ pin: '2468' });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText(BASELINE_PROMPT)).not.toBeInTheDocument();
  });
});

describe('data on the phone', () => {
  it("shows today's count and resets it", async () => {
    const { phone } = await openSettings({ sent: 12 });
    expect(screen.getByText('נשלחו היום: 12 הודעות.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'איפוס הספירה של היום' }));
    expect(screen.getByText('נשלחו היום: 0 הודעות.')).toBeInTheDocument();
    expect(phone.sent).toBe(0);
  });

  it('offers backup only behind the code', async () => {
    open({ pin: '2468' });
    expect(screen.queryByRole('heading', { name: 'גיבוי השיחות' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'הכנת קובץ גיבוי' })).toBeNull();

    await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    expect(await screen.findByRole('heading', { name: 'גיבוי השיחות' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ייבוא מקובץ גיבוי' })).toBeInTheDocument();
  });

  it('deletes every chat only after the parent confirms', async () => {
    const { phone, onChatsDeleted } = await openSettings();
    await userEvent.click(screen.getByRole('button', { name: 'מחיקת כל השיחות' }));
    expect(phone.chatsDeleted).toBe(0);

    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(phone.chatsDeleted).toBe(0);

    await userEvent.click(screen.getByRole('button', { name: 'מחיקת כל השיחות' }));
    await userEvent.click(screen.getByRole('button', { name: 'כן, למחוק הכול' }));
    expect(await screen.findByText('כל השיחות, הערות הזיכרון והרישום של מה שנשלח לכלים נמחקו מהאייפון.')).toBeInTheDocument();
    expect(phone.chatsDeleted).toBe(1);
    expect(onChatsDeleted).toHaveBeenCalledTimes(1);
  });

  it('says so when the deletion fails, and leaves the chat on the screen', async () => {
    const { phone, onChatsDeleted } = await openSettings();
    phone.refuses = true;
    await userEvent.click(screen.getByRole('button', { name: 'מחיקת כל השיחות' }));
    await userEvent.click(screen.getByRole('button', { name: 'כן, למחוק הכול' }));
    expect(await screen.findByText('המחיקה לא הצליחה. כדאי לנסות שוב.')).toBeInTheDocument();
    expect(onChatsDeleted).not.toHaveBeenCalled();
  });
});

describe('the version line', () => {
  const SHA = '0123456789abcdef0123456789abcdef01234567';
  const link = () => screen.getByRole('link', { name: 'GitHub' });

  it('shows the short commit and when it was made, left to right, and links to that commit outside the app', async () => {
    await openSettings();
    const label = screen.getByText('0123456');
    expect(label.tagName).toBe('BDI');
    expect(label).toHaveAttribute('dir', 'ltr');
    const when = new Intl.DateTimeFormat('he-IL', { dateStyle: 'short', timeStyle: 'short' }).format(new Date('2026-11-12T14:05:00+02:00'));
    expect(screen.getByText(when)).toHaveAttribute('dir', 'ltr');

    expect(link()).toHaveAttribute('href', `https://github.com/castroi/kid-llm/commit/${SHA}`);
    expect(link()).toHaveAttribute('target', '_blank');
    expect(link()).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link()).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  it('says "dev" with no date, and links to the repository, for a build that does not know its commit', async () => {
    await openSettings({ version: appVersion('', '') });
    expect(screen.getByText('dev')).toBeInTheDocument();
    expect(screen.getByText('dev').closest('p')).toHaveTextContent(/^גרסה dev$/);
    expect(link()).toHaveAttribute('href', 'https://github.com/castroi/kid-llm');
  });

  it('is not shown before the code is entered: she gets no link out of the app', () => {
    open({ pin: '2468' });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByText('0123456')).not.toBeInTheDocument();
  });

  it('is not shown while a first code is being chosen either', () => {
    open();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('the model picker', () => {
  function model(id: string, extra: Partial<ModelInfo> = {}): ModelInfo {
    return { id, name: id, kind: 'text', privacy: 'private', uncensored: false, tee: false, e2ee: false, webSearch: false, vision: false, functionCalling: false, maxImages: 1, price: null, ...extra };
  }
  const MODELS: ModelInfo[] = [
    model('deepseek-v4-1-flash', { name: 'DeepSeek V4.1 Flash', privacy: 'anonymized', tee: true, e2ee: true, price: { min: 0.03, max: 1.25 } }),
    model('llama-3.3-70b', { name: 'Llama 3.3 70B', webSearch: true, price: { min: 0.6, max: 0.6 } }),
    model('qwen3-vl', { name: 'Qwen 3 VL', vision: true, maxImages: 10 }),
    model('wild-model', { name: 'Wild Model', uncensored: true, webSearch: true, vision: true }),
    model('paint-model', { name: 'Paint Model', kind: 'image' }),
  ];
  const CHAT = 'מודל למצב "שיחה"';
  const FILES = 'מודל לתמונות ולקבצים שהיא מצרפת';
  // Its name says what it does now, as its words do: pick from the list, or close it.
  const listButton = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label}: (בחירה מהרשימה|סגירת הרשימה)$`) });
  const filterBox = (label: string) => screen.getByLabelText(`${label}: סינון לפי שם`);
  const offered = () => Array.from(document.querySelectorAll('.model-option .model-id')).map((el) => el.textContent);
  const loaded = (count: number) => screen.findByText(new RegExp(`נטענו ${count} מודלים מהספק`));

  async function openWithList(initial: Partial<FakePhone> = {}) {
    const opened = await openSettings({ apiKey: KEY, models: MODELS, ...initial });
    await loaded((initial.models ?? MODELS).length);
    return opened;
  }

  it("asks the provider for its models with the saved key as the settings open, and never before the code", async () => {
    const { phone } = open({ pin: '2468', apiKey: KEY, models: MODELS });
    expect(phone.listedWith).toEqual([]);
    await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    await loaded(5);
    // '' = the saved key, which the screen never holds.
    expect(new Set(phone.listedWith)).toEqual(new Set(['']));
    // The tag names sit in their own <bdi>, so the paragraph is found by its Hebrew and checked whole.
    const tags = screen.getByText(/הספק לא שומר דבר\./);
    expect(tags).toHaveTextContent(/Private: הספק לא שומר דבר\. Anonymized: החברה של המודל רואה את הטקסט, אבל לא מי שלח אותו/);
    expect(tags).toHaveTextContent(/TEE: המודל רץ בסביבה מוגנת בחומרה, אבל הטקסט מגיע לספק כמו שהוא/);
  });

  it('asks for nothing without a key: the name is typed by hand, as before', async () => {
    const { phone } = await openSettings({ models: MODELS });
    expect(screen.getByText(/בלי הרשימה מקלידים את שם המודל/)).toBeInTheDocument();
    expect(phone.listedWith).toEqual([]);
    expect(screen.queryByRole('button', { name: `${CHAT}: בחירה מהרשימה` })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'טעינת רשימת המודלים' }));
    expect(screen.getByText(/רשימת המודלים לא נטענה: צריך להזין מפתח קודם\./)).toBeInTheDocument();
    expect(phone.listedWith).toEqual([]);

    await userEvent.type(screen.getByLabelText(CHAT), 'typed-model');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.models.chat).toBe('typed-model');
  });

  it('loads the list with a key that was typed but not saved yet', async () => {
    const { phone } = await openSettings({ models: MODELS });
    await userEvent.type(screen.getByLabelText('מפתח API'), 'sk-new');
    await userEvent.click(screen.getByRole('button', { name: 'טעינת רשימת המודלים' }));
    await loaded(5);
    expect(phone.listedWith).toEqual(['sk-new']);
    expect(phone.apiKey).toBe('');
  });

  it('narrows the list as a name is typed, and puts the picked model in the field', async () => {
    const { phone } = await openWithList();
    expect(listButton(CHAT)).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(listButton(CHAT));
    expect(listButton(CHAT)).toHaveAttribute('aria-expanded', 'true');
    expect(offered()).toEqual(['deepseek-v4-1-flash', 'llama-3.3-70b', 'qwen3-vl']);

    await userEvent.type(filterBox(CHAT), 'deep FLASH');
    expect(offered()).toEqual(['deepseek-v4-1-flash']);
    await userEvent.click(screen.getByRole('button', { name: /deepseek-v4-1-flash/ }));

    expect(screen.getByLabelText(CHAT)).toHaveValue('deepseek-v4-1-flash');
    // The list closes; the chosen model stays described under the field.
    expect(offered()).toEqual([]);
    expect(screen.getByText('DeepSeek V4.1 Flash')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.models.chat).toBe('deepseek-v4-1-flash');
    expect(phone.settings.uncensored).toBeUndefined();
  });

  it('saves how many pictures the model for files reads, from the list, and keeps it only for that model', async () => {
    const { phone } = await openWithList();
    await userEvent.click(listButton(FILES));
    await userEvent.click(screen.getByRole('button', { name: /qwen3-vl/ }));
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings).toMatchObject({ fileModel: 'qwen3-vl', fileModelImages: 10 });

    // Another model typed by hand, which the list doesn't know: the number is not carried over to it.
    await userEvent.clear(screen.getByLabelText(FILES));
    await userEvent.type(screen.getByLabelText(FILES), 'other-reader');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.fileModel).toBe('other-reader');
    expect(phone.settings.fileModelImages).toBeUndefined();
  });

  it("shows each model's tags and its price for a million tokens, left to right", async () => {
    await openWithList();
    await userEvent.click(listButton(CHAT));
    const deep = screen.getByRole('button', { name: /deepseek-v4-1-flash/ });
    expect(deep).toHaveAttribute('dir', 'ltr');
    expect(deep).toHaveTextContent('Anonymized');
    expect(deep).toHaveTextContent('TEE');
    expect(deep).toHaveTextContent('E2EE');
    expect(deep).toHaveTextContent('USD 0.03-1.25 / 1M');
    expect(deep).not.toHaveTextContent('Private');
    const llama = screen.getByRole('button', { name: /llama-3\.3-70b/ });
    expect(llama).toHaveTextContent('Private');
    expect(llama).toHaveTextContent('USD 0.60 / 1M');
    expect(llama).not.toHaveTextContent('TEE');
    // No price from the provider: none is made up.
    expect(screen.getByRole('button', { name: /qwen3-vl/ })).not.toHaveTextContent('USD');
  });

  it('offers each field only the models that fit it', async () => {
    await openWithList();
    await userEvent.click(listButton('מודל למצב "חיפוש"'));
    expect(offered()).toEqual(['llama-3.3-70b']);
    await userEvent.click(listButton('מודל למצב "חיפוש"'));
    await userEvent.click(listButton('מודל למצב "ציור"'));
    expect(offered()).toEqual(['paint-model']);
    await userEvent.click(listButton('מודל למצב "ציור"'));
    await userEvent.click(listButton(FILES));
    expect(offered()).toEqual(['qwen3-vl']);
    await userEvent.click(screen.getByRole('button', { name: /qwen3-vl/ }));
    expect(screen.getByLabelText(FILES)).toHaveValue('qwen3-vl');
  });

  it('says so when nothing fits what was typed', async () => {
    await openWithList();
    await userEvent.click(listButton(CHAT));
    await userEvent.type(filterBox(CHAT), 'no-such-model');
    expect(offered()).toEqual([]);
    expect(screen.getByText('אין מודל מתאים.')).toBeInTheDocument();
  });

  it('shows a long list a part at a time', async () => {
    const many = Array.from({ length: MAX_SHOWN_MODELS + 5 }, (_, n) => model(`model-${n}`));
    await openWithList({ models: many });
    await userEvent.click(listButton(CHAT));
    expect(offered()).toHaveLength(MAX_SHOWN_MODELS);
    expect(screen.getByText(`מוצגים ${MAX_SHOWN_MODELS} מתוך ${MAX_SHOWN_MODELS + 5}. הקלדה מצמצמת את הרשימה.`)).toBeInTheDocument();
  });

  it("offers uncensored models only in a parent's own use, and saves that the chosen one is uncensored", async () => {
    const { phone } = await openWithList();
    await userEvent.click(listButton(CHAT));
    expect(offered()).not.toContain('wild-model');

    await userEvent.click(screen.getByRole('checkbox', { name: 'האפליקציה בשימוש של ילדה' }));
    expect(offered()).toContain('wild-model');
    const wild = screen.getByRole('button', { name: /wild-model/ });
    expect(wild).toHaveTextContent('Uncensored');
    await userEvent.click(wild);
    expect(screen.queryByText(/מודל לא מצונזר: הוא עונה רק כשהתיבה/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));

    expect(screen.getByText('נשמר.')).toBeInTheDocument();
    expect(phone.settings).toMatchObject({ parentUse: true, uncensored: ['wild-model'] });
    expect(phone.settings.models.chat).toBe('wild-model');
  });

  it('warns that an uncensored model will not answer once the phone is set for a child again', async () => {
    const { phone } = await openWithList({
      settings: { provider: 'venice', models: { chat: 'wild-model', search: '', math: 'llama-3.3-70b', draw: '', tools: '' }, fileModel: 'wild-model', systemPrompt: '', childName: '', dailyLimit: null, parentUse: true, uncensored: ['wild-model'] },
    });
    expect(screen.queryByText(/מודל לא מצונזר: הוא עונה רק כשהתיבה/)).toBeNull();

    await userEvent.click(screen.getByRole('checkbox', { name: 'האפליקציה בשימוש של ילדה' }));
    const warnings = screen.getAllByText(/מודל לא מצונזר: הוא עונה רק כשהתיבה "האפליקציה בשימוש של ילדה" לא מסומנת/);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toHaveTextContent('המצב הזה לא זמין לה');
    expect(warnings[1]).toHaveTextContent('היא לא יכולה לצרף קבצים');
    // The switch says it too, as it saves.
    expect(screen.getByText('נשמר: האפליקציה בשימוש של ילדה. מודל לא מצונזר שנבחר לא יענה לה.')).toBeInTheDocument();
    expect(phone.settings.parentUse).toBeUndefined();
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));

    expect(screen.getByText('נשמר. מודל לא מצונזר לא עונה כשהאפליקציה בשימוש של ילדה.')).toBeInTheDocument();
    expect(phone.settings.parentUse).toBeUndefined();
    // The mark is kept, once: it is what stops the model from answering her.
    expect(phone.settings.uncensored).toEqual(['wild-model']);
  });

  it('knows a hand-typed uncensored model by its name, with no list at all', async () => {
    const { phone } = await openSettings();
    await userEvent.type(screen.getByLabelText(CHAT), 'venice-uncensored');
    expect(screen.getByText(/מודל לא מצונזר: הוא עונה רק כשהתיבה/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.uncensored).toEqual(['venice-uncensored']);
  });

  it("keeps a saved mark for a model the list does not know, and drops it when the list says the model is ordinary", async () => {
    const saved = { provider: 'venice' as const, models: { chat: 'gone-model', search: '', math: 'llama-3.3-70b', draw: '', tools: '' }, systemPrompt: '', childName: '', dailyLimit: null, uncensored: ['gone-model', 'llama-3.3-70b'] };
    const { phone } = await openWithList({ settings: saved });
    expect(screen.getAllByText(/מודל לא מצונזר: הוא עונה רק כשהתיבה/)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.uncensored).toEqual(['gone-model']);
  });

  it("saves that a chosen model is end-to-end encrypted, by the provider's tag", async () => {
    const { phone } = await openWithList();
    await userEvent.click(listButton(CHAT));
    const tagged = screen.getByRole('button', { name: /deepseek-v4-1-flash/ });
    expect(tagged).toHaveTextContent('E2EE');
    await userEvent.click(tagged);
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.models.chat).toBe('deepseek-v4-1-flash');
    expect(phone.settings.e2ee).toEqual(['deepseek-v4-1-flash']);
  });

  it("shows a zero data retention model as ZDR, never Private, and saves the provider's tag with it", async () => {
    const zdrList = [...MODELS, model('ppq-zdr', { privacy: 'zdr' })];
    const { phone } = await openWithList({ models: zdrList });
    await userEvent.click(listButton(CHAT));
    const tagged = screen.getByRole('button', { name: /ppq-zdr/ });
    // What VoiceOver says: the tag is part of the option's name, in English.
    expect(tagged).toHaveAccessibleName(/ppq-zdr.*ZDR/);
    expect(tagged).not.toHaveAccessibleName(/Private/);
    expect(tagged.querySelector('.model-tags')).toHaveAttribute('lang', 'en');
    expect(screen.getByRole('button', { name: /llama-3\.3-70b/ })).not.toHaveTextContent('ZDR');
    await userEvent.click(tagged);
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.models.chat).toBe('ppq-zdr');
    expect(phone.settings.zdr).toEqual(['ppq-zdr']);
  });

  it("warns under PayPerQ's search field when a ZDR model may be Claude Opus 4.8, which the app never sends with search", async () => {
    const opus = model('anthropic/claude-opus-4.8', { privacy: 'zdr', webSearch: true });
    const settings = { provider: 'payperq' as const, models: { chat: '', search: '', math: '', draw: '', tools: '' }, systemPrompt: '', childName: '', dailyLimit: null };
    await openWithList({ settings, models: [...MODELS, opus] });
    await userEvent.type(screen.getByLabelText('מודל למצב "חיפוש"'), 'anthropic/claude-opus-4.8');
    expect(screen.getByLabelText('מודל למצב "חיפוש"')).toHaveAccessibleDescription(/לא מקיימת ZDR עבור Claude Opus 4.8.*המצב הזה לא זמין לה/);
    // In chat no search goes, so no warning.
    await userEvent.type(screen.getByLabelText(CHAT), 'anthropic/claude-opus-4.8');
    expect(screen.getByLabelText(CHAT)).not.toHaveAccessibleDescription(/לא מקיימת ZDR/);
  });

  it('warns while a saved PayPerQ model the list tags ZDR has no tag saved with it, until it is saved', async () => {
    const tagged = model('ppq-zdr', { privacy: 'zdr' });
    const settings = { provider: 'payperq' as const, models: { chat: 'ppq-zdr', search: '', math: '', draw: '', tools: '' }, systemPrompt: '', childName: '', dailyLimit: null };
    const { phone } = await openWithList({ settings, models: [...MODELS, tagged] });
    // The hint names the model, its field points to it, and the list's status line says to look.
    const hint = screen.getByText(/התיוג עוד לא נשמר/);
    expect(hint).toHaveTextContent(/יש תיוג ZDR ל-ppq-zdr, אבל.*ההודעות אליו נשלחות/);
    expect(screen.getByLabelText(CHAT)).toHaveAccessibleDescription(/התיוג עוד לא נשמר/);
    expect(screen.getByLabelText('מודל למצב "חיפוש"')).not.toHaveAccessibleDescription(/התיוג עוד לא נשמר/);
    expect(screen.getByText(/נטענו 6 מודלים/)).toHaveTextContent(/יש מודל שצריך לשמור שוב/);
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.zdr).toEqual(['ppq-zdr']);
    expect(screen.queryByText(/התיוג עוד לא נשמר/)).toBeNull();
    expect(screen.getByText(/נטענו 6 מודלים/)).not.toHaveTextContent(/יש מודל שצריך לשמור שוב/);
  });

  it('names every saved model that lacks the ZDR tag, in the plural when there are several', async () => {
    const settings = { provider: 'payperq' as const, models: { chat: 'ppq-zdr', search: '', math: 'ppq-zdr-2', draw: '', tools: '' }, systemPrompt: '', childName: '', dailyLimit: null };
    await openWithList({ settings, models: [...MODELS, model('ppq-zdr', { privacy: 'zdr' }), model('ppq-zdr-2', { privacy: 'zdr' })] });
    expect(screen.getByText(/התיוג עוד לא נשמר/)).toHaveTextContent(/ל-ppq-zdr, ppq-zdr-2, אבל.*ההודעות אליהם נשלחות/);
    expect(screen.getByText(/נטענו 7 מודלים/)).toHaveTextContent(/יש מודלים שצריך לשמור שוב/);
    expect(screen.getByLabelText('מודל למצב "חשבון"')).toHaveAccessibleDescription(/התיוג עוד לא נשמר/);
  });

  it('never marks a model ZDR by its name, keeps a saved mark the list does not know, and drops one the list does not tag', async () => {
    const typed = await openWithList();
    await userEvent.type(screen.getByLabelText(CHAT), 'zdr-not-on-the-list');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(typed.phone.settings.zdr).toBeUndefined();
    cleanup();
    const saved = { provider: 'venice' as const, models: { chat: 'gone-model', search: '', math: 'llama-3.3-70b', draw: '', tools: '' }, systemPrompt: '', childName: '', dailyLimit: null, zdr: ['gone-model', 'llama-3.3-70b'] };
    const { phone } = await openWithList({ settings: saved });
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.zdr).toEqual(['gone-model']);
  });

  it('never marks a model end-to-end encrypted by its name', async () => {
    const { phone } = await openWithList();
    await userEvent.type(screen.getByLabelText(CHAT), 'e2ee-not-on-the-list');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.e2ee).toBeUndefined();
  });

  it('keeps a saved E2EE mark for a model the list does not know, and drops it when the list has no tag for the model', async () => {
    const saved = { provider: 'venice' as const, models: { chat: 'gone-model', search: '', math: 'llama-3.3-70b', draw: '', tools: '' }, systemPrompt: '', childName: '', dailyLimit: null, e2ee: ['gone-model', 'llama-3.3-70b'] };
    const { phone } = await openWithList({ settings: saved });
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.e2ee).toEqual(['gone-model']);
  });

  it('tells the parent what E2EE covers and what it does not', async () => {
    await openWithList();
    const note = screen.getByText(/בשיחה ובחשבון ההודעות מוצפנות באייפון/);
    expect(note).toHaveTextContent(/E2EE: בשיחה ובחשבון ההודעות מוצפנות באייפון/);
    expect(note).toHaveTextContent('אם הבדיקה נכשלת דבר לא נשלח');
    // The key is one that Intel hardware vouched for; the note doesn't say whose it is.
    expect(note).toHaveTextContent('מוצפנות באייפון למפתח שסביבה מוגנת בחומרה של Intel אישרה');
    expect(note).not.toHaveTextContent('למפתח של סביבה מוגנת');
    // What the app checks itself: Intel hardware signed the attestation, and the key is in it.
    expect(note).toHaveTextContent('שחומרה של Intel חתמה עליו, ושהמפתח שאליו מצפינים רשום בתוכו');
    // It doesn't claim more than the check proves: which software runs in the enclave, and
    // whether the hardware is up to date, are not checked, so it still rests on Venice.
    expect(note).toHaveTextContent('האפליקציה עוד לא בודקת איזו תוכנה רצה בסביבה המוגנת, וגם לא שהחומרה מעודכנת');
    expect(note).toHaveTextContent('ההגנה עדיין תלויה בכך ש-Venice מריצה שם את התוכנה הנכונה');
    expect(note).not.toHaveTextContent('Venice מדווחת אמת');
    expect(note).not.toHaveTextContent('רק הסביבה המוגנת של המודל יכולה לפתוח');
    expect(note).not.toHaveTextContent('Venice מעבירה רק טקסט מוצפן');
    expect(note).toHaveTextContent('גם התשובות הקודמות בשיחה נשלחות שוב מוצפנות');
    expect(note).toHaveTextContent('תשובה שהגיעה כך מסומנת מתחתיה במנעול ובמילה "מוצפן"');
    expect(note).toHaveTextContent('גם ההודעות והתשובות הקודמות בשיחה יוצאות איתה בלי הצפנה');
    expect(note).toHaveTextContent('גיבוי לא מוכיח הצפנה');
    expect(note).toHaveTextContent('הכפתור "בדיקת ההצפנה" מעל תיבת הכתיבה מריץ את אותה בדיקה עכשיו');
    expect(note).toHaveTextContent('חיפוש וקבצים מצורפים לא נשלחים מוצפנים');
  });

  it('knows a listed uncensored model typed by hand in another letter case', async () => {
    const { phone } = await openWithList();
    await userEvent.type(screen.getByLabelText(CHAT), 'WILD-Model');
    expect(screen.getByText(/מודל לא מצונזר: הוא עונה רק כשהתיבה/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.uncensored).toEqual(['WILD-Model']);
  });

  it("warns, for a child's phone, about a typed name the provider's list does not know", async () => {
    await openWithList();
    await userEvent.type(screen.getByLabelText(CHAT), 'not-on-the-list');
    const warning = /השם הזה לא מופיע ברשימת המודלים של הספק, ולכן אי אפשר לבדוק אם המודל לא מצונזר/;
    expect(screen.getByText(warning)).toBeInTheDocument();
    // A listed name, in any letter case, is checked: no warning.
    await userEvent.clear(screen.getByLabelText(CHAT));
    await userEvent.type(screen.getByLabelText(CHAT), 'LLAMA-3.3-70b');
    expect(screen.queryByText(warning)).toBeNull();
    // In a parent's own use there is nothing to protect.
    await userEvent.clear(screen.getByLabelText(CHAT));
    await userEvent.type(screen.getByLabelText(CHAT), 'not-on-the-list');
    await userEvent.click(screen.getByRole('checkbox', { name: 'האפליקציה בשימוש של ילדה' }));
    expect(screen.queryByText(warning)).toBeNull();
  });

  it("says why the list did not load, with the provider's own message, and still takes a typed name", async () => {
    const { phone } = await openSettings({ apiKey: KEY, listFails: new AiError('unauthorized', '401 key disabled') });
    expect(await screen.findByText(/רשימת המודלים לא נטענה: המפתח לא התקבל/)).toBeInTheDocument();
    expect(screen.getByText('401 key disabled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `${CHAT}: בחירה מהרשימה` })).toBeNull();
    // Shown on the screen only.
    expect(JSON.stringify(phone.settings)).not.toContain('401');

    await userEvent.type(screen.getByLabelText(CHAT), 'typed-model');
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.models.chat).toBe('typed-model');

    // The provider is back: the same button loads the list.
    phone.listFails = null;
    phone.models = MODELS;
    await userEvent.click(screen.getByRole('button', { name: 'טעינת רשימת המודלים' }));
    await loaded(5);
    expect(listButton(CHAT)).toBeInTheDocument();
  });

  it('opens one list at a time, and puts the cursor in its filter', async () => {
    await openWithList();
    await userEvent.click(listButton(CHAT));
    expect(filterBox(CHAT)).toHaveFocus();
    await userEvent.click(listButton(FILES));
    expect(listButton(CHAT)).toHaveAttribute('aria-expanded', 'false');
    expect(listButton(FILES)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByLabelText(`${CHAT}: סינון לפי שם`)).toBeNull();
    expect(filterBox(FILES)).toHaveFocus();
    expect(offered()).toEqual(['qwen3-vl']);
  });

  it('has nothing unsaved after saving, switching the provider and switching back', async () => {
    await openWithList();
    await userEvent.click(listButton(CHAT));
    await userEvent.click(screen.getByRole('button', { name: /deepseek-v4-1-flash/ }));
    await userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(screen.queryByText('יש שינויים שלא נשמרו.')).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'payperq');
    expect(screen.getByText('יש שינויים שלא נשמרו.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('ספק AI'), 'venice');
    expect(screen.queryByText('יש שינויים שלא נשמרו.')).toBeNull();
  });

  it('says, where it is always seen, that a mode with no model is not offered to her', async () => {
    await openSettings();
    expect(screen.getByText(/^מצב בלי שם מודל לא יהיה זמין לה\./).closest('details')).toBeNull();
  });

  it('keeps the long note about the tags folded until it is opened', async () => {
    await openWithList();
    const note = screen.getByText(/המודל רץ בסביבה מוגנת בחומרה/);
    expect(note).toHaveTextContent(/TEE: המודל רץ בסביבה מוגנת בחומרה/);
    const fold = note.closest('details');
    expect(fold).not.toBeNull();
    expect(fold).not.toHaveAttribute('open');
    expect(fold?.querySelector('summary')).toHaveTextContent('מה אומרות התגיות, ומה מוצפן');
  });

  it('survives a list that fails in an unexpected way', async () => {
    await openSettings({ apiKey: KEY, listFails: new Error('boom') });
    expect(await screen.findByText(/רשימת המודלים לא נטענה: התקבלה תשובה לא צפויה מהספק\./)).toBeInTheDocument();
  });
});

describe('a long page of settings', () => {
  const save = () => userEvent.click(screen.getByRole('button', { name: 'שמירה' }));
  const unsavedNote = () => screen.queryByText('יש שינויים שלא נשמרו.');

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps "save" in a bar that stays at the bottom of the screen, with what it did', async () => {
    await openSettings();
    const bar = screen.getByRole('button', { name: 'שמירה' }).closest('.save-bar');
    expect(bar).not.toBeNull();
    await save();
    expect(bar).toHaveTextContent('נשמר.');
  });

  it('folds the longer explanations away, each under its own title, and leaves the warnings out', async () => {
    await openSettings();
    const titles = Array.from(document.querySelectorAll('details.more > summary')).map((summary) => summary.textContent);
    expect(titles).toEqual(['קבצים מצורפים: מה נשלח ומה נשמר', 'מצב "ציור": מה נשלח ומה מוצג', 'מצב "חיפוש": לאן מה שהיא כותבת מגיע', 'איך הכלים עובדים, ומה נשלח לשרת']);
    expect(new Set(titles).size).toBe(titles.length);
    expect(document.querySelector('details .hint.warning')).toBeNull();
    for (const fold of document.querySelectorAll('details.more')) expect(fold).not.toHaveAttribute('open');
  });

  it('says there are changes not saved, and no longer once they are saved', async () => {
    await openSettings();
    expect(unsavedNote()).toBeNull();
    await userEvent.type(screen.getByLabelText('שם הילדה'), 'נועה');
    expect(unsavedNote()).toBeInTheDocument();
    await save();
    expect(unsavedNote()).toBeNull();
    // Typing back what was saved is no change.
    await userEvent.type(screen.getByLabelText('שם הילדה'), 'x');
    await userEvent.type(screen.getByLabelText('שם הילדה'), '{Backspace}');
    expect(unsavedNote()).toBeNull();
  });

  it('counts a typed key and a daily limit as changes, but not the switch, which saves by itself', async () => {
    await openSettings();
    await userEvent.click(screen.getByRole('checkbox', { name: 'האפליקציה בשימוש של ילדה' }));
    expect(unsavedNote()).toBeNull();
    await userEvent.type(screen.getByLabelText('מספר הודעות מרבי ביום'), '20');
    expect(unsavedNote()).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('מספר הודעות מרבי ביום'));
    expect(unsavedNote()).toBeNull();
    await userEvent.type(screen.getByLabelText('מפתח API'), KEY);
    expect(unsavedNote()).toBeInTheDocument();
  });

  it('asks before "סיום" leaves changes not saved, and stays when the parent says no', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { onClose } = await openSettings();
    await userEvent.type(screen.getByLabelText('שם הילדה'), 'נועה');
    await userEvent.click(screen.getByRole('button', { name: 'סיום' }));
    expect(confirm).toHaveBeenCalledWith('יש שינויים שלא נשמרו. לצאת בלי לשמור?');
    expect(onClose).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole('button', { name: 'סיום' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes at once, without asking, when nothing is left unsaved', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    const { onClose } = await openSettings();
    await userEvent.type(screen.getByLabelText('שם הילדה'), 'נועה');
    await save();
    await userEvent.click(screen.getByRole('button', { name: 'סיום' }));
    expect(confirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('with a screen reader', () => {
  it('starts the settings from their first heading once the code is right', async () => {
    await openSettings();
    expect(screen.getByRole('heading', { name: 'מי משתמש באפליקציה' })).toHaveFocus();
  });

  it('reads why a code was refused together with the code field', async () => {
    open({ pin: '2468' });
    const field = screen.getByLabelText('קוד הורים');
    expect(field).not.toHaveAttribute('aria-describedby');
    await userEvent.type(field, '1111');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    const problem = await screen.findByText('קוד שגוי.');
    expect(field).toHaveAttribute('aria-describedby', problem.id);
  });

  it('moves focus to the question before deleting, and back to the button after', async () => {
    await openSettings();
    await userEvent.click(screen.getByRole('button', { name: 'מחיקת כל השיחות' }));
    expect(screen.getByText('למחוק מהאייפון את כל השיחות, את כל הערות הזיכרון ואת הרישום של מה שנשלח לכלים? אי אפשר לבטל את זה.')).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(screen.getByRole('button', { name: 'מחיקת כל השיחות' })).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: 'מחיקת כל השיחות' }));
    await userEvent.click(screen.getByRole('button', { name: 'כן, למחוק הכול' }));
    await screen.findByText('כל השיחות, הערות הזיכרון והרישום של מה שנשלח לכלים נמחקו מהאייפון.');
    expect(screen.getByRole('button', { name: 'מחיקת כל השיחות' })).toHaveFocus();
  });

  it("moves focus to the connection's heading once the key is removed, not to a field that brings up the keyboard", async () => {
    await openSettings({ apiKey: KEY });
    await userEvent.click(screen.getByRole('button', { name: 'מחיקת המפתח' }));
    expect(screen.getByRole('heading', { name: 'חיבור' })).toHaveFocus();
  });

  it('moves focus back to "שינוי קוד הורים" once the code is changed', async () => {
    await openSettings();
    const button = screen.getByRole('button', { name: 'שינוי קוד הורים' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await userEvent.type(screen.getByLabelText('הקוד הנוכחי'), '2468');
    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '1357');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '1357');
    await userEvent.click(screen.getByRole('button', { name: 'החלפת הקוד' }));
    await screen.findByText('קוד ההורים הוחלף.');
    expect(button).toHaveFocus();
  });

  it('names the list button by what it does now, and moves focus back to it once a model is picked', async () => {
    const CHAT = 'מודל למצב "שיחה"';
    await openSettings({ apiKey: KEY, models: [{ id: 'llama-3.3-70b', name: 'Llama', kind: 'text', privacy: 'private', uncensored: false, tee: false, e2ee: false, webSearch: false, vision: false, functionCalling: false, maxImages: 1, price: null }] });
    await screen.findByText(/נטענו 1 מודלים מהספק/);
    await userEvent.click(screen.getByRole('button', { name: `${CHAT}: בחירה מהרשימה` }));
    expect(screen.getByRole('button', { name: `${CHAT}: סגירת הרשימה` })).toHaveTextContent('סגירת הרשימה');
    await userEvent.click(screen.getByRole('button', { name: /llama-3\.3-70b/ }));
    const toggle = screen.getByRole('button', { name: `${CHAT}: בחירה מהרשימה` });
    expect(toggle).toHaveTextContent('בחירה מהרשימה');
    expect(toggle).toHaveFocus();
    expect(screen.getByLabelText(CHAT)).toHaveValue('llama-3.3-70b');
  });

  describe('left open', () => {
    afterEach(() => vi.useRealTimers());

    it('counts focus moving and scrolling as someone being here', () => {
      vi.useFakeTimers();
      const { onClose } = open({ pin: '2468' });
      vi.advanceTimersByTime(IDLE_CLOSE_MS - 1000);
      fireEvent.focusIn(screen.getByLabelText('קוד הורים'));
      vi.advanceTimersByTime(IDLE_CLOSE_MS - 1000);
      fireEvent.scroll(screen.getByRole('main'));
      vi.advanceTimersByTime(IDLE_CLOSE_MS - 1000);
      expect(onClose).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
