import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ParentServices } from '../app/parentServices';
import { addNote, blocks, MAX_MEMORY_CHARS, MAX_NOTES, memorySize, NOTE_PROBLEM_TEXT, noteProblems, withoutNote, type MemoryAudience, type MemoryMode, type MemoryNotes, type NoteProblem, type PendingNote } from '../core/memory';
import type { Settings } from '../storage/settings';

const MODE_NAMES: Record<MemoryMode, string> = { chat: 'שיחה', math: 'חשבון', tools: 'כלים' };
const MEMORY_MODE_LIST: readonly MemoryMode[] = ['chat', 'math', 'tools'];

/** What the checks found in a note, said in words: what stops saving first, then what to look at. */
export function NoteProblems({ problems, id }: { problems: readonly NoteProblem[]; id: string }) {
  const shown = problems.filter((problem) => problem !== 'empty');
  if (shown.length === 0) return null;
  return (
    <ul id={id} className="hint warning note-problems">
      {shown.map((problem) => (
        <li key={problem}>{NOTE_PROBLEM_TEXT[problem]}</li>
      ))}
    </ul>
  );
}

/**
 * The memory settings, inside the parent area's form and saved with "שמירה": whether a new
 * parent's own chat starts with memory on, and in which of her modes her notes go.
 */
export function MemorySettings({ draft, change }: { draft: Settings; change: (patch: Partial<Settings>) => void }) {
  const modes = draft.kidMemoryModes ?? [];
  const toggleMode = (mode: MemoryMode, on: boolean) => {
    const next = MEMORY_MODE_LIST.filter((m) => (m === mode ? on : modes.includes(m)));
    change({ kidMemoryModes: next.length > 0 ? next : undefined });
  };
  return (
    <section className="card">
      <h2 className="card-title">זיכרון: מתי ההערות נשלחות</h2>
      <p className="hint">
        הערות הזיכרון נשלחות לספק עם ההודעות, אחרי ההנחיות שכתבתם, כמידע ולא כהוראות. ההערות שלה נשלחות רק כשהאפליקציה בשימוש של ילדה, וההערות של ההורים רק בשיחה של הורים במצב הורים. אף פעם לא במצב "חיפוש" (גם לא כשבשיחה של הורים החיפוש ברשת פועל), ואף פעם לא עם בקשת ציור. עם מודל מוצפן מקצה לקצה (<bdi dir="ltr" lang="en">E2EE</bdi>) הן נשלחות מוצפנות, ועם כל מודל אחר הספק רואה אותן. כל הערה נשלחת עם כל הודעה, ולכן גם עולה בכל הודעה.
      </p>
      <fieldset className="field" aria-describedby="kid-memory-hint">
        <legend>ההערות שלה נשלחות במצבים</legend>
        {MEMORY_MODE_LIST.map((mode) => (
          <label key={mode} className="check">
            <input type="checkbox" checked={modes.includes(mode)} onChange={(event) => toggleMode(mode, event.target.checked)} />
            <span>{MODE_NAMES[mode]}</span>
          </label>
        ))}
        <p id="kid-memory-hint" className="hint">
          בלי סימון, ההערות שלה לא נשלחות. במצב "כלים" המודל יכול להעתיק הערה לבקשה שהוא שולח לשרת כלים שסומן כשלה.
        </p>
      </fieldset>
      <div className="field">
        <label className="check">
          <input type="checkbox" checked={draft.memoryDefault === true} aria-describedby="memory-default-hint" onChange={(event) => change({ memoryDefault: event.target.checked ? true : undefined })} />
          <span>שיחה חדשה של הורים מתחילה עם זיכרון פועל</span>
        </label>
        <p id="memory-default-hint" className="hint">
          בכל שיחה של הורים אפשר להפעיל ולכבות את הזיכרון בבחירת המודל. שיחה בסתר תמיד מתחילה עם זיכרון כבוי, וממנה אף פעם לא נשמרת הערה. במצב "כלים" המודל יכול להעתיק הערה לבקשה שהוא שולח לשרת כלים.
        </p>
      </div>
    </section>
  );
}

const AUDIENCE_TITLES: Record<MemoryAudience, string> = { kid: 'ההערות שלה', parent: 'ההערות של ההורים' };
const AUDIENCE_HINTS: Record<MemoryAudience, string> = {
  kid: 'נשלחות רק עם ההודעות שלה, במצבים שסומנו למעלה. עדיף לא לכתוב כאן פרטים מזהים: שם מלא, כתובת, בית ספר, טלפון.',
  parent: 'נשלחות רק בשיחה של הורים שהזיכרון פועל בה, במצב הורים.',
};

