import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { canAttachIn } from '../core/attachment';
import { INCOGNITO_ENDED_MESSAGE, INCOGNITO_MESSAGE, INCOGNITO_STARTED_MESSAGE, kidMessage, LIMIT_MESSAGE, NOT_SAVED_MESSAGE, PARENT_USE_MESSAGE, SETUP_MESSAGE, UPDATE_MESSAGE } from '../core/kidMessages';
import type { StoredMessage } from '../core/chat';
import { isReady, MODES, modesFor, PARENT_CHAT_MODES, type ModeId } from '../core/modes';
import { callFor, fileModelFor, isE2ee, missingFor, modelFor, pickGroupOf, pictureLimitFor } from '../storage/settings';
import { AI_PROVIDERS, type AiProviderId } from '../ai/catalog';
import { Composer } from '../ui/Composer';
import { Conversation } from '../ui/Conversation';
import { EnclavePanel } from '../ui/EnclavePanel';
import { ReceiptPanel } from '../ui/ReceiptPanel';
import { HistoryDrawer } from '../ui/HistoryDrawer';
import { IncognitoIcon, LockIcon, MenuIcon, ModeIcon, MoonIcon, PlusIcon, RetryIcon, SunIcon } from '../ui/icons';
import { ModeSheet } from '../ui/ModeSheet';
import { ModelPickerSheet } from '../ui/ModelPickerSheet';
import { ParentArea } from '../ui/ParentArea';
import { createModelListCache } from './modelLists';
import type { ParentServices } from './parentServices';
import { useChat, type Services } from './useChat';
import { usePageAtTop } from './usePageAtTop';
import { useFileTrim } from './useFileTrim';
import { useTheme } from './useTheme';
import { useUpdateCheck, type UpdateServices } from './useUpdateCheck';

/** Where leaving the chat on the screen goes: a new chat, or a saved one from the list. */
type Leave = { kind: 'new' } | { kind: 'open'; id: string };

/** A line for VoiceOver is set this long after the region is emptied, so the same line is read again. */
const ANNOUNCE_DELAY_MS = 100;
/** ...and emptied this long after, so swiping through the screen later finds no old line. */
const ANNOUNCE_FOR_MS = 5_000;

/** The chat screen: the opening with the modes, then the conversation, with the composer below. */
/** What the screen needs to know about the setup: her name, which modes are ready and the model behind each, never the key itself. */
function readSetup(services: Services) {
  const settings = services.loadSettings();
  const apiKey = services.loadApiKey(settings.provider);
  const notSetUp = MODES.filter((m) => missingFor(m.id, settings, apiKey) !== null).map((m) => m.id);
  // The model each mode would be answered by now: none for an uncensored model while a child uses the app.
  const models = Object.fromEntries(MODES.map((m) => [m.id, modelFor(m.id, settings)])) as Record<ModeId, string>;
  // Modes whose messages go end-to-end encrypted: chat and maths only (search, files and tools
  // go plain), and only Venice can check an enclave. The provider's tag, saved with the choice.
  const encrypted = Object.fromEntries(MODES.map((m) => [m.id, settings.provider === 'venice' && (m.id === 'chat' || m.id === 'math') && isE2ee(models[m.id], settings)])) as Record<ModeId, boolean>;
  // She can attach a file only once the parent chose a model for files.
  return {
    models,
    provider: settings.provider,
    encrypted,
    childName: settings.childName,
    notSetUp: notSetUp as readonly ModeId[],
    filesReady: apiKey !== '' && fileModelFor(settings) !== '',
    // How many pictures one message can carry: what the model for files reads, at most 5.
    pictureLimit: pictureLimitFor(settings),
    parentUse: settings.parentUse === true,
    // For a parent's own chat with a pick (`callFor`): the settings without the tool servers' tokens,
    // which the screen has no use for (it only asks whether any tool is on), and which providers
    // have a key, never the key itself.
    settings: { ...settings, toolServers: (settings.toolServers ?? []).map((server) => ({ ...server, token: '' })) },
    hasKey: Object.fromEntries(Object.keys(AI_PROVIDERS).map((id) => [id, services.loadApiKey(id as AiProviderId) !== ''])) as Record<AiProviderId, boolean>,
  };
}

