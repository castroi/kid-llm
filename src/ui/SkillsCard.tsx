import { useEffect, useRef, useState } from 'react';
import { isKidServer, MAX_SKILL_BODY_CHARS, MAX_SKILL_DESCRIPTION_CHARS, MAX_SKILL_NAME_CHARS, MAX_SKILLS, type Skill, type ToolServer } from '../storage/settings';

export interface SkillsCardProps {
  /** The skills as they will be saved with the settings ("שמירה"). */
  skills: readonly Skill[];
  onChange: (update: (skills: Skill[]) => Skill[]) => void;
  /** The tool servers as they will be saved: a skill may name a parent's own ones. */
  servers?: readonly ToolServer[];
  /** The skills "שמירה" refused, by id: what each still misses is marked until it is filled in. */
  refused?: readonly string[];
  /** Told the id of the question open here, or null: until it is answered, "שמירה" would save without what it asks. */
  onQuestion: (id: string | null) => void;
  /** Makes a new skill's id. */
  newId?: () => string;
}

/**
 * A parent's skills (src/storage/settings.ts `Skill`): instructions a parent attaches to one of
 * their own chats. Written here, saved with "שמירה"; never in a backup, never sent with her messages.
 */
export function SkillsCard({ skills, onChange, servers = [], refused = [], onQuestion, newId = () => crypto.randomUUID() }: SkillsCardProps) {
  const addButton = useRef<HTMLButtonElement>(null);
  // The skill the card asks about before it deletes it.
  const [asking, setAsking] = useState<string | null>(null);
  const question = useRef<HTMLParagraphElement>(null);
  const deleteButton = useRef<Record<string, HTMLButtonElement | null>>({});
  useEffect(() => {
    if (asking !== null) question.current?.focus();
    onQuestion(asking === null ? null : `skill-question-${asking}`);
  }, [asking, onQuestion]);
  const edit = (id: string, patch: Partial<Skill>) => onChange((current) => current.map((skill) => (skill.id === id ? { ...skill, ...patch } : skill)));
  // Only a parent's own servers can be named: her servers are never narrowed by a parent's skill.
  const parentServers = servers.filter((server) => !isKidServer(server)).map((server) => server.url);
  // The addresses each skill named as the card opened stay listed until it closes, so unticking one
  // that is no longer a parent's server doesn't take the focused checkbox off the screen.
  const [named] = useState(() => new Map(skills.map((skill) => [skill.id, skill.servers ?? []])));
  const toggleServer = (id: string, url: string, on: boolean) =>
    onChange((current) =>
      current.map((skill) => {
        if (skill.id !== id) return skill;
        const named = (skill.servers ?? []).filter((address) => address !== url);
        const next = on ? [...named, url] : named;
        const { servers: _old, ...rest } = skill;
        void _old;
        return next.length > 0 ? { ...rest, servers: next } : rest;
      }),
    );
  const add = () => {
    const id = newId();
    onChange((current) => (current.length >= MAX_SKILLS ? current : [...current, { id, name: '', description: '', body: '' }]));
    // The new skill's name field takes focus once it is on the screen.
    window.setTimeout(() => document.getElementById(`skill-name-${id}`)?.focus(), 0);
  };
  const remove = (id: string) => {
    setAsking(null);
    onChange((current) => current.filter((skill) => skill.id !== id));
    // Focus goes to the add button, once it is on the screen.
    window.setTimeout(() => addButton.current?.focus(), 0);
  };
  /** A skill with nothing written is deleted at once: there is nothing to lose. */
  const askToRemove = (skill: Skill) => {
    if ([skill.name, skill.description, skill.body].every((text) => text.trim() === '')) return remove(skill.id);
    if (asking === skill.id) question.current?.focus();
    else setAsking(skill.id);
  };
  const cancel = (id: string) => {
    setAsking(null);
    deleteButton.current[id]?.focus();
  };

  return (
    <section className="card">
      <h2 className="card-title">מיומנויות</h2>
      <p className="hint">
        מיומנות היא הנחיות קבועות שמצרפים לשיחה של הורים: במצב הורים, בשיחה של הורים, הכפתור "מיומנות" מעל תיבת הכתיבה מצרף אחת לשיחה. ההנחיות שלה נשלחות לספק עם כל הודעה בשיחה הזאת, אחרי ההנחיות להורים. אף פעם הן לא נשלחות עם הודעה שלה, והיא לא רואה את הכפתור ואת שמות המיומנויות.
      </p>
      <p className="hint">מיומנויות הן הגדרות: הן נשמרות רק באייפון הזה, ולא נכנסות לגיבוי. מחיקת מיומנות לא משנה שיחות, אבל מאז לא נשלח איתה דבר. אחרי שינוי צריך ללחוץ "שמירה".</p>
      <p className="hint">יציאה מהאפליקציה, גם לרגע, סוגרת את אזור ההורים, ומה שלא נשמר נמחק. טקסט מאפליקציה אחרת כדאי להעתיק לפני שנכנסים לכאן.</p>

      {skills.map((skill, index) => {
        const noName = refused.includes(skill.id) && skill.name.trim() === '';
        const noBody = refused.includes(skill.id) && skill.body.trim() === '';
        return (
          <fieldset className="field skill-fields" key={skill.id}>
            <legend>מיומנות {index + 1}</legend>
            <label htmlFor={`skill-name-${skill.id}`}>שם</label>
            <input
              id={`skill-name-${skill.id}`}
              className="input"
              type="text"
              dir="auto"
              autoComplete="off"
              maxLength={MAX_SKILL_NAME_CHARS}
              aria-invalid={noName || undefined}
              aria-describedby={noName ? `skill-name-error-${skill.id}` : undefined}
              value={skill.name}
              onChange={(event) => edit(skill.id, { name: event.target.value })}
            />
            {noName && (
              <p id={`skill-name-error-${skill.id}`} className="hint warning">
                חסר שם למיומנות.
              </p>
            )}
            <label htmlFor={`skill-description-${skill.id}`}>תיאור קצר (לא חובה)</label>
            <input
              id={`skill-description-${skill.id}`}
              className="input"
              type="text"
              dir="auto"
              autoComplete="off"
              maxLength={MAX_SKILL_DESCRIPTION_CHARS}
              value={skill.description}
              onChange={(event) => edit(skill.id, { description: event.target.value })}
            />
            <label htmlFor={`skill-body-${skill.id}`}>ההנחיות</label>
            <textarea
              id={`skill-body-${skill.id}`}
              className="input"
              rows={5}
              dir="auto"
              maxLength={MAX_SKILL_BODY_CHARS}
              aria-invalid={noBody || undefined}
              aria-describedby={noBody ? `skill-body-error-${skill.id}` : undefined}
              value={skill.body}
              onChange={(event) => edit(skill.id, { body: event.target.value })}
            />
            {noBody && (
              <p id={`skill-body-error-${skill.id}`} className="hint warning">
                חסרות הנחיות למיומנות.
              </p>
            )}
            {(parentServers.length > 0 || (skill.servers ?? []).length > 0) && (
              <fieldset className="skill-servers" aria-describedby={`skill-servers-hint-${skill.id}`}>
                <legend>שרתי הכלים של ההורים שהמיומנות משתמשת בהם</legend>
                <p className="hint" id={`skill-servers-hint-${skill.id}`}>
                  לא חובה. בלי סימון, המיומנות לא משנה אילו כלים מופעלים. עם סימון, במצב "כלים" מופעלים רק הכלים הפעילים בשרתים המסומנים. בשאר המצבים אין כלים, והסימון לא משנה דבר.
                </p>
                {[...new Set([...parentServers, ...(named.get(skill.id) ?? []), ...(skill.servers ?? [])])].map((url) => {
                  const gone = !parentServers.includes(url);
                  return (
                    <label className="check" key={url}>
                      <input type="checkbox" checked={(skill.servers ?? []).includes(url)} onChange={(event) => toggleServer(skill.id, url, event.target.checked)} />
                      <span>
                        <bdi dir="ltr">{url}</bdi>
                        {gone && ' (כבר לא שרת של ההורים: לא יופעל ממנו דבר)'}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            )}
            <div className="button-row">
              <button
                ref={(element) => {
                  deleteButton.current[skill.id] = element;
                }}
                type="button"
                className="button danger"
                aria-label={`מחיקת המיומנות ${index + 1}`}
                onClick={() => askToRemove(skill)}
              >
                מחיקת המיומנות
              </button>
            </div>
            {asking === skill.id && (
              <div
                className="confirm"
                role="group"
                aria-labelledby={`skill-question-${skill.id}`}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') cancel(skill.id);
                }}
              >
                <p ref={question} id={`skill-question-${skill.id}`} tabIndex={-1}>
                  למחוק את מיומנות {index + 1}
                  {skill.name.trim() !== '' && (
                    <>
                      {' '}
                      (<bdi dir="auto">{skill.name.trim()}</bdi>)
                    </>
                  )}
                  ? ההנחיות שלה יימחקו אחרי אישור כאן ולחיצה על "שמירה".
                </p>
                <div className="button-row">
                  <button type="button" className="button danger" onClick={() => remove(skill.id)}>
                    כן, למחוק
                  </button>
                  <button type="button" className="button" onClick={() => cancel(skill.id)}>
                    ביטול
                  </button>
                </div>
              </div>
            )}
          </fieldset>
        );
      })}

      <div className="field">
        {skills.length < MAX_SKILLS ? (
          <button ref={addButton} type="button" className="button" onClick={add}>
            הוספת מיומנות
          </button>
        ) : (
          <p className="hint">אפשר לשמור עד {MAX_SKILLS} מיומנויות.</p>
        )}
      </div>
    </section>
  );
}
