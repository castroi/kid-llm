import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { AI_PROVIDERS, canDraw, type AiProviderId } from '@castroi/llm-providers';
import { alwaysSearches, filterModels, mayBeOpus48, type ModelInfo } from '@castroi/llm-providers';
import { canSearchAuto, type DrawPick, type ParentPick, type SearchChoice, type ToolsPick } from '../core/chat';
import type { ModelListCache } from '../app/modelLists';
import { MAX_STARRED_PER_PROVIDER, starredFirst, withStar, type StarredModels } from '../storage/starredModels';
import { CheckIcon, CloseIcon, StarIcon } from './icons';
import { MAX_SHOWN_MODELS, ModelTags } from './ModelField';

const PROVIDERS: readonly AiProviderId[] = ['venice', 'payperq'];

/** Which pick the sheet sets: the chat's text pick (with its web search), its tools pick, or its drawing pick. */
export type PickerGroup = 'text' | 'tools' | 'draw';

/** The sheet's title, which names the dialog, for each group. */
const TITLES: Record<PickerGroup, string> = { text: 'מודל לשיחה הזאת', tools: 'מודל לכלים בשיחה הזאת', draw: 'מודל לציור בשיחה הזאת' };

/**
 * The providers a group can pick from. Drawing only from a provider whose pictures the app can
 * check (`canDraw`); the others from every provider. Read from the providers' own description, so a
 * provider that can one day be checked shows up here without a change to the sheet.
 */
export function providersFor(group: PickerGroup): readonly AiProviderId[] {
  return group === 'draw' ? PROVIDERS.filter(canDraw) : PROVIDERS;
}

/**
 * The models of a list a group can pick: image models for drawing; for the tools mode, text models
 * the list tagged as able to call tools, but none that searches on every call (tools never go with
 * a search) and none tagged E2EE (tools never go encrypted, so the tag would promise what the call
 * can't keep); text models otherwise.
 */
export function modelsFor(group: PickerGroup, models: readonly ModelInfo[]): ModelInfo[] {
  if (group === 'draw') return models.filter((m) => m.kind === 'image');
  if (group === 'tools') return models.filter((m) => m.kind === 'text' && m.functionCalling && !m.e2ee && !alwaysSearches(m.id));
  return models.filter((m) => m.kind === 'text');
}

/** The tools pick a model of the list makes, with the provider's tags as the list gave them. */
export function toolsPickOf(provider: AiProviderId, model: ModelInfo): ToolsPick {
  return {
    provider,
    model: model.id,
    functionCalling: true,
    ...(model.uncensored ? { uncensored: true as const } : {}),
    ...(model.privacy === 'zdr' && provider === 'payperq' ? { zdr: true as const } : {}),
  };
}

/** How each search choice is called. "auto" is offered only where the provider can let the model decide. */
const SEARCH_LABELS: Record<SearchChoice, string> = { off: 'כבוי', auto: 'המודל מחליט', on: 'תמיד' };

/** What the count line says for this many matching models. */
function countText(count: number): string {
  if (count === 0) return 'אין מודל מתאים.';
  if (count > MAX_SHOWN_MODELS) return `מוצגים ${MAX_SHOWN_MODELS} מתוך ${count}. הקלדה מצמצמת את הרשימה.`;
  return count === 1 ? 'מודל אחד.' : `${count} מודלים.`;
}

