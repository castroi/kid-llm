import { useEffect, useRef } from 'react';
import type { PpqReceipt, ReceiptCandidate, ReceiptFields } from '../ai/ppqReceipt';
import { CloseIcon } from './icons';

/** What a receipt never says, even once checked: PayPerQ's own list (ppq-enclave-proxy README, "What a receipt does not tell you"). */
export const RECEIPT_NEVER_SAYS = [
  'שהמובלעת מריצה את הקוד ש-PayPerQ פרסמה (זו בדיקה אחרת)',
  'מה הספק עשה עם הטקסט',
  'שום דבר על התוכן של התשובה',
];

/** The receipt's fields in PayPerQ's order, by PayPerQ's names. */
const FIELD_ORDER: (keyof ReceiptFields)[] = [
  'v',
  'request_id',
  'request_id_source',
  'issued_at',
  'requested_model',
  'resolved_model',
  'upstream',
  'upstream_model',
  'served_model',
  'route',
  'provider',
  'upstream_status',
  'served_status',
  'skipped',
  'failed',
  'upstream_selects_provider',
];

const candidate = (c: ReceiptCandidate) => [c.provider ?? 'null', c.reason, c.field, c.status].filter((part) => part !== undefined).join(' ');

/** A field's value as written, with nothing added: null stays "null", an empty list "[]". */
function shown(value: ReceiptFields[keyof ReceiptFields]): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length === 0 ? '[]' : value.map(candidate).join(', ');
  return String(value);
}

export interface ReceiptPanelProps {
  receipt: PpqReceipt;
  /** The model the app sent the call to, as kept with the answer. */
  sentModel: string | undefined;
  onClose: () => void;
}

/**
 * The parent's view of PayPerQ's routing receipt for one answer. The app checks neither the
 * receipt's signature nor PayPerQ's enclave, so every line is PayPerQ's word and says so.
 * Opened only in a parent's own use.
 */
export function ReceiptPanel({ receipt, sentModel, onClose }: ReceiptPanelProps) {
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    sheet.current?.focus();
    return () => before?.focus();
  }, []);
  const { fields } = receipt;

  return (
    <div
      className="sheet-layer"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <button type="button" className="scrim" aria-label="סגירה" onClick={onClose} />
      <section ref={sheet} className="sheet enclave-panel" role="dialog" aria-modal="true" aria-labelledby="receipt-title" tabIndex={-1}>
        <div className="enclave-head">
          <h2 id="receipt-title" className="sheet-title">
            הקבלה של PayPerQ
          </h2>
          <button type="button" className="icon-button" aria-label="סגירה" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        {sentModel && (
          <p className="muted enclave-model">
            <bdi dir="ltr">{sentModel}</bdi> · PayPerQ
          </p>
        )}
        <p className="enclave-summary">כל מה שכאן הוא המילה של PayPerQ. האפליקציה עוד לא בודקת את הקבלה.</p>

        <h3 className="enclave-heading">מה PayPerQ אומרת</h3>
        <ul className="enclave-list">
          <li data-line="signature">
            <span>{receipt.signatureSent ? 'PayPerQ שלחה חתימה על הקבלה. האפליקציה עוד לא בודקת אותה, אז כאן היא לא מוכיחה כלום.' : 'לא הגיעה חתימה על הקבלה.'}</span>
          </li>
          {fields.upstream && (
            <li data-line="upstream">
              <span>
                לפי PayPerQ, הבקשה נשלחה אל <bdi dir="ltr">{fields.upstream}</bdi>
              </span>
            </li>
          )}
          {/* Unless the receipt says plainly it is a direct route: anything missing, broken or contradictory keeps the warning. */}
          {!(fields.upstream_selects_provider === false && fields.route === 'direct' && fields.provider !== 'openrouter') && (
            <li data-line="openrouter">
              <span>לפי התיעוד של PayPerQ, במסלול של OpenRouter, OpenRouter בוחרת את הספק בעצמה, והקבלה לא אומרת איזה ספק.</span>
            </li>
          )}
          {/* Only from version 3: before it, requested_model held PayPerQ's own id, so it never matched. */}
          {fields.v >= 3 && fields.requested_model && sentModel && (
            <li data-line="requested-model">
              <span>
                {fields.requested_model === sentModel ? (
                  'שם המודל בקבלה (requested_model) זהה לשם שהאפליקציה שלחה. זה לא אומר שהקבלה היא של התשובה הזו: כל קבלה של אותו מודל תתאים.'
                ) : (
                  <>
                    שם המודל בקבלה (requested_model) שונה מהשם שהאפליקציה שלחה: <bdi dir="ltr">{fields.requested_model}</bdi>
                  </>
                )}
              </span>
            </li>
          )}
          <li data-line="not-tied">
            <span>האפליקציה לא שולחת מזהה בקשה משלה (x-request-id), אז אין דרך לקשור את הקבלה דווקא לתשובה הזו.</span>
          </li>
        </ul>

        <h3 className="enclave-heading">השדות כפי ש-PayPerQ כתבה אותם</h3>
        <dl className="enclave-values" dir="ltr">
          {FIELD_ORDER.map((name) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{shown(fields[name])}</dd>
            </div>
          ))}
        </dl>

        <h3 className="enclave-heading">מה קבלה לא אומרת, גם כשבודקים אותה</h3>
        <ul className="enclave-list">
          {RECEIPT_NEVER_SAYS.map((line) => (
            <li key={line} className="not-reached">
              <span className="enclave-mark" aria-hidden="true">
                –
              </span>
              <span>{line}</span>
            </li>
          ))}
        </ul>

        <h3 className="enclave-heading">כתובת ה-IP</h3>
        <p className="muted enclave-note">לפי התיעוד של PayPerQ, היא מגבילה קצב, חוסמת לפי מדינה ורושמת לפי כתובת ה-IP של הטלפון.</p>
      </section>
    </div>
  );
}
