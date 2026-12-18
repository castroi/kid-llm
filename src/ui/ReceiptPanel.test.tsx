import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PpqReceipt, ReceiptFields } from '../../packages/llm-providers/src/ppqReceipt';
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

const SENT_ID = '0123456789abcdef0123456789abcdef';

function open(
  receipt: { signatureSent?: boolean; fields?: Partial<ReceiptFields>; sentRequestId?: string } = {},
  sentModel: string | undefined = 'openai/gpt-test',
  onClose = () => undefined,
  sealed = false,
) {
  const full: PpqReceipt = { signatureSent: receipt.signatureSent ?? false, fields: { ...FIELDS, ...receipt.fields }, ...(receipt.sentRequestId ? { sentRequestId: receipt.sentRequestId } : {}) };
  return render(<ReceiptPanel receipt={full} sentModel={sentModel} sealed={sealed} onClose={onClose} />);
}

/** A sealed answer whose receipt carries back the app's own id. */
const openTied = (fields: Partial<ReceiptFields> = {}, signatureSent = false) =>
  open({ signatureSent, sentRequestId: SENT_ID, fields: { request_id: SENT_ID, request_id_source: 'client', ...fields } }, 'openai/gpt-test', () => undefined, true);

const line = (name: string) => document.querySelector(`[data-line="${name}"]`);

describe("the parent's PayPerQ receipt panel", () => {
  it('for an answer that came unsealed, says first that all of it is PayPerQ’s word and unchecked', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'הקבלה של PayPerQ' })).toHaveTextContent('כל מה שכאן הוא המילה של PayPerQ: התשובה הזו לא הגיעה מוצפנת, והאפליקציה לא בודקת את הקבלה.');
  });

  it('for a sealed answer that carries back the app’s id, says the receipt was written inside the enclave the app checked, by PayPerQ’s code', () => {
    openTied();
    expect(screen.getByRole('dialog', { name: 'הקבלה של PayPerQ' })).toHaveTextContent(
      'הקבלה הגיעה בתוך התשובה המוצפנת ומחזירה את המזהה האקראי שהאפליקציה שלחה, אז לפי הקוד של PayPerQ היא נכתבה בתוך הסביבה המוגנת של PayPerQ שהאפליקציה בדקה לפני השליחה.',
    );
  });

  it('for a sealed answer without the app’s id, says its author can’t be told, since the enclave passes the provider’s lines on', () => {
    for (const fields of [{ request_id: 'someone-else' }, { request_id_source: 'enclave' as const }]) {
      const { unmount } = openTied(fields, true);
      const panel = screen.getByRole('dialog', { name: 'הקבלה של PayPerQ' });
      expect(panel).toHaveTextContent('הסביבה של PayPerQ מעבירה בתוכה גם שורות מהספק של המודל, והקבלה לא מחזירה את המזהה שהאפליקציה שלחה, אז אין לדעת מי כתב אותה.');
      expect(panel).not.toHaveTextContent('נכתבה בתוך הסביבה');
      expect(line('signature')).toHaveTextContent('האפליקציה לא בודקת אותה, אז כאן היא לא מוכיחה כלום.');
      unmount();
    }
  });

  it('ties a sealed receipt to its call only when it carries back the app’s own id, from the app', () => {
    openTied();
    expect(line('tied')).toHaveTextContent('אז הקבלה נכתבה לבקשה הזו');
    expect(line('not-tied')).toBeNull();
    expect(line('requested-model')).toHaveTextContent('זהה לשם שהאפליקציה שלחה.');
    expect(line('requested-model')).not.toHaveTextContent('זה לא אומר');
  });

  it('for an answer written in the tools mode, says the receipt is of one of its requests, not necessarily the last', () => {
    const full: PpqReceipt = { signatureSent: false, sentRequestId: SENT_ID, fields: { ...FIELDS, request_id: SENT_ID, request_id_source: 'client' } };
    render(<ReceiptPanel receipt={full} sentModel="openai/gpt-test" sealed manyRequests onClose={() => undefined} />);
    expect(line('tied')).toHaveTextContent('הקבלה נכתבה לאחת מהן, לא בהכרח לזו שכתבה את הטקסט האחרון.');
  });

  it('makes green, with a check mark, only what the app showed: the tie, and a matching model name with it; never the summary, which rests on PayPerQ’s code', () => {
    openTied();
    expect(document.querySelector('.enclave-summary')).not.toHaveClass('ok');
    for (const name of ['tied', 'requested-model']) {
      expect(line(name)).toHaveClass('ok');
      expect(line(name)).toHaveTextContent('עבר:');
    }
    for (const name of ['signature', 'upstream']) expect(line(name)).not.toHaveClass('ok');
    expect(document.querySelectorAll('.ok')).toHaveLength(2);
    // Every line has the mark column, so their text starts in one place.
    for (const item of document.querySelectorAll('.enclave-list li[data-line]')) expect(item.querySelector('.enclave-mark')).not.toBeNull();
  });

  it('makes nothing green without the tie, sealed or not, even when the model name matches', () => {
    for (const render of [() => openTied({ request_id: 'someone-else' }), () => open(), () => open({ sentRequestId: SENT_ID, fields: { request_id: SENT_ID, request_id_source: 'client' } })]) {
      const { unmount } = render();
      expect(document.querySelector('.ok')).toBeNull();
      expect(line('requested-model')).toHaveTextContent('זהה לשם שהאפליקציה שלחה');
      unmount();
    }
  });

  it('does not tie it when the id differs, or the enclave made it up, and names the id the app sent', () => {
    for (const fields of [{ request_id: 'someone-else' }, { request_id_source: 'enclave' as const }, { request_id: null }]) {
      const { unmount } = openTied(fields);
      expect(line('tied')).toBeNull();
      expect(line('not-tied')).toHaveTextContent(`הוא לא המזהה שהאפליקציה שלחה (${SENT_ID})`);
      expect(line('requested-model')).toHaveTextContent('זה לא אומר שהקבלה היא של התשובה הזו');
      unmount();
    }
  });

  it('does not tie an unsealed receipt even when the id matches: the id travels in the clear', () => {
    open({ sentRequestId: SENT_ID, fields: { request_id: SENT_ID, request_id_source: 'client' } });
    expect(line('tied')).toBeNull();
    expect(line('not-tied')).toHaveTextContent('התשובה הזו לא הגיעה מוצפנת, אז מזהה הבקשה בקבלה לא קושר אותה');
  });

  it('inside the seal and with the app’s id, says the seal and the id, not the signature, show where the receipt came from', () => {
    openTied({}, true);
    expect(line('signature')).toHaveTextContent('מה שמראה מאיפה הקבלה הגיעה הוא ההצפנה והמזהה, לא החתימה');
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
    expect(line('signature')).toHaveTextContent('PayPerQ שלחה חתימה על הקבלה. האפליקציה לא בודקת אותה, אז כאן היא לא מוכיחה כלום.');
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

  it('says a receipt kept before there was an id is not tied to this answer, and a matching model name does not change that', () => {
    open();
    expect(line('not-tied')).toHaveTextContent('התשובה הזו נשלחה בלי מזהה בקשה משלה (x-request-id), אז אין דרך לקשור את הקבלה דווקא לתשובה הזו');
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
