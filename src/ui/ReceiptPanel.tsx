import { useEffect, useRef } from 'react';
import { receiptIsForCall, type PpqReceipt, type ReceiptCandidate, type ReceiptFields } from '@castroi/llm-providers';
import { CheckIcon, CloseIcon } from './icons';

/**
 * The mark column every line has, so the lines' text starts in one place: a ✓ and the hidden
 * word "עבר" (as in the Venice panel) for a line the app itself showed to be so, which is also
 * green; nothing for any other.
 */
function Mark({ shown = false }: { shown?: boolean }) {
  return (
    <>
      <span className="enclave-mark" aria-hidden="true">
        {shown && <CheckIcon />}
      </span>
      {shown && <span className="visually-hidden">עבר: </span>}
    </>
  );
}

/**
 * What a receipt never says, even once checked: PayPerQ's own list (ppq-enclave-proxy README,
 * "What a receipt does not tell you"), and that zero data retention was kept: a receipt has no
 * such field (receipt.mjs), so a call that asked for it (`provider: { zdr: true }`) can't be
 * shown to have got it.
 */
export const RECEIPT_NEVER_SAYS = [
  'שהמובלעת מריצה את הקוד ש-PayPerQ פרסמה (זו בדיקה אחרת)',
  'מה הספק עשה עם הטקסט',
  'שום דבר על התוכן של התשובה',
  'אם הבקשה שהספק לא ישמור דבר (ZDR) קוימה: אין בקבלה שדה כזה',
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
  /** The answer came sealed by PayPerQ's enclave, checked before the call (`ppqSealed` on the message). */
  sealed: boolean;
  /** The answer was written in the tools mode, where it may take several requests, each with its own receipt. */
  manyRequests?: boolean;
  onClose: () => void;
}

/**
 * The parent's view of PayPerQ's routing receipt for one answer. The app doesn't check the
 * receipt's signature. The enclave passes the provider's own comment lines on inside the seal,
 * so a sealed receipt is said to be the enclave's only when it carries back the app's own random
 * id (which the enclave gives no provider), and only inside the seal, since the id travels in
 * the clear. Otherwise its author is unknown, or, unsealed, it is PayPerQ's word, and the panel
 * says so. Opened only in a parent's own use.
 */