/**
 * The memory notes, in the parent area: hers and a parent's, kept apart, and those an imported
 * backup brought, waiting for approval. Saved the moment they change, apart from "שמירה"
 * (src/storage/memory.ts). Every note goes through the checks before it is saved.
 */
export function MemoryCard({ parent, newId = () => crypto.randomUUID() }: { parent: ParentServices; newId?: () => string }) {
  const [notes, setNotes] = useState<MemoryNotes>(() => parent.loadMemory());
  const [typed, setTyped] = useState<Record<MemoryAudience, string>>({ kid: '', parent: '' });
  // Checked once per change of what was typed, not on every render (the secret check reads the settings).
  const kidProblems = useMemo(() => (typed.kid.trim() === '' ? [] : noteProblems(typed.kid, parent.noteHasSecret)), [typed.kid, parent]);
  const parentProblems = useMemo(() => (typed.parent.trim() === '' ? [] : noteProblems(typed.parent, parent.noteHasSecret)), [typed.parent, parent]);
  // An imported note gets the same warnings as one typed here, so a parent sees what to look at before approving.
  const pendingProblems = useMemo(() => new Map(notes.pending.map((note) => [note.id, noteProblems(note.text, parent.noteHasSecret)])), [notes.pending, parent]);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const ids = useId();
  const deleteButtons = useRef<Record<string, HTMLButtonElement | null>>({});
  const inputs = useRef<Record<MemoryAudience, HTMLInputElement | null>>({ kid: null, parent: null });
  const deleteQuestion = useRef<HTMLParagraphElement>(null);
  // The delete question takes focus when it opens, since the button that opened it is gone.
  useEffect(() => {
    if (deleting !== null) deleteQuestion.current?.focus();
  }, [deleting]);

  /** Writes a change made to the notes as they are on the phone now (another tab may have changed them). */
  const write = (change: (now: MemoryNotes) => MemoryNotes | string, done: string): boolean => {
    const now = parent.loadMemory();
    const next = change(now);
    if (typeof next === 'string') {
      setNotes(now);
      setStatus(next);
      return false;
    }
    if (!parent.saveMemory(next)) {
      setNotes(now);
      setStatus('האייפון לא שמר את השינוי.');
      return false;
    }
    setNotes(next);
    setStatus(done);
    return true;
  };

  const add = (audience: MemoryAudience, text: string, done: string, after?: (now: MemoryNotes) => MemoryNotes): boolean =>
    write((now) => {
      const added = addNote(now, audience, text, newId(), parent.noteHasSecret);
      if (!added.ok) return added.why === 'full' ? `אין מקום להערה: עד ${MAX_NOTES} הערות ועד ${MAX_MEMORY_CHARS} תווים.` : added.why === 'duplicate' ? 'ההערה הזאת כבר שמורה.' : 'אי אפשר לשמור את ההערה. כדאי לתקן אותה.';
      return after ? after(added.notes) : added.notes;
    }, done);

  const approve = (note: PendingNote) => {
    // Already in its list (added by hand since the import): approving it only clears it from the waiting ones.
    const already = addNote(parent.loadMemory(), note.audience, note.text, newId(), parent.noteHasSecret);
    const done = !already.ok && already.why === 'duplicate' ? write((now) => withoutNote(now, note.id), 'ההערה כבר הייתה שמורה, והוסרה מההערות שמחכות.') : add(note.audience, note.text, 'ההערה אושרה ונוספה לזיכרון.', (next) => withoutNote(next, note.id));
    if (!done) return;
    // The approved note's buttons are gone: focus goes to the list it joined.
    window.setTimeout(() => inputs.current[note.audience]?.focus(), 0);
  };

  const cancelDelete = (id: string) => {
    setDeleting(null);
    window.setTimeout(() => deleteButtons.current[id]?.focus(), 0);
  };

  const remove = (id: string, done: string, focusAfter: MemoryAudience) => {
    setDeleting(null);
    write((now) => withoutNote(now, id), done);
    // The deleted note's button is gone: focus goes to its list's field.
    window.setTimeout(() => inputs.current[focusAfter]?.focus(), 0);
  };

  return (
    <section className="card">
      <h2 className="card-title">זיכרון: ההערות</h2>
      <p className="hint">
        הערות קצרות שנשלחות עם ההודעות, כך שאין צורך לכתוב שוב אותו דבר. נשמרות רק באייפון הזה, מיד ובלי "שמירה", ונכנסות לגיבוי. המודל לא כותב הערות בעצמו: רק הורה מוסיף הערה, כאן או בכפתור "לזיכרון" שליד הודעה שנכתבה בשיחה, במצב הורים. "מחיקת כל השיחות" מוחקת גם את כל ההערות.
      </p>

      {notes.pending.length > 0 && (
        <div className="field">
          <h3 className="field-title">הערות מקובץ גיבוי שמחכות לאישור</h3>
          <p className="hint">הערה כאן לא נשלחת עם שום הודעה עד שמאשרים אותה. אם לא ברור מאיפה היא הגיעה, כדאי לדחות אותה.</p>
          <ul className="note-list">
            {notes.pending.map((note) => (
              <li key={note.id} className="note-item">
                <span className="note-text">
                  <span className="visually-hidden">{note.audience === 'kid' ? 'שלה: ' : 'של ההורים: '}</span>
                  <span aria-hidden="true" className="note-audience">
                    {note.audience === 'kid' ? 'שלה' : 'של ההורים'} ·{' '}
                  </span>
                  <bdi dir="auto">{note.text}</bdi>
                </span>
                <NoteProblems problems={pendingProblems.get(note.id) ?? []} id={`${ids}-pending-${note.id}`} />
                <div className="button-row">
                  <button type="button" className="small-button" aria-label={`אישור ההערה: ${note.text}`} aria-describedby={(pendingProblems.get(note.id) ?? []).some((p) => p !== 'empty') ? `${ids}-pending-${note.id}` : undefined} onClick={() => approve(note)}>
                    אישור
                  </button>
                  <button type="button" className="small-button" aria-label={`דחיית ההערה: ${note.text}`} onClick={() => remove(note.id, 'ההערה נדחתה ונמחקה.', note.audience)}>
                    דחייה
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(['kid', 'parent'] as const).map((audience) => {
        const list = notes[audience];
        const problems = audience === 'kid' ? kidProblems : parentProblems;
        const field = `${ids}-${audience}`;
        const submit = () => {
          if (add(audience, typed[audience], 'ההערה נשמרה.')) setTyped((now) => ({ ...now, [audience]: '' }));
        };
        return (
          <div key={audience} className="field">
            <h3 className="field-title">{AUDIENCE_TITLES[audience]}</h3>
            <p className="hint">{AUDIENCE_HINTS[audience]}</p>
            <p className="hint">
              <bdi dir="ltr">{memorySize(list)}</bdi> מתוך <bdi dir="ltr">{MAX_MEMORY_CHARS}</bdi> תווים, <bdi dir="ltr">{list.length}</bdi> מתוך <bdi dir="ltr">{MAX_NOTES}</bdi> הערות.
            </p>
            {list.length === 0 ? (
              <p className="hint">אין הערות.</p>
            ) : (
              <ul className="note-list">
                {list.map((note) => (
                  <li key={note.id} className="note-item">
                    <bdi dir="auto" className="note-text">
                      {note.text}
                    </bdi>
                    {deleting === note.id ? (
                      <div
                        className="confirm"
                        role="group"
                        aria-labelledby={`${ids}-delete-${note.id}`}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') cancelDelete(note.id);
                        }}
                      >
                        <p id={`${ids}-delete-${note.id}`} tabIndex={-1} ref={deleteQuestion}>
                          למחוק את ההערה? אי אפשר לבטל את זה.
                        </p>
                        <div className="button-row">
                          <button type="button" className="small-button danger" onClick={() => remove(note.id, 'ההערה נמחקה.', audience)}>
                            כן, למחוק
                          </button>
                          <button
                            type="button"
                            className="small-button"
                            onClick={() => cancelDelete(note.id)}
                          >
                            ביטול
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        ref={(el) => {
                          deleteButtons.current[note.id] = el;
                        }}
                        type="button"
                        className="small-button"
                        aria-label={`מחיקת ההערה: ${note.text}`}
                        onClick={() => setDeleting(note.id)}
                      >
                        מחיקה
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <label htmlFor={field}>{audience === 'kid' ? 'הערה חדשה שלה' : 'הערה חדשה של ההורים'}</label>
            <input
              ref={(el) => {
                inputs.current[audience] = el;
              }}
              id={field}
              className="input"
              type="text"
              dir="auto"
              autoComplete="off"
              value={typed[audience]}
              aria-describedby={problems.length > 0 ? `${field}-problems` : undefined}
              aria-invalid={blocks(problems) || undefined}
              onChange={(event) => {
                setTyped((now) => ({ ...now, [audience]: event.target.value }));
                setStatus('');
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                submit();
              }}
            />
            <NoteProblems problems={problems} id={`${field}-problems`} />
            <button type="button" className="button" aria-disabled={typed[audience].trim() === '' || blocks(problems) || undefined} onClick={submit}>
              הוספה
            </button>
          </div>
        );
      })}
      <p className="status" role="status">
        {status}
      </p>
    </section>
  );
}
