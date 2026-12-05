import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StoredMessage } from '../core/chat';
import { Conversation } from './Conversation';

const createObjectURL = URL.createObjectURL;
const revokeObjectURL = URL.revokeObjectURL;
beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:small');
  URL.revokeObjectURL = vi.fn();
});
afterAll(() => {
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});

const small = new Uint8Array([0xff, 0xd8, 0xff, 1]).buffer;
const hers: StoredMessage = {
  id: 'q',
  role: 'user',
  text: 'מה כתוב בקובץ 2?',
  at: 1,
  mode: 'chat',
  attachments: [
    { kind: 'image', bytes: small, name: '', trimmed: true },
    { kind: 'pdf', bytes: new ArrayBuffer(0), name: '', trimmed: true },
  ],
};

describe('what is left of files older than two weeks', () => {
  it('shows a small copy of a picture, marked as one, and a note of a document by its number and kind', async () => {
    render(<Conversation messages={[hers]} writing={false} onRetry={() => undefined} copyText={async () => undefined} />);
    const bubble = document.querySelector('.bubble') as HTMLElement;
    expect(within(bubble).getByText('עותק קטן')).toBeInTheDocument();
    expect(bubble.querySelector('img')).toHaveAttribute('alt', 'תמונה 1 שצירפתי (עותק קטן)');
    expect(bubble.querySelector('.attached-file.trimmed')?.textContent).toBe('2קובץ 2, PDF · הקובץ נמחק אחרי שבועיים');

    await userEvent.click(screen.getByRole('button', { name: 'תמונה 1 (עותק קטן): הגדלה' }));
    expect(within(screen.getByRole('dialog')).getByText('נשמר רק עותק קטן של התמונה')).toBeInTheDocument();
  });
});

describe('the encrypted mark under an answer', () => {
  const answer = (extra: Partial<StoredMessage>): StoredMessage => ({ id: 'a', role: 'assistant', text: 'שמונה', at: 2, mode: 'math', model: 'e2ee-model', ...extra });
  const meta = () => document.querySelector('.answer-meta') as HTMLElement;

  it('shows a lock and "מוצפן" after the model, on an answer that came encrypted', () => {
    render(<Conversation messages={[hers, answer({ e2ee: true })]} writing={false} onRetry={() => undefined} copyText={async () => undefined} />);
    expect(meta().textContent).toMatch(/^חשבון · e2ee-model · מוצפן · /);
    expect(meta().querySelector('.encrypted-mark svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('shows it while the answer is still being written', () => {
    render(<Conversation messages={[hers, answer({ e2ee: true, text: 'שמו' })]} writing={true} onRetry={() => undefined} copyText={async () => undefined} />);
    expect(meta().textContent).toBe('חשבון · e2ee-model · מוצפן · כותבת עכשיו');
  });

  it("says \"מוצפן עד PayPerQ\" on an answer sealed to PayPerQ's enclave, never just \"מוצפן\"", () => {
    render(<Conversation messages={[hers, answer({ ppqSealed: true, model: 'openai/gpt' })]} writing={false} onRetry={() => undefined} copyText={async () => undefined} />);
    expect(meta().textContent).toMatch(/^חשבון · openai\/gpt · מוצפן עד PayPerQ · /);
  });

  it('shows nothing on any other answer, also one kept before there was a mark', () => {
    render(<Conversation messages={[hers, answer({})]} writing={false} onRetry={() => undefined} copyText={async () => undefined} />);
    expect(screen.queryByText('מוצפן')).not.toBeInTheDocument();
    expect(document.querySelector('.encrypted-mark')).toBeNull();
  });
});