export interface ModelPickerSheetProps {
  /** Which pick this sheet sets (see `PickerGroup`). Absent = the text pick, from a text mode. */
  group?: PickerGroup;
  /** The chat's text pick, if it has one: set from the text modes. */
  pick: ParentPick | undefined;
  /** The chat's drawing pick, if it has one: set from drawing. */
  drawPick?: DrawPick;
  /** The chat's tools pick, if it has one: set from the tools mode. */
  toolsPick?: ToolsPick;
  /** The provider the chat's calls go to now: the pick's, or the parent area's. */
  provider: AiProviderId;
  /** The model the chat's calls go to now, shown as chosen when there is no pick. */
  model: string;
  /** Which providers have a saved key: a pick needs one to send. The key itself is never handed here. */
  hasKey: Readonly<Record<AiProviderId, boolean>>;
  /** The chat already has messages: picking another provider sends them there with the next one. */
  hasMessages: boolean;
  /**
   * The providers' lists, kept in memory while the app stays in a parent's own use (src/app/modelLists.ts).
   * A list kept from before is shown at once and asked for again; nothing is picked from it until the new one came.
   */
  lists: ModelListCache;
  /** A new text pick, or null to go back to the parent area's models. */
  onPick: (pick: ParentPick | null) => void;
  /** A new drawing pick, or null to go back to the parent area's drawing model. */
  onDrawPick?: (pick: DrawPick | null) => void;
  /** A new tools pick, or null to go back to the parent area's tools model. */
  onToolsPick?: (pick: ToolsPick | null) => void;
  onClose: () => void;
  /**
   * Where focus goes when the sheet closes: the button that opened it. Safari doesn't focus a
   * button on a tap, so the element focused before opening can't be relied on.
   */
  returnTo?: RefObject<HTMLElement | null>;
  /**
   * Whether a parent's own memory notes go with the chat (`memory` on the chat), and how to switch
   * it; offered from the text modes and the tools mode, never from drawing. Absent = not offered.
   */
  memory?: { on: boolean; onChange: (on: boolean) => void };
  /**
   * The models the parent starred (src/storage/starredModels.ts): read when the sheet opens, saved
   * at each tap of a star. Absent where nothing is kept; then no stars are offered.
   */
  stars?: { load: () => StarredModels; save: (starred: StarredModels) => void };
}

/**
 * The search a pick of `model` goes with: "auto" only where the provider can let the model decide
 * (elsewhere off), and a model that searches on every call never with search off (it is "on").
 */
export function searchFor(provider: AiProviderId, model: string, search: SearchChoice): SearchChoice {
  const possible: SearchChoice = search === 'auto' && !canSearchAuto(provider) ? 'off' : search;
  return possible === 'off' && alwaysSearches(model) ? 'on' : possible;
}

/** The pick a model of the list makes, with the provider's tags as the list gave them. */
export function pickOf(provider: AiProviderId, model: ModelInfo, search: SearchChoice): ParentPick {
  return {
    provider,
    model: model.id,
    search: searchFor(provider, model.id, search),
    ...(model.uncensored ? { uncensored: true as const } : {}),
    ...(model.e2ee && provider === 'venice' ? { e2ee: true as const } : {}),
    ...(model.privacy === 'zdr' && provider === 'payperq' ? { zdr: true as const } : {}),
    ...(model.vision ? { vision: true as const, maxImages: model.maxImages } : {}),
  };
}

/**
 * A parent's own chat only: which provider, model and web search the chat's calls go with.
 * A tab for each provider the mode can use (`providersFor`; one is named without tabs); each shows
 * the models the mode can use (`modelsFor`), narrowed by typing part of a name or a whole tag.
 * Names, tags and prices are the provider's, shown left to right. From drawing it sets the drawing
 * pick, from the tools mode the tools pick, and from a text mode the text pick, with its web search.
 */
