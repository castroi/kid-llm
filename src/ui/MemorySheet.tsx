import { useEffect, useRef, useState } from 'react';
import type { NoteSaved } from '../app/useChat';
import { blocks, MAX_NOTE_CHARS, noteFrom, noteProblems, type MemoryAudience } from '../core/memory';
import { NoteProblems } from './MemoryCard';

export interface MemorySheetProps {
  /** The message typed in the chat, as it starts the note (one line, cut to the longest note). */
  text: string;
  /** Whose list the note goes to: set when the sheet opened, from whose chat it is. */
  audience: MemoryAudience;
  /** Whether a text holds a piece of a saved key or token (the screen never holds them). */
  hasSecret: (text: string) => boolean;
  /** Saves the note; what it did. */
  onSave: (text: string) => NoteSaved;
  /** Closes the sheet; `saved` when the note was saved. */
  onClose: (saved: boolean) => void;
}

const FAILED: Record<Exclude<NoteSaved, 'saved'>, string> = {
  problem: 'אי אפשר לשמור את ההערה. כדאי לתקן אותה.',
  duplicate: 'ההערה הזאת כבר שמורה.',
  full: 'אין מקום להערה. אפשר למחוק הערות באזור ההורים.',
  failed: 'האייפון לא שמר את ההערה.',
};

/**
 * A parent's own use only: saves a message typed in a chat as a memory note, after the parent
 * reads and edits it, and after the checks. Focus goes to the text when it opens; Escape and
 * the backdrop close it.
 */
export function MemorySheet({ text, audience, hasSecret, onSave, onClose }: MemorySheetProps) {
  const [note, setNote] = useState(() => noteFrom(text));
  const [line, setLine] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const problems = note.trim() === '' ? [] : noteProblems(note, hasSecret);
  const blocked = note.trim() === '' || blocks(problems);
  const save = () => {
    if (blocked) return setLine(note.trim() === '' ? 'ההערה ריקה.' : FAILED.problem);
    const done = onSave(note);
    if (done === 'saved') onClose(true);
    else setLine(FAILED[done]);
  };

  return (
    <div
      className="sheet-layer"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose(false);
      }}
    >
      <button type="button" className="scrim" aria-label="סגירה" onClick={() => onClose(false)} />
      <section className="sheet" role="dialog" aria-modal="true" aria-labelledby="memory-sheet-title">
        <h2 id="memory-sheet-title" className="sheet-title">
          שמירה בזיכרון
        </h2>
        <p className="hint">{audience === 'kid' ? 'ההערה תישמר בהערות שלה, ותישלח עם ההודעות שלה במצבים שסומנו באזור ההורים.' : 'ההערה תישמר בהערות של ההורים, ותישלח בשיחות של הורים שהזיכרון פועל בהן.'}</p>
        <label htmlFor="memory-sheet-note">ההערה</label>
        <input
          ref={field}
          id="memory-sheet-note"
          className="input"
          type="text"
          dir="auto"
          autoComplete="off"
          maxLength={MAX_NOTE_CHARS}
          value={note}
          aria-invalid={blocks(problems) || undefined}
          aria-describedby={problems.length > 0 ? 'memory-sheet-problems' : undefined}
          onChange={(event) => {
            setNote(event.target.value);
            setLine('');
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            save();
          }}
        />
        <p className="hint">כדאי לקצר לעובדה אחת, בלי פרטים מזהים. הערה היא מידע בשביל המודל, לא הוראה.</p>
        <NoteProblems problems={problems} id="memory-sheet-problems" />
        <p className="status" role="status">
          {line}
        </p>
        <div className="button-row">
          <button type="button" className="button primary" aria-disabled={blocked || undefined} onClick={save}>
            שמירה
          </button>
          <button type="button" className="button" onClick={() => onClose(false)}>
            ביטול
          </button>
        </div>
      </section>
    </div>
  );
}
