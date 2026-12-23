import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { BASELINE_PROMPT, FILE_BASELINE, FILE_BASELINE_PARENT, IMAGE_BASELINE, MEMORY_BASELINE, MEMORY_BASELINE_PARENT, SEARCH_BASELINE, SEARCH_BASELINE_PARENT, TOOLS_BASELINE, TOOLS_BASELINE_PARENT, dateLineFor, timeLineFor } from '../ai/baseline';
import { AI_PROVIDERS, canCheckKey, canDraw, modelsNeedKey, type AiProviderId } from '@castroi/llm-providers';
import { alwaysSearches, isModelId, isRouterModel, looksUncensored, mayBeOpus48, type ModelInfo } from '@castroi/llm-providers';
import { AiError } from '@castroi/llm-providers';
import type { ParentServices } from '../app/parentServices';
import { isReady, MODES } from '../core/modes';
import { parentMessage, waitText } from '../core/parentMessages';
import type { AppVersion } from '../core/version';
import { PIN_PATTERN, type PinResult } from '../storage/pin';
import { BackupCard } from './BackupCard';
import { MemoryCard, MemorySettings } from './MemoryCard';
import { ModelField } from './ModelField';
import { SkillsCard } from './SkillsCard';
import { ToolLogCard } from './ToolLogCard';
import { ToolsCard } from './ToolsCard';
import { DEFAULT_SETTINGS, MAX_DAILY_LIMIT, MAX_MODEL_CHARS, MAX_NAME_CHARS, MAX_SYSTEM_PROMPT_CHARS, type Settings, type Skill, type ToolServer } from '../storage/settings';

export interface ParentAreaProps {
  parent: ParentServices;
  onClose: () => void;
  /** Every chat was removed from the phone; the chat on the screen has to go too. */
  onChatsDeleted: () => void;
}

/** With no touch for this long the area closes, so a phone left open on it doesn't stay open. */
export const IDLE_CLOSE_MS = 3 * 60_000;

/**
 * The parent's settings, behind the parent's code. The first visit asks to choose a code.
 * It closes by itself when the app goes to the background and after a few minutes with no
 * touch, so a phone handed back to her is not left open on this screen.
 */
export function ParentArea({ parent, onClose, onChatsDeleted }: ParentAreaProps) {
  const [phase, setPhase] = useState<'choose' | 'enter' | 'open'>(() => (parent.hasPin() ? 'enter' : 'choose'));
  // No code on the phone, yet a key or settings are: the code's record was lost or removed.
  // Choosing a new code then starts from nothing, so it can't be a way around the old one.
  const [leftover] = useState(() => !parent.hasPin() && parent.hasSetup());
  const chooseFirstCode = async (pin: string) => {
    if (leftover && !parent.forgetSetup()) return false;
    return parent.setPin(pin);
  };

  const idle = useRef<ReturnType<typeof setTimeout>>(undefined);
  const touched = () => {
    clearTimeout(idle.current);
    idle.current = setTimeout(onClose, IDLE_CLOSE_MS);
  };
  useEffect(() => {
    // A field focused as the area opened may have started a wait already: one wait at a time.
    clearTimeout(idle.current);
    idle.current = setTimeout(onClose, IDLE_CLOSE_MS);
    return () => clearTimeout(idle.current);
  }, [onClose]);

  // Whether the settings on the screen hold changes not saved yet (`SettingsForm` keeps it up to date).
  const unsaved = useRef(false);
  const markUnsaved = useCallback((value: boolean) => {
    unsaved.current = value;
  }, []);
  /** "סיום" asks first when there are changes not saved; closing by itself (idle, phone locked) can't ask. */
  const finish = () => {
    if (unsaved.current && !window.confirm('יש שינויים שלא נשמרו. לצאת בלי לשמור?')) return;
    onClose();
  };

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') onClose();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [onClose]);

  return (
    // A touch, a key, typing, focus moving (VoiceOver moves it from item to item) or scrolling: someone is here.
    <div className="parent" onPointerDown={touched} onKeyDown={touched} onInput={touched} onFocus={touched}>
      <header className="top-bar">
        <span className="top-bar-side" />
        <h1 className="top-bar-title">אזור הורים</h1>
        <button type="button" className="text-button" onClick={finish}>
          סיום
        </button>
      </header>
      <main className="scroll parent-body" onScroll={touched}>
        {phase === 'choose' && (
          <section className="card">
            <h2 className="card-title">בחירת קוד הורים</h2>
            <p className="hint">הקוד שומר על ההגדרות מפני הילדה. אם הוא נשכח, צריך למחוק את נתוני האתר בספארי ולהגדיר הכול מחדש.</p>
            {leftover && <p className="hint">לא נמצא קוד הורים באייפון הזה. בחירת קוד חדש תמחק את המפתח ואת ההגדרות השמורים.</p>}
            <ChooseCode submitLabel="שמירת הקוד" onChosen={chooseFirstCode} onDone={() => setPhase('open')} />
          </section>
        )}
        {phase === 'enter' && <EnterCode parent={parent} onRight={() => setPhase('open')} />}
        {phase === 'open' && <SettingsForm parent={parent} onChatsDeleted={onChatsDeleted} onLocked={onClose} onUnsaved={markUnsaved} />}
      </main>
    </div>
  );
}

/**
 * Digits only, shown as dots. A plain text field made to look like a password field (the
 * `secret` class): Safari offers to save real password fields in iCloud Keychain whatever
 * the page asks, and a saved code would be offered to her on the same phone.
 */
function CodeField({ id, label, value, onChange, autoFocus, describedBy }: { id: string; label: string; value: string; onChange: (value: string) => void; autoFocus?: boolean; describedBy?: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input secret"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={8}
        dir="ltr"
        value={value}
        autoFocus={autoFocus}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, ''))}
      />
    </div>
  );
}

interface ChooseCodeProps {
  submitLabel: string;
  /** Changing an existing code: the current one is asked for and checked first. */
  checkCurrent?: (pin: string) => Promise<PinResult>;
  /** Too many wrong current codes: the area is locked now. */
  onLocked?: () => void;
  onChosen: (pin: string) => Promise<boolean>;
  onDone: () => void;
}

function ChooseCode({ submitLabel, checkCurrent, onLocked, onChosen, onDone }: ChooseCodeProps) {
  const [current, setCurrent] = useState('');
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  // What went wrong is read with the fields, not only announced once.
  const problemId = useId();
  const described = problem !== '' ? problemId : undefined;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!PIN_PATTERN.test(first)) return setProblem('הקוד צריך להיות 4 עד 8 ספרות.');
    if (first !== second) return setProblem('שני הקודים לא זהים.');
    // An empty current code is not a try: it is not checked and not counted.
    if (checkCurrent && !current) return setProblem('צריך להזין את הקוד הנוכחי.');
    setSaving(true);
    if (checkCurrent) {
      const result = await checkCurrent(current).catch(() => 'wrong' as const);
      if (result !== 'ok') {
        setSaving(false);
        setCurrent('');
        // Locked: whoever is here doesn't know the code, so the open area closes at once.
        if (result === 'locked') return onLocked?.();
        return setProblem('הקוד הנוכחי שגוי.');
      }
    }
    const saved = await onChosen(first).catch(() => false);
    setSaving(false);
    if (saved) onDone();
    else setProblem('הקוד לא נשמר. כדאי לנסות שוב.');
  };

  return (
    <form className="form" onSubmit={(event) => void submit(event)}>
      {checkCurrent && <CodeField id="current-code" label="הקוד הנוכחי" value={current} onChange={setCurrent} autoFocus describedBy={described} />}
      <CodeField id="new-code" label="קוד חדש (4 עד 8 ספרות)" value={first} onChange={setFirst} autoFocus={!checkCurrent} describedBy={described} />
      <CodeField id="new-code-again" label="שוב, לאימות" value={second} onChange={setSecond} describedBy={described} />
      <p id={problemId} className="status" role="status">
        {problem}
      </p>
      <button type="submit" className="button primary" disabled={saving}>
        {submitLabel}
      </button>
    </form>
  );
}

