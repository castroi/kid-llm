import { useRef } from 'react';
import { MAX_SKILL_BODY_CHARS, MAX_SKILL_DESCRIPTION_CHARS, MAX_SKILL_NAME_CHARS, MAX_SKILLS, type Skill } from '../storage/settings';

export interface SkillsCardProps {
  /** The skills as they will be saved with the settings ("שמירה"). */
  skills: readonly Skill[];
  onChange: (update: (skills: Skill[]) => Skill[]) => void;
  /** Makes a new skill's id. */
  newId?: () => string;
}

/**
 * A parent's skills (src/storage/settings.ts `Skill`): instructions a parent attaches to one of
 * their own chats. Written here, saved with "שמירה"; never in a backup, never sent with her messages.
 */
export function SkillsCard({ skills, onChange, newId = () => crypto.randomUUID() }: SkillsCardProps) {
  const addButton = useRef<HTMLButtonElement>(null);
  const edit = (id: string, patch: Partial<Skill>) => onChange((current) => current.map((skill) => (skill.id === id ? { ...skill, ...patch } : skill)));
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