export function ReceiptPanel({ receipt, sentModel, sealed, manyRequests = false, onClose }: ReceiptPanelProps) {
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    sheet.current?.focus();
    return () => before?.focus();
  }, []);
  const { fields } = receipt;
  // Only inside the seal: outside it, anyone who saw the id on its way could write it back.
  const forCall = sealed && receiptIsForCall(receipt);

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
        {/* Never green: even tied, the summary rests on PayPerQ's code and its list of enclave versions. */}
        <p className="enclave-summary">
          {forCall
            ? 'הקבלה הגיעה בתוך התשובה המוצפנת ומחזירה את המזהה האקראי שהאפליקציה שלחה, אז לפי הקוד של PayPerQ היא נכתבה בתוך הסביבה המוגנת של PayPerQ שהאפליקציה בדקה לפני השליחה. מה שכתוב בה הוא מה שהקוד הזה אומר.'
            : sealed
              ? 'הקבלה הגיעה בתוך התשובה המוצפנת, אבל הסביבה של PayPerQ מעבירה בתוכה גם שורות מהספק של המודל, והקבלה לא מחזירה את המזהה שהאפליקציה שלחה, אז אין לדעת מי כתב אותה.'
              : 'כל מה שכאן הוא המילה של PayPerQ: התשובה הזו לא הגיעה מוצפנת, והאפליקציה לא בודקת את הקבלה.'}
        </p>

        <h3 className="enclave-heading">מה PayPerQ אומרת</h3>
        <ul className="enclave-list">
          <li data-line="signature">
            <Mark />
            <span>
              {!receipt.signatureSent
                ? 'לא הגיעה חתימה על הקבלה.'
                : forCall
                  ? 'PayPerQ שלחה חתימה על הקבלה. האפליקציה לא בודקת אותה: מה שמראה מאיפה הקבלה הגיעה הוא ההצפנה והמזהה, לא החתימה.'
                  : 'PayPerQ שלחה חתימה על הקבלה. האפליקציה לא בודקת אותה, אז כאן היא לא מוכיחה כלום.'}
            </span>
          </li>
          {fields.upstream && (
            <li data-line="upstream">
              <Mark />
              <span>
                לפי PayPerQ, הבקשה נשלחה אל <bdi dir="ltr">{fields.upstream}</bdi>
              </span>
            </li>
          )}
          {/* Unless the receipt says plainly it is a direct route: anything missing, broken or contradictory keeps the warning. */}
          {!(fields.upstream_selects_provider === false && fields.route === 'direct' && fields.provider !== 'openrouter') && (
            <li data-line="openrouter">
              <Mark />
              <span>לפי התיעוד של PayPerQ, במסלול של OpenRouter, OpenRouter בוחרת את הספק בעצמה, והקבלה לא אומרת איזה ספק.</span>
            </li>
          )}
          {/* Only from version 3: before it, requested_model held PayPerQ's own id, so it never matched. */}
          {fields.v >= 3 && fields.requested_model && sentModel && (
            <li data-line="requested-model" className={forCall && fields.requested_model === sentModel ? 'ok' : undefined}>
              <Mark shown={forCall && fields.requested_model === sentModel} />
              <span>
                {fields.requested_model === sentModel ? (
                  forCall ? (
                    'שם המודל בקבלה (requested_model) זהה לשם שהאפליקציה שלחה.'
                  ) : (
                    'שם המודל בקבלה (requested_model) זהה לשם שהאפליקציה שלחה. זה לא אומר שהקבלה היא של התשובה הזו: כל קבלה של אותו מודל תתאים.'
                  )
                ) : (
                  <>
                    שם המודל בקבלה (requested_model) שונה מהשם שהאפליקציה שלחה: <bdi dir="ltr">{fields.requested_model}</bdi>
                  </>
                )}
              </span>
            </li>
          )}
          {forCall ? (
            <li data-line="tied" className="ok">
              <Mark shown />
              <span>
                {manyRequests
                  ? 'מזהה הבקשה בקבלה (request_id) הוא המזהה האקראי שהאפליקציה שלחה עם אחת הבקשות של התשובה הזו (x-request-id). התשובה נכתבה במצב הכלים, שבו היא יכולה להישלח בכמה בקשות, אז הקבלה נכתבה לאחת מהן, לא בהכרח לזו שכתבה את הטקסט האחרון.'
                  : 'מזהה הבקשה בקבלה (request_id) הוא המזהה האקראי שהאפליקציה שלחה עם הבקשה של התשובה הזו (x-request-id), אז הקבלה נכתבה לבקשה הזו.'}
              </span>
            </li>
          ) : receipt.sentRequestId === undefined ? (
            <li data-line="not-tied">
              <Mark />
              <span>התשובה הזו נשלחה בלי מזהה בקשה משלה (x-request-id), אז אין דרך לקשור את הקבלה דווקא לתשובה הזו.</span>
            </li>
          ) : !sealed ? (
            <li data-line="not-tied">
              <Mark />
              <span>התשובה הזו לא הגיעה מוצפנת, אז מזהה הבקשה בקבלה לא קושר אותה דווקא לתשובה הזו.</span>
            </li>
          ) : (
            <li data-line="not-tied">
              <Mark />
              <span>
                מזהה הבקשה בקבלה (request_id) הוא לא המזהה שהאפליקציה שלחה (<bdi dir="ltr">{receipt.sentRequestId}</bdi>), אז אין לדעת אם הקבלה היא של התשובה הזו.
              </span>
            </li>
          )}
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
