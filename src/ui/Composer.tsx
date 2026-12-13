import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type Ref, type RefObject } from 'react';
import { AttachmentError, limitFor, MAX_DOCUMENTS, withinLimits, type Attachment, type AttachmentProblem, type LimitProblem } from '../core/attachment';
import { MAX_MESSAGE_CHARS, type SearchChoice } from '../core/chat';
import { limitMessage, NO_MORE_FILES_MESSAGE, PREPARING_FILES_MESSAGE, pickMessage } from '../core/kidMessages';
import { modeName, type ModeId } from '../core/modes';
import { BlobImage } from './BlobImage';
import { fileLabel, FileName } from './FileName';
import { AttachIcon, ChevronDownIcon, CloseIcon, FileIcon, ModeIcon, SendIcon, StopIcon } from './icons';

const MAX_HEIGHT_PX = 140;

/** What the phone's picker offers: pictures, PDF and Word. What a picked file really is gets checked from its bytes. */
const PICKABLE = 'image/*,application/pdf,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx';

/** A file in the message box: being made ready, or ready to go. Its id stays with it, so a file she took off doesn't come back when it is ready. */
type Item = { id: number; attachment: null } | { id: number; attachment: Attachment };

/** What a picked file probably is, by what the phone says of it: only to skip making ready a file that could not fit anyway. */
const looksLikeDocument = (file: File) => file.type === 'application/pdf' || /\.(pdf|docx)$/i.test(file.name);

export interface ComposerProps {
  mode: ModeId;
  /** The model behind the mode, shown next to the mode's name; empty when the mode has none. */
  model: string;
  writing: boolean;
  /** She can type, but can't send (the chat isn't set up yet). */
  blocked: boolean;
  /**
   * Makes a picked file ready to attach, a picture smaller when `smaller` (the message has more
   * than one); rejects with an AttachmentError. null when she can't attach here (no model for
   * files, or a mode that takes none): no button is shown.
   */
  attach: ((file: File, smaller: boolean) => Promise<Attachment>) | null;
  /** How many pictures one message can carry (src/storage/settings.ts `pictureLimitFor`). */
  pictureLimit?: number;
  /** True when the message was taken; the box is cleared then. */
  onSend: (text: string, attachments: Attachment[]) => boolean;
  onStop: () => void;
  onPickMode: () => void;
  /** Told whether she has started a message: text in the box, or a file picked or being made ready. */
  onDraftChange?: (started: boolean) => void;
  /**
   * A parent's own chat only: the model's name becomes a button that opens the model picker, and
   * shows whether the chat searches the web. Absent in her use and on her chats.
   */
  modelPicker?: { search: SearchChoice; onOpen: () => void; /** A parent's own memory notes go with the chat's calls in this mode. */ memory?: boolean };
  /** The model button, for the picker to send focus back to. Apart from `modelPicker`: a ref is not render data. */
  modelButtonRef?: Ref<HTMLButtonElement>;
  /**
   * A parent's own chat only: the skill button (`canPick`: at least one skill is written) and the
   * attached skill's chip, on the row of file chips. `attached`: the skill's name, null when the
   * settings no longer hold it, absent when none is attached. Absent in her use and on her chats.
   */
  skills?: { canPick: boolean; attached?: string | null; note?: string; onOpen: () => void; onRemove: () => void };
  /** The skill button, for the skill sheet to send focus back to. */
  skillButtonRef?: RefObject<HTMLButtonElement | null>;
}

/** On the chip of a skill the settings no longer hold. */
export const SKILL_GONE_MESSAGE = 'המיומנות נמחקה, ולא נשלח איתה דבר';
/** On the chip of a skill that names tool servers, in a mode other than tools. */
export const SKILL_TOOLS_ONLY_MESSAGE = 'הכלים של המיומנות פועלים רק במצב "כלים"';
/** On the chip of a skill whose servers offer no tool that is on, in the tools mode. */
export const SKILL_NO_TOOLS_MESSAGE = 'אין כלי פעיל בשרתים של המיומנות';