function EnterCode({ parent, onRight }: { parent: ParentServices; onRight: () => void }) {
  const lockedText = () => `יותר מדי ניסיונות. אפשר לנסות שוב בעוד ${waitText(parent.lockedFor())}.`;
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState(() => (parent.lockedFor() > 0 ? lockedText() : ''));
  const [checking, setChecking] = useState(false);
  const problemId = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!code) return;
    setChecking(true);
    const result = await parent.checkPin(code).catch(() => 'wrong' as const);
    setChecking(false);
    setCode('');
    if (result === 'ok') onRight();
    else setProblem(result === 'locked' ? lockedText() : 'קוד שגוי.');
  };

  return (
    <section className="card">
      <h2 className="card-title">כניסה להגדרות</h2>
      <form className="form" onSubmit={(event) => void submit(event)}>
        <CodeField id="code" label="קוד הורים" value={code} onChange={setCode} autoFocus describedBy={problem !== '' ? problemId : undefined} />
        <p id={problemId} className="status" role="status">
          {problem}
        </p>
        <button type="submit" className="button primary" disabled={checking}>
          כניסה
        </button>
      </form>
    </section>
  );
}

/** The provider's list of models: not asked for yet, on its way, here, or not loaded (with the reason, for this screen only). */
type ModelList = { state: 'idle' } | { state: 'loading' } | { state: 'ready'; models: ModelInfo[] } | { state: 'failed'; text: string; detail: string };

/** Why the list was not loaded. The provider's own message is shown on this screen only; it is never saved anywhere. */
function listFailure(err: unknown): ModelList {
  const failed = err instanceof AiError ? err : new AiError('bad-response');
  return { state: 'failed', text: parentMessage(failed.reason), detail: failed.revealDetail() };
}

/**
 * Shown under a model field whose name the app never calls there (`allowed`, src/storage/settings.ts):
 * why, in one sentence for its case, and what it means for that field. Model names stay left to right.
 */
function RefusedHere({ id, model, field, zdrOpus = false }: { id: string; model: string; field: 'mode' | 'files'; zdrOpus?: boolean }) {
  const badName = !isModelId(model.trim());
  const until = badName ? 'עד שמתקנים את השם או בוחרים מודל אחר' : 'עד שבוחרים מודל אחר';
  const result = field === 'files' ? `היא לא יכולה לצרף קבצים ${until}.` : `המצב הזה לא זמין לה ${until}.`;
  return (
    <p id={id} className="hint warning">
      {badName ? (
        <>זה לא שם של מודל: יש בו רווח, תו שאינו באנגלית או תו נסתר, ולכן האפליקציה לא שולחת אליו הודעות.</>
      ) : isRouterModel(model.trim()) ? (
        <>
          <bdi dir="ltr">{model.trim()}</bdi> בוחר בכל פעם מודל אחר, ולכן האפליקציה לא שולחת אליו הודעות.
        </>
      ) : zdrOpus ? (
        <>
          <bdi dir="ltr" lang="en">PayPerQ</bdi> לא מקיימת <bdi dir="ltr" lang="en">ZDR</bdi> עבור <bdi dir="ltr" lang="en">Claude Opus 4.8</bdi> (או שם שעשוי להוביל אליו) כשהוא מחפש ברשת, ולכן האפליקציה לא שולחת אליו הודעות חיפוש.
        </>
      ) : (
        <>המודל הזה מחפש ברשת בכל הודעה, ולכן הוא נשלח רק במצב "חיפוש".</>
      )}{' '}
      {result}
    </p>
  );
}

type Check = { state: 'idle' } | { state: 'checking' } | { state: 'ok'; note: string | null } | { state: 'failed'; text: string; detail: string };

/** Ids of the hints a field's input points to (aria-describedby); only those on the screen. */
const describedBy = (...ids: (string | false)[]): string | undefined => ids.filter(Boolean).join(' ') || undefined;

/**
 * What "save" would write, to tell whether anything changed: who uses the app is left out, since
 * its switch saves by itself. Only compared with an earlier one, never stored.
 */
const snapshot = (settings: Settings, limitText: string): string => JSON.stringify({ ...settings, parentUse: undefined, limitText });

interface SettingsFormProps {
  parent: ParentServices;
  onChatsDeleted: () => void;
  onLocked: () => void;
  /** Told whether the screen holds changes not saved yet, each time that changes. */
  onUnsaved: (unsaved: boolean) => void;
}

