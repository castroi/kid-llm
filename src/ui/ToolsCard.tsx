import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AiError, type ToolSpec } from '@castroi/llm-providers';
import { MAX_ARGUMENT_TEXT_CHARS, MAX_TOKEN_CHARS, MAX_TOOL_ARGUMENTS_PER_ANSWER, MAX_TOOL_SERVERS, toolServerUrl } from '@castroi/llm-providers';
import { TOOLS_DOMAIN } from '../ai/toolsDomain';
import type { ParentServices } from '../app/parentServices';
import { parentMessage } from '../core/parentMessages';
import { checkTools, sameTool, toolArguments, toolChanges, type ChangedTool } from '../core/toolChanges';
import { isKidServer, type ToolAudience, type ToolServer } from '../storage/settings';

/**
 * Loading one server's tools: on its way, done, or not loaded (with the reason, for this screen
 * only). `checking`: the check made as the area opens, not a load the parent asked for.
 */
type Status = { state: 'loading'; checking: boolean } | { state: 'ok'; count: number; same: boolean } | { state: 'failed'; checking: boolean; text: string; detail: string };

export interface ToolsCardProps {
  parent: ParentServices;
  /** The servers as they will be saved with the settings ("שמירה"). */
  servers: readonly ToolServer[];
  /** Changes the servers (`byCheck`: found by the check as the area opens, not done by the parent); given a function, since tools arrive after other changes may have been made. */
  onChange: (update: (servers: ToolServer[]) => ToolServer[], byCheck?: boolean) => void;
  /** Tools that were on were turned off, since their server changed or removed them; `saved` = also in the saved settings. */
  onTurnedOff: (url: string, names: readonly string[], saved: boolean) => void;
  /** Told whether a server is typed here and not added yet, each time that changes: "שמירה" would leave it out. */
  onTyped: (typed: boolean) => void;
  /** Told the id of the question open here, or null: until it is answered, "שמירה" would save without what it asks. */
  onQuestion: (id: string | null) => void;
}

