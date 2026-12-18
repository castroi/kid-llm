import { useCallback, useEffect, useRef, useState } from 'react';
import { AiError, ENCLAVE_STEPS, type EnclaveReport, type EnclaveStep } from '@castroi/llm-providers';
import { CheckIcon, CloseIcon, CopyIcon, RetryIcon } from './icons';

/**
 * Each check, in the words the panel uses. One line per `if` in `attest` (packages/llm-providers/src/providers.ts):
 * the panel says nothing that check does not do.
 */
/**
 * The steps the phone itself checks: only these are green once they pass. The others are
 * Venice's word or an unsigned report, so they keep their ✓ in the ordinary text colour.
 */
export const SHOWN_BY_THE_PHONE: readonly EnclaveStep[] = ['model-key', 'intel', 'bound'];

export const STEP_TEXT: Record<EnclaveStep, string> = {
  answer: 'Venice ענתה לבקשת הבדיקה',
  'provider-verdict': 'Venice אומרת שהבדיקה שלה עברה (זו המילה של Venice, לא הוכחה)',
  nonce: 'Venice החזירה את המספר החד־פעמי שהטלפון שלח (בשלב הזה רק במילה של Venice, עוד לא בדוח החתום)',
  model: 'Venice אומרת שהבדיקה היא של המודל הזה (המילה של Venice: שם המודל לא נמצא בדוח החתום)',
  'not-debug': 'בדוח TDX שהתקבל, המובלעת לא במצב ניפוי (debug). החתימה על הדוח נבדקת בהמשך, בשלב של Intel',
  'model-key': 'יש מפתח הצפנה של המודל בפורמט תקין',
  intel: 'חומרה של Intel חתמה על הדוח: שרשרת אישורים עד מפתח השורש של Intel שבתוך האפליקציה',
  bound: 'הדוח החתום מכיל את הכתובת של מפתח המודל ואת המספר החד־פעמי של הבדיקה הזאת, אז הוא נעשה עכשיו, בשביל המפתח הזה',
};

/** What the app does not check, as the code says (packages/llm-providers/src/tdxQuote.ts, packages/llm-providers/src/providers.ts). */
export const NOT_CHECKED = [
  'איזו תוכנה רצה במובלעת: הערכים למטה לא מושווים לשום רשימה',
  'שהמובלעת הזאת מריצה את המודל ששמו נבדק: שם המודל לא נמצא בדוח החתום',
  'האם הקושחה של המעבד עדכנית, והאם אישור בוטל (רשימות של Intel)',
  'הכרטיס הגרפי (NVIDIA)',
  'חתימה של המובלעת על כל תשובה',
];

export interface EnclavePanelProps {
  /** The model checked, as the parent chose it. */
  model: string;
  /** Runs one fresh check (the same one every encrypted call makes). */
  check: (signal: AbortSignal) => Promise<EnclaveReport>;
  copyText: (text: string) => Promise<void>;
  now: () => number;
  onClose: () => void;
}

type State = { kind: 'checking' } | { kind: 'done'; report: EnclaveReport; at: number } | { kind: 'error'; detail: string };

const timeFormat = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'medium' });

/** The values a report holds, as lines of text: what is shown, and what "copy" copies. Only values the check read. */
function valueLines(report: EnclaveReport): [string, string][] {
  const lines: [string, string][] = [['nonce', report.nonce]];
  if (report.model) lines.push(['model', report.model]);
  if (report.keyAddress) lines.push(['model key address', report.keyAddress]);
  const m = report.measurements;
  if (m) {
    lines.push(['quote version', String(m.version)], ['TEE_TCB_SVN', m.teeTcbSvn], ['MRSEAM', m.mrSeam], ['MRTD', m.mrTd]);
    m.rtmr.forEach((value, i) => lines.push([`RTMR${i}`, value]));
  }
  return lines;
}

/**
 * The parent's panel for an end-to-end encrypted model: runs the enclave check now and shows
 * what passed, what failed, what is not checked, and the values the check read. Opened only in
 * a parent's own use. Nothing in it is kept: closing it forgets the result.
 */