function SettingsForm({ parent, onChatsDeleted, onLocked, onUnsaved }: SettingsFormProps) {
  const [draft, setDraft] = useState<Settings>(() => parent.loadSettings());
  const [limitText, setLimitText] = useState(() => (draft.dailyLimit === null ? '' : String(draft.dailyLimit)));
  // The settings as last saved from this screen (or as it opened), to compare the screen with.
  const [savedSnapshot, setSavedSnapshot] = useState(() => snapshot(draft, limitText));
  // The settings as saved, read once and again after each save (for the ZDR hint, not on every keystroke).
  const [savedSettings, setSavedSettings] = useState(() => parent.loadSettings());
  // The saved key is never read back: only whether there is one. What is typed here replaces it on save.
  const [keyText, setKeyText] = useState('');
  const [keySaved, setKeySaved] = useState(() => parent.hasApiKey(draft.provider));
  const [check, setCheck] = useState<Check>({ state: 'idle' });
  // Read once as the area opens: kept in memory only, so they are gone once the app was closed.
  const [sendProblems] = useState(() => parent.recentSendProblems());
  // Only the newest check's answer is shown: a check started for one provider never answers for another.
  const checkRequest = useRef(0);
  // What changing the provider did to the model choices, until the next change or save.
  const [switchStatus, setSwitchStatus] = useState('');
  const [saveStatus, setSaveStatus] = useState('');
  // Tools turned off since their servers changed or removed them, all servers together; `unsaved` = the phone refused to save it.
  const [turnedOff, setTurnedOff] = useState<{ names: readonly string[]; unsaved: boolean }>({ names: [], unsaved: false });
  // What the "used by a child" switch did: it saves the moment it is tapped, apart from "save".
  const [useStatus, setUseStatus] = useState('');
  const [sent, setSent] = useState(() => parent.sentToday());
  const [dataStatus, setDataStatus] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [changingCode, setChangingCode] = useState(false);
  // Why "save" refused the daily limit, shown and read with that field.
  const [limitError, setLimitError] = useState('');
  // Where focus goes when what had it leaves the screen, so a screen reader doesn't lose its place.
  const firstHeading = useRef<HTMLHeadingElement>(null);
  const connectionHeading = useRef<HTMLHeadingElement>(null);
  const limitField = useRef<HTMLInputElement>(null);
  // A tool server typed in its card and not added: "שמירה" would leave it out.
  const [serverTyped, setServerTyped] = useState(false);
  const onServerTyped = useCallback((typed: boolean) => {
    setServerTyped(typed);
    // What "שמירה" said was about the fields as they were.
    setSaveStatus('');
  }, []);
  // The question open in each card, by its id, if any.
  const [toolsQuestion, setToolsQuestion] = useState<string | null>(null);
  const [skillsQuestion, setSkillsQuestion] = useState<string | null>(null);
  const onToolsQuestion = useCallback((id: string | null) => {
    setToolsQuestion(id);
    setSaveStatus('');
  }, []);
  const onSkillsQuestion = useCallback((id: string | null) => {
    setSkillsQuestion(id);
    setSaveStatus('');
  }, []);
  // The skills "שמירה" refused, for the skills card to mark what they miss.
  const [refusedSkills, setRefusedSkills] = useState<readonly string[]>([]);
  const changeCodeButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const deleteQuestion = useRef<HTMLParagraphElement>(null);
  const backToDelete = useRef(false);
  // The code field that had focus is gone once the settings open: they start from their first heading.
  useEffect(() => {
    firstHeading.current?.focus({ preventScroll: true });
  }, []);
  // The question takes focus as it appears, so it is read; after it, focus goes back to the button.
  useEffect(() => {
    if (confirmingDelete) {
      backToDelete.current = true;
      deleteQuestion.current?.focus();
    } else if (backToDelete.current) {
      backToDelete.current = false;
      deleteButton.current?.focus();
    }
  }, [confirmingDelete]);
  // Whose written instructions the one text box shows: at first, those of whoever the app is set for.
  // Which model field's list is open, if any: one at a time.
  const [openPicker, setOpenPicker] = useState<string | null>(null);
  const pickerProps = (id: string) => ({ open: openPicker === id, onOpen: (open: boolean) => setOpenPicker(open ? id : null) });
  const [promptFor, setPromptFor] = useState<'child' | 'parent'>(() => (draft.parentUse === true ? 'parent' : 'child'));
  // With a saved key the list is asked for as the settings open; without one there is nothing to ask with,
  // unless the provider's list takes no key (`modelsNeedKey`).
  const [list, setList] = useState<ModelList>(() => (canList(draft.provider) ? { state: 'loading' } : { state: 'idle' }));
  // Only the newest request's answer is shown.
  const listRequest = useRef(0);

  const provider: AiProviderId = draft.provider;
  const dirty = keyText.trim() !== '' || serverTyped || snapshot(draft, limitText) !== savedSnapshot;
  useEffect(() => {
    onUnsaved(dirty);
  }, [dirty, onUnsaved]);
  const models = list.state === 'ready' ? list.models : null;
  const parentUse = draft.parentUse === true;

  /** The list's entry for a model name, in any letter case: a name typed by hand may differ in case only. */
  const listed = (model: string): ModelInfo | undefined => models?.find((entry) => entry.id.toLowerCase() === model.toLowerCase());
  /**
   * Uncensored, by the provider's list when it knows the model; for a model the list doesn't
   * know (or with no list), by the mark saved when it was chosen. A name that says so always counts.
   */
  const uncensored = (model: string): boolean => {
    if (model === '') return false;
    const known = listed(model);
    return looksUncensored(model) || (known ? known.uncensored : (draft.uncensored ?? []).includes(model));
  };
  /**
   * End-to-end encryption, by the provider's tag only (`supportsE2EE`): when the list knows the
   * model, its tag; otherwise the mark saved when it was chosen. Never by the name.
   */
  const e2ee = (model: string): boolean => {
    if (model === '') return false;
    const known = listed(model);
    return known ? known.e2ee : (draft.e2ee ?? []).includes(model);
  };
  /**
   * Zero data retention, by PayPerQ's tag only (`privacyLevel` `zdr`): when the list knows the
   * model, its tag; otherwise the mark saved when it was chosen. Never by the name.
   */
  const zdr = (model: string): boolean => {
    if (model === '') return false;
    const known = listed(model);
    return known ? known.privacy === 'zdr' : (draft.zdr ?? []).includes(model);
  };
  /**
   * Can call tools, by the provider's tag only (`supportsFunctionCalling`): when the list knows
   * the model, its tag; otherwise the mark saved when it was chosen. Never by the name.
   */
  const callsTools = (model: string): boolean => {
    if (model === '') return false;
    const known = listed(model);
    return known ? known.functionCalling : (draft.functionCalling ?? []).includes(model);
  };
  /** Chosen for a child's phone, where it will not answer. */
  const blocked = (model: string | undefined): boolean => !parentUse && uncensored((model ?? '').trim());
  /** Typed for a child's phone, and the loaded list doesn't know it: whether it is uncensored can't be checked. */
  const unchecked = (model: string | undefined): boolean => {
    const name = (model ?? '').trim();
    return !parentUse && models !== null && name !== '' && isModelId(name) && !blocked(name) && listed(name) === undefined;
  };

  /** The list can be asked for: with the saved key, or with none when the provider's list takes none. */
  function canList(id: AiProviderId): boolean {
    return parent.hasApiKey(id) || !modelsNeedKey(id);
  }
  /** Search with a PayPerQ ZDR model that may be Claude Opus 4.8: PayPerQ would drop ZDR, so the app never sends it (`allowed`). */
  const zdrOpusSearch = (name: string, forSearch: boolean): boolean => forSearch && provider === 'payperq' && zdr(name) && mayBeOpus48(name);
  /**
   * A name this field never calls: not a model's call name (a space, a letter that isn't Latin, a
   * hidden character), a router (`auto`), or a model that always searches outside search mode.
   */
  const refusedHere = (model: string, forSearch: boolean): boolean => {
    const name = model.trim();
    return name !== '' && (!isModelId(name) || isRouterModel(name) || (!forSearch && alwaysSearches(name)) || zdrOpusSearch(name, forSearch));
  };
  /**
   * Models already saved for PayPerQ that the loaded list tags ZDR, without the tag saved with
   * them (chosen before there was one): their calls go without the flag until the parent saves again.
   */
  const zdrNotSaved = useMemo((): string[] => {
    if (provider !== 'payperq' || models === null || savedSettings.provider !== 'payperq') return [];
    const names = [...Object.values(savedSettings.models), savedSettings.fileModel ?? ''].map((name) => name.trim()).filter((name) => name !== '');
    const tagged = (name: string) => models.find((entry) => entry.id.toLowerCase() === name.toLowerCase())?.privacy === 'zdr';
    return [...new Set(names.filter((name) => tagged(name) && !(savedSettings.zdr ?? []).includes(name)))];
  }, [provider, models, savedSettings]);
  const zdrMany = zdrNotSaved.length > 1;
  /** The hint's id, for a field whose saved model is one of them. */
  const zdrNotSavedFor = (model: string | undefined): string | false => zdrNotSaved.includes((model ?? '').trim()) && 'zdr-not-saved';

  const askForList = (typedKey: string) => {
    listRequest.current += 1;
    const mine = listRequest.current;
    parent.listModels(provider, typedKey).then(
      (found) => {
        if (mine === listRequest.current) setList({ state: 'ready', models: found });
      },
      (err: unknown) => {
        if (mine === listRequest.current) setList(listFailure(err));
      },
    );
  };
  // As the settings open: with the saved key, or with none for a list that takes none. The screen never holds that key.
  useEffect(() => {
    if (!parent.hasApiKey(provider) && modelsNeedKey(provider)) return;
    listRequest.current += 1;
    const mine = listRequest.current;
    parent.listModels(provider, '').then(
      (found) => {
        if (mine === listRequest.current) setList({ state: 'ready', models: found });
      },
      (err: unknown) => {
        if (mine === listRequest.current) setList(listFailure(err));
      },
    );
  }, [parent, provider]);

  const loadList = () => {
    if (modelsNeedKey(provider) && !keyText.trim() && !keySaved) return setList({ state: 'failed', text: 'צריך להזין מפתח קודם.', detail: '' });
    setList({ state: 'loading' });
    askForList(keyText);
  };
  // Bumped when the notes on the phone changed from outside the memory card, so it reads them again.
  const [memoryRead, setMemoryRead] = useState(0);
  const change = (patch: Partial<Settings>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setSaveStatus('');
  };
  const changeServers = (update: (servers: ToolServer[]) => ToolServer[], byCheck = false) => {
    setDraft((current) => {
      const servers = update(current.toolServers ?? []);
      return { ...current, toolServers: servers.length > 0 ? servers : undefined };
    });
    // The check may answer after a save: what "שמירה" said stays.
    if (!byCheck) setSaveStatus('');
  };
  /**
   * Said by "שמירה", which is always on the screen: the tools card may be far from what the parent
   * came for. What the check already saved is no unsaved change, so the saved snapshot gets it too.
   */
  const toolsTurnedOff = (url: string, names: readonly string[], saved: boolean) => {
    setTurnedOff((current) => ({ names: [...new Set([...current.names, ...names])], unsaved: current.unsaved || !saved }));
    if (!saved) return;
    setSavedSnapshot((current) => {
      const before = JSON.parse(current) as Settings;
      return JSON.stringify({ ...before, toolServers: before.toolServers?.map((server) => (server.url === url ? { ...server, on: server.on.filter((name) => !names.includes(name)) } : server)) });
    });
  };
  const changeSkills = (update: (skills: Skill[]) => Skill[]) => {
    setDraft((current) => {
      const skills = update(current.skills ?? []);
      return { ...current, skills: skills.length > 0 ? skills : undefined };
    });
    setSaveStatus('');
  };

  const checkKey = async () => {
    if (!keyText.trim() && !keySaved) return setCheck({ state: 'failed', text: 'צריך להזין מפתח קודם.', detail: '' });
    checkRequest.current += 1;
    const mine = checkRequest.current;
    setCheck({ state: 'checking' });
    try {
      const note = await parent.checkConnection(provider, keyText);
      if (mine === checkRequest.current) setCheck({ state: 'ok', note });
    } catch (err) {
      // The provider's own message is shown here only; it is never saved anywhere.
      const failed = err instanceof AiError ? err : new AiError('bad-response');
      if (mine === checkRequest.current) setCheck({ state: 'failed', text: parentMessage(failed.reason), detail: failed.revealDetail() });
    }
  };
  /** Forgets any check on its way: its answer would be about another provider or key. */
  const resetCheck = () => {
    checkRequest.current += 1;
    setCheck({ state: 'idle' });
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    // Saying "saved" while a card still asks would read as a yes to its question.
    const openQuestion = toolsQuestion ?? skillsQuestion;
    if (openQuestion !== null) {
      document.getElementById(openQuestion)?.focus();
      return setSaveStatus('לא נשמר: צריך קודם לענות על השאלה הפתוחה.');
    }
    const typedLimit = limitText.trim();
    const limit = typedLimit === '' ? null : Number(typedLimit);
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > MAX_DAILY_LIMIT)) {
      setLimitError(`מספר ההודעות ביום צריך להיות בין 1 ל-${MAX_DAILY_LIMIT}, או ריק ללא הגבלה.`);
      limitField.current?.focus();
      return setSaveStatus('לא נשמר: צריך לתקן את מספר ההודעות ביום.');
    }
    setLimitError('');
    // A skill with no name or no instructions would not be saved: nothing is saved until it has both.
    const incomplete = (draft.skills ?? []).filter((skill) => skill.name.trim() === '' || skill.body.trim() === '');
    setRefusedSkills(incomplete.map((skill) => skill.id));
    if (incomplete.length > 0) {
      const [first] = incomplete;
      document.getElementById(`skill-${first.name.trim() === '' ? 'name' : 'body'}-${first.id}`)?.focus();
      return setSaveStatus('לא נשמר: לכל מיומנות צריך שם והנחיות.');
    }
    // Saying "saved" with a typed server left out would be wrong: the parent adds it or clears it first.
    if (serverTyped) {
      document.getElementById('tool-server')?.focus();
      return setSaveStatus('לא נשמר: הוקלד שרת כלים שלא נוסף. צריך ללחוץ "הוספת השרת וטעינת הכלים", או לנקות את הכתובת והטוקן.');
    }
    // Which chosen models are uncensored is saved with them: the chat screen has no list to ask.
    const chosen = [...Object.values(draft.models), draft.fileModel ?? ''].map((model) => model.trim());
    const marks = [...new Set(chosen.filter(uncensored))];
    const encrypted = [...new Set(chosen.filter(e2ee))];
    const retaining = [...new Set(chosen.filter(zdr))];
    const calling = [...new Set(chosen.filter(callsTools))];
    // How many pictures the model for files reads is saved with it, from the provider's list; for
    // a model the list doesn't know, the number saved with it before, if it is the same model.
    const fileModel = (draft.fileModel ?? '').trim();
    const before = parent.loadSettings();
    const fileModelImages = fileModel === '' ? undefined : (listed(fileModel)?.maxImages ?? (before.fileModel === fileModel ? before.fileModelImages : undefined));
    const toSave: Settings = {
      ...draft,
      // Nothing written for a parent is saved as no field at all.
      parentSystemPrompt: (draft.parentSystemPrompt ?? '').trim() !== '' ? draft.parentSystemPrompt : undefined,
      dailyLimit: limit,
      uncensored: marks.length > 0 ? marks : undefined,
      e2ee: encrypted.length > 0 ? encrypted : undefined,
      zdr: retaining.length > 0 ? retaining : undefined,
      functionCalling: calling.length > 0 ? calling : undefined,
      fileModelImages,
    };
    const stored = parent.saveSettings(toSave);
    const savedKey = keyText.trim() ? parent.saveApiKey(provider, keyText) : true;
    if (savedKey) setKeyText('');
    // The screen holds what was saved, with the marks worked out above, so going back to this
    // provider later (which brings back what is saved) is no change.
    if (stored) {
      setDraft(toSave);
      setSavedSnapshot(snapshot(toSave, limitText));
      setSavedSettings(parent.loadSettings());
      setTurnedOff({ names: [], unsaved: false });
    }
    setKeySaved(parent.hasApiKey(provider));
    setSwitchStatus('');
    const saved = !parentUse && marks.length > 0 ? 'נשמר. מודל לא מצונזר לא עונה כשהאפליקציה בשימוש של ילדה.' : 'נשמר.';
    setSaveStatus(stored && savedKey ? saved : 'לא נשמר. ייתכן שהאחסון בדפדפן חסום או מלא.');
  };

  /**
   * Who uses the app is saved as soon as it changes, on its own: the area closes by itself when
   * the phone locks or is left alone, and a switch back to her that waited for "save" would be lost.
   * Only this one field is written, onto the settings as they are saved, so nothing else on the
   * screen (a half-made change, a typed key, a daily limit not yet checked) is saved with it.
   */
  const switchUse = (child: boolean) => {
    const next: Settings = { ...parent.loadSettings() };
    if (child) delete next.parentUse;
    else next.parentUse = true;
    if (!parent.saveSettings(next)) return setUseStatus('לא נשמר. ייתכן שהאחסון בדפדפן חסום או מלא.');
    setDraft((current) => {
      const updated = { ...current };
      if (child) delete updated.parentUse;
      else updated.parentUse = true;
      return updated;
    });
    if (!child) return setUseStatus('נשמר: מצב הורים.');
    setUseStatus((next.uncensored ?? []).length > 0 ? 'נשמר: האפליקציה בשימוש של ילדה. מודל לא מצונזר שנבחר לא יענה לה.' : 'נשמר: האפליקציה בשימוש של ילדה.');
  };

  const removeKey = () => {
    parent.saveApiKey(provider, '');
    setKeyText('');
    setKeySaved(parent.hasApiKey(provider));
    resetCheck();
    // The button pressed is gone with the key: focus goes to its card's heading (a field would bring up the keyboard).
    connectionHeading.current?.focus();
  };

  const deleteAll = async () => {
    setConfirmingDelete(false);
    try {
      await parent.deleteAllChats();
      onChatsDeleted();
      setDataStatus('כל השיחות, הערות הזיכרון והרישום של מה שנשלח לכלים נמחקו מהאייפון.');
    } catch {
      setDataStatus('המחיקה לא הצליחה. כדאי לנסות שוב.');
    }
    setMemoryRead((n) => n + 1);
  };

  return (
    <>
      <section className="card">
        <h2 ref={firstHeading} className="card-title" tabIndex={-1}>
          מי משתמש באפליקציה
        </h2>
        <div className="field">
          <label className="check">
            <input type="checkbox" checked={!parentUse} aria-describedby="use-hint" onChange={(event) => switchUse(event.target.checked)} />
            <span>האפליקציה בשימוש של ילדה</span>
          </label>
          {parentUse ? (
            <p id="use-hint" className="hint warning">
              לא מסומן: הנחיות הבטיחות לילדים לא נשלחות, והמודל עונה כמו למבוגר. נשלחות רק ההנחיות שכתבת להורים (למטה) והתאריך של היום, ובחיפוש או עם קובץ מצורף גם השורות הקבועות שמופיעות ברשימה למטה. ההנחיות שכתבת לילדה לא נשלחות במצב הזה. שיחות במצב הזה נשמרות באייפון, מסומנות "הורים" ומוצגות רק במצב הזה:
              הן לא מופיעות ברשימת השיחות שלה. מה שנכתב כאן בתוך שיחה שלה לא נשמר (רק קריאות לכלים נרשמות, בכרטיס "מה נשלח לכלים"). "מחיקת כל השיחות" מוחקת גם אותן. במעבר בין המצבים נפתחת שיחה חדשה. ציור נשאר במצב בטוח לילדים, ומגבלת ההודעות היומית חלה גם כאן. המצב הזה לא מסתיים מעצמו: מסך הצ'אט מציג "מצב הורים" עד שהתיבה מסומנת שוב. חשוב לסמן אותה
              לפני שהאייפון חוזר לילדה. התיבה נשמרת מיד, בלי "שמירה".
            </p>
          ) : (
            <p id="use-hint" className="hint">מסומן: עם כל הודעה נשלחות לספק הנחיות הבטיחות המובנות לילדים, ואחריהן ההנחיות שכתבת לילדה. בלי סימון אלה ואלה לא נשלחות, למשל כשהורה משתמש באפליקציה בעצמו. התיבה נשמרת מיד, בלי "שמירה".</p>
          )}
          <p className="status" role="status">
            {useStatus}
          </p>
        </div>
      </section>

      <form className="form" onSubmit={save}>
        <section className="card">
          <h2 ref={connectionHeading} className="card-title" tabIndex={-1}>
            חיבור
          </h2>
          <div className="field">
            <label htmlFor="provider">ספק AI</label>
            <select
              id="provider"
              className="input"
              aria-describedby={describedBy('provider-hint', switchStatus !== '' && 'provider-switch')}
              value={provider}
              onChange={(event) => {
                const next = event.target.value as AiProviderId;
                // Model names and their tags belong to one provider: a name from another would
                // fail, or carry a tag (E2EE, tools) this provider never gave it. Going back to the
                // saved provider brings back its saved choices, so a wrong tap is undone by another.
                const saved = parent.loadSettings();
                const back = saved.provider === next;
                change({
                  provider: next,
                  models: back ? { ...saved.models } : { ...DEFAULT_SETTINGS.models },
                  fileModel: back ? saved.fileModel : undefined,
                  fileModelImages: back ? saved.fileModelImages : undefined,
                  uncensored: back ? saved.uncensored : undefined,
                  e2ee: back ? saved.e2ee : undefined,
                  zdr: back ? saved.zdr : undefined,
                  functionCalling: back ? saved.functionCalling : undefined,
                });
                setSwitchStatus(
                  back
                    ? `בחירת המודלים השמורה של ${AI_PROVIDERS[next].name} חזרה.`
                    : `בחירת המודלים נוקתה. שום דבר לא נשמר עד שלוחצים "שמירה"; בחירה חוזרת ב-${AI_PROVIDERS[saved.provider].name} מחזירה את הבחירה השמורה.`,
                );
                setKeyText('');
                setKeySaved(parent.hasApiKey(next));
                resetCheck();
                // The other provider's list is never shown for this one; with a saved key the new list is asked for.
                listRequest.current += 1;
                setList(canList(next) ? { state: 'loading' } : { state: 'idle' });
              }}
            >
              {Object.entries(AI_PROVIDERS).map(([id, info]) => (
                <option key={id} value={id}>
                  {info.name}
                </option>
              ))}
            </select>
            <p id="provider-hint" className="hint">
              החלפת ספק מנקה את בחירת המודלים, כי לכל ספק יש שמות משלו. לכל ספק נשמר מפתח משלו. שום דבר לא נשמר עד שלוחצים "שמירה".
            </p>
            <div className="status" role="status">
              {switchStatus !== '' && (
                <p id="provider-switch" className="hint warning">
                  {switchStatus}
                </p>
              )}
            </div>
          </div>
          <div className="field">
            <label htmlFor="api-key">מפתח API</label>
            <input
              id="api-key"
              className="input secret"
              type="text"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              dir="ltr"
              placeholder={keySaved ? 'מפתח שמור. הקלדה תחליף אותו' : ''}
              value={keyText}
              onChange={(event) => {
                setKeyText(event.target.value);
                setSaveStatus('');
              }}
            />
            <p className="hint">המפתח נשמר רק באייפון הזה, ואי אפשר להציג אותו שוב. כדאי להגדיר אצל הספק מגבלת הוצאה.</p>
          </div>
          {!canCheckKey(provider) && (
            <p className="hint">אצל {AI_PROVIDERS[provider].name} אין בדיקת מפתח. כדאי לשלוח הודעת בדיקה אחת לפני שהיא משתמשת באפליקציה.</p>
          )}
          <div className="button-row">
            {canCheckKey(provider) && (
              <button type="button" className="button" disabled={check.state === 'checking'} onClick={() => void checkKey()}>
                בדיקת חיבור
              </button>
            )}
            {keySaved && (
              <button type="button" className="button" onClick={removeKey}>
                מחיקת המפתח
              </button>
            )}
          </div>
          {sendProblems.length > 0 && (
            <div className="field">
              <p className="hint">למה הודעות לא נשלחו לאחרונה, מהחדשה לישנה (נשמר רק עד שהאפליקציה נסגרת; היא רואה רק "משהו לא עובד"):</p>
              <ul>
                {sendProblems.map((text, index) => (
                  <li key={index} className="hint detail" dir="ltr">
                    {text}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="status" role="status">
            {check.state === 'checking' && <p>בודק...</p>}
            {check.state === 'ok' && <p>החיבור תקין.{check.note ? ` ${check.note}` : ''}</p>}
            {check.state === 'failed' && (
              <>
                <p>{check.text}</p>
                {check.detail && (
                  <p className="detail" dir="auto">
                    {check.detail}
                  </p>
                )}
              </>
            )}
          </div>
        </section>

        <section className="card">
          <h2 className="card-title">איזה מודל מאחורי כל מצב</h2>
          <div className="button-row">
            <button type="button" className="button" disabled={list.state === 'loading'} onClick={loadList}>
              טעינת רשימת המודלים
            </button>
          </div>
          {list.state === 'idle' && <p className="hint">עם מפתח אפשר לטעון את רשימת המודלים של הספק ולבחור ממנה. בלי הרשימה מקלידים את שם המודל.</p>}
          <div className="status" role="status">
            {list.state === 'loading' && <p className="hint">טוען את רשימת המודלים...</p>}
            {list.state === 'ready' && <p className="hint">נטענו {list.models.length} מודלים מהספק. אפשר לבחור מהרשימה או להקליד שם מודל. לכל שדה מוצגים רק המודלים שמתאימים לו.{zdrNotSaved.length > 0 && (zdrMany ? ' יש מודלים שצריך לשמור שוב, ראו למטה.' : ' יש מודל שצריך לשמור שוב, ראו למטה.')}</p>}
            {list.state === 'failed' && (
              <>
                <p className="hint">רשימת המודלים לא נטענה: {list.text} אפשר להקליד את שם המודל.</p>
                {list.detail && (
                  <p className="hint detail" dir="auto">
                    {list.detail}
                  </p>
                )}
              </>
            )}
          </div>
          {list.state === 'ready' && (
            <details className="more">
              <summary>מה אומרות התגיות, ומה מוצפן</summary>
              {provider === 'payperq' ? (
                <>
                  <p className="hint">
                    התגיות הן של <bdi dir="ltr" lang="en">PayPerQ</bdi>. <bdi dir="ltr" lang="en">ZDR</bdi>: הספק של המודל קורא את הטקסט, אבל התחייב בחוזה לא לשמור ממנו דבר; האפליקציה מבקשת זאת בכל הודעה למודל כזה, ו-<bdi dir="ltr" lang="en">PayPerQ</bdi> דוחה את ההודעה אם אין ספק שמתחייב לא לשמור. מודל <bdi dir="ltr" lang="en">PayPerQ</bdi> שנבחר לפני שהיה התיוג הזה מקבל אותו בפעם הבאה שלוחצים על "שמירה" אחרי שרשימת המודלים נטענה. <bdi dir="ltr" lang="en">Private</bdi>: לפי <bdi dir="ltr" lang="en">PayPerQ</bdi>, הספק של המודל לא רואה את הטקסט (ראו <bdi dir="ltr" lang="en">TEE</bdi>). <bdi dir="ltr" lang="en">Anonymized</bdi>: הספק של המודל רואה את הטקסט, אבל לא מי שלח אותו. <bdi dir="ltr" lang="en">TEE</bdi>: מודל <bdi dir="ltr">private/*</bdi> שרץ בסביבה מוגנת בחומרה של <bdi dir="ltr" lang="en">Tinfoil</bdi>. סימון <bdi dir="ltr" lang="en">Uncensored</bdi> נקבע רק לפי שם המודל, כי <bdi dir="ltr" lang="en">PayPerQ</bdi> לא מסמנת מודלים כאלה. המחיר הוא בדולרים (<bdi dir="ltr" lang="en">USD</bdi>) למיליון טוקנים.
                  </p>
                  <p className="hint warning">
                    לפני כל הודעה ל-PayPerQ האפליקציה בודקת בטלפון את הסביבה המוגנת של PayPerQ (AWS Nitro): ש-AWS חתמה על הדוח שלה, שהוא נעשה עכשיו, ושטביעת האצבע של הקוד שלה נמצאת ברשימה ש-PayPerQ מפרסמת. ההודעה נשלחת מוצפנת למפתח שבדוח, כך שלפי התכנון של PayPerQ רק הסביבה הזאת יכולה לפתוח אותה ולא השרתים האחרים של PayPerQ, והתשובה חוזרת מוצפנת; תשובה שנקטעה בדרך לא נחשבת שלמה: מה שהגיע ממנה נשמר ומסומן "התשובה נקטעה". המפתח של ההורים עובר בכותרת של הבקשה ולא מוצפן בדרך הזו. אם הבדיקה לא עוברת, ההודעה לא נשלחת בכלל. בתוך הסביבה ההודעה נפתחת ועוברת לספק של המודל, שרואה אותה; רק במודלים <bdi dir="ltr">private/*</bdi> היא ממשיכה מוצפנת לסביבה מוגנת של Tinfoil, ולפי PayPerQ הסביבה שלה בודקת את Tinfoil לפני כן. הרשימה של טביעות האצבע היא של PayPerQ, והאפליקציה לא בודקת מי בנה אותה. תשובה שהגיעה כך מסומנת "מוצפן עד PayPerQ", ולא "מוצפן" כמו ב-E2EE של Venice, כי הספק של המודל קורא אותה. עם כל תשובה PayPerQ שולחת קבלה שאומרת לאן ההודעה נשלחה; במצב הורים, הכפתור "הקבלה של PayPerQ" מתחת לתשובה מראה אותה. עם כל הודעה נשלח מזהה אקראי (שלא אומר עליה כלום). קבלה שמגיעה בתוך התשובה המוצפנת ומחזירה אותו נכתבה, לפי הקוד של PayPerQ, בתוך הסביבה שהאפליקציה בדקה ודווקא לבקשה הזו; בלי המזהה אין לדעת מי כתב אותה, כי הסביבה מעבירה בתוך התשובה גם שורות מהספק של המודל. החלון אומר מה מהשניים. את החתימה על הקבלה האפליקציה לא בודקת. הקבלה לא נכנסת לגיבוי.
                  </p>
                </>
              ) : (
                <p className="hint">
                  התגיות הן של הספק. <bdi dir="ltr" lang="en">Private</bdi>: הספק לא שומר דבר. <bdi dir="ltr" lang="en">Anonymized</bdi>: החברה של המודל רואה את הטקסט, אבל לא מי שלח אותו. <bdi dir="ltr" lang="en">TEE</bdi>: המודל רץ בסביבה מוגנת בחומרה, אבל הטקסט מגיע לספק כמו שהוא. <bdi dir="ltr" lang="en">E2EE</bdi>: בשיחה ובחשבון ההודעות מוצפנות באייפון למפתח שסביבה מוגנת בחומרה של Intel אישרה. לפני כל הודעה האפליקציה בודקת בעצמה את האימות (attestation) של הסביבה: שחומרה של Intel חתמה עליו, ושהמפתח שאליו מצפינים רשום בתוכו. אם הבדיקה נכשלת דבר לא נשלח. האפליקציה עוד לא בודקת איזו תוכנה רצה בסביבה המוגנת, וגם לא שהחומרה מעודכנת, ולכן ההגנה עדיין תלויה בכך ש-Venice מריצה שם את התוכנה הנכונה. גם התשובות הקודמות בשיחה נשלחות שוב מוצפנות. תשובה שהגיעה כך מסומנת מתחתיה במנעול ובמילה "מוצפן"; זה אומר שהבדיקה עברה כשהתשובה נכתבה, ולא שהיא נבדקת שוב עכשיו. תשובה בלי הסימון לא הוצפנה, נשמרה לפני שהיה סימון, או הגיעה מגיבוי (גיבוי לא מוכיח הצפנה). במצב הורים, בשיחה או בחשבון עם מודל כזה, הכפתור "בדיקת ההצפנה" מעל תיבת הכתיבה מריץ את אותה בדיקה עכשיו ומראה מה עבר, מה לא נבדק, ואת הערכים שהבדיקה קראה. הבדיקה שולחת רק את המפתח, את שם המודל ומספר חד־פעמי, ולא נשמרת. אם אחר כך באותה שיחה יוצאת הודעה לא מוצפנת (קובץ מצורף, או מודל אחר לאותו מצב), גם ההודעות והתשובות הקודמות בשיחה יוצאות איתה בלי הצפנה, והסימון שלהן נשאר. חיפוש וקבצים מצורפים לא נשלחים מוצפנים גם במודל E2EE. המחיר הוא
                  בדולרים (USD) למיליון טוקנים, מהזול (קלט שמור במטמון) עד היקר (פלט). מודלים עם התגית Uncensored מוצגים רק כשהתיבה "האפליקציה בשימוש של ילדה" לא מסומנת.
                </p>
              )}
            </details>
          )}
          {zdrNotSaved.length > 0 && (
            <p id="zdr-not-saved" className="hint warning">
              ברשימה של <bdi dir="ltr" lang="en">PayPerQ</bdi> יש תיוג <bdi dir="ltr" lang="en">ZDR</bdi> ל-
              {zdrNotSaved.map((name, i) => (
                <span key={name}>
                  {i > 0 && ', '}
                  <bdi dir="ltr" lang="en">{name}</bdi>
                </span>
              ))}
              , אבל התיוג עוד לא נשמר: עד שלוחצים על "שמירה", ההודעות {zdrMany ? 'אליהם' : 'אליו'} נשלחות בלי הבקשה שהספק לא ישמור דבר.
            </p>
          )}
          {MODES.filter((m) => isReady(m.id) && (m.id !== 'draw' || canDraw(provider))).map((m) => (
            <ModelField
              key={m.id}
              id={`model-${m.id}`}
              label={`מודל למצב "${m.name}"`}
              field={m.id}
              maxLength={MAX_MODEL_CHARS}
              value={draft.models[m.id]}
              onChange={(value) => change({ models: { ...draft.models, [m.id]: value } })}
              models={models}
              parentUse={parentUse}
              blocked={blocked(draft.models[m.id])}
              unchecked={unchecked(draft.models[m.id])}
              describedBy={describedBy(refusedHere(draft.models[m.id], m.id === 'search') && `model-${m.id}-refused`, zdrNotSavedFor(draft.models[m.id]))}
              {...pickerProps(`model-${m.id}`)}
            >
              {refusedHere(draft.models[m.id], m.id === 'search') && (
                <RefusedHere id={`model-${m.id}-refused`} model={draft.models[m.id]} field="mode" zdrOpus={zdrOpusSearch(draft.models[m.id].trim(), m.id === 'search')} />
              )}
              {m.id === 'tools' && isModelId(draft.models.tools.trim()) && !callsTools(draft.models.tools.trim()) && (
                <p className="hint warning">הספק לא מסמן את המודל הזה כיודע להפעיל כלים (function calling), ולכן מצב "כלים" לא יהיה זמין לה. כדאי לטעון את רשימת המודלים ולבחור ממנה.</p>
              )}
            </ModelField>
          ))}
          <ModelField
            id="model-files"
            label="מודל לתמונות ולקבצים שהיא מצרפת"
            field="files"
            maxLength={MAX_MODEL_CHARS}
            value={draft.fileModel ?? ''}
            onChange={(value) => change({ fileModel: value })}
            models={models}
            parentUse={parentUse}
            blocked={blocked(draft.fileModel)}
            unchecked={unchecked(draft.fileModel)}
            describedBy={describedBy(refusedHere(draft.fileModel ?? '', false) && 'model-files-refused', zdrNotSavedFor(draft.fileModel))}
            {...pickerProps('model-files')}
          >
            {refusedHere(draft.fileModel ?? '', false) && <RefusedHere id="model-files-refused" model={draft.fileModel ?? ''} field="files" />}
            <details className="more">
              <summary>קבצים מצורפים: מה נשלח ומה נשמר</summary>
              <p className="hint">
              ריק = היא לא יכולה לצרף קבצים. עם שם מודל, במצבים "שיחה" ו"חשבון" היא יכולה לצרף להודעה כמה קבצים: עד 5 מסמכים (PDF או Word), ותמונות כמה שהמודל קורא בהודעה אחת, עד 5 (תמונה אחת כשאין רשימת מודלים לבדוק בה). הקבצים נשלחים לספק עם ההודעה, ושוב כולם עם כל הודעה שבאה אחריה באותה שיחה, עד שהיא מצרפת קבצים אחרים; כל שליחה כזאת עולה כסף, וכל קובץ מוסיף למחיר. כל עוד יש קובץ בשיחה, כל השיחה נשלחת למודל הזה ולא למודל של המצב. צריך מודל שיודע לקרוא תמונות (vision).
            </p>
            <p className="hint">
              תמונה נשלחת מוקטנת ובלי הנתונים הנסתרים שלה (מיקום, תאריך, סוג הטלפון), אבל מה שרואים בה נשלח כמו שהוא: פנים, שם על דף עבודה, כתובת. מסמך נשלח כמו שהוא, עם כל מה שכתוב בו וגם מה שלא רואים בו: שם מי שכתב אותו, הערות, שינויים שנמחקו ותמונות שבתוכו עם הנתונים הנסתרים שלהן. השמות שלה לקבצים לא נשלחים: הספק מקבל רק מספר לכל קובץ. הקבצים ושמותיהם נשמרים עם השיחה רק באייפון הזה, וגם בגיבוי. אחרי שבועיים נשאר מכל תמונה רק עותק קטן, ומכל מסמך רק הסוג שלו, והשמות נמחקים; הקבצים של ההודעה האחרונה עם קבצים בכל שיחה נשארים שלמים. גיבוי שנעשה לפני כן שומר אותם שלמים.
              </p>
            </details>
          </ModelField>
          <p className="hint">מצב בלי שם מודל לא יהיה זמין לה. שם המודל כפי שהוא מופיע אצל הספק. הילדה רואה רק את שם המצב. כדאי לבחור רק מודלים עם סינון תוכן.</p>
          {canDraw(provider) ? (
            <details className="more">
              <summary>מצב "ציור": מה נשלח ומה מוצג</summary>
              <p className="hint">במצב "ציור" נשלח לספק רק מה שהיא ביקשה לצייר, עם סינון תוכן למבוגרים. האפליקציה שומרת את התמונות רק באייפון הזה; בלחיצה ארוכה על תמונה היא יכולה לשמור או לשתף אותה בעצמה.</p>
              <p className="hint">תמונה מוצגת רק אם הספק אישר שהיא לא סומנה כלא מתאימה. אם כל בקשת ציור נדחית, ייתכן שהדפדפן לא מצליח לקרוא את האישור הזה מהספק.</p>
            </details>
          ) : (
            <p className="hint">מצב "ציור" לא זמין עם {AI_PROVIDERS[provider].name}: הספק לא מחזיר אישור שהתמונה עברה סינון תוכן, ולכן האפליקציה לא מציגה ממנו תמונות.</p>
          )}
          <details className="more">
            <summary>מצב "חיפוש": לאן מה שהיא כותבת מגיע</summary>
            <p className="hint">במצב "חיפוש" מה שהיא כותבת במצב הזה נשלח, דרך הספק, גם למנוע חיפוש.{provider === 'payperq' ? (
              <>
                {' '}
                ב-PayPerQ כל חיפוש עולה בנוסף כ-<bdi dir="ltr">USD 0.02</bdi> (מנוע Exa), חוץ ממודלים שמחפשים בעצמם.
              </>
            ) : (
              ' אם היא כותבת בו כתובת של אתר, הספק גם נכנס לאתר הזה וקורא אותו במקום לחפש.'
            )} מתחת לתשובת חיפוש מופיעים קישורים לאתרים שמהם היא הגיעה; לחיצה על קישור פותחת את האתר עצמו, בספארי. את האתרים האלה האפליקציה והנחיות הבטיחות לא בודקות: מה שמסנן אותם הוא רק "זמן מסך" של האייפון (הגבלת תוכן באתרים).</p>
          </details>
        </section>

        <ToolsCard parent={parent} servers={draft.toolServers ?? []} onChange={changeServers} onTurnedOff={toolsTurnedOff} onTyped={onServerTyped} onQuestion={onToolsQuestion} />

        <section className="card">
          <h2 className="card-title">הנחיות והגבלות</h2>
          <div className="field">
            <details className="builtin">
              <summary>הנחיות הבטיחות המובנות, כפי שהן נשלחות</summary>
              <p className="hint">עם כל הודעה:</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {BASELINE_PROMPT}
              </p>
              <p className="hint">במצב "חיפוש", בנוסף:</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {SEARCH_BASELINE}
              </p>
              <p className="hint">עם קובץ מצורף, בנוסף:</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {FILE_BASELINE}
              </p>
              <p className="hint">במצב "כלים", בנוסף:</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {TOOLS_BASELINE}
              </p>
              <p className="hint">עם הערות זיכרון שלה, בנוסף (ההערות עצמן אחרי ההנחיות שכתבתם):</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {MEMORY_BASELINE}
              </p>
              <p className="hint">עם כל בקשת ציור (תמיד, גם בלי סימון):</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {IMAGE_BASELINE}
              </p>
              <p className="hint">בלי סימון, במצב "חיפוש":</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {SEARCH_BASELINE_PARENT}
              </p>
              <p className="hint">בלי סימון, עם קובץ מצורף:</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {FILE_BASELINE_PARENT}
              </p>
              <p className="hint">בלי סימון, במצב "כלים":</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {TOOLS_BASELINE_PARENT}
              </p>
              <p className="hint">בלי סימון, עם הערות זיכרון של ההורים:</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {MEMORY_BASELINE_PARENT}
              </p>
              <p className="hint">התאריך של היום, לפי שעון ישראל, עם כל הודעה (תמיד, גם בלי סימון). כך זה נשלח עכשיו:</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {dateLineFor(new Date())}
              </p>
              <p className="hint">במצב "כלים", אחרי התאריך, גם השעה בישראל (תמיד, גם בלי סימון). כך זה נשלח עכשיו:</p>
              <p className="builtin-text" dir="ltr" lang="en">
                {timeLineFor(new Date())}
              </p>
            </details>
          </div>
          <div className="field">
            <label htmlFor="system-prompt-for">למי ההנחיות שבתיבה</label>
            <select id="system-prompt-for" className="input" value={promptFor} onChange={(event) => setPromptFor(event.target.value === 'parent' ? 'parent' : 'child')}>
              <option value="child">לילדה</option>
              <option value="parent">להורים (מצב הורים)</option>
            </select>
            <p className="hint">יש שתי הנחיות מערכת נפרדות, אחת לילדה ואחת להורים. התיבה למטה מציגה את זו שנבחרה כאן, ושתיהן נשמרות ב"שמירה".</p>
          </div>
          <div className="field">
            <label htmlFor="system-prompt">הנחיות מערכת (System prompt)</label>
            {promptFor === 'parent' ? (
              <textarea
                key="parent"
                id="system-prompt"
                className="input"
                rows={5}
                dir="auto"
                maxLength={MAX_SYSTEM_PROMPT_CHARS}
                value={draft.parentSystemPrompt ?? ''}
                onChange={(event) => change({ parentSystemPrompt: event.target.value })}
              />
            ) : (
              <textarea
                key="child"
                id="system-prompt"
                className="input"
                rows={5}
                dir="auto"
                maxLength={MAX_SYSTEM_PROMPT_CHARS}
                value={draft.systemPrompt}
                onChange={(event) => change({ systemPrompt: event.target.value })}
              />
            )}
            {promptFor === 'parent' ? (
              <p className="hint">ההנחיות להורים: נשלחות לספק רק במצב הורים (כשהתיבה "האפליקציה בשימוש של ילדה" לא מסומנת), בלי הנחיות הבטיחות לילדים. הן אף פעם לא נשלחות עם הודעה שלה.</p>
            ) : (
              <p className="hint">ההנחיות לילדה: נשלחות לספק עם כל הודעה, אחרי הנחיות הבטיחות המובנות, רק כשהאפליקציה בשימוש של ילדה. במצב הורים הן לא נשלחות. עדיף לא לכתוב כאן פרטים מזהים עליה.</p>
            )}
          </div>
          <div className="field">
            <label htmlFor="child-name">שם הילדה</label>
            <input id="child-name" className="input" type="text" autoComplete="off" maxLength={MAX_NAME_CHARS} value={draft.childName} onChange={(event) => change({ childName: event.target.value })} />
            <p className="hint">מוצג רק בברכת הפתיחה. לא נשלח לספק.</p>
          </div>
          <div className="field">
            <label htmlFor="daily-limit">מספר הודעות מרבי ביום</label>
            <input
              id="daily-limit"
              ref={limitField}
              aria-invalid={limitError !== '' ? true : undefined}
              aria-describedby={limitError !== '' ? 'daily-limit-error' : undefined}
              className="input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              dir="ltr"
              maxLength={4}
              placeholder="ללא הגבלה"
              value={limitText}
              onChange={(event) => {
                setLimitText(event.target.value.replace(/\D/g, ''));
                setLimitError('');
                setSaveStatus('');
              }}
            />
            {limitError !== '' && (
              <p id="daily-limit-error" className="hint warning">
                {limitError}
              </p>
            )}
          </div>
        </section>

        <SkillsCard skills={draft.skills ?? []} servers={draft.toolServers ?? []} refused={refusedSkills} onQuestion={onSkillsQuestion} onChange={changeSkills} />

        <MemorySettings draft={draft} change={change} />

        {/* Stays at the bottom of the screen while the settings above it scroll. */}
        <div className="save-bar">
          <p className="status" role="status">
            {saveStatus}
            {turnedOff.names.length > 0 && (
              <>
                {saveStatus && ' '}
                כלים שהשתנו או הוסרו בשרת כובו: <bdi dir="ltr">{turnedOff.names.join(', ')}</bdi>. הפרטים בכרטיס "כלים".
                {turnedOff.unsaved && ' הכיבוי עוד לא נשמר: צריך ללחוץ "שמירה".'}
              </>
            )}
          </p>
          {dirty && <p className="hint">יש שינויים שלא נשמרו.</p>}
          <button type="submit" className="button primary">
            שמירה
          </button>
        </div>
      </form>

      {/* Read again from the phone after "delete all" and after an import, which change the notes. */}
      <MemoryCard key={memoryRead} parent={parent} />

      {/* Read again after "delete all", which removes it. */}
      <ToolLogCard key={`tool-log-${memoryRead}`} parent={parent} />

      <BackupCard parent={parent} onImported={() => setMemoryRead((n) => n + 1)} />

      <section className="card">
        <h2 className="card-title">נתונים באייפון הזה</h2>
        <p className="hint">נשלחו היום: {sent} הודעות.</p>
        <button
          type="button"
          className="button"
          onClick={() => {
            const done = parent.resetUsage();
            setSent(parent.sentToday());
            setDataStatus(done ? 'הספירה של היום אופסה.' : 'האיפוס לא נשמר.');
          }}
        >
          איפוס הספירה של היום
        </button>
        <button ref={changeCodeButton} type="button" className="button" aria-expanded={changingCode} onClick={() => setChangingCode((open) => !open)}>
          שינוי קוד הורים
        </button>
        {changingCode && (
          <ChooseCode
            submitLabel="החלפת הקוד"
            checkCurrent={parent.checkPin}
            onLocked={onLocked}
            onChosen={parent.setPin}
            onDone={() => {
              setChangingCode(false);
              setDataStatus('קוד ההורים הוחלף.');
              // The form that had focus is gone: back to the button that opened it.
              changeCodeButton.current?.focus();
            }}
          />
        )}
        {confirmingDelete ? (
          <div className="confirm">
            <p ref={deleteQuestion} tabIndex={-1}>
              למחוק מהאייפון את כל השיחות, את כל הערות הזיכרון ואת הרישום של מה שנשלח לכלים? אי אפשר לבטל את זה.
            </p>
            <div className="button-row">
              <button type="button" className="button danger" onClick={() => void deleteAll()}>
                כן, למחוק הכול
              </button>
              <button type="button" className="button" onClick={() => setConfirmingDelete(false)}>
                ביטול
              </button>
            </div>
          </div>
        ) : (
          <button ref={deleteButton} type="button" className="button danger" onClick={() => setConfirmingDelete(true)}>
            מחיקת כל השיחות
          </button>
        )}
        <p className="status" role="status">
          {dataStatus}
        </p>
      </section>

      <VersionLine version={parent.version} />
    </>
  );
}

const commitTime = new Intl.DateTimeFormat('he-IL', { dateStyle: 'short', timeStyle: 'short' });

/**
 * Which build is on this phone, so a parent can tell whether a fix has arrived. Shown only
 * here, behind the code: she gets no link out of the app. The link opens outside the app,
 * sends no referrer, and the page it opens gets no handle back to the app.
 */
function VersionLine({ version }: { version: AppVersion }) {
  return (
    <div className="version">
      <p className="hint">
        גרסה <bdi dir="ltr">{version.label}</bdi>
        {version.date && (
          <>
            {' · '}
            <bdi dir="ltr">{commitTime.format(version.date)}</bdi>
          </>
        )}
      </p>
      <a className="source-link" href={version.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
        <bdi dir="ltr">GitHub</bdi>
      </a>
    </div>
  );
}