export function ModelPickerSheet({ group = 'text', pick: textPick, drawPick, toolsPick, provider, model, hasKey, hasMessages, lists, onPick, onDrawPick, onToolsPick, onClose, returnTo, stars, memory }: ModelPickerSheetProps) {
  const sheet = useRef<HTMLElement>(null);
  const ids = useId();
  const drawing = group === 'draw';
  // Drawing and tools set only their own pick: the text pick, its search and its tags play no part there.
  const pick = group === 'text' ? textPick : undefined;
  // Kept as one array, since the lists asked for follow it.
  const providers = useMemo(() => providersFor(group), [group]);
  // The tab opens on the provider the calls go to now, if this group can pick from it.
  const [tab, setTab] = useState<AiProviderId>(() => (providers.includes(provider) ? provider : providers[0]));
  const [typed, setTyped] = useState('');
  // The search to go with a model not yet picked, for each tab apart. A tab with the pick shows the pick's own.
  const [draft, setDraft] = useState<Record<AiProviderId, SearchChoice>>(() => ({
    venice: pick?.provider === 'venice' ? pick.search : 'off',
    payperq: pick?.provider === 'payperq' ? pick.search : 'off',
  }));
  // What the live region says about the count: set only by typing, so a list that comes in the
  // background doesn't speak over what the parent is reading. Kept with the list it counted: once
  // another list is shown it says nothing (emptying a live region announces nothing), so it never
  // contradicts the count that is seen.
  const [said, setSaid] = useState<{ text: string; of: readonly ModelInfo[] | null }>({ text: '', of: null });
  const tabs = useRef<Partial<Record<AiProviderId, HTMLButtonElement | null>>>({});
  // The stars as they are now, shown on each model's star button.
  const [starred, setStarred] = useState<StarredModels | null>(() => stars?.load() ?? null);
  // The order is the one the stars had when the sheet opened: a model starred now doesn't jump from
  // under the finger (or take focus with it); it is shown first from the next opening.
  const [starredAtOpen] = useState(starred);
  // Said once a star can't be added: the list is full.
  const [starsFull, setStarsFull] = useState(false);

  // Focus goes into the sheet when it opens, and back to the button that opened it when it closes.
  useEffect(() => {
    const back = returnTo?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    sheet.current?.focus();
    return () => {
      // The button may be gone (another mode) or disabled (the sheet closed because an answer
      // started): focus would then fall to the page. It goes to the composer's stop or send button
      // if that can take it, else to the mode button, which is always there; never to the message
      // box, which would bring up the iPhone's keyboard.
      const usable =
        back?.isConnected && !back.matches(':disabled')
          ? back
          : (document.querySelector<HTMLElement>('.composer .round-button:not(:disabled)') ?? document.querySelector<HTMLElement>('.composer .mode-chip'));
      usable?.focus();
    };
    // Read once, when the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Both tabs' lists are asked for when the sheet opens, so switching tabs doesn't load. A list
  // kept from an earlier opening is shown meanwhile. A list that needs a key isn't asked for without one.
  const needsKey = (id: AiProviderId) => AI_PROVIDERS[id].modelsNeedKey && !hasKey[id];
  const keyless = needsKey(tab);
  // By the two answers, not the object: the screen makes a new one each time it reads the settings
  // (every return to the screen), and asking again then would stop a request on its way.
  const veniceAskable = !needsKey('venice');
  const ppqAskable = !needsKey('payperq');
  const askable = useMemo(() => providers.filter((id) => (id === 'venice' ? veniceAskable : ppqAskable)), [providers, veniceAskable, ppqAskable]);
  const snapshot = useSyncExternalStore(lists.subscribe, lists.getSnapshot);
  // Asked again after the lists were forgotten while the sheet is open (another tab changed the settings).
  const cleared = snapshot.cleared;
  useEffect(() => {
    for (const id of askable) lists.refresh(id);
  }, [lists, askable, cleared]);
  // The newest request when the sheet opened: a list asked for after that is this opening's own.
  // A request made before (the sheet closed and opened again while it was on its way) doesn't count.
  const [askedAtOpen] = useState(() => lists.asked());
  const entry = snapshot[tab];
  const endedNow = entry.from > askedAtOpen;
  // Picking takes its tags from the list (`pickOf`), and they decide flags such as ZDR: only a list
  // that came for this opening is picked from. One kept from before is only looked at.
  const fresh = endedNow && !entry.failed;
  const refreshFailed = endedNow && entry.failed;
  const text = entry.models ? modelsFor(group, entry.models) : [];
  const matching = starredFirst(filterModels(text, typed), starredAtOpen?.[tab] ?? []);
  const canPick = hasKey[tab] && fresh;

  // A list that came in the background keeps every option it still has (they are keyed by name). If
  // the one with focus is gone, focus goes to the sheet, which VoiceOver reads by its title: never to
  // the filter, which would bring up the keyboard.
  const focusedOption = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const was = focusedOption.current;
    if (!was || was.isConnected) return;
    focusedOption.current = null;
    if (document.activeElement === null || document.activeElement === document.body) sheet.current?.focus();
  }, [entry.models]);
  const groupPick: { provider: AiProviderId; model: string } | undefined = drawing ? drawPick : group === 'tools' ? toolsPick : pick;
  const chosen = groupPick ? (groupPick.provider === tab ? groupPick.model : '') : provider === tab ? model : '';
  const pickHere = pick?.provider === tab ? pick : undefined;
  // What the radios show: the pick's search on its own tab, else what goes with the model picked next.
  // "auto" is Venice's only, and reads as off elsewhere.
  const searchHere: SearchChoice = pickHere ? pickHere.search : searchFor(tab, '', draft[tab]);
  // A picked model that searches on every call can't go with search off.
  const searchesAlways = pickHere !== undefined && alwaysSearches(pickHere.model);
  const choices: readonly SearchChoice[] = canSearchAuto(tab) ? ['off', 'auto', 'on'] : ['off', 'on'];
  const otherProvider = tab !== provider;
  const name = AI_PROVIDERS[tab].name;

  // A pick made before PayPerQ's ZDR tag was saved with picks gets it once the list says so: only
  // ever added, never taken away, since a flag the provider can't honour only refuses the call.
  // Only from a list that came for this opening, like a pick.
  const listedPick = pickHere && fresh ? text.find((m) => m.id === pickHere.model) : undefined;
  const missesZdr = tab === 'payperq' && pickHere !== undefined && pickHere.zdr !== true && listedPick?.privacy === 'zdr';
  useEffect(() => {
    if (missesZdr && pickHere) onPick({ ...pickHere, zdr: true });
  }, [missesZdr, pickHere, onPick]);
  // With search on (or always searching), PayPerQ drops ZDR for Claude Opus 4.8, so the app refuses such a call.
  const zdrDroppedHere = (m: ModelInfo): boolean =>
    tab === 'payperq' && m.privacy === 'zdr' && mayBeOpus48(m.id) && ((pickHere ? pickHere.search : draft[tab]) !== 'off' || alwaysSearches(m.id));

  // The pick on this tab as it is now can't go: ZDR with search, for a model that may be Claude Opus 4.8.
  const pickNotSent = tab === 'payperq' && pickHere !== undefined && pickHere.zdr === true && mayBeOpus48(pickHere.model) && (pickHere.search !== 'off' || alwaysSearches(pickHere.model));

  const chooseSearch = (next: SearchChoice) => {
    setDraft((before) => ({ ...before, [tab]: next }));
    // With a pick on this tab, the new choice applies at once; otherwise it goes with the model picked next.
    if (pickHere) onPick({ ...pickHere, search: searchFor(tab, pickHere.model, next) });
  };

  const toggleStar = (model: string) => {
    if (!stars || !starred) return;
    // What the button shows is what the tap does; the stars are read again, so one changed meanwhile
    // in another tab of the site isn't written over.
    const on = !starred[tab].includes(model);
    let now = stars.load();
    // A star on a model the list doesn't show (the provider no longer lists it, or it is offline now)
    // can't be taken away here, having no button: once the list came for this opening, such stars make room for a new one.
    if (on && now[tab].length >= MAX_STARRED_PER_PROVIDER && fresh && entry.models) {
      const listed = new Set(entry.models.map((m) => m.id));
      now = { ...now, [tab]: now[tab].filter((id) => listed.has(id)) };
    }
    if (on && now[tab].length >= MAX_STARRED_PER_PROVIDER) {
      setStarred(now);
      setStarsFull(true);
      return;
    }
    const next = withStar(now, tab, model, on);
    setStarsFull(false);
    setStarred(next);
    stars.save(next);
  };

  const moveTab = (from: AiProviderId, step: number) => {
    const next = providers[(providers.indexOf(from) + step + providers.length) % providers.length];
    setTab(next);
    setTyped('');
    setStarsFull(false);
    focusedOption.current = null;
    tabs.current[next]?.focus();
  };

  return (
    <div
      className="sheet-layer"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <button type="button" className="scrim" aria-label="סגירה" onClick={onClose} />
      <section ref={sheet} className="sheet tall" role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`} tabIndex={-1}>
        <div className="sheet-head">
          <h2 id={`${ids}-title`} className="sheet-title">
            {TITLES[group]}
          </h2>
          <button type="button" className="icon-button" aria-label="סגירה" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        {/* The chat's own switch, whatever the tab: it is not part of a pick. Never from drawing. */}
        {memory && group !== 'draw' && (
          <fieldset className="search-choice">
            <legend>זיכרון</legend>
            <div className="search-options">
              {([false, true] as const).map((on) => (
                <label key={String(on)} className="search-option">
                  <input type="radio" name={`${ids}-memory`} value={on ? 'on' : 'off'} checked={memory.on === on} onChange={() => memory.onChange(on)} aria-describedby={`${ids}-memory-note`} />
                  <span>{on ? 'פועל' : 'כבוי'}</span>
                </label>
              ))}
            </div>
            <p id={`${ids}-memory-note`} className="hint">
              כשהזיכרון פועל, ההערות של ההורים מאזור ההורים נשלחות עם כל הודעה בשיחה הזאת, אל הספק של המודל. לא כשהחיפוש ברשת פועל או בידי המודל. הודעה עם קובץ נשלחת בלי חיפוש, ואז ההערות נשלחות איתה (חוץ מאשר למודל שמחפש בכל הודעה), גם בלי "זיכרון" על כפתור המודל. במצב "כלים" המודל יכול להעתיק הערה לבקשה שהוא שולח לשרת כלים.
            </p>
          </fieldset>
        )}

        {/* One provider is named on a line of its own: a list of tabs with one tab is only noise. */}
        {providers.length > 1 ? (
          <div className="picker-tabs" role="tablist" aria-label="ספק">
            {providers.map((id) => (
              <button
                key={id}
                ref={(el) => {
                  tabs.current[id] = el;
                }}
                type="button"
                role="tab"
                id={`${ids}-tab-${id}`}
                className="picker-tab"
                aria-selected={tab === id}
                aria-controls={`${ids}-panel`}
                tabIndex={tab === id ? 0 : -1}
                onClick={() => {
                  setTab(id);
                  setTyped('');
                  setStarsFull(false);
                  focusedOption.current = null;
                }}
                onKeyDown={(event) => {
                  // In a right-to-left list the next tab is to the left.
                  if (event.key === 'ArrowLeft') moveTab(id, 1);
                  if (event.key === 'ArrowRight') moveTab(id, -1);
                }}
              >
                {AI_PROVIDERS[id].name}
              </button>
            ))}
          </div>
        ) : (
          <p className="hint">
            ספק: <bdi dir="ltr" lang="en">{name}</bdi>
          </p>
        )}

        <div id={`${ids}-panel`} className="picker-panel" {...(providers.length > 1 ? { role: 'tabpanel', 'aria-labelledby': `${ids}-tab-${tab}` } : {})}>
          {/* Drawing is offered only where the app can check the provider's pictures; the others are said, not hidden silently. */}
          {drawing && providers.length < PROVIDERS.length && (
            <p className="hint">
              {PROVIDERS.filter((id) => !providers.includes(id)).map((id) => (
                <bdi key={id} dir="ltr" lang="en">
                  {AI_PROVIDERS[id].name}{' '}
                </bdi>
              ))}
              לא מוצג כאן: אי אפשר לבדוק בטלפון אם התמונות שלו בטוחות. בכל ציור נשארים המצב הבטוח ושורת הבטיחות לילדים.
            </p>
          )}
          {/* Said before a model of the other provider is picked, not after. A picture request carries only what was written for it. */}
          {!drawing && otherProvider && hasMessages && <p className="hint warning">בחירת מודל של {name} תשלח אליו את כל ההודעות הקודמות בשיחה הזאת, גם תשובות שהגיעו מוצפנות.</p>}
          {!hasKey[tab] && <p id={`${ids}-no-key`} className="hint warning">אין מפתח של {name}. מוסיפים אותו באזור ההורים; עד אז אי אפשר לשלוח אליו.</p>}

          {group === 'tools' && (
            <p id={`${ids}-tools-note`} className="hint">
              המודל שנבחר כאן עונה רק בכלים, בלי חיפוש ברשת, בלי קבצים ובלי הצפנה מקצה לקצה (<bdi dir="ltr" lang="en">E2EE</bdi>), ורק עם הכלים שהופעלו באזור ההורים. כל ההודעות הקודמות בשיחה נשלחות אליו כך, גם תשובות שהגיעו מוצפנות. מוצגים רק מודלים שיכולים להשתמש בכלים.
            </p>
          )}

          {group === 'text' && (
            <fieldset className="search-choice">
              <legend>חיפוש ברשת</legend>
              <div className="search-options">
                {choices.map((choice) => (
                  <label key={choice} className="search-option">
                    <input
                      type="radio"
                      name={`${ids}-search`}
                      value={choice}
                      checked={searchHere === choice}
                      disabled={choice === 'off' && searchesAlways}
                      onChange={() => chooseSearch(choice)}
                      aria-describedby={[choice === 'off' && searchesAlways && `${ids}-always`, choice !== 'off' && pickNotSent && `${ids}-not-sent`, `${ids}-search-note`].filter(Boolean).join(' ')}
                    />
                    <span>{SEARCH_LABELS[choice]}</span>
                  </label>
                ))}
              </div>
              {searchesAlways && <p id={`${ids}-always`} className="hint warning">המודל הזה מחפש ברשת בכל הודעה, ולכן אי אפשר לכבות את החיפוש איתו.</p>}
              {/* Always there, so VoiceOver announces the warning when it appears inside it; `.status:empty` keeps it out of the layout until then. */}
              <div className="status" role="status">
                {pickNotSent && (
                  <p id={`${ids}-not-sent`} className="hint warning">
                    <bdi dir="ltr" lang="en">PayPerQ</bdi> לא מקיימת <bdi dir="ltr" lang="en">ZDR</bdi> למודל הזה כשהוא מחפש ברשת, ולכן ההודעות בשיחה לא יישלחו עד ש
                    {searchesAlways ? 'בוחרים מודל אחר (הוא מחפש בכל הודעה).' : 'מכבים את החיפוש או בוחרים מודל אחר.'}
                  </p>
                )}
              </div>
              <p id={`${ids}-search-note`} className="hint">
                כשהחיפוש לא כבוי, כל השיחה עשויה להגיע למנוע חיפוש, ובלי הצפנה. הודעה שנשלחים איתה קבצים יוצאת בלי חיפוש, וכך גם ההודעות שאחריה כל עוד הקבצים נשלחים שוב.
                {tab === 'payperq' && ' כל חיפוש של PayPerQ עולה כ-USD 0.02.'}
              </p>
            </fieldset>
          )}

          {/* Always there (but without a key), so VoiceOver announces a failure when it appears inside it. */}
          {!keyless && (
            <div className="status" role="status">
              {refreshFailed && (
                <p id={`${ids}-failed`} className="hint warning">
                  {entry.models ? `לא הצלחנו לעדכן את רשימת המודלים של ${name}, ולכן אי אפשר לבחור ממנה עכשיו. סוגרים ופותחים שוב כדי לנסות שוב.` : `לא הצלחנו לטעון את רשימת המודלים של ${name}.`}
                </p>
              )}
            </div>
          )}
          {/* The count, spoken only as the parent types; there before the filter, so the first thing typed is announced. */}
          <p className="visually-hidden" role="status">
            {said.of !== null && said.of === entry.models ? said.text : ''}
          </p>
          {keyless || (entry.models === null && refreshFailed) ? null : entry.models === null ? (
            // Holds the room the list will take, so the sheet doesn't jump when it comes.
            <p className="hint model-list-waiting">טוענים את רשימת המודלים…</p>
          ) : (
            <div className="model-picker">
              <input
                className="input"
                type="text"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                dir="ltr"
                maxLength={100}
                aria-label="סינון לפי שם או תג"
                placeholder="סינון לפי שם או תג"
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setSaid({ text: countText(filterModels(text, event.target.value).length), of: entry.models });
                }}
              />
              {/* Seen, not announced: it follows the list, which may change in the background. */}
              <p className="hint model-count">{countText(matching.length)}</p>
              {starred && <p className="hint">מודלים שסומנו בכוכב מוצגים ראשונים. כוכב חדש מזיז את המודל לראש הרשימה מהפתיחה הבאה.</p>}
              {/* Always there, so VoiceOver announces it when it appears inside it. */}
              {starred && (
                <div className="status" role="status">
                  {starsFull && <p className="hint warning">אפשר לסמן בכוכב עד {MAX_STARRED_PER_PROVIDER} מודלים של {name}. מסירים כוכב ממודל אחר כדי להוסיף.{!fresh && ' כוכבים של מודלים שכבר לא ברשימה יפנו מקום כשהרשימה תתעדכן.'}</p>}
                </div>
              )}
              {/* Always there, hidden once the list came, so the list below doesn't move when it does. */}
              <p id={`${ids}-updating`} className="hint model-updating" aria-hidden={fresh || refreshFailed || !hasKey[tab] || undefined}>
                הרשימה מתעדכנת; אפשר לבחור ממנה כשתתעדכן.
              </p>
              {matching.length > 0 && (
                <ul
                  className="model-list"
                  onFocus={(event) => {
                    focusedOption.current = event.target;
                  }}
                  onBlur={(event) => {
                    // Focus moved on to something else. An option taken away blurs with nowhere to go
                    // (no related target), and is then still the one to find a place for.
                    if (event.relatedTarget !== null) focusedOption.current = null;
                  }}
                >
                  {matching.slice(0, MAX_SHOWN_MODELS).map((m) => (
                    <li key={m.id} className="model-row">
                      <button
                        type="button"
                        className="model-option"
                        dir="ltr"
                        aria-pressed={m.id === chosen}
                        // Still reachable and read with the reason, but picks nothing without a key,
                        // or from a list that hasn't come again for this opening.
                        aria-disabled={!canPick || undefined}
                        aria-describedby={!hasKey[tab] ? `${ids}-no-key` : refreshFailed ? `${ids}-failed` : !fresh ? `${ids}-updating` : undefined}
                        onClick={() => {
                          if (!canPick) return;
                          if (drawing) onDrawPick?.({ provider: tab, model: m.id });
                          else if (group === 'tools') onToolsPick?.(toolsPickOf(tab, m));
                          // What the radios show is what goes: the pick's own search on its tab, the tab's draft elsewhere.
                          else onPick(pickOf(tab, m, pickHere ? pickHere.search : draft[tab]));
                          onClose();
                        }}
                      >
                        <span className="model-name">
                          {m.id === chosen && (
                            <span className="sheet-check inline">
                              <CheckIcon />
                            </span>
                          )}
                          <span lang="en">{m.name}</span>
                        </span>
                        <span className="model-id" lang="en">
                          {m.id}
                        </span>
                        <ModelTags model={m} />
                        {/* Said before it is picked: such a model sends every message of the chat to a search engine. */}
                        {alwaysSearches(m.id) && (
                          <span className="tag alert" lang="en">
                            Always searches the web
                          </span>
                        )}
                        {/* Said before it is picked: with search, PayPerQ drops ZDR for it, so the app won't send. */}
                        {zdrDroppedHere(m) && (
                          <span className="tag alert" dir="rtl" lang="he">
                            בחיפוש לא נשלח (אין <bdi dir="ltr" lang="en">ZDR</bdi>)
                          </span>
                        )}
                      </button>
                      {/* Picks nothing, so it works also from a list that hasn't come again for this opening, and without a key. */}
                      {starred && (
                        <button type="button" className="icon-button star-button" aria-pressed={starred[tab].includes(m.id)} aria-label={`כוכב: ${m.id}`} onClick={() => toggleStar(m.id)}>
                          <StarIcon filled={starred[tab].includes(m.id)} />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {groupPick && (
          <button
            type="button"
            className="button"
            onClick={() => {
              if (drawing) onDrawPick?.(null);
              else if (group === 'tools') onToolsPick?.(null);
              else onPick(null);
              onClose();
            }}
          >
            {drawing ? 'לחזור למודל הציור של אזור ההורים' : group === 'tools' ? 'לחזור למודל הכלים של אזור ההורים' : 'לחזור למודלים של אזור ההורים'}
          </button>
        )}
      </section>
    </div>
  );
}
