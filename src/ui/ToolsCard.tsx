import { useState } from 'react';
import { AiError } from '../ai/providers';
import { MAX_TOKEN_CHARS, MAX_TOOL_SERVERS, TOOLS_DOMAIN, toolServerUrl } from '../ai/tools';
import type { ParentServices } from '../app/parentServices';
import { parentMessage } from '../core/parentMessages';
import type { ToolServer } from '../storage/settings';

/** Loading one server's tools: on its way, done, or not loaded (with the reason, for this screen only). */
type Status = { state: 'loading' } | { state: 'ok'; count: number } | { state: 'failed'; text: string; detail: string };

export interface ToolsCardProps {
  parent: ParentServices;
  /** The servers as they will be saved with the settings ("שמירה"). */
  servers: readonly ToolServer[];
  /** Changes the servers; given a function, since tools arrive after other changes may have been made. */
  onChange: (update: (servers: ToolServer[]) => ToolServer[]) => void;
}

/** A token as a header can carry it: printable Latin letters, digits and signs, no spaces. */
const TOKEN = /^[\x21-\x7e]+$/;

/**
 * The tool servers of the tools mode (src/ai/tools.ts): add one by its address on the tools
 * domain, load its tools, turn each on or off. A new tool starts off. What a server says is
 * shown as plain text; its error text only here, never saved.
 */
export function ToolsCard({ parent, servers, onChange }: ToolsCardProps) {
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [problem, setProblem] = useState('');
  const [status, setStatus] = useState<Record<string, Status>>({});
  // Read once as the area opens: kept in memory only, so they are gone once the app was closed.
  const [problems] = useState(() => parent.recentToolProblems());

  const load = async (url: string, serverToken: string) => {
    setStatus((current) => ({ ...current, [url]: { state: 'loading' } }));
    try {
      const tools = await parent.listTools(url, serverToken);
      // A tool that is gone is off; a new one starts off.
      onChange((current) => current.map((server) => (server.url === url ? { ...server, tools, on: server.on.filter((name) => tools.some((tool) => tool.name === name)) } : server)));
      setStatus((current) => ({ ...current, [url]: { state: 'ok', count: tools.length } }));
    } catch (err) {
      const failed = err instanceof AiError ? err : new AiError('bad-response');
      setStatus((current) => ({ ...current, [url]: { state: 'failed', text: parentMessage(failed.reason), detail: failed.detail } }));
    }
  };

  const add = () => {
    const url = toolServerUrl(address);
    if (!url) return setProblem(`הכתובת צריכה להתחיל ב-https:// ולהיות על ${TOOLS_DOMAIN}, למשל https://transit.${TOOLS_DOMAIN}/mcp`);
    if (servers.some((server) => server.url === url)) return setProblem('השרת הזה כבר ברשימה.');
    if (servers.length >= MAX_TOOL_SERVERS) return setProblem(`אפשר להוסיף עד ${MAX_TOOL_SERVERS} שרתים.`);
    const typed = token.trim();
    if (typed !== '' && (typed.length > MAX_TOKEN_CHARS || !TOKEN.test(typed))) return setProblem('הטוקן יכול להכיל רק אותיות לטיניות, ספרות וסימנים, בלי רווחים.');
    onChange((current) => [...current, { url, ...(typed ? { token: typed } : {}), tools: [], on: [] }]);
    setAddress('');
    setToken('');
    setProblem('');
    void load(url, typed);
  };

  const toggle = (url: string, name: string, on: boolean) =>
    onChange((current) => current.map((server) => (server.url === url ? { ...server, on: on ? [...server.on.filter((n) => n !== name), name] : server.on.filter((n) => n !== name) } : server)));

  const remove = (url: string) => onChange((current) => current.filter((server) => server.url !== url));

  return (
    <section className="card">
      <h2 className="card-title">כלים (מצב "כלים")</h2>
      <details className="more">
        <summary>איך הכלים עובדים, ומה נשלח לשרת</summary>
        <p className="hint">
        במצב "כלים" המודל יכול להפעיל את הכלים שמסומנים כאן, למשל זמני רכבות ואוטובוסים. מה שהיא שואלת במצב הזה יכול להגיע לשרת הכלים: המודל כותב לכלי רק את מה שהכלי צריך (למשל שם של תחנה), עד 200 תווים לכל ערך. השיחות שלה, השם שלה, המפתח של הספק והמיקום של האייפון לא נשלחים לשרת. תשובות הכלים נשמרות
        עם השיחה באייפון הזה ובגיבוי, ונשלחות שוב לספק עם ההודעות הבאות באותה שיחה. מתחת לכל תשובה מופיעים שמות הכלים שהיא השתמשה בהם.
      </p>
      <p className="hint">
        אפשר להוסיף רק שרתים על <bdi dir="ltr">{TOOLS_DOMAIN}</bdi>: כך מוגדר האתר, ואי אפשר לשנות את זה מהאייפון. הטוקן נשמר רק באייפון הזה, לא בגיבוי, ונשלח רק לשרת שלו. במצב "כלים" אי אפשר לצרף קבצים, ומודל E2EE נקרא בו בלי הצפנה. המצב זמין לה רק עם מודל שהספק מסמן כיודע להפעיל כלים
        (function calling) ועם לפחות כלי אחד מסומן. אחרי שינוי צריך ללחוץ "שמירה".
        </p>
      </details>

      {servers.map((server) => {
        const loading = status[server.url];
        return (
          <div className="field" key={server.url}>
            <p>
              <bdi dir="ltr">{server.url}</bdi>
              {server.token ? ' · עם טוקן' : ''}
            </p>
            <div className="button-row">
              <button type="button" className="button" disabled={loading?.state === 'loading'} onClick={() => void load(server.url, server.token ?? '')}>
                טעינת הכלים
              </button>
              <button type="button" className="button danger" onClick={() => remove(server.url)}>
                הסרת השרת
              </button>
            </div>
            <div className="status" role="status">
              {loading?.state === 'loading' && <p>טוען את הכלים...</p>}
              {loading?.state === 'ok' && <p>נמצאו {loading.count} כלים. כלי חדש כבוי עד שמסמנים אותו.</p>}
              {loading?.state === 'failed' && (
                <>
                  <p>הכלים לא נטענו: {loading.text}</p>
                  {loading.detail && (
                    <p className="detail" dir="auto">
                      {loading.detail}
                    </p>
                  )}
                </>
              )}
            </div>
            {server.tools.length === 0 && loading?.state !== 'loading' && <p className="hint">עוד לא נטענו כלים מהשרת הזה.</p>}
            {server.tools.map((tool) => (
              <label className="check" key={tool.name}>
                <input type="checkbox" checked={server.on.includes(tool.name)} onChange={(event) => toggle(server.url, tool.name, event.target.checked)} />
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
            ))}
          </div>
        );
      })}

      <div className="field">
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
          onChange={(event) => setAddress(event.target.value)}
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
          onChange={(event) => setToken(event.target.value)}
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