export function EnclavePanel({ model, check, copyText, now, onClose }: EnclavePanelProps) {
  const sheet = useRef<HTMLElement>(null);
  const [state, setState] = useState<State>({ kind: 'checking' });
  const [copied, setCopied] = useState(false);
  const running = useRef<AbortController | null>(null);

  // Starts a check; its result is set when it comes, never for a check that was stopped.
  const start = useCallback(() => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    void check(controller.signal).then(
      (report) => {
        if (!controller.signal.aborted) setState({ kind: 'done', report, at: now() });
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setState({ kind: 'error', detail: err instanceof AiError ? err.revealDetail() || err.reason : '' });
      },
    );
  }, [check, now]);

  useEffect(() => {
    start();
    return () => running.current?.abort();
  }, [start]);

  // Focus goes into the panel when it opens and back to where it was when it closes.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    sheet.current?.focus();
    return () => before?.focus();
  }, []);

  const report = state.kind === 'done' ? state.report : null;
  const allPassed = report !== null && report.failed === null;

  return (
    <div
      className="sheet-layer"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <button type="button" className="scrim" aria-label="סגירה" onClick={onClose} />
      <section ref={sheet} className="sheet enclave-panel" role="dialog" aria-modal="true" aria-labelledby="enclave-title" tabIndex={-1}>
        <div className="enclave-head">
          <h2 id="enclave-title" className="sheet-title">
            בדיקת ההצפנה
          </h2>
          <button type="button" className="icon-button" aria-label="סגירה" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <p className="muted enclave-model">
          <bdi dir="ltr">{model}</bdi> · Venice{state.kind === 'done' && <> · נבדק <bdi dir="ltr">{timeFormat.format(state.at)}</bdi></>}
        </p>

        {state.kind === 'checking' && (
          <p role="status" className="enclave-summary">
            בודקים עכשיו…
          </p>
        )}
        {state.kind === 'error' && (
          <div role="status" className="enclave-summary failed">
            <p>הבדיקה לא הסתיימה, אז אין לה תוצאה.</p>
            {state.detail && (
              <p className="enclave-detail">
                <bdi dir="ltr">{state.detail}</bdi>
              </p>
            )}
          </div>
        )}
        {report && (
          <>
            <p role="status" className={allPassed ? 'enclave-summary ok' : 'enclave-summary failed'}>
              {/* Not by colour alone: the green and the red look alike to a colour-blind eye. */}
              <span className="enclave-mark" aria-hidden="true">
                {allPassed ? <CheckIcon /> : <CloseIcon />}
              </span>
              {allPassed ? 'כל הבדיקות שהאפליקציה עושה עברו. כל הודעה מוצפנת למודל הזה עוברת את אותה בדיקה לפני שהיא יוצאת.' : 'בדיקה נכשלה. כשהבדיקה נכשלת, הודעה מוצפנת לא יוצאת בכלל.'}
            </p>
            <h3 className="enclave-heading">מה נבדק עכשיו, בטלפון</h3>
            <ul className="enclave-list">
              {ENCLAVE_STEPS.map((step) => {
                const passed = report.passed.includes(step);
                const failed = report.failed?.step === step;
                return (
                  <li key={step} className={passed ? (SHOWN_BY_THE_PHONE.includes(step) ? 'passed ok' : 'passed') : failed ? 'failed' : 'not-reached'} data-step={step}>
                    <span className="enclave-mark" aria-hidden="true">
                      {passed ? <CheckIcon /> : failed ? <CloseIcon /> : '–'}
                    </span>
                    <span>
                      <span className="visually-hidden">{passed ? 'עבר: ' : failed ? 'נכשל: ' : 'לא נבדק: '}</span>
                      {STEP_TEXT[step]}
                      {failed && report.failed?.error.revealDetail() && (
                        <span className="enclave-detail">
                          {' '}
                          <bdi dir="ltr">{report.failed.error.revealDetail()}</bdi>
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
            <h3 className="enclave-heading">לא נבדק בכלל</h3>
            <ul className="enclave-list">
              {NOT_CHECKED.map((text) => (
                <li key={text} className="not-reached">
                  <span className="enclave-mark" aria-hidden="true">
                    –
                  </span>
                  <span>{text}</span>
                </li>
              ))}
            </ul>
            <h3 className="enclave-heading">הערכים שהבדיקה קראה</h3>
            <p className="muted enclave-note">רק ערכים שהבדיקה עצמה קראה. ערכי המובלעת מוצגים רק מדוח שהחתימה של Intel עליו עברה. אפשר להשוות אותם לבדיקה נוספת או לכלי בדיקה אחר.</p>
            <dl className="enclave-values" dir="ltr">
              {valueLines(report).map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}

        <div className="enclave-actions">
          <button
            type="button"
            className="small-button"
            disabled={state.kind === 'checking'}
            onClick={() => {
              setState({ kind: 'checking' });
              setCopied(false);
              start();
            }}
          >
            <RetryIcon />
            <span>לבדוק שוב</span>
          </button>
          {report && (
            <button
              type="button"
              className="small-button"
              onClick={() => {
                const text = [`model checked: ${model}`, ...valueLines(report).map(([label, value]) => `${label}: ${value}`)].join('\n');
                void copyText(text).then(
                  () => setCopied(true),
                  () => setCopied(false),
                );
              }}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
              <span>{copied ? 'הועתק' : 'העתקת הערכים'}</span>
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
