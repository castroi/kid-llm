import { useEffect, useRef, type RefObject } from 'react';
import { CheckIcon } from './icons';

/** What the sheet shows of a skill: never its instructions. */
export interface SkillChoice {
  id: string;
  name: string;
  description: string;
}

export interface SkillSheetProps {
  skills: readonly SkillChoice[];
  /** The id of the skill attached to the chat now; absent = none. */
  attached?: string;
  /** null takes the skill away. */
  onPick: (id: string | null) => void;
  onClose: () => void;
  /** The skill button: focus goes back to it when the sheet closes (a tap on the iPhone focuses no button). */
  returnTo?: RefObject<HTMLElement | null>;
}

/**
 * A parent's own chat only: picks the skill attached to the chat, or none. Opens from the skill
 * button above the message box and sends focus back to it when it closes.
 */
export function SkillSheet({ skills, attached, onPick, onClose, returnTo }: SkillSheetProps) {
  const sheet = useRef<HTMLElement>(null);

  // Focus goes into the sheet when it opens, and back to the skill button when it closes. If that
  // is gone or disabled (an answer started), to the mode button, which is always there; never to
  // the message box, which would bring up the iPhone's keyboard.
  useEffect(() => {
    const back = returnTo?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    (sheet.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? sheet.current)?.focus();
    return () => {
      const usable = back?.isConnected && !back.matches(':disabled') ? back : document.querySelector<HTMLElement>('.composer .mode-chip');
      usable?.focus();
    };
    // Read once, when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (id: string | null) => {
    onPick(id);
    onClose();
  };
  const none = attached === undefined || !skills.some((skill) => skill.id === attached);

  return (
    <div
      className="sheet-layer"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <button type="button" className="scrim" aria-label="סגירה" onClick={onClose} />
      <section ref={sheet} className="sheet" role="dialog" aria-modal="true" aria-labelledby="skill-sheet-title" tabIndex={-1}>
        <h2 id="skill-sheet-title" className="sheet-title">
          בחירת מיומנות
        </h2>
        <div className="sheet-list">
          <button type="button" className="sheet-row" aria-pressed={none} onClick={() => pick(null)}>
            <span className="sheet-row-text">
              <span className="mode-name">בלי מיומנות</span>
            </span>
            {none && (
              <span className="sheet-check">
                <CheckIcon />
              </span>
            )}
          </button>
          {skills.map((skill) => (
            <button key={skill.id} type="button" className="sheet-row" aria-pressed={skill.id === attached} onClick={() => pick(skill.id)}>
              <span className="sheet-row-text">
                <bdi dir="auto" className="mode-name">
                  {skill.name}
                </bdi>
                {skill.description && (
                  <bdi dir="auto" className="mode-description">
                    {skill.description}
                  </bdi>
                )}
              </span>
              {skill.id === attached && (
                <span className="sheet-check">
                  <CheckIcon />
                </span>
              )}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
