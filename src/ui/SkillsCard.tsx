import { useRef, useState } from 'react';
import { isKidServer, MAX_SKILL_BODY_CHARS, MAX_SKILL_DESCRIPTION_CHARS, MAX_SKILL_NAME_CHARS, MAX_SKILLS, type Skill, type ToolServer } from '../storage/settings';

export interface SkillsCardProps {
  /** The skills as they will be saved with the settings ("שמירה"). */
  skills: readonly Skill[];
  onChange: (update: (skills: Skill[]) => Skill[]) => void;
  /** The tool servers as they will be saved: a skill may name a parent's own ones. */
  servers?: readonly ToolServer[];
  /** Makes a new skill's id. */
  newId?: () => string;
}

/**
 * A parent's skills (src/storage/settings.ts `Skill`): instructions a parent attaches to one of
 * their own chats. Written here, saved with "שמירה"; never in a backup, never sent with her messages.
 */
export function SkillsCard({ skills, onChange, servers = [], newId = () => crypto.randomUUID() }: SkillsCardProps) {
  const addButton = useRef<HTMLButtonElement>(null);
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
    onChange((current) => current.filter((skill) => skill.id !== id));
    // Focus goes to the add button, once it is on the screen.
    window.setTimeout(() => addButton.current?.focus(), 0);
  };

  return (
    <section className="card">
      <h2 className="card-title">מיומנויות</h2>
      <p className="hint">
        מיומנות היא הנחיות קבועות שמצרפים לשיחה של הורים: במצב הורים, בשיחה של הורים, הכפתור "מיומנות" מעל תיבת הכתיבה מצרף אחת לשיחה. ההנחיות שלה נשלחות לספק עם כל הודעה בשיחה הזאת, אחרי ההנחיות להורים. אף פעם הן לא נשלחות עם הודעה שלה, והיא לא רואה את הכפתור ואת שמות המיומנויות.
      </p>
      <p className="hint">מיומנויות הן הגדרות: הן נשמרות רק באייפון הזה, ולא נכנסות לגיבוי. מחיקת מיומנות לא משנה שיחות, אבל מאז לא נשלח איתה דבר. אחרי שינוי צריך ללחוץ "שמירה".</p>

      {skills.map((skill, index) => (
        <fieldset className="field skill-fields" key={skill.id}>
          <legend>מיומנות {index + 1}</legend>
          <label htmlFor={`skill-name-${skill.id}`}>שם</label>
          <input id={`skill-name-${skill.id}`} className="input" type="text" dir="auto" autoComplete="off" maxLength={MAX_SKILL_NAME_CHARS} value={skill.name} onChange={(event) => edit(skill.id, { name: event.target.value })} />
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
          <textarea id={`skill-body-${skill.id}`} className="input" rows={5} dir="auto" maxLength={MAX_SKILL_BODY_CHARS} value={skill.body} onChange={(event) => edit(skill.id, { body: event.target.value })} />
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
            <button type="button" className="button danger" aria-label={`מחיקת מיומנות ${index + 1}`} onClick={() => remove(skill.id)}>
              מחיקת המיומנות
            </button>
          </div>
        </fieldset>
      ))}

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