export function App({ services, parent, updates }: { services: Services; parent: ParentServices; updates?: UpdateServices }) {
  const { chat, mode, writing, notice, notSaved, incognito, setMode, send, stop, retry, startNewChat, startIncognitoChat, listChats, openChat, renameChat, setPick, setDrawPick, setToolsPick } = useChat(services);
  const newVersion = useUpdateCheck(updates);
  // Files older than two weeks are trimmed in the background, never in the chat on the screen.
  useFileTrim(services.trimOldFiles, chat.id, writing);
  usePageAtTop();
  // Hers to switch, on the chat screen; the parent area keeps whatever she picked.
  const { theme, toggle: toggleTheme } = useTheme();
  // She has started a message: loading the new version now would throw it away.
  const [drafting, setDrafting] = useState(false);
  const [inHistory, setInHistory] = useState(false);
  const [pickingMode, setPickingMode] = useState(false);
  const [pickingModel, setPickingModel] = useState(false);
  const [inParentArea, setInParentArea] = useState(false);
  // The parent's panel that checks the enclave of the mode's model (only in a parent's own use).
  const [checkingEnclave, setCheckingEnclave] = useState(false);
  // Where leaving the incognito chat on the screen would go, while the parent is asked whether to
  // delete it (only when it holds a message: an empty one is left at once). What to do, not a
  // function, so "yes" does it with the screen as it is then (the mode may have changed meanwhile).
  const [leaving, setLeaving] = useState<Leave | null>(null);
  // A saved chat that was gone when "yes" was to open it: the incognito chat stays, and this says why.
  const [openProblem, setOpenProblem] = useState(false);
  // Read out by VoiceOver when incognito starts or ends. The region is always on the screen and
  // outside what goes inert, so iOS reads a change; emptied before each new line (so the same line
  // is read again) and a few seconds after (so no old line is found later).
  const [announcement, setAnnouncement] = useState('');
  const announcing = useRef<number[]>([]);
  const announce = useCallback((text: string) => {
    for (const timer of announcing.current.splice(0)) window.clearTimeout(timer);
    setAnnouncement('');
    announcing.current.push(
      window.setTimeout(() => setAnnouncement(text), ANNOUNCE_DELAY_MS),
      window.setTimeout(() => setAnnouncement(''), ANNOUNCE_DELAY_MS + ANNOUNCE_FOR_MS),
    );
  }, []);
  useEffect(() => {
    const timers = announcing.current;
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, []);
  const leaveQuestion = useRef<HTMLParagraphElement>(null);
  // What had focus when the question took it (the button that asked, or the list's button once the list closed): it gets it back after.
  const beforeQuestion = useRef<HTMLElement | null>(null);
  // The answer whose PayPerQ receipt the parent opened (only in a parent's own use).
  const [receiptOf, setReceiptOf] = useState<StoredMessage | null>(null);
  // Read when the app opens and again when the parent area closes; every send reads the
  // settings itself, so a change takes effect at once.
  const [setup, setSetup] = useState(() => readSetup(services));
  // Whose hands the app is in, as the screen last knew it.
  const parentUse = useRef(setup.parentUse);
  // The model picker's lists, kept in memory so it opens without loading again (src/app/modelLists.ts).
  // Filled only when the picker opens, which only a parent's own use offers.
  const listModels = services.listModels;
  // Fails closed: a list is asked for or kept only while the saved settings say a parent's own use.
  const [modelLists] = useState(() => (listModels ? createModelListCache(listModels, () => services.loadSettings().parentUse === true) : null));
  const refreshSetup = useCallback(() => {
    const next = readSetup(services);
    // The app changed hands (her use, or a parent's own): the chat on the screen is not carried
    // over. She doesn't get a parent's chat to read or continue, and a parent starts a new one.
    if (next.parentUse !== parentUse.current) {
      parentUse.current = next.parentUse;
      // An incognito chat goes without a question: the phone has changed hands.
      setLeaving(null);
      setOpenProblem(false);
      announce('');
      startNewChat();
      // Nothing of a parent's model lists stays once the phone is hers again. The picker closes
      // first, so none is open while they are forgotten.
      setPickingModel(false);
      modelLists?.clear();
      // The parent's encryption panel closes, and doesn't come back by itself.
      setCheckingEnclave(false);
    }
    setSetup(next);
  }, [services, startNewChat, modelLists, announce]);
  const closeParentArea = useCallback(() => {
    // The key or the provider may have changed there: the lists are asked for again.
    modelLists?.clear();
    refreshSetup();
    setInParentArea(false);
  }, [refreshSetup, modelLists]);
  // The settings can also change outside this screen (another tab of the site): read them again
  // when that happens and whenever the app comes back to the screen, so the notice never goes stale.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshSetup();
    };
    const onStorage = () => {
      // A key may have been saved, changed or removed there: a list loaded with the old one is not kept.
      // The screen never holds the key, so it can't tell which changed; any change forgets the lists.
      modelLists?.clear();
      refreshSetup();
    };
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshSetup, modelLists]);

  // Going to or from the parent area swaps the screen inside the same page, so a page scrolled by
  // the chat (the keyboard pushing it up) would stay scrolled, with the top bar above the screen.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [inParentArea]);

  // A parent's own chat in a parent's own use: the model picker sets model and search, so the
  // text modes are one (chat), and search and maths are not offered apart (`modesFor`).
  const parentChat = setup.parentUse && chat.parentUse === true;
  const shownModes = modesFor(parentChat);
  // A mode that isn't offered here (a parent's chat saved in search or maths) becomes chat.
  // Set while rendering, as React allows for state that follows other state.
  if (parentChat && !PARENT_CHAT_MODES.includes(mode)) setMode('chat');
  // The call a message here would make (`callFor`): in a parent's own chat with a pick, the pick's
  // provider and model; everywhere else exactly the parent area's, as `setup` says.
  const call = callFor(mode, setup.settings, chat);
  // A picked model in the tools mode also needs a tool that is on.
  const pickedWithoutTools = call.picked && mode === 'tools' && call.model !== '' && call.tools.length === 0;
  const blocked = call.picked ? !setup.hasKey[call.provider] || call.model === '' || pickedWithoutTools : setup.notSetUp.includes(mode);
  // The model behind each mode, as the mode picker shows it.
  const models = Object.fromEntries(MODES.map((m) => [m.id, callFor(m.id, setup.settings, chat).model])) as Record<ModeId, string>;
  // The model picker: a parent's own use, a parent's own chat, and a list to pick from; in every
  // mode offered there (the text pick in chat, the tools pick in tools, the drawing pick in drawing), whether or
  // not the parent area set a model for it.
  const canPickModel = setup.parentUse && chat.parentUse === true && modelLists !== null && isReady(mode);
  // Closed while an answer is being written too (the re-ask of a cut answer can start with it open):
  // a pick can't change then, and the sheet must not look as if it did.
  if ((!canPickModel || writing) && pickingModel) setPickingModel(false);
  const modelButton = useRef<HTMLButtonElement>(null);
  // Offered only in a parent's own use: she never opens it, and never sees the bar.
  const checkEnclave = services.checkEnclave;
  const enclaveModel = call.model;
  // A picked model's calls are encrypted only with Venice, in chat and maths, and only while search is off.
  const encrypted = call.picked ? call.provider === 'venice' && (mode === 'chat' || mode === 'math') && call.e2ee && call.search === 'off' : setup.encrypted[mode];
  const canCheckEnclave = setup.parentUse && checkEnclave !== undefined && encrypted && !blocked;
  // A panel whose bar went away (settings changed from another tab) closes, so it never reopens by itself.
  // Set while rendering, as React allows for state that follows other state.
  if (!canCheckEnclave && checkingEnclave) setCheckingEnclave(false);
  // The receipt panel is a parent's only: it closes the moment the app is no longer in a parent's own use.
  if (!setup.parentUse && receiptOf !== null) setReceiptOf(null);
  const runEnclaveCheck = useCallback(
    (signal: AbortSignal) => {
      if (!checkEnclave) return Promise.reject(new Error('no enclave check'));
      // The key is read when the check runs and goes only into that call.
      return checkEnclave(call.provider, enclaveModel, services.loadApiKey(call.provider), signal);
    },
    [checkEnclave, enclaveModel, services, call.provider],
  );
  const empty = chat.messages.length === 0;
  const error = notice?.kind === 'error' ? kidMessage(notice.reason) : null;

  // Leaving an incognito chat deletes it for good, so with a message in it the parent is asked first.
  const holdsIncognito = incognito && !empty;
  // The question goes once there is nothing to ask about (the chat ended some other way).
  if (leaving !== null && !holdsIncognito) setLeaving(null);
  /** Leaves the chat on the screen for `to`; says so when it was incognito. */
  const go = useCallback(
    async (to: Leave) => {
      setOpenProblem(false);
      const wasIncognito = incognito;
      if (to.kind === 'new') startNewChat();
      else if (!(await openChat(to.id))) {
        // Gone meanwhile: nothing was left, and the incognito chat is still on the screen.
        setOpenProblem(true);
        return;
      }
      if (wasIncognito) announce(INCOGNITO_ENDED_MESSAGE);
    },
    [incognito, startNewChat, openChat, announce],
  );
  /** Leaves for `to`, after the question when an incognito chat with a message would be deleted. */
  const leaveFor = useCallback(
    (to: Leave) => {
      if (holdsIncognito) setLeaving(to);
      else void go(to);
    },
    [holdsIncognito, go],
  );
  const newChat = useCallback(() => leaveFor({ kind: 'new' }), [leaveFor]);
  const toggleIncognito = useCallback(() => {
    if (incognito) return leaveFor({ kind: 'new' });
    setOpenProblem(false);
    if (startIncognitoChat()) announce(INCOGNITO_STARTED_MESSAGE);
  }, [incognito, leaveFor, startIncognitoChat, announce]);
  // Opening a saved chat from the list: the list closes, and the question (if any) comes on the chat screen.
  const openFromList = useCallback(
    async (id: string): Promise<boolean> => {
      if (id === chat.id) return true;
      if (holdsIncognito) {
        setLeaving({ kind: 'open', id });
        return true;
      }
      const opened = await openChat(id);
      if (opened && incognito) announce(INCOGNITO_ENDED_MESSAGE);
      return opened;
    },
    [chat.id, holdsIncognito, incognito, openChat, announce],
  );
  // The question takes focus as it appears, and again when the parent area or the list of chats
  // closes over it, so it is read.
  useEffect(() => {
    if (leaving === null || inHistory || inParentArea) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== leaveQuestion.current) beforeQuestion.current = document.activeElement;
    leaveQuestion.current?.focus();
  }, [leaving, inHistory, inParentArea]);
  /** Closes the question, with focus back where it was; on "yes", leaves as asked. */
  const answerQuestion = (yes: boolean) => {
    const to = leaving;
    setLeaving(null);
    const back = beforeQuestion.current;
    beforeQuestion.current = null;
    if (back?.isConnected) back.focus();
    if (yes && to) void go(to);
  };

  if (inParentArea) {
    return (
      <div className="screen">
        <ParentArea
          parent={parent}
          onClose={closeParentArea}
          onChatsDeleted={() => {
            setLeaving(null);
            startNewChat();
          }}
        />
      </div>
    );
  }

  return (
    <div className="screen">
      {/* While the mode picker or the list of chats is open, nothing behind it can be reached. */}
      {/* Outside what goes inert, so a line set while the list of chats is open is still read. */}
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
      <div className="screen-content" inert={pickingMode || pickingModel || inHistory || (canCheckEnclave && checkingEnclave) || receiptOf !== null}>
      <header className="top-bar">
        <div className="top-bar-group">
          <button type="button" className="icon-button" aria-label="השיחות שלי" onClick={() => setInHistory(true)}>
            <MenuIcon />
          </button>
          {/* A parent's own use only: an incognito chat is never kept. Pressed again, it is left for a
              new ordinary chat. Beside the list, so each side stays two buttons wide and the title in the middle. */}
          {setup.parentUse && (
            <button type="button" className="icon-button incognito-button" aria-label="שיחה בסתר" aria-pressed={incognito} onClick={toggleIncognito}>
              <IncognitoIcon />
            </button>
          )}
        </div>
        <h1 className="top-bar-title">{chat.title}</h1>
        <div className="top-bar-group end">
          <button type="button" className="icon-button" aria-label="מצב כהה" aria-pressed={theme === 'dark'} onClick={toggleTheme}>
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
          <button type="button" className="icon-button" aria-label="שיחה חדשה" onClick={newChat}>
            <PlusIcon />
          </button>
        </div>
      </header>
      {/* For as long as the child instructions are off, the chat screen says so: a phone handed back to her like this is noticed. */}
      {setup.parentUse && (
        <p className="parent-use" role="note">
          {PARENT_USE_MESSAGE}
        </p>
      )}
      {setup.parentUse && incognito && (
        <p className="incognito-note" role="note">
          {INCOGNITO_MESSAGE}
        </p>
      )}
      {setup.parentUse && leaving !== null && (
        <div
          className="confirm incognito-leave"
          role="group"
          aria-labelledby="incognito-leave-question"
          onKeyDown={(event) => {
            if (event.key === 'Escape') answerQuestion(false);
          }}
        >
          <p ref={leaveQuestion} id="incognito-leave-question" tabIndex={-1}>
            למחוק את השיחה בסתר? היא לא נשמרה, ואי אפשר להחזיר אותה.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="button danger"
              onClick={() => answerQuestion(true)}
            >
              כן, למחוק
            </button>
            <button type="button" className="button" onClick={() => answerQuestion(false)}>
              ביטול
            </button>
          </div>
        </div>
      )}
      {/* Loading the new version reloads the app, so never while that would lose something: an
          answer being written, a message she started, or a chat the phone couldn't save (an
          incognito chat is never saved: reloading would end it, even while it is empty). */}
      {newVersion.ready && !writing && !drafting && !notSaved && (
        <div className="update-notice" role="status">
          <p>{UPDATE_MESSAGE}</p>
          <div className="update-actions">
            <button type="button" className="small-button update-now" onClick={newVersion.update}>
              לעדכן
            </button>
            <button type="button" className="small-button" onClick={newVersion.later}>
              אחר כך
            </button>
          </div>
        </div>
      )}

      <main className="scroll">
        {empty ? (
          <div className="opening">
            <div className="opening-text">
              <h2 className="greeting">{setup.childName ? `היי ${setup.childName}, על מה נדבר היום?` : 'היי, על מה נדבר היום?'}</h2>
              <p className="muted">אפשר לבחור מצב, או פשוט להתחיל לכתוב.</p>
            </div>
            <div className="mode-grid" role="group" aria-label="מצב">
              {shownModes.map((m) => (
                <button key={m.id} type="button" className="mode-card" aria-pressed={m.id === mode} disabled={!isReady(m.id)} onClick={() => setMode(m.id)}>
                  <span className="mode-icon">
                    <ModeIcon mode={m.id} />
                  </span>
                  <span className="mode-name">{m.name}</span>
                  <span className="mode-description">{isReady(m.id) ? m.description : 'בקרוב'}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <Conversation messages={chat.messages} writing={writing} onRetry={retry} copyText={services.copyText} links={setup.parentUse} onReceipt={setup.parentUse ? setReceiptOf : undefined} />
        )}

        <div className="notices" role="status">
          {blocked && <p className="notice">{SETUP_MESSAGE}</p>}
          {/* A parent's own chat only, so a parent knows why the tools mode doesn't send. */}
          {parentChat && pickedWithoutTools && (
            <p className="notice">אין כלים פעילים. מפעילים אותם באזור ההורים.</p>
          )}
          {notice?.kind === 'limit' && <p className="notice">{LIMIT_MESSAGE}</p>}
          {error && (
            <div className="notice">
              <p>{error.text}</p>
              {error.retry && (
                <button type="button" className="small-button" onClick={retry}>
                  <RetryIcon />
                  <span>ננסה שוב</span>
                </button>
              )}
            </div>
          )}
          {openProblem && <p className="notice">השיחה הזאת כבר לא באייפון.</p>}
          {/* An incognito chat says so under the top bar; it is not a failed save. */}
          {notSaved && !incognito && <p className="notice">{NOT_SAVED_MESSAGE}</p>}
          {empty && !blocked && !notSaved && <p className="muted bottom-note">השיחות נשמרות רק באייפון הזה</p>}
        </div>
      </main>

      {canCheckEnclave && (
        <button type="button" className="enclave-bar" onClick={() => setCheckingEnclave(true)}>
          <LockIcon size={18} />
          <span>המודל מסומן E2EE אצל Venice · בדיקת ההצפנה</span>
        </button>
      )}
      <Composer
        mode={mode}
        model={call.model}
        writing={writing}
        blocked={blocked}
        attach={(call.picked ? setup.hasKey[call.provider] && call.fileModel !== '' : setup.filesReady) && !blocked && canAttachIn(mode) ? services.prepareAttachment : null}
        pictureLimit={call.pictureLimit}
        modelPicker={canPickModel ? { search: call.search, onOpen: () => setPickingModel(true) } : undefined}
        modelButtonRef={modelButton}
        onSend={send}
        onStop={stop}
        onPickMode={() => setPickingMode(true)}
        onDraftChange={setDrafting}
      />
      </div>
      {canCheckEnclave && checkingEnclave && (
        // A new model gets a new panel: an old result is never shown under another model's name.
        <EnclavePanel key={enclaveModel} model={enclaveModel} check={runEnclaveCheck} copyText={services.copyText} now={services.now} onClose={() => setCheckingEnclave(false)} />
      )}
      {setup.parentUse && receiptOf?.ppqReceipt && <ReceiptPanel receipt={receiptOf.ppqReceipt} sentModel={receiptOf.model} sealed={receiptOf.ppqSealed === true} manyRequests={receiptOf.mode === 'tools' || (receiptOf.toolTurns?.length ?? 0) > 0} onClose={() => setReceiptOf(null)} />}
      {pickingMode && <ModeSheet mode={mode} models={models} modes={shownModes} onPick={setMode} onClose={() => setPickingMode(false)} />}
      {canPickModel && pickingModel && modelLists && (
        <ModelPickerSheet
          // A new group gets a new sheet: its tab and search start from that group's pick.
          key={pickGroupOf(mode)}
          group={pickGroupOf(mode)}
          pick={chat.pick}
          drawPick={chat.drawPick}
          toolsPick={chat.toolsPick}
          provider={call.provider}
          model={call.model}
          hasKey={setup.hasKey}
          hasMessages={chat.messages.length > 0}
          lists={modelLists}
          onPick={setPick}
          onDrawPick={setDrawPick}
          onToolsPick={setToolsPick}
          onClose={() => setPickingModel(false)}
          returnTo={modelButton}
        />
      )}
      {inHistory && (
        <HistoryDrawer
          currentId={chat.id}
          saved={services.store !== null}
          now={services.now}
          list={listChats}
          onOpen={openFromList}
          onRename={renameChat}
          onNew={newChat}
          onParentArea={() => setInParentArea(true)}
          onClose={() => setInHistory(false)}
        />
      )}
    </div>
  );
}
