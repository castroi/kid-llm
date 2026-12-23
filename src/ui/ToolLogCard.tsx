import { useState } from 'react';
import type { ParentServices } from '../app/parentServices';
import { MAX_LOGGED_CALLS, type LoggedToolCall } from '../storage/toolLog';

const when = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

const OUTCOMES: Record<LoggedToolCall['outcome'], string> = {
  sent: 'נשלחה, ולא נרשמה תשובה',
  answered: 'נענתה',
  failed: 'נכשלה',
  stopped: 'נעצרה אחרי שנשלחה',
};

/** The parent's view of every tool call that left the phone (src/storage/toolLog.ts). Read once, as the area opens. */
export function ToolLogCard({ parent }: { parent: ParentServices }) {
  const [calls] = useState(() => parent.loadToolLog());
  return (
    <section className="card">
      <h2 className="card-title">מה נשלח לכלים</h2>
      <p className="hint">
        כל קריאה לכלי נרשמת כאן ברגע שהיא יוצאת מהאייפון, גם אם התשובה נעצרה, נכשלה או הוחלפה. נשמרות {MAX_LOGGED_CALLS} הקריאות האחרונות, עם תחילת מה שחזר (גם מפתק ששרת של ההורים קרא), רק באייפון הזה, בלי הצפנה ולא בגיבוי. "מחיקת כל השיחות" מוחקת גם אותן. קריאות משיחה בסתר לא נרשמות. כשאין מקום באייפון הישנות נמחקות קודם, ומה שחזר יכול לא להישמר. קריאה יכולה גם לצאת בלי להירשם, וזה מופיע בבעיות האחרונות בכרטיס "כלים".
      </p>
      {calls.length === 0 ? (
        <p className="hint">עוד לא נרשמו קריאות.</p>
      ) : (
        <details className="more">
          <summary>הקריאות שנרשמו ({calls.length}), מהחדשה לישנה</summary>
          {calls.map((call) => (
            <details key={call.id} className="more tool-fields tool-log">
              <summary>
                <bdi dir="ltr">{call.name}</bdi> · <bdi>{when.format(call.at)}</bdi> · {OUTCOMES[call.outcome]}
              </summary>
              <dl>
                <div>
                  <dt>השרת</dt>
                  <dd>
                    <bdi dir="ltr">{call.server}</bdi>
                  </dd>
                </div>
                <div>
                  <dt>מי השתמש באפליקציה</dt>
                  <dd>{call.parentUse ? 'הורים' : 'הילדה'}</dd>
                </div>
                <div>
                  <dt>מה נשלח</dt>
                  <dd className="tool-text" dir="ltr">
                    {call.sent}
                  </dd>
                </div>
                {call.result !== undefined && (
                  <div>
                    <dt>מה חזר</dt>
                    <dd className="tool-text" dir="auto">
                      {call.result}
                    </dd>
                    {call.resultChars !== undefined && call.resultChars > call.result.length && (
                      <dd className="muted">
                        נשמרו {call.result.length.toLocaleString('en-US')} התווים הראשונים מתוך {call.resultChars.toLocaleString('en-US')}.
                      </dd>
                    )}
                  </div>
                )}
              </dl>
            </details>
          ))}
        </details>
      )}
    </section>
  );
}