/** What changed in one tool since the parent approved it: each field, before and now. */
function ToolChange({ id, before, now }: { id: string; before: ToolSpec; now: ToolSpec }) {
  return (
    <div className="tool-fields">
      <p className="hint warning" id={id}>
        הכלי <bdi dir="ltr">{now.name}</bdi> השתנה בשרת מאז שנשמר, והוא כבוי. כדאי לקרוא מה השתנה לפני שמסמנים אותו: כל הטקסט הזה נשלח למודל.
      </p>
      <details className="more">
        <summary>
          מה השתנה ב-<bdi dir="ltr">{now.name}</bdi>
        </summary>
        <dl>
          {toolChanges(before, now).map((field) => (
            <div key={field.path}>
              <dt dir="ltr">{field.path}</dt>
              <dd>
                לפני: <bdi>{field.before ?? '(לא היה)'}</bdi>
              </dd>
              <dd>
                עכשיו: <bdi>{field.now ?? '(הוסר)'}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}

/** A token as a header can carry it: printable Latin letters, digits and signs, no spaces. */
const TOKEN = /^[\x21-\x7e]+$/;

/**
 * The tool servers of the tools mode (packages/llm-providers/src/tools.ts): add one by its address on the tools
 * domain, load its tools, turn each on or off. A new tool starts off. What a server says is
 * shown as plain text; its error text only here, never saved. Each server is asked for its tools
 * as the area opens too: a tool that is no longer what the parent approved is turned off at once,
 * and what changed is shown.
 */
export function ToolsCard({ parent, servers, onChange, onTurnedOff, onTyped, onQuestion }: ToolsCardProps) {
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [problem, setProblem] = useState('');
  const [status, setStatus] = useState<Record<string, Status>>({});
  // By server: the tools it changed since the parent approved them, and those that were on and it no longer lists.
  const [changes, setChanges] = useState<Record<string, ReadonlyMap<string, ChangedTool>>>({});
  const [gone, setGone] = useState<Record<string, readonly string[]>>({});
  // Read once as the area opens: kept in memory only, so they are gone once the app was closed.
  const [problems] = useState(() => parent.recentToolProblems());
  // What the card asks about a server before doing it: marking it hers, or removing it. One question at a time.
  const [asking, setAsking] = useState<{ url: string; about: 'kid' | 'remove' } | null>(null);
  const question = useRef<HTMLParagraphElement>(null);
  // Where focus goes after the question: what asked it, or the card's heading once the server is gone.
  const kidChoice = useRef<Record<string, HTMLInputElement | null>>({});
  const removeButton = useRef<Record<string, HTMLButtonElement | null>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (asking !== null) question.current?.focus();
  }, [asking]);
  const typed = address.trim() !== '' || token.trim() !== '';
  useEffect(() => {
    onTyped(typed);
  }, [typed, onTyped]);
  const askingIndex = servers.findIndex((server) => server.url === asking?.url);
  const questionId = askingIndex === -1 ? null : `tool-server-${askingIndex}-question`;
  useEffect(() => {
    onQuestion(questionId);
  }, [questionId, onQuestion]);

  // The servers as they are when an answer comes, not as they were when it was asked for.
  const serversNow = useRef(servers);
  useEffect(() => {
    serversNow.current = servers;
  }, [servers]);
  const open = useRef(false);

  /**
   * Turns off, in the saved settings and right away, every tool of this server that is on and is
   * no longer what was saved: a parent who leaves without "שמירה" must not leave it on. Only `on`
   * is written, so the saved definition stays the one the parent approved, and the change is shown
   * again next time. False when the phone refused to save.
   */
  const turnOffSaved = (url: string, listed: readonly ToolSpec[]): boolean => {
    const saved = parent.loadSettings();
    const server = (saved.toolServers ?? []).find((entry) => entry.url === url);
    if (!server) return true;
    const { on, off } = checkTools(server, listed);
    if (off.length === 0) return true;
    return parent.saveSettings({ ...saved, toolServers: (saved.toolServers ?? []).map((entry) => (entry.url === url ? { ...entry, on } : entry)) });
  };

  const load = async (url: string, serverToken: string, checking = false) => {
    setStatus((current) => ({ ...current, [url]: { state: 'loading', checking } }));
    try {
      const listed = await parent.listTools(url, serverToken);
      // Also when the area was closed meanwhile: the next opening shows the change.
      const saved = turnOffSaved(url, listed);
      if (!open.current) return;
      const approved = parent.loadSettings().toolServers?.find((server) => server.url === url)?.tools;
      const before = serversNow.current.find((server) => server.url === url);
      // Removed from the list meanwhile.
      if (!before) return;
      const { tools, off, changed } = checkTools(before, listed, approved);
      const same = off.length === 0 && changed.size === 0 && tools.length === before.tools.length && tools.every((tool) => before.tools.some((held) => sameTool(held, tool)));
      if (!same) {
        onChange((current) => current.map((server) => {
          if (server.url !== url) return server;
          const checked = checkTools(server, listed, approved);
          return { ...server, tools: checked.tools, on: checked.on };
        }), checking);
      }
      setChanges((current) => ({ ...current, [url]: changed }));
      const missing = off.filter((name) => !listed.some((tool) => tool.name === name));
      if (missing.length > 0) setGone((current) => ({ ...current, [url]: [...new Set([...(current[url] ?? []), ...missing])] }));
      if (off.length > 0) onTurnedOff(url, off, saved);
      setStatus((current) => ({ ...current, [url]: { state: 'ok', count: listed.length, same: checking && same } }));
    } catch (err) {
      const failed = err instanceof AiError ? err : new AiError('bad-response');
      setStatus((current) => ({ ...current, [url]: { state: 'failed', checking, text: parentMessage(failed.reason), detail: failed.revealDetail() } }));
    }
  };

  // As the area opens: whether each server still lists the tools the parent approved.
  const checkAll = useRef(() => {
    for (const server of servers) if (server.tools.length > 0) void load(server.url, server.token ?? '', true);
  });
  useEffect(() => {
    open.current = true;
    checkAll.current();
    return () => {
      open.current = false;
    };
  }, []);

  const add = () => {
    const url = toolServerUrl(address, TOOLS_DOMAIN);
    if (!url) return setProblem(`הכתובת צריכה להתחיל ב-https:// ולהיות על ${TOOLS_DOMAIN}, למשל https://transit.${TOOLS_DOMAIN}/mcp`);
    if (servers.some((server) => server.url === url)) return setProblem('השרת הזה כבר ברשימה.');
    if (servers.length >= MAX_TOOL_SERVERS) return setProblem(`אפשר להוסיף עד ${MAX_TOOL_SERVERS} שרתים.`);
    const serverToken = token.trim();
    if (serverToken !== '' && (serverToken.length > MAX_TOKEN_CHARS || !TOKEN.test(serverToken))) return setProblem('הטוקן יכול להכיל רק אותיות לטיניות, ספרות וסימנים, בלי רווחים.');
    // A new server starts as a parent's own: only what the parent marks hers ever reaches her.
    onChange((current) => [...current, { url, ...(serverToken ? { token: serverToken } : {}), tools: [], on: [], audience: 'parent' }]);
    setAddress('');
    setToken('');
    setProblem('');
    void load(url, serverToken);
  };
  // Enter adds the server: left to the form, it would save the settings without it.
  const addOnEnter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    add();
  };

  /**
   * Ticking a changed tool approves its new definition, which only then takes the place of the old
   * one. Unticked again before it was saved, the approved one is back, and so is the notice.
   */
  const toggle = (url: string, name: string, on: boolean) => {
    const change = changes[url]?.get(name);
    const saved = parent.loadSettings().toolServers?.find((server) => server.url === url)?.tools.find((tool) => tool.name === name);
    const spec = change && (on || (saved && sameTool(saved, change.now)) ? change.now : change.before);
    onChange((current) =>
      current.map((server) => {
        if (server.url !== url) return server;
        const others = server.on.filter((n) => n !== name);
        return { ...server, ...(spec ? { tools: server.tools.map((tool) => (tool.name === name ? spec : tool)) } : {}), on: on ? [...others, name] : others };
      }),
    );
  };

  const remove = (url: string) => {
    onChange((current) => current.filter((server) => server.url !== url));
    heading.current?.focus();
  };

  const mark = (url: string, audience: ToolAudience) => onChange((current) => current.map((server) => (server.url === url ? { ...server, audience } : server)));

  /** Asked again while the same question is open: focus goes back to it. */
  const ask = (url: string, about: 'kid' | 'remove') => {
    if (asking?.url === url && asking.about === about) question.current?.focus();
    else setAsking({ url, about });
  };

  // Marking a server hers is asked first; marking it a parent's own is not.
  const choose = (url: string, audience: ToolAudience) => {
    if (audience === 'kid') return ask(url, 'kid');
    setAsking(null);
    mark(url, 'parent');
  };

  const answer = (url: string, about: 'kid' | 'remove', yes: boolean) => {
    setAsking(null);
    if (about === 'remove') {
      if (yes) remove(url);
      else removeButton.current[url]?.focus();
      return;
    }
    if (yes) mark(url, 'kid');
    kidChoice.current[url]?.focus();
  };

  const unmarked = servers.some((server) => server.audience === undefined);
  // A question for a server that is no longer in the list goes with it.
  if (asking !== null && !servers.some((server) => server.url === asking.url)) setAsking(null);

  return (
    <section className="card">
      <h2 ref={heading} className="card-title" tabIndex={-1}>
        כלים (מצב "כלים")
      </h2>
      <details className="more">
        <summary>איך הכלים עובדים, ומה נשלח לשרת</summary>
        <p className="hint">
        במצב "כלים" המודל יכול להפעיל את הכלים שמסומנים כאן, למשל זמני רכבות ואוטובוסים. כל שרת מסומן כשלה או של ההורים: במצב "כלים" שלה, ובשיחות שלה, מופעלים רק כלים משרתים שמסומנים כשלה. המודל כותב את מה שנשלח לכלי, למשל שם של תחנה: עד {MAX_ARGUMENT_TEXT_CHARS.toLocaleString('en-US')} תווים לכל ערך, ועד {MAX_TOOL_ARGUMENTS_PER_ANSWER.toLocaleString('en-US')} תווים בכל הבקשות של תשובה אחת (הספירה מתחילה מחדש בכל הודעה, וגם כשהאפליקציה שואלת שוב אחרי שהתשובה נקטעה). האפליקציה עצמה לא שולחת לשרת את השיחה, אבל המודל קורא את כולה, גם הודעות ממצבים אחרים ואת השם שלה אם הוא כתוב שם או בהוראות, ויכול להעתיק ממנה קטעים לבקשה, בטעות או כי טקסט של כלי ביקש. המפתח של הספק והמיקום של האייפון לא נשלחים לשרת, והמודל לא מקבל אותם. תשובות הכלים נשמרות
        עם השיחה באייפון הזה ובגיבוי, ונשלחות שוב לספק עם ההודעות הבאות באותה שיחה. מתחת לכל תשובה מופיעים שמות הכלים שהיא השתמשה בהם.
      </p>
      <p className="hint">
        בכל פתיחה של אזור ההורים האפליקציה שואלת כל שרת אילו כלים יש לו (נשלח רק הטוקן שלו). כלי שהתיאור או הפרמטרים שלו השתנו מאז שאושר נכבה מיד, וכאן מופיע מה השתנה. הבדיקה לא יודעת אם השתנה מה שהשרת עושה או עונה.
      </p>
      <p className="hint">
        אפשר להוסיף רק שרתים על <bdi dir="ltr">{TOOLS_DOMAIN}</bdi>: כך מוגדר האתר, ואי אפשר לשנות את זה מהאייפון. הטוקן נשמר רק באייפון הזה, לא בגיבוי, ונשלח רק לשרת שלו. במצב "כלים" אי אפשר לצרף קבצים, ומודל E2EE נקרא בו בלי הצפנה. המצב זמין לה רק עם מודל שהספק מסמן כיודע להפעיל כלים
        (function calling) ועם לפחות כלי אחד מסומן. אחרי שינוי צריך ללחוץ "שמירה".
        </p>
      </details>

      {unmarked && (
        <p className="notice">יש שרתים שעוד לא סומנו. שרת שלא סומן נחשב של ההורים: מצב "כלים" שלה לא משתמש בו עד שמסמנים אותו כשלה ושומרים.</p>
      )}

      {servers.map((server, index) => {
        const loading = status[server.url];
        const hers = isKidServer(server);
        const ids = `tool-server-${index}`;
        const about = asking?.url === server.url ? asking.about : null;
        return (
          <div className="field tool-server" key={server.url}>
            <h3 className="tool-server-title">
              <bdi dir="ltr">{server.url}</bdi>
              {server.token ? ' · עם טוקן' : ''}
            </h3>
            <div className="button-row">
              <button type="button" className="button" aria-label={`טעינת הכלים ${server.url}`} disabled={loading?.state === 'loading'} onClick={() => void load(server.url, server.token ?? '')}>
                טעינת הכלים
              </button>
              <button
                ref={(element) => {
                  removeButton.current[server.url] = element;
                }}
                type="button"
                className="button danger"
                aria-label={`הסרת השרת ${server.url}`}
                onClick={() => ask(server.url, 'remove')}
              >
                הסרת השרת
              </button>
            </div>
            {about === 'remove' && (
              <div
                className="confirm"
                role="group"
                aria-labelledby={`${ids}-question`}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') answer(server.url, 'remove', false);
                }}
              >
                <p ref={question} id={`${ids}-question`} tabIndex={-1}>
                  להסיר את השרת <bdi dir="ltr">{server.url}</bdi>? אחרי אישור כאן ולחיצה על "שמירה" {server.token ? 'יימחקו הטוקן שלו וסימון הכלים' : 'יימחק סימון הכלים שלו'}.
                </p>
                <div className="button-row">
                  <button type="button" className="button danger" onClick={() => answer(server.url, 'remove', true)}>
                    כן, להסיר
                  </button>
                  <button type="button" className="button" onClick={() => answer(server.url, 'remove', false)}>
                    ביטול
                  </button>
                </div>
              </div>
            )}
            <fieldset className="server-mark" aria-describedby={`${ids}-mark-first`}>
              <legend>של מי השרת</legend>
              <label className="check">
                <input
                  ref={(element) => {
                    kidChoice.current[server.url] = element;
                  }}
                  type="radio"
                  name={`${ids}-mark`}
                  checked={hers}
                  onChange={() => choose(server.url, 'kid')}
                />
                <span>שלה</span>
              </label>
              <label className="check">
                <input type="radio" name={`${ids}-mark`} checked={server.audience === 'parent'} onChange={() => choose(server.url, 'parent')} />
                <span>של ההורים</span>
              </label>
            </fieldset>
            {about === 'kid' && (
              <div
                className="confirm"
                role="group"
                aria-labelledby={`${ids}-question`}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') answer(server.url, 'kid', false);
                }}
              >
                <p ref={question} id={`${ids}-question`} tabIndex={-1}>
                  מה שהיא כותבת בשיחה שמשתמשת בכלים, גם בהודעות קודמות, יכול להגיע לשרת הזה. לסמן אותו כשלה?
                </p>
                <div className="button-row">
                  <button type="button" className="button" onClick={() => answer(server.url, 'kid', true)}>
                    לסמן כשלה
                  </button>
                  <button type="button" className="button" onClick={() => answer(server.url, 'kid', false)}>
                    ביטול
                  </button>
                </div>
              </div>
            )}
            <div id={`${ids}-mark-note`}>
              {hers ? (
                <>
                  <p className="hint" id={`${ids}-mark-first`}>
                    מה שהיא כותבת בשיחה שמשתמשת בכלים, גם בהודעות קודמות, יכול להגיע לשרת הזה.
                  </p>
                  <p className="hint">כשההערות שלה נשלחות במצב "כלים", המודל יכול להעתיק הערה לבקשה שהוא שולח לשרת.</p>
                </>
              ) : (
                <ul className="hint server-notes">
                  {server.audience === undefined && <li>השרת עוד לא סומן, ולכן הוא נחשב של ההורים.</li>}
                  <li id={`${ids}-mark-first`}>רק שיחות של ההורים, בשימוש של הורה, מגיעות לשרת הזה.</li>
                  <li>כל פתק שכלי קורא נשלח לספק של המודל, אף פעם לא בהצפנה מקצה לקצה (E2EE): קריאה עם כלים אף פעם לא מוצפנת כך. פתק הוא טקסט מבחוץ, כמו דף אינטרנט.</li>
                  <li>מה שכלי קרא נשמר עם התשובה באייפון, ותחילתו גם בכרטיס "מה נשלח לכלים", נשלח שוב עם ההודעות הבאות באותה שיחה, ונכנס לגיבוי, שאינו מוצפן.</li>
                  <li>כלי שכותב צריך רק להוסיף למקום אחד שההורה בודק (תיבת נכנסים), ולא לשנות או למחוק פתק. את זה השרת צריך לאכוף, לא האפליקציה, שלא יכולה לבדוק את זה. דף אינטרנט או תשובה של כלי יכולים לגרום למודל לכתוב שם.</li>
                  <li>כדאי שלשרת כזה יהיה טוקן ארוך ואקראי, ושיגיע לתיקייה אחת בלבד.</li>
                  <li>כשהזיכרון פועל בשיחה, המודל יכול להעתיק הערה של ההורים לבקשה שהוא שולח לשרת.</li>
                </ul>
              )}
            </div>
            <div className="status" role="status">
              {loading?.state === 'loading' && <p>{loading.checking ? 'בודק אם הכלים השתנו...' : 'טוען את הכלים...'}</p>}
              {loading?.state === 'ok' && <p>{loading.same ? 'נבדק עכשיו: הכלים לא השתנו.' : `נמצאו ${loading.count} כלים. כלי חדש כבוי עד שמסמנים אותו.`}</p>}
              {loading?.state === 'failed' && (
                <>
                  <p>{loading.checking ? 'לא היה אפשר לבדוק אם הכלים השתנו' : 'הכלים לא נטענו'}: {loading.text}</p>
                  {loading.detail && (
                    <p className="detail" dir="auto">
                      {loading.detail}
                    </p>
                  )}
                </>
              )}
            </div>
            {server.tools.length === 0 && loading?.state !== 'loading' && <p className="hint">עוד לא נטענו כלים מהשרת הזה.</p>}
            {(gone[server.url] ?? []).filter((name) => !server.tools.some((tool) => tool.name === name)).length > 0 && (
              <p className="hint warning">
                כלים שהיו מסומנים והשרת כבר לא מציע (או שההגדרה שלהם ארוכה או לא תקינה), ולכן כובו:{' '}
                <bdi dir="ltr">{(gone[server.url] ?? []).filter((name) => !server.tools.some((tool) => tool.name === name)).join(', ')}</bdi>
              </p>
            )}
            {server.tools.map((held, toolIndex) => {
              const change = changes[server.url]?.get(held.name);
              // Until the parent ticks it, a changed tool is listed as approved before; what is shown is what a tick would approve.
              const waiting = change !== undefined && sameTool(held, change.before);
              const tool = waiting ? change.now : held;
              const changeId = `${ids}-change-${toolIndex}`;
              return (
                <div key={tool.name}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={server.on.includes(tool.name)}
                      aria-describedby={waiting ? changeId : undefined}
                      onChange={(event) => toggle(server.url, tool.name, event.target.checked)}
                    />
                    <span>
                      <bdi dir="ltr">{tool.name}</bdi>
                      {tool.description && (
                        <>
                          {': '}
                          <span dir="auto">{tool.description}</span>
                        </>
                      )}
                    </span>
                  </label>
                  {waiting && <ToolChange id={changeId} before={change.before} now={change.now} />}
                  <details className="more tool-fields">
                    <summary>
                      מה המודל מקבל על הפרמטרים של <bdi dir="ltr">{tool.name}</bdi>
                    </summary>
                    <dl>
                      {toolArguments(tool).map((field) => (
                        <div key={field.path}>
                          <dt dir="ltr">{field.path}</dt>
                          <dd>
                            <bdi>{field.value}</bdi>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                </div>
              );
            })}
          </div>
        );
      })}

      <div className={servers.length > 0 ? 'field tool-server' : 'field'}>
        <label htmlFor="tool-server">כתובת של שרת כלים (MCP)</label>
        <input
          id="tool-server"
          className="input"
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          dir="ltr"
          placeholder={`https://transit.${TOOLS_DOMAIN}/mcp`}
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
            setProblem('');
          }}
          onKeyDown={addOnEnter}
        />
      </div>
      <div className="field">
        <label htmlFor="tool-token">טוקן לשרת (לא חובה)</label>
        <input
          id="tool-token"
          className="input secret"
          type="text"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          dir="ltr"
          maxLength={MAX_TOKEN_CHARS}
          value={token}
          onChange={(event) => {
            setToken(event.target.value);
            setProblem('');
          }}
          onKeyDown={addOnEnter}
        />
      </div>
      <button type="button" className="button" onClick={add}>
        הוספת השרת וטעינת הכלים
      </button>
      <p className="status" role="status">
        {problem}
      </p>

      {problems.length > 0 && (
        <div className="field">
          <p className="hint">בעיות אחרונות בכלים, מהחדשה לישנה (נשמרות רק עד שהאפליקציה נסגרת):</p>
          <ul>
            {problems.map((text, index) => (
              <li key={index} className="hint detail" dir="auto">
                {text}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
