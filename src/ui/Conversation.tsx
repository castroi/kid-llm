import { useEffect, useRef, useState } from 'react';
import { plainText } from '../core/answerText';
import type { GeneratedImage } from '@castroi/llm-providers';
import { siteName, type Source } from '@castroi/llm-providers';
import type { Attachment } from '../core/attachment';
import { toolNames, type StoredMessage } from '../core/chat';
import { modeName } from '../core/modes';
import { AnswerText } from './AnswerText';
import { BlobImage } from './BlobImage';
import { fileLabel, FileName } from './FileName';
import { CheckIcon, CloseIcon, CopyIcon, FileIcon, LockIcon, RetryIcon } from './icons';

const clock = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit' });

/**
 * Copies an answer (as clean text) or, with `label`, her own message exactly as she wrote it.
 * `label` names the button for a screen reader, so the two kinds can be told apart.
 */
function CopyButton({ text, copyText, label }: { text: string; copyText: (text: string) => Promise<void>; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="small-button"
      aria-label={label === undefined || copied ? undefined : label}
      onClick={() => {
        // An answer is copied as clean text, without the markdown signs; her own words are copied
        // as they are. A refusal by the browser changes nothing on screen.
        copyText(label === undefined ? plainText(text) : text).then(
          () => setCopied(true),
          () => undefined,
        );
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      <span aria-live="polite">{copied ? 'הועתק!' : 'העתקה'}</span>
    </button>
  );
}

/** A picture she asked for. */
function Picture({ image }: { image: GeneratedImage }) {
  return (
    <>
      <BlobImage bytes={image.bytes} type={image.type} className="picture" alt="התמונה שציירתי" />
      <p className="answer-meta">כדי לשמור: לחיצה ארוכה על התמונה</p>
    </>
  );
}

/**
 * Where a search answer came from: links to the sites, each shown by the site's name only
 * (never the page's title, which nobody checked). A link opens outside the app, sends no
 * referrer, and the page it opens gets no handle back to the app.
 */
function Sources({ sources }: { sources: readonly Source[] }) {
  return (
    <div className="sources">
      <p className="answer-meta">מאיפה התשובה:</p>
      <ul className="source-list">
        {sources.map((source) => (
          <li key={source.url}>
            <a className="source-link" href={source.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
              <bdi dir="ltr">{siteName(source.url)}</bdi>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The tools an answer used, after the model's name: names in Latin letters, so left to right. Nothing when it used none. */
function ToolNames({ message }: { message: StoredMessage }) {
  const names = toolNames(message);
  if (names.length === 0) return null;
  return (
    <>
      {' · '}
      <bdi dir="ltr">{names.join(', ')}</bdi>
    </>
  );
}

/** The model that wrote an answer, after the mode's name: a name in Latin letters, so left to right. Nothing for an answer kept before names were. */
function ModelName({ model }: { model?: string }) {
  if (!model) return null;
  return (
    <>
      {' · '}
      <bdi dir="ltr">{model}</bdi>
    </>
  );
}

/** After the model's name, on an answer in a parent's own chat written with a skill. A label only. */
function SkillName({ name }: { name?: string }) {
  if (!name) return null;
  return (
    <>
      {' · מיומנות: '}
      <bdi dir="auto">{name}</bdi>
    </>
  );
}

/** After the model's name, in a parent's own use, on an answer whose call carried memory notes. A label only. */
function MemoryMark({ message, show }: { message: StoredMessage; show: boolean }) {
  return show && message.memoryUsed === true ? <>{' · זיכרון'}</> : null;
}

/**
 * After the model's name, on an answer that came encrypted after the app checked the enclave
 * itself: "מוצפן" for Venice's E2EE (to the model's own enclave), "מוצפן עד PayPerQ" for an
 * answer sealed to PayPerQ's enclave, which forwards it to the model's provider. Muted like the
 * rest of the line: it says what happened then, not a live check. Nothing on any other answer.
 */
function EncryptedMark({ message }: { message: StoredMessage }) {
  const text = message.e2ee === true ? 'מוצפן' : message.ppqSealed === true ? 'מוצפן עד PayPerQ' : null;
  if (text === null) return null;
  return (
    <>
      {' · '}
      <span className="encrypted-mark">
        <LockIcon size={14} />
        {text}
      </span>
    </>
  );
}

function Answer({ message, writing, last, onRetry, copyText, links, onReceipt, showMemory }: { message: StoredMessage; writing: boolean; last: boolean; onRetry: () => void; copyText: (text: string) => Promise<void>; links: boolean; onReceipt?: (message: StoredMessage) => void; showMemory: boolean }) {
  const beingWritten = writing && last;
  return (
    <div className="answer">
      {message.image ? (
        <Picture image={message.image} />
      ) : message.text ? (
        <AnswerText text={message.text} links={links && !beingWritten} />
      ) : message.mode === 'draw' ? (
        <p className="drawing">מציירת...</p>
      ) : (
        <p className="muted">חושבת...</p>
      )}
      {!beingWritten && message.sources && message.sources.length > 0 && <Sources sources={message.sources} />}
      {beingWritten ? (
        <p className="answer-meta">
          {modeName(message.mode)}
          <ModelName model={message.model} />
          <SkillName name={message.skillName} />
          <MemoryMark message={message} show={showMemory} />
          <EncryptedMark message={message} /> · {message.mode === 'draw' ? 'זה לוקח כמה שניות' : 'כותבת עכשיו'}
        </p>
      ) : (
        <div className="answer-actions">
          {!message.image && <CopyButton text={message.text} copyText={copyText} />}
          {last && (
            <button type="button" className="small-button" onClick={onRetry}>
              <RetryIcon />
              <span>נסי שוב</span>
            </button>
          )}
          {/* Only where the screen passes `onReceipt`: in a parent's own use. */}
          {onReceipt && message.ppqReceipt && (
            <button type="button" className="small-button" onClick={() => onReceipt(message)}>
              <FileIcon />
              <span>הקבלה של PayPerQ</span>
            </button>
          )}
          <span className="answer-meta">
            {modeName(message.mode)}
            <ModelName model={message.model} />
            <SkillName name={message.skillName} />
            <MemoryMark message={message} show={showMemory} />
            <ToolNames message={message} />
            <EncryptedMark message={message} /> · <bdi dir="ltr">{clock.format(message.at)}</bdi>
            {message.state === 'stopped' && ' · עצרת כאן'}
            {message.state === 'failed' && ' · התשובה נקטעה'}
          </span>
        </div>
      )}
    </div>
  );
}

/** How a picture she attached is named for a screen reader: with its number, and whether only a small copy is left. */
const pictureAlt = (attachment: Attachment, number: number) => `תמונה ${number} שצירפתי${attachment.trimmed ? ' (עותק קטן)' : ''}`;

/** What a document is called once only a note of it is left: its kind. */
const DOCUMENT_KINDS: Record<Exclude<Attachment['kind'], 'image'>, string> = { pdf: 'PDF', docx: 'Word' };

/**
 * A picture she attached, over the whole screen, so she can see it better. Closes with its
 * button, a tap beside it, or Escape; focus goes back to where it was.
 */
function PictureViewer({ attachment, number, onClose }: { attachment: Attachment; number: number; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus();
    return () => before?.focus();
  }, []);
  return (
    <div
      className="sheet-layer viewer-layer"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <button type="button" className="scrim" aria-label="סגירה" tabIndex={-1} onClick={onClose} />
      <div className="viewer" role="dialog" aria-modal="true" aria-label={`תמונה ${number} שצירפתי`}>
        <button ref={close} type="button" className="icon-button viewer-close" aria-label="סגירת התמונה" onClick={onClose}>
          <CloseIcon />
        </button>
        <BlobImage bytes={attachment.bytes} type="image/jpeg" className="viewer-picture" alt={pictureAlt(attachment, number)} />
        {/* A small copy is blurry when made large: said so, so it isn't taken for a fault. */}
        {attachment.trimmed && <p className="viewer-note">נשמר רק עותק קטן של התמונה</p>}
      </div>
    </div>
  );
}

/**
 * What she attached to a message, numbered from 1 in the order she added the files, as they
 * were sent: pictures in a grid (a tap shows one over the whole screen), documents by her name for them.
 */
function Attached({ attachments }: { attachments: readonly Attachment[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const numbered = attachments.map((attachment, index) => ({ attachment, number: index + 1 }));
  const pictures = numbered.filter(({ attachment }) => attachment.kind === 'image');
  const documents = numbered.filter(({ attachment }) => attachment.kind !== 'image');
  const shown = open === null ? undefined : numbered[open - 1];
  return (
    <>
      {pictures.length > 0 && (
        <ul className={pictures.length > 1 ? 'attached-pictures grid' : 'attached-pictures'}>
          {pictures.map(({ attachment, number }) => (
            <li key={number} className="attached-picture-item">
              <button type="button" className="attached-picture-button" aria-label={`${fileLabel(attachment, number)}${attachment.trimmed ? ' (עותק קטן)' : ''}: הגדלה`} onClick={() => setOpen(number)}>
                <BlobImage bytes={attachment.bytes} type="image/jpeg" className="attached-picture" alt={pictureAlt(attachment, number)} />
                {attachments.length > 1 && (
                  <span className="attachment-number" aria-hidden="true">
                    {number}
                  </span>
                )}
                {attachment.trimmed && (
                  <span className="attachment-small" aria-hidden="true">
                    עותק קטן
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {documents.map(({ attachment, number }) =>
        attachment.kind !== 'image' && attachment.trimmed ? (
          // Only its kind is left: the file and her name for it went after two weeks.
          <span key={number} className="attached-file trimmed">
            {attachments.length > 1 && (
              <span className="attachment-number" aria-hidden="true">
                {number}
              </span>
            )}
            <FileIcon />
            <span className="visually-hidden">קובץ {number}, </span>
            <span>
              <bdi dir="ltr">{DOCUMENT_KINDS[attachment.kind]}</bdi> · הקובץ נמחק אחרי שבועיים
            </span>
          </span>
        ) : (
          <span key={number} className="attached-file">
            {attachments.length > 1 && (
              <span className="attachment-number" aria-hidden="true">
                {number}
              </span>
            )}
            <FileIcon />
            <span className="visually-hidden">קובץ {number}: </span>
            <FileName attachment={attachment} />
          </span>
        ),
      )}
      {shown && <PictureViewer attachment={shown.attachment} number={shown.number} onClose={() => setOpen(null)} />}
    </>
  );
}

export interface ConversationProps {
  messages: readonly StoredMessage[];
  writing: boolean;
  onRetry: () => void;
  copyText: (text: string) => Promise<void>;
  /** A parent's own use: web addresses the model wrote can be tapped, once the answer is finished. Never for her. */
  links?: boolean;
  /** A parent's own use: opens PayPerQ's receipt of an answer that has one. Never passed for her, so she never sees the button. */
  onReceipt?: (message: StoredMessage) => void;
  /** A parent's own use: under an answer whose call carried memory notes, says so. Never for her. */
  showMemory?: boolean;
  /**
   * A parent's own use, on a chat that is not incognito: a button beside each message typed in the
   * chat opens the sheet that saves it as a memory note. Never under an answer, which could carry
   * text from a web page, a file or a tool. Never passed for her.
   */
  onRemember?: (message: StoredMessage, button: HTMLButtonElement) => void;
}

export function Conversation({ messages, writing, onRetry, copyText, links = false, onReceipt, showMemory = false, onRemember }: ConversationProps) {
  const end = useRef<HTMLDivElement>(null);
  const lastText = messages[messages.length - 1]?.text;
  const lastHasPicture = messages[messages.length - 1]?.image !== undefined;
  // Keeps the newest text in view while an answer is being written, and a picture when it arrives.
  // Only the conversation's own scrolling box moves: scrollIntoView would also scroll the page
  // itself, and on the iPhone that left the top bar pushed up, even on the next screen.
  useEffect(() => {
    const box = end.current?.closest('.scroll');
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages.length, lastText, lastHasPicture]);

  return (
    <div className="conversation">
      {messages.map((message, index) =>
        message.role === 'user' ? (
          <div key={message.id} className="mine">
            <div className="bubble" dir="auto">
              {message.attachments && <Attached attachments={message.attachments} />}
              {message.text}
            </div>
            {/* Only her words are copied; a file she attached never goes to the clipboard. A message of files alone has no actions, and no empty row. */}
            {message.text.trim() !== '' && (
              <div className="mine-actions">
                <CopyButton text={message.text} copyText={copyText} label="העתקה של מה שכתבתי" />
                {onRemember && (
                  <button type="button" className="small-button" aria-haspopup="dialog" aria-label="לזיכרון: שמירת ההודעה" onClick={(event) => onRemember(message, event.currentTarget)}>
                    <span aria-hidden="true">לזיכרון</span>
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <Answer key={message.id} message={message} writing={writing} last={index === messages.length - 1} onRetry={onRetry} copyText={copyText} links={links} onReceipt={onReceipt} showMemory={showMemory} />
        ),
      )}
      <div ref={end} />
    </div>
  );
}
