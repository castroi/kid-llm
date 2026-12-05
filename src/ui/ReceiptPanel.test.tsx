import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PpqReceipt, ReceiptFields } from '../ai/ppqReceipt';
import { RECEIPT_NEVER_SAYS, ReceiptPanel } from './ReceiptPanel';

const FIELDS: ReceiptFields = {
  v: 3,
  request_id: 'r1',
  request_id_source: 'enclave',
  issued_at: '2026-12-05T10:00:00.000Z',
  requested_model: 'openai/gpt-test',
  resolved_model: 'openai/gpt-test',
  upstream: 'api.openai.com',
  upstream_model: 'gpt-test',
  served_model: null,
  route: 'direct',
  provider: 'openai',
  upstream_status: 200,
  served_status: 200,
  skipped: [{ provider: 'fireworks', reason: 'upstream_not_bound_to_family' }],
  failed: [],
  upstream_selects_provider: false,
};

function open(receipt: { signatureSent?: boolean; fields?: Partial<ReceiptFields> } = {}, sentModel: string | undefined = 'openai/gpt-test', onClose = () => undefined) {
  const full: PpqReceipt = { signatureSent: receipt.signatureSent ?? false, fields: { ...FIELDS, ...receipt.fields } };
  return render(<ReceiptPanel receipt={full} sentModel={sentModel} onClose={onClose} />);
}

const line = (name: string) => document.querySelector(`[data-line="${name}"]`);

describe("the parent's PayPerQ receipt panel", () => {
  it('says first that all of it is PayPerQ’s word and unchecked', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'הקבלה של PayPerQ' })).toHaveTextContent('כל מה שכאן הוא המילה של PayPerQ. האפליקציה עוד לא בודקת את הקבלה.');
  });

  it('shows every field by PayPerQ’s name and as written: null as null, a list as it came', () => {
    open();
    const values = document.querySelector('.enclave-values') as HTMLElement;
    expect(values).toHaveAttribute('dir', 'ltr');
    const terms = within(values).getAllByRole('term').map((t) => t.textContent);
    expect(terms).toEqual(['v', 'request_id', 'request_id_source', 'issued_at', 'requested_model', 'resolved_model', 'upstream', 'upstream_model', 'served_model', 'route', 'provider', 'upstream_status', 'served_status', 'skipped', 'failed', 'upstream_selects_provider']);
    const value = (name: string) => within(values).getByText(name).nextElementSibling?.textContent;
    expect(value('served_model')).toBe('null');
    expect(value('failed')).toBe('[]');
    expect(value('skipped')).toBe('fireworks upstream_not_bound_to_family');
    expect(value('upstream_selects_provider')).toBe('false');
  });

  it('a signature line: sent but not checked; none: says none came', () => {
    open({ signatureSent: true });
    expect(line('signature')).toHaveTextContent('PayPerQ שלחה חתימה על הקבלה. האפליקציה עוד לא בודקת אותה');
  });

  it('no signature line', () => {
    open();
    expect(line('signature')).toHaveTextContent('לא הגיעה חתימה על הקבלה.');
  });

  it('where PayPerQ says the call went, and on an OpenRouter route that the receipt does not name the provider', () => {
    open({ fields: { upstream: 'openrouter.ai', route: 'openrouter', provider: 'openrouter', upstream_selects_provider: true } });
    expect(line('upstream')).toHaveTextContent('לפי PayPerQ, הבקשה נשלחה אל openrouter.ai');
    expect(line('openrouter')).toHaveTextContent('OpenRouter בוחרת את הספק בעצמה, והקבלה לא אומרת איזה ספק');
  });

  it('no line about where it went when the receipt names no upstream, and none about OpenRouter on a route it says is direct', () => {
    open({ fields: { upstream: null } });
    expect(line('upstream')).toBeNull();
    expect(line('openrouter')).toBeNull();
  });

  it('keeps the OpenRouter warning unless the receipt says plainly it is a direct route', () => {
    for (const fields of [{ upstream_selects_provider: null }, { route: 'openrouter' }, { provider: 'openrouter' }, { route: null }, { route: 'something-else' }]) {
      const { unmount } = open({ fields });
      expect(line('openrouter')).toHaveTextContent('OpenRouter בוחרת את הספק בעצמה');
      unmount();
    }
  });

  it('says the receipt is not tied to this answer, and a matching model name does not change that', () => {
    open();
    expect(line('not-tied')).toHaveTextContent('אין דרך לקשור את הקבלה דווקא לתשובה הזו');
    expect(line('requested-model')).toHaveTextContent('זה לא אומר שהקבלה היא של התשובה הזו');
  });

  it('compares the model in the receipt with the one the app sent, from version 3 only', () => {
    const { unmount } = open();
    expect(line('requested-model')).toHaveTextContent('זהה לשם שהאפליקציה שלחה');
    unmount();
    const second = open({ fields: { requested_model: 'other/model' } });
    expect(line('requested-model')).toHaveTextContent('שונה מהשם שהאפליקציה שלחה: other/model');
    second.unmount();
    // In version 2 this field held PayPerQ's own id, so a comparison would mislead.
    open({ fields: { v: 2, requested_model: 'hp-123' } });
    expect(line('requested-model')).toBeNull();
  });

  it('lists what a receipt never says, and PayPerQ’s own words about the IP address', () => {
    open();
    for (const text of RECEIPT_NEVER_SAYS) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByText(/לפי התיעוד של PayPerQ, היא מגבילה קצב, חוסמת לפי מדינה ורושמת לפי כתובת ה-IP/)).toBeInTheDocument();
  });

  it('closes', async () => {
    const onClose = vi.fn();
    open({}, 'openai/gpt-test', onClose);
    await userEvent.click(screen.getAllByRole('button', { name: 'סגירה' })[1]);
    expect(onClose).toHaveBeenCalled();
  });
});
