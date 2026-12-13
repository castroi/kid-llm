import { useRef, useState, type ChangeEvent } from 'react';
import type { ParentServices } from '../app/parentServices';
import { BackupError } from '../core/backup';
import { chatsText, importText, sizeText } from '../core/parentMessages';
import type { Backup, HandOver } from '../storage/backup';

const HANDED: Record<HandOver, string> = {
  shared: 'הקובץ נמסר. כדאי לוודא שהוא נשמר במקום פרטי.',
  downloaded: 'הקובץ ירד למכשיר. כדאי לשמור אותו במקום פרטי.',
  cancelled: 'השמירה בוטלה. הקובץ עדיין מוכן.',
  failed: 'חלון השיתוף לא נפתח. כדאי לנסות שוב.',
};

/** What the parent is told about memory notes a backup left out because they hold a key or a token. */
function leftOutText(count: number): string {
  if (count === 0) return '';
  return count === 1
    ? 'הערת זיכרון אחת לא נכנסה לקובץ, כי יש בה חלק ממפתח ה-API או מטוקן של שרת כלים. כדאי למחוק אותה בכרטיס "זיכרון: ההערות".'
    : `${count} הערות זיכרון לא נכנסו לקובץ, כי יש בהן חלק ממפתח ה-API או מטוקן של שרת כלים. כדאי למחוק אותן בכרטיס "זיכרון: ההערות".`;
}


/**
 * Backup, in the parent area: every chat into one file, and a file's chats back onto the phone.
 * Making the file and handing it over are two taps: Safari opens the share sheet only
 * straight from a tap, and reading the chats first would take too long for that.
 */
export function BackupCard({ parent, onImported }: { parent: ParentServices; onImported?: () => void }) {
  const [backup, setBackup] = useState<Backup | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const picker = useRef<HTMLInputElement>(null);

  const make = async () => {
    setBusy(true);
    setBackup(null);
    setStatus('מכין את הקובץ...');
    try {
      const made = await parent.makeBackup();
      // Notes left out because they hold a key or a token are said in the status line, so VoiceOver hears it too.
      const leftOut = leftOutText(made.notesLeftOut ?? 0);
      if (made.chats === 0 && (made.notes ?? 0) === 0) setStatus(['אין שיחות באייפון, אז אין מה לגבות.', leftOut].filter(Boolean).join(' '));
      else {
        setBackup(made);
        setStatus(leftOut);
      }
    } catch {
      setStatus('הכנת הגיבוי לא הצליחה. כדאי לנסות שוב.');
    }
    setBusy(false);
  };

  const hand = async (made: Backup) => {
    const how = await parent.saveBackup(made).catch(() => 'failed' as const);
    // The note about left-out memory notes stays with what the hand-over says, so it isn't lost before the parent acts on it.
    setStatus([HANDED[how], leftOutText(made.notesLeftOut ?? 0)].filter(Boolean).join(' '));
    // Handed over: the file is let go, so it doesn't stay in memory while the area is open.
    if (how === 'shared' || how === 'downloaded') setBackup(null);
  };

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // The same file can be picked again later.
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setStatus('מייבא...');
    try {
      setStatus(importText(await parent.importBackup(file)));
      // Notes it brought wait in the memory card, which shows them now.
      onImported?.();
    } catch (err) {
      setStatus(err instanceof BackupError ? 'זה לא קובץ גיבוי של האפליקציה. שום דבר לא יובא.' : 'הייבוא לא הצליח. שום דבר לא יובא.');
    }
    setBusy(false);
  };

  return (
    <section className="card">
      <h2 className="card-title">גיבוי השיחות</h2>
      <p className="hint">
        הגיבוי הוא קובץ אחד עם כל השיחות שבאייפון, שלה ושל מצב הורים, כולל התמונות, הקבצים ושמות הקבצים שבהן, ועם הערות הזיכרון. מפתח ה-API, קוד ההורים וההגדרות אף פעם לא נמצאים בו. הקובץ לא מוצפן: מי שמקבל אותו יכול לקרוא את השיחות, ולכן כדאי לשמור אותו במקום פרטי.
      </p>
      <p className="hint">מה שכלי קרא נשמר עם התשובה ונכנס לגיבוי, כמו שאר השיחה. כך גם פתקים ששרת כלים של ההורים קרא יכולים להגיע לקובץ הגיבוי.</p>
      <p className="hint">גם הערות הזיכרון נכנסות לגיבוי, שלה ושל ההורים, בלי הצפנה. הערות שמגיעות מקובץ בייבוא לא נשלחות עם שום הודעה עד שהורה מאשר כל אחת בכרטיס "זיכרון: ההערות", כי מי שיכול לשנות את הקובץ יכול לכתוב בו כל הערה.</p>
      <button type="button" className="button" disabled={busy} onClick={() => void make()}>
        הכנת קובץ גיבוי
      </button>
      {backup && (
        <>
          <p className="hint">
            הקובץ מוכן: {chatsText(backup.chats)}
            {(backup.notes ?? 0) > 0 && `, ${backup.notes === 1 ? 'הערת זיכרון אחת' : `${backup.notes} הערות זיכרון`}`}, <bdi dir="ltr">{sizeText(backup.file.size)}</bdi>.
          </p>
          <button type="button" className="button primary" onClick={() => void hand(backup)}>
            שמירת הקובץ
          </button>
        </>
      )}
      <p className="hint">ייבוא מוסיף לאייפון את השיחות שבקובץ. שיחה שכבר נמצאת באייפון לא משתנה, ושום דבר לא נמחק. האפליקציה לא יכולה לדעת אם מישהו שינה את הקובץ: מי שיכול לשנות אותו יכול להכניס לרשימת השיחות שלה כל טקסט וכל תמונה, בלי הנחיות הבטיחות ובלי בדיקת התמונות של הספק. לכן כדאי לייבא רק קובץ שהאפליקציה הזאת הכינה ושנשמר במקום שרק הורה יכול לשנות.</p>
      <button type="button" className="button" disabled={busy} onClick={() => picker.current?.click()}>
        ייבוא מקובץ גיבוי
      </button>
      {/* The phone's own file picker opens from the button; this input is never seen, and is hidden from VoiceOver too (the button is what is used). Any file can be picked: what it is comes from its first bytes. */}
      <input ref={picker} className="visually-hidden" type="file" tabIndex={-1} aria-hidden="true" aria-label="קובץ גיבוי לייבוא" onChange={(event) => void pick(event)} />
      <p className="status" role="status">
        {status}
      </p>
    </section>
  );
}