const SEARCH_STATE: Record<SearchChoice, string> = { off: 'בלי חיפוש ברשת', auto: 'חיפוש ברשת: המודל מחליט', on: 'חיפוש ברשת: תמיד' };

/** Where she writes. Enter makes a new line, as on any phone keyboard; the button sends. */
export function Composer({ mode, model, writing, blocked, attach, pictureLimit = 1, onSend, onStop, onPickMode, onDraftChange, modelPicker, modelButtonRef, skills, skillButtonRef }: ComposerProps) {
  const [text, setText] = useState('');
  const [items, setItems] = useState<readonly Item[]>([]);
  const [problem, setProblem] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const attachButton = useRef<HTMLButtonElement>(null);
  const chips = useRef<HTMLUListElement>(null);
  const ownSkillButton = useRef<HTMLButtonElement>(null);
  const skillButton = skillButtonRef ?? ownSkillButton;
  const modeButton = useRef<HTMLButtonElement>(null);
  // The files as they are now, for the work that makes picked files ready one after another.
  const current = useRef<readonly Item[]>([]);
  const nextId = useRef(0);
  // After she takes a file off, focus goes to the next file's remove button, or to the attach button.
  const focusAfterRemove = useRef<number | 'attach' | null>(null);

  const update = (change: (items: readonly Item[]) => readonly Item[]) => {
    current.current = change(current.current);
    setItems(current.current);
  };
  // Files picked where files can go don't follow her into a mode where they can't.
  const shown = attach ? items : [];
  const ready = shown.flatMap((item) => (item.attachment ? [item.attachment] : []));
  const preparing = shown.some((item) => item.attachment === null);
  const pictures = ready.filter((a) => a.kind === 'image').length;
  const full = pictures >= pictureLimit && ready.length - pictures >= MAX_DOCUMENTS;
  // The parent lowered how many pictures a message can carry while these waited: she is told, and takes some off before sending.
  const tooMany = withinLimits(ready, pictureLimit).length < ready.length;

  const started = text.trim() !== '' || shown.length > 0;
  useEffect(() => {
    onDraftChange?.(started);
  }, [started, onDraftChange]);

  // Grows with the text up to a few lines, then scrolls inside.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text]);

  useEffect(() => {
    const target = focusAfterRemove.current;
    if (target === null) return;
    focusAfterRemove.current = null;
    const next = target === 'attach' ? null : chips.current?.querySelector<HTMLElement>(`[data-remove="${target}"]`);
    (next ?? attachButton.current)?.focus();
  }, [items]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (preparing || tooMany) return;
    if (onSend(text, ready)) {
      setText('');
      update(() => []);
      setProblem('');
    }
  };

  const remove = (id: number) => {
    const at = current.current.findIndex((item) => item.id === id);
    const rest = current.current.filter((item) => item.id !== id);
    focusAfterRemove.current = rest[Math.min(at, rest.length - 1)]?.id ?? 'attach';
    update(() => rest);
    setProblem('');
  };

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    // Emptied, so picking the same file again is noticed.
    event.target.value = '';
    if (files.length === 0 || !attach) return;
    setProblem('');
    const readyNow = () => current.current.flatMap((item) => (item.attachment ? [item.attachment] : []));
    // More than one picture in the message: each is redrawn smaller, so the message stays light.
    const picturesSoon = readyNow().filter((a) => a.kind === 'image').length + files.filter((file) => !looksLikeDocument(file)).length;
    const smaller = picturesSoon > 1;
    const ids = files.map(() => ++nextId.current);
    // Every picked file shows at once, waiting; they are made ready one at a time, so a few large photos don't use up the phone's memory.
    update((before) => [...before, ...ids.map((id) => ({ id, attachment: null }))]);
    const limits: LimitProblem[] = [];
    const failed: AttachmentProblem[] = [];
    let added = 0;
    const taken = (id: number) => current.current.some((item) => item.id === id);
    for (const [index, file] of files.entries()) {
      const id = ids[index];
      // She took it off while it waited.
      if (!taken(id)) continue;
      // Already full for its kind: not even opened.
      const attached = readyNow();
      const documents = attached.filter((a) => a.kind !== 'image').length;
      const noRoom = looksLikeDocument(file) ? documents >= MAX_DOCUMENTS : attached.length - documents >= pictureLimit;
      let attachment: Attachment | null = null;
      if (noRoom) limits.push(looksLikeDocument(file) ? 'documents' : 'pictures');
      else {
        try {
          attachment = await attach(file, smaller);
        } catch (err) {
          // One friendly line; the file's name and what went wrong inside it are never shown or kept.
          failed.push(err instanceof AttachmentError ? err.problem : 'unreadable');
        }
      }
      if (!taken(id)) continue;
      const over = attachment ? limitFor(readyNow(), attachment, pictureLimit) : null;
      if (over) limits.push(over);
      if (attachment && !over) {
        const done = attachment;
        update((before) => before.map((item) => (item.id === id ? { id, attachment: done } : item)));
        added += 1;
      } else update((before) => before.filter((item) => item.id !== id));
    }
    setProblem(pickMessage({ picked: files.length, added, limits, failed, pictureLimit }));
  };

  const openPicker = () => {
    if (full) return setProblem(NO_MORE_FILES_MESSAGE);
    picker.current?.click();
  };

  const skillShown = skills !== undefined && (skills.canPick || skills.attached !== undefined);
  const removeSkill = () => {
    skills?.onRemove();
    // The chip goes: focus goes to the skill button, or to the mode button when there is none
    // (never to the message box, which would bring up the iPhone's keyboard).
    (skillButton.current ?? modeButton.current)?.focus();
  };

  return (
    <form className="composer" onSubmit={submit}>
      {/* One row for the skill and the files: the skill button first, then the skill's chip, then the files. */}
      {(skillShown || shown.length > 0) && (
        <div className="composer-chips">
          {skillShown && skills.canPick && (
            // Not while an answer is being written: the skill it started with is the one it is saved with.
            <button ref={skillButton} type="button" className="skill-button" aria-haspopup="dialog" disabled={writing} onClick={skills.onOpen}>
              <span>מיומנות</span>
              <ChevronDownIcon />
            </button>
          )}
          {skillShown && skills.attached !== undefined && (
            <div className="skill-chip">
              {skills.attached === null ? (
                <span className="skill-chip-name">{SKILL_GONE_MESSAGE}</span>
              ) : (
                <span className="skill-chip-name">
                  <span className="visually-hidden">מיומנות: </span>
                  <bdi dir="auto">{skills.attached}</bdi>
                  {skills.note !== undefined && <span className="skill-chip-note">{skills.note}</span>}
                </span>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label={skills.attached === null ? 'הסרת המיומנות שנמחקה' : `הסרת המיומנות ${skills.attached}`}
                disabled={writing}
                onClick={removeSkill}
              >
                <CloseIcon />
              </button>
            </div>
          )}
          {shown.length > 0 && (
            <ul ref={chips} className="attachment-chips" aria-label="הקבצים שצירפתי">
              {shown.map((item, index) => {
                const number = index + 1;
                const { attachment } = item;
                return (
                  <li key={item.id} className={attachment?.kind === 'image' ? 'attachment-chip picture' : 'attachment-chip'}>
                    <span className="attachment-number" aria-hidden="true">
                      {number}
                    </span>
                    {attachment === null ? (
                      <span className="attachment-waiting">
                        <span className="spinner" aria-hidden="true" />
                        <span className="visually-hidden">קובץ {number}: מכינה</span>
                      </span>
                    ) : attachment.kind === 'image' ? (
                      <>
                        <BlobImage bytes={attachment.bytes} type="image/jpeg" className="attachment-thumb" alt="" />
                        <span className="visually-hidden">{fileLabel(attachment, number)}</span>
                      </>
                    ) : (
                      <>
                        <FileIcon />
                        <span className="visually-hidden">קובץ {number}: </span>
                        <FileName attachment={attachment} />
                      </>
                    )}
                    <button type="button" className="icon-button" aria-label={`הסרת קובץ ${number}`} data-remove={item.id} onClick={() => remove(item.id)}>
                      <CloseIcon />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      <label htmlFor="message" className="visually-hidden">
        הודעה
      </label>
      <textarea
        id="message"
        ref={box}
        className="composer-input"
        rows={1}
        dir="auto"
        maxLength={MAX_MESSAGE_CHARS}
        placeholder={shown.length > 1 ? 'מה לעשות עם הקבצים?' : shown.length === 1 ? 'מה לעשות עם הקובץ?' : 'מה רצית לשאול?'}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {attach && (
        <p className="composer-status" role="status">
          {preparing ? PREPARING_FILES_MESSAGE : tooMany ? `${limitMessage(pictures > pictureLimit ? 'pictures' : 'size', pictureLimit)} צריך להסיר קובץ לפני השליחה.` : problem}
        </p>
      )}
      <div className="composer-row">
        <div className="composer-tools">
          <button ref={modeButton} type="button" className="mode-chip" onClick={onPickMode} aria-haspopup="dialog">
            <ModeIcon mode={mode} size={20} />
            <span>{modeName(mode)}</span>
            <ChevronDownIcon />
          </button>
          {attach && (
            <>
              {/* At the limit it still answers a tap, with the reason: a button that does nothing can't say why. */}
              <button ref={attachButton} type="button" className="icon-button" aria-label="צירוף קובץ" aria-disabled={full || undefined} disabled={preparing || writing} onClick={openPicker}>
                <AttachIcon />
              </button>
              {/* The phone's own picker (photos, camera, files) opens from the button; this input is never seen. */}
              <input ref={picker} className="visually-hidden" type="file" multiple accept={PICKABLE} tabIndex={-1} aria-label="קובץ לצירוף" onChange={(event) => void pick(event)} />
            </>
          )}
          {/* Outside the mode button, so the button is still named by its mode alone. */}
          {modelPicker ? (
            // Not while an answer is being written: the pick it started with is the one it is saved with.
            <button ref={modelButtonRef} type="button" className="model-chip" aria-haspopup="dialog" disabled={writing} onClick={modelPicker.onOpen}>
              {/* The space is a text of its own: a screen reader drops one at the end of a hidden label, and would read "מודל:model". */}
              <span className="visually-hidden">מודל:</span>{' '}
              {model ? (
                <bdi dir="ltr" lang="en" className="composer-model">
                  {model}
                </bdi>
              ) : (
                <span className="composer-model">לבחור מודל</span>
              )}
              {modelPicker.search !== 'off' && (
                <span className="model-chip-search" aria-hidden="true">
                  <ModeIcon mode="search" size={16} />
                </span>
              )}
              <span className="visually-hidden">, {SEARCH_STATE[modelPicker.search]}</span>
              {modelPicker.memory === true && (
                <span className="model-chip-memory">
                  <span className="visually-hidden">, </span>זיכרון
                </span>
              )}
              <ChevronDownIcon />
            </button>
          ) : (
            model && (
              <bdi dir="ltr" className="composer-model">
                {model}
              </bdi>
            )
          )}
        </div>
        {writing ? (
          <button type="button" className="round-button stop" aria-label="עצירה" onClick={onStop}>
            <StopIcon />
          </button>
        ) : (
          <button type="submit" className="round-button" aria-label="שליחה" disabled={blocked || preparing || tooMany || (text.trim() === '' && ready.length === 0)}>
            <SendIcon />
          </button>
        )}
      </div>
    </form>
  );
}
