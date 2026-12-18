import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AiProviderId } from '../../packages/llm-providers/src/catalog';
import type { ModelInfo } from '../../packages/llm-providers/src/models';
import type { ParentPick } from '../core/chat';
import { createModelListCache } from '../app/modelLists';
import { MAX_STARRED_PER_PROVIDER, type StarredModels } from '../storage/starredModels';
import { ModelPickerSheet, modelsFor, pickOf, searchFor, toolsPickOf, type ModelPickerSheetProps } from './ModelPickerSheet';

function model(id: string, extra: Partial<ModelInfo> = {}): ModelInfo {
  return { id, name: id, kind: 'text', privacy: null, uncensored: false, tee: false, e2ee: false, webSearch: false, vision: false, functionCalling: false, maxImages: 1, price: null, ...extra };
}

const VENICE = [
  model('glm-flash', { privacy: 'private', e2ee: true, tee: true, vision: true, maxImages: 4 }),
  model('venice-uncensored', { privacy: 'anonymized', uncensored: true }),
  model('flux-image', { kind: 'image' }),
];
const PPQ = [
  model('private/deepseek', { privacy: 'private', functionCalling: true }),
  model('perplexity/sonar'),
  model('meta-llama/llama-3.3-70b', { privacy: 'zdr' }),
  model('anthropic/claude-opus-4.8', { privacy: 'zdr' }),
];
const LISTS: Record<AiProviderId, ModelInfo[]> = { venice: VENICE, payperq: PPQ };

function open(props: Partial<ModelPickerSheetProps> = {}, listModels: (provider: AiProviderId) => Promise<ModelInfo[]> = vi.fn((provider: AiProviderId) => Promise.resolve(LISTS[provider]))) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  const lists = props.lists ?? createModelListCache(listModels);
  const view = render(
    <ModelPickerSheet pick={undefined} provider="venice" model="chat-model" hasKey={{ venice: true, payperq: true }} hasMessages={false} lists={lists} onPick={onPick} onClose={onClose} {...props} />,
  );
  return { onPick, onClose, listModels, lists, view };
}

/** The line under the filter that says how many models match. */
const countLine = () => document.querySelector('.model-count');

const option = (id: string) => screen.getByRole('button', { name: new RegExp(id.replace('/', '\\/')) });

describe('ModelPickerSheet', () => {
  it("opens on the chat's provider, loads both tabs' lists once, and shows only text models with their tags", async () => {
    const { listModels } = open();
    expect(screen.getByRole('dialog', { name: 'מודל לשיחה הזאת' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Venice AI' })).toHaveAttribute('aria-selected', 'true');
    await screen.findByText('glm-flash', { selector: '.model-id' });
    expect(screen.queryByText('flux-image', { selector: '.model-id' })).not.toBeInTheDocument();
    expect(within(option('venice-uncensored')).getByText('Uncensored')).toBeInTheDocument();
    expect(listModels).toHaveBeenCalledTimes(2);
    expect(listModels).toHaveBeenCalledWith('venice', expect.any(AbortSignal));
    expect(listModels).toHaveBeenCalledWith('payperq', expect.any(AbortSignal));
  });

  it('narrows the list by a whole tag, and says how many are shown', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText('glm-flash', { selector: '.model-id' });
    await user.type(screen.getByLabelText('סינון לפי שם או תג'), 'e2ee');
    expect(screen.queryByText('venice-uncensored', { selector: '.model-id' })).not.toBeInTheDocument();
    expect(countLine()).toHaveTextContent('מודל אחד.');
    await user.clear(screen.getByLabelText('סינון לפי שם או תג'));
    await user.type(screen.getByLabelText('סינון לפי שם או תג'), 'nothing-like-it');
    expect(countLine()).toHaveTextContent('אין מודל מתאים.');
  });

  it("picks a model with the provider's tags and the search chosen, and closes", async () => {
    const user = userEvent.setup();
    const { onPick, onClose } = open();
    await screen.findByText('glm-flash', { selector: '.model-id' });
    await user.click(screen.getByRole('radio', { name: 'המודל מחליט' }));
    await user.click(option('glm-flash'));
    expect(onPick).toHaveBeenCalledWith({ provider: 'venice', model: 'glm-flash', search: 'auto', e2ee: true, vision: true, maxImages: 4 });
    expect(onClose).toHaveBeenCalled();
  });

  it("offers PayPerQ only off and on, and says before a pick that earlier messages will go there", async () => {
    const user = userEvent.setup();
    const { onPick, listModels } = open({ hasMessages: true, pick: { provider: 'venice', model: 'glm-flash', search: 'auto' } });
    expect(screen.getByRole('radio', { name: 'המודל מחליט' })).toBeChecked();
    expect(screen.queryByText(/תשלח אליו את כל ההודעות הקודמות/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'PayPerQ' }));
    expect(screen.getByText(/בחירת מודל של PayPerQ תשלח אליו את כל ההודעות הקודמות/)).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'המודל מחליט' })).not.toBeInTheDocument();
    // "auto" can't go to PayPerQ: it reads as off there.
    expect(screen.getByRole('radio', { name: 'כבוי' })).toBeChecked();
    expect(screen.getByText(/USD 0.02/)).toBeInTheDocument();
    await screen.findByText('private/deepseek', { selector: '.model-id' });
    expect(listModels).toHaveBeenCalledWith('payperq', expect.any(AbortSignal));
    await user.click(option('private/deepseek'));
    expect(onPick).toHaveBeenCalledWith({ provider: 'payperq', model: 'private/deepseek', search: 'off' });
  });

  it('in drawing, offers only image models of a provider that can draw, with no tabs and no search, and sets the drawing pick', async () => {
    const user = userEvent.setup();
    const onDrawPick = vi.fn();
    const { onPick, onClose, listModels } = open({ group: 'draw', provider: 'payperq', hasMessages: true, onDrawPick });
    expect(screen.getByRole('dialog', { name: 'מודל לציור בשיחה הזאת' })).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    // PayPerQ is said, not silently left out; its list isn't even asked for.
    expect(screen.getByText(/לא מוצג כאן/)).toHaveTextContent('PayPerQ');
    expect(listModels).toHaveBeenCalledTimes(1);
    expect(listModels).toHaveBeenCalledWith('venice', expect.any(AbortSignal));
    await screen.findByText('flux-image', { selector: '.model-id' });
    expect(screen.queryByText('glm-flash', { selector: '.model-id' })).not.toBeInTheDocument();
    // A picture request carries only what was written for it: no warning about earlier messages.
    expect(screen.queryByText(/תשלח אליו את כל ההודעות הקודמות/)).not.toBeInTheDocument();
    await user.click(option('flux-image'));
    expect(onDrawPick).toHaveBeenCalledWith({ provider: 'venice', model: 'flux-image' });
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('in drawing, shows the drawing pick as chosen and goes back to the parent area\'s drawing model', async () => {
    const user = userEvent.setup();
    const onDrawPick = vi.fn();
    const { onPick } = open({ group: 'draw', pick: { provider: 'venice', model: 'glm-flash', search: 'on' }, drawPick: { provider: 'venice', model: 'flux-image' }, onDrawPick });
    await screen.findByText('flux-image', { selector: '.model-id' });
    expect(option('flux-image')).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'לחזור למודל הציור של אזור ההורים' }));
    expect(onDrawPick).toHaveBeenCalledWith(null);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('in the tools mode, sets the tools pick from models that can use tools, without a search choice', async () => {
    const user = userEvent.setup();
    const onToolsPick = vi.fn();
    const { onPick, onClose } = open({ group: 'tools', provider: 'payperq', pick: { provider: 'payperq', model: 'meta-llama/llama-3.3-70b', search: 'on' }, onToolsPick });
    expect(screen.getByRole('dialog', { name: 'מודל לכלים בשיחה הזאת' })).toBeInTheDocument();
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    // What leaves the phone is said before a pick: no encryption, and the earlier messages go too.
    expect(screen.getByText(/בלי הצפנה מקצה לקצה/)).toHaveTextContent('כל ההודעות הקודמות בשיחה נשלחות אליו כך');
    await screen.findByText('private/deepseek', { selector: '.model-id' });
    expect(screen.queryByText('meta-llama/llama-3.3-70b', { selector: '.model-id' })).not.toBeInTheDocument();
    expect(screen.queryByText('perplexity/sonar', { selector: '.model-id' })).not.toBeInTheDocument();
    // The chat's text pick is not shown as chosen here.
    expect(option('private/deepseek')).toHaveAttribute('aria-pressed', 'false');
    await user.click(option('private/deepseek'));
    expect(onToolsPick).toHaveBeenCalledWith({ provider: 'payperq', model: 'private/deepseek', functionCalling: true });
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('in the tools mode, goes back to the parent area\'s tools model', async () => {
    const user = userEvent.setup();
    const onToolsPick = vi.fn();
    const { onPick } = open({ group: 'tools', provider: 'payperq', toolsPick: { provider: 'payperq', model: 'private/deepseek', functionCalling: true }, onToolsPick });
    await screen.findByText('private/deepseek', { selector: '.model-id' });
    expect(option('private/deepseek')).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'לחזור למודל הכלים של אזור ההורים' }));
    expect(onToolsPick).toHaveBeenCalledWith(null);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('offers the tools mode no model that searches on every call, and none tagged E2EE', () => {
    const listed = [
      model('tools-plain', { functionCalling: true }),
      model('tools-e2ee', { functionCalling: true, e2ee: true }),
      model('perplexity/sonar', { functionCalling: true }),
      model('no-tools'),
      model('image-tools', { kind: 'image', functionCalling: true }),
    ];
    expect(modelsFor('tools', listed).map((m) => m.id)).toEqual(['tools-plain']);
    expect(modelsFor('draw', listed).map((m) => m.id)).toEqual(['image-tools']);
    expect(modelsFor('text', listed).map((m) => m.id)).toEqual(['tools-plain', 'tools-e2ee', 'perplexity/sonar', 'no-tools']);
    expect(toolsPickOf('payperq', model('m', { privacy: 'zdr', uncensored: true }))).toEqual({ provider: 'payperq', model: 'm', functionCalling: true, uncensored: true, zdr: true });
    expect(toolsPickOf('venice', model('m', { privacy: 'zdr' }))).toEqual({ provider: 'venice', model: 'm', functionCalling: true });
  });

  it('moves between the tabs with the arrow keys, right to left', async () => {
    const user = userEvent.setup();
    open();
    screen.getByRole('tab', { name: 'Venice AI' }).focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'PayPerQ' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'PayPerQ' })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Venice AI' })).toHaveFocus();
  });

  it('changes the search of the pick at once, and a model that always searches never goes with search off', async () => {
    const user = userEvent.setup();
    const pick: ParentPick = { provider: 'venice', model: 'glm-flash', search: 'off', e2ee: true };
    const { onPick } = open({ pick });
    await user.click(screen.getByRole('radio', { name: 'תמיד' }));
    expect(onPick).toHaveBeenLastCalledWith({ ...pick, search: 'on' });
    expect(pickOf('payperq', model('perplexity/sonar'), 'off').search).toBe('on');
    // "auto" can't go to PayPerQ, and such a model can't go with search off: it is "on".
    expect(pickOf('payperq', model('perplexity/sonar'), 'auto').search).toBe('on');
    expect(searchFor('payperq', 'private/deepseek', 'auto')).toBe('off');
    expect(searchFor('venice', 'glm-flash', 'auto')).toBe('auto');
    expect(pickOf('venice', model('m', { e2ee: true }), 'off').e2ee).toBe(true);
    expect(pickOf('payperq', model('m', { e2ee: true }), 'off')).not.toHaveProperty('e2ee');
    expect(pickOf('payperq', model('m', { privacy: 'zdr' }), 'off').zdr).toBe(true);
    expect(pickOf('payperq', model('m', { privacy: 'private' }), 'off')).not.toHaveProperty('zdr');
    expect(pickOf('venice', model('m', { privacy: 'zdr' }), 'off')).not.toHaveProperty('zdr');
  });

  it('picks another model of the same provider with the search the radios show', async () => {
    const user = userEvent.setup();
    const { onPick } = open({ pick: { provider: 'venice', model: 'glm-flash', search: 'auto' } });
    expect(screen.getByRole('radio', { name: 'המודל מחליט' })).toBeChecked();
    await user.click(await screen.findByRole('button', { name: /venice-uncensored/ }));
    expect(onPick).toHaveBeenCalledWith({ provider: 'venice', model: 'venice-uncensored', search: 'auto', uncensored: true });
  });

  it("shows each tab's own search: a choice on the other tab doesn't change the pick's", async () => {
    const user = userEvent.setup();
    const { onPick } = open({ pick: { provider: 'venice', model: 'glm-flash', search: 'auto' } });
    await user.click(screen.getByRole('tab', { name: 'PayPerQ' }));
    await user.click(screen.getByRole('radio', { name: 'תמיד' }));
    // Not applied: the pick is on the other tab. It goes with a PayPerQ model picked next.
    expect(onPick).not.toHaveBeenCalled();
    await user.click(screen.getByRole('tab', { name: 'Venice AI' }));
    expect(screen.getByRole('radio', { name: 'המודל מחליט' })).toBeChecked();
    await user.click(screen.getByRole('tab', { name: 'PayPerQ' }));
    expect(screen.getByRole('radio', { name: 'תמיד' })).toBeChecked();
    await user.click(await screen.findByRole('button', { name: /private\/deepseek/ }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ provider: 'payperq', search: 'on' }));
  });

  it("can't turn search off for a picked model that always searches, and says so; such models are marked in the list", async () => {
    const { onPick } = open({ provider: 'payperq', pick: { provider: 'payperq', model: 'perplexity/sonar', search: 'on' } });
    expect(screen.getByRole('radio', { name: 'כבוי' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'תמיד' })).toBeChecked();
    expect(screen.getByText(/המודל הזה מחפש ברשת בכל הודעה/)).toBeInTheDocument();
    await screen.findByText('perplexity/sonar', { selector: '.model-id' });
    expect(within(option('perplexity/sonar')).getByText('Always searches the web')).toBeInTheDocument();
    expect(within(option('private/deepseek')).queryByText('Always searches the web')).not.toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('sends focus back to the button that opened it when it closes', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    const onClose = vi.fn();
    const { unmount } = render(
      <ModelPickerSheet pick={undefined} provider="venice" model="m" hasKey={{ venice: true, payperq: true }} hasMessages={false} lists={createModelListCache(async () => [])} onPick={vi.fn()} onClose={onClose} returnTo={{ current: opener }} />,
    );
    // Safari leaves focus on the page, not on a tapped button: the sheet still knows where to go back.
    expect(opener).not.toHaveFocus();
    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it.each([
    ['the stop button, while an answer is written', '<button type="button" class="round-button">stop</button>', 1],
    ['the mode button, when the send button is disabled too', '<button type="button" class="round-button" disabled>send</button><button type="button" class="mode-chip">mode</button>', 2],
  ])('sends focus to %s, when the button that opened it is disabled', (_, rest, at) => {
    const form = document.createElement('form');
    form.className = 'composer';
    form.innerHTML = `<button type="button" disabled>m</button>${rest}`;
    document.body.append(form);
    const buttons = Array.from(form.querySelectorAll('button'));
    const [opener, stop] = [buttons[0], buttons[at]];
    const { unmount } = render(
      <ModelPickerSheet pick={undefined} provider="venice" model="m" hasKey={{ venice: true, payperq: true }} hasMessages={false} lists={createModelListCache(async () => [])} onPick={vi.fn()} onClose={vi.fn()} returnTo={{ current: opener }} />,
    );
    unmount();
    expect(stop).toHaveFocus();
    form.remove();
  });

  it("doesn't ask for a list that needs a missing key, and lets nothing be picked without a key", async () => {
    const user = userEvent.setup();
    const { onPick, listModels } = open({ hasKey: { venice: false, payperq: false } });
    expect(screen.getByText(/אין מפתח של Venice AI/)).toBeInTheDocument();
    expect(listModels).not.toHaveBeenCalledWith('venice', expect.anything());
    // PayPerQ's list needs no key: it is shown, but nothing in it can be picked.
    await user.click(screen.getByRole('tab', { name: 'PayPerQ' }));
    await screen.findByText('private/deepseek', { selector: '.model-id' });
    expect(option('private/deepseek')).toHaveAttribute('aria-disabled', 'true');
    await user.click(option('private/deepseek'));
    expect(onPick).not.toHaveBeenCalled();
  });

  it("says when a list couldn't be loaded", async () => {
    open({}, () => Promise.reject(new Error('offline')));
    const failed = await screen.findByText(/לא הצלחנו לטעון את רשימת המודלים של Venice AI/);
    // Inside a live region that was there before it, so VoiceOver announces it.
    expect(failed.closest('[role="status"]')).not.toBeNull();
  });

  it("goes back to the parent area's models, and closes with its button or Escape", async () => {
    const user = userEvent.setup();
    const { onPick, onClose } = open({ pick: { provider: 'venice', model: 'glm-flash', search: 'off' } });
    await user.click(screen.getByRole('button', { name: 'לחזור למודלים של אזור ההורים' }));
    expect(onPick).toHaveBeenCalledWith(null);
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getAllByRole('button', { name: 'סגירה' })[1]);
    expect(onClose).toHaveBeenCalledTimes(2);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(3));
  });

  it('marks the model the chat uses now as chosen', async () => {
    open({ pick: { provider: 'venice', model: 'venice-uncensored', search: 'off' } });
    await screen.findByText('glm-flash', { selector: '.model-id' });
    expect(option('venice-uncensored')).toHaveAttribute('aria-pressed', 'true');
    expect(option('glm-flash')).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('ZDR in the picker', () => {
  it('shows the ZDR tag in English, and marks a ZDR model that may be Claude Opus 4.8 while search is on', async () => {
    open({ provider: 'payperq', pick: { provider: 'payperq', model: 'private/deepseek', search: 'on' } });
    const zdr = await screen.findByRole('button', { name: /meta-llama\/llama-3\.3-70b/ });
    expect(zdr).toHaveAccessibleName(/ZDR/);
    expect(zdr.querySelector('.model-tags')).toHaveAttribute('lang', 'en');
    expect(screen.getByRole('button', { name: /claude-opus-4\.8/ })).toHaveAccessibleName(/בחיפוש לא נשלח \(אין ZDR\)/);
    expect(zdr).not.toHaveAccessibleName(/בחיפוש לא נשלח/);
  });

  it('says so when the pick on its tab is a ZDR model that may be Claude Opus 4.8 with search on, and not with search off', async () => {
    open({ provider: 'payperq', pick: { provider: 'payperq', model: 'anthropic/claude-opus-4.8', search: 'on', zdr: true } });
    const warning = await screen.findByText(/לא מקיימת/);
    expect(warning.closest('[role="status"]')).not.toBeNull();
    expect(warning).toHaveTextContent(/לא מקיימת ZDR למודל הזה כשהוא מחפש ברשת, ולכן ההודעות בשיחה לא יישלחו עד שמכבים את החיפוש או בוחרים מודל אחר\./);
    expect(screen.getByRole('radio', { name: 'תמיד', checked: true })).toHaveAccessibleDescription(/לא מקיימת ZDR/);
    cleanup();
    open({ provider: 'payperq', pick: { provider: 'payperq', model: 'anthropic/claude-opus-4.8', search: 'off', zdr: true } });
    await screen.findByRole('button', { name: /claude-opus-4\.8/ });
    expect(screen.queryByText(/לא מקיימת ZDR למודל הזה/)).toBeNull();
    cleanup();
    // One that always searches can't have search turned off, so the advice is only another model.
    open({ provider: 'payperq', pick: { provider: 'payperq', model: 'anthropic/claude-opus-4.8:online', search: 'on', zdr: true } });
    const always = await screen.findByText(/לא מקיימת/);
    expect(always).toHaveTextContent(/עד שבוחרים מודל אחר \(הוא מחפש בכל הודעה\)\./);
    expect(always).not.toHaveTextContent(/מכבים את החיפוש/);
  });

  it("adds ZDR to a pick made before the tag was saved with picks, once the list says so, and never takes it away", async () => {
    const older = open({ provider: 'payperq', pick: { provider: 'payperq', model: 'meta-llama/llama-3.3-70b', search: 'off' } });
    await waitFor(() => expect(older.onPick).toHaveBeenCalledWith({ provider: 'payperq', model: 'meta-llama/llama-3.3-70b', search: 'off', zdr: true }));
    cleanup();
    const untagged = open({ provider: 'payperq', pick: { provider: 'payperq', model: 'private/deepseek', search: 'off', zdr: true } });
    await screen.findByRole('button', { name: /private\/deepseek/ });
    expect(untagged.onPick).not.toHaveBeenCalled();
  });
});

describe('the status region for a pick that goes unsent', () => {
  it('is there, empty, before the warning, and the warning appears inside that same region', () => {
    const off: ParentPick = { provider: 'payperq', model: 'anthropic/claude-opus-4.8', search: 'off', zdr: true };
    const base: ModelPickerSheetProps = {
      pick: off,
      provider: 'payperq',
      model: 'chat-model',
      hasKey: { venice: true, payperq: true },
      hasMessages: false,
      lists: createModelListCache(() => Promise.resolve(PPQ)),
      onPick: vi.fn(),
      onClose: vi.fn(),
    };
    const { rerender } = render(<ModelPickerSheet {...base} />);
    const region = within(screen.getByRole('group', { name: 'חיפוש ברשת' })).getByRole('status');
    expect(region).toBeEmptyDOMElement();
    rerender(<ModelPickerSheet {...base} pick={{ ...off, search: 'on' }} />);
    expect(within(screen.getByRole('group', { name: 'חיפוש ברשת' })).getByRole('status')).toBe(region);
    expect(region).toHaveTextContent(/עד שמכבים את החיפוש או בוחרים מודל אחר/);
  });
});


describe('a list kept from an earlier opening', () => {
  /** A cache whose requests the test answers one at a time. */
  function controlled() {
    const waiting: { provider: AiProviderId; answer: (models: ModelInfo[]) => void; fail: () => void }[] = [];
    const listModels = vi.fn(
      (provider: AiProviderId) => new Promise<ModelInfo[]>((answer, reject) => waiting.push({ provider, answer, fail: () => reject(new Error('offline')) })),
    );
    const answer = async (provider: AiProviderId, models: ModelInfo[] | null) => {
      const [request] = waiting.splice(
        waiting.findIndex((w) => w.provider === provider),
        1,
      );
      await act(async () => {
        if (models) request.answer(models);
        else request.fail();
      });
    };
    return { lists: createModelListCache(listModels), listModels, answer };
  }

  /** The sheet was opened once, both lists came, and it closed. */
  async function openedBefore() {
    const cache = controlled();
    const first = open({ lists: cache.lists });
    await cache.answer('venice', VENICE);
    await cache.answer('payperq', PPQ);
    first.view.unmount();
    return cache;
  }

  it('is shown at once, without loading, and nothing in it is picked until the new list came', async () => {
    const user = userEvent.setup();
    const cache = await openedBefore();
    const { onPick, onClose } = open({ lists: cache.lists });
    expect(screen.queryByText('טוענים את רשימת המודלים…')).not.toBeInTheDocument();
    expect(cache.listModels).toHaveBeenCalledTimes(4);
    expect(option('glm-flash')).toHaveAttribute('aria-disabled', 'true');
    expect(option('glm-flash')).toHaveAccessibleDescription(/הרשימה מתעדכנת/);
    await user.click(option('glm-flash'));
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await cache.answer('venice', VENICE);
    expect(option('glm-flash')).not.toHaveAttribute('aria-disabled');
    await user.click(option('glm-flash'));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ provider: 'venice', model: 'glm-flash', e2ee: true }));
  });

  it('keeps the filter and the focused option when the new list comes, and never speaks a count that is not seen', async () => {
    const user = userEvent.setup();
    const cache = await openedBefore();
    open({ lists: cache.lists });
    // There before anything is typed, so the first count typed is announced.
    const live = document.querySelector('.picker-panel > .visually-hidden[role="status"]');
    expect(live).toBeEmptyDOMElement();
    await user.type(screen.getByLabelText('סינון לפי שם או תג'), 'glm');
    expect(live).toHaveTextContent('מודל אחד.');
    const glm = option('glm-flash');
    glm.focus();
    await cache.answer('venice', [...VENICE, model('glm-pro')]);
    expect(screen.getByLabelText('סינון לפי שם או תג')).toHaveValue('glm');
    // The same button, not a new one: VoiceOver's place in the list stays where it was.
    expect(option('glm-flash')).toBe(glm);
    expect(glm).toHaveFocus();
    expect(countLine()).toHaveTextContent('2 מודלים.');
    // Seen, not spoken: the new count isn't announced, and the old one is emptied, not left to contradict it.
    expect(live).toBeEmptyDOMElement();
    await user.type(screen.getByLabelText('סינון לפי שם או תג'), '-');
    expect(live).toHaveTextContent('2 מודלים.');
  });

  it('moves focus to the sheet, never to the filter, when the focused option is gone from the new list', async () => {
    const cache = await openedBefore();
    open({ lists: cache.lists });
    option('venice-uncensored').focus();
    await cache.answer(
      'venice',
      VENICE.filter((m) => m.id !== 'venice-uncensored'),
    );
    expect(screen.queryByRole('button', { name: /venice-uncensored/ })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'מודל לשיחה הזאת' })).toHaveFocus();
  });

  it('stays shown but unpickable when the new list fails, and says so in a live region that was there before', async () => {
    const cache = await openedBefore();
    open({ lists: cache.lists });
    const region = document.querySelector('.picker-panel > .status[role="status"]');
    expect(region).toBeEmptyDOMElement();
    await cache.answer('venice', null);
    expect(region).toHaveTextContent(/לא הצלחנו לעדכן את רשימת המודלים של Venice AI/);
    expect(option('glm-flash')).toHaveAttribute('aria-disabled', 'true');
    expect(option('glm-flash')).toHaveAccessibleDescription(/לא הצלחנו לעדכן/);
  });

  it("doesn't ask again when the screen hands it the same keys in a new object (every return to the screen)", async () => {
    const cache = controlled();
    const shown = open({ lists: cache.lists });
    expect(cache.listModels).toHaveBeenCalledTimes(2);
    shown.view.rerender(
      <ModelPickerSheet pick={undefined} provider="venice" model="chat-model" hasKey={{ venice: true, payperq: true }} hasMessages={false} lists={cache.lists} onPick={shown.onPick} onClose={shown.onClose} />,
    );
    expect(cache.listModels).toHaveBeenCalledTimes(2);
  });

  it("doesn't count a list asked for by an earlier opening that was still on its way", async () => {
    const cache = controlled();
    const first = open({ lists: cache.lists });
    first.view.unmount();
    open({ lists: cache.lists });
    expect(cache.listModels).toHaveBeenCalledTimes(4);
    // The earlier opening's request answers: it was stopped, and brings nothing.
    await cache.answer('venice', VENICE);
    expect(screen.getByText('טוענים את רשימת המודלים…')).toBeInTheDocument();
    await cache.answer('venice', VENICE);
    expect(option('glm-flash')).not.toHaveAttribute('aria-disabled');
  });

  it('asks again when the lists are forgotten while it is open', async () => {
    const cache = await openedBefore();
    open({ lists: cache.lists });
    await cache.answer('venice', VENICE);
    act(() => cache.lists.clear());
    expect(screen.getByText('טוענים את רשימת המודלים…')).toBeInTheDocument();
    expect(cache.listModels).toHaveBeenCalledTimes(6);
    await cache.answer('venice', [model('after')]);
    expect(option('after')).not.toHaveAttribute('aria-disabled');
  });

  it('adds ZDR to an older pick only from the new list', async () => {
    const cache = await openedBefore();
    const { onPick } = open({ lists: cache.lists, provider: 'payperq', pick: { provider: 'payperq', model: 'meta-llama/llama-3.3-70b', search: 'off' } });
    expect(onPick).not.toHaveBeenCalled();
    await cache.answer('payperq', PPQ);
    expect(onPick).toHaveBeenCalledWith({ provider: 'payperq', model: 'meta-llama/llama-3.3-70b', search: 'off', zdr: true });
  });

  describe('stars', () => {
    function starring(initial: StarredModels = { venice: [], payperq: [] }) {
      let kept = initial;
      const save = vi.fn((next: StarredModels) => {
        kept = next;
      });
      return { stars: { load: () => kept, save }, save, kept: () => kept };
    }
    const shownIds = () => [...document.querySelectorAll('.model-option .model-id')].map((el) => el.textContent);
    const star = (name: string) => screen.getByRole('button', { name: `כוכב: ${name}` });

    it('shows the starred models first, in each tab by its own stars', async () => {
      const user = userEvent.setup();
      const { stars } = starring({ venice: ['venice-uncensored'], payperq: ['anthropic/claude-opus-4.8', 'perplexity/sonar'] });
      open({ stars });
      await screen.findByText('glm-flash', { selector: '.model-id' });
      expect(shownIds()).toEqual(['venice-uncensored', 'glm-flash']);
      expect(star('venice-uncensored')).toHaveAttribute('aria-pressed', 'true');
      expect(star('glm-flash')).toHaveAttribute('aria-pressed', 'false');
      await user.click(screen.getByRole('tab', { name: 'PayPerQ' }));
      await screen.findByText('private/deepseek', { selector: '.model-id' });
      expect(shownIds()).toEqual(['perplexity/sonar', 'anthropic/claude-opus-4.8', 'private/deepseek', 'meta-llama/llama-3.3-70b']);
    });

    it('keeps starred models first after the list is narrowed', async () => {
      const user = userEvent.setup();
      const { stars } = starring({ venice: [], payperq: ['meta-llama/llama-3.3-70b'] });
      open({ stars, provider: 'payperq' });
      await screen.findByText('private/deepseek', { selector: '.model-id' });
      await user.type(screen.getByLabelText('סינון לפי שם או תג'), 'zdr');
      expect(shownIds()).toEqual(['meta-llama/llama-3.3-70b', 'anthropic/claude-opus-4.8']);
    });

    it('stars and unstars a model and saves it at once, without picking or moving it until the next opening', async () => {
      const user = userEvent.setup();
      const starred = starring();
      const { onPick, onClose, view, lists } = open({ stars: starred.stars });
      await screen.findByText('glm-flash', { selector: '.model-id' });
      await user.click(star('venice-uncensored'));
      expect(starred.save).toHaveBeenLastCalledWith({ venice: ['venice-uncensored'], payperq: [] });
      expect(star('venice-uncensored')).toHaveAttribute('aria-pressed', 'true');
      expect(star('venice-uncensored')).toHaveFocus();
      // It doesn't jump from under the finger.
      expect(shownIds()).toEqual(['glm-flash', 'venice-uncensored']);
      expect(onPick).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      view.unmount();
      open({ stars: starred.stars, lists });
      await screen.findByText('glm-flash', { selector: '.model-id' });
      expect(shownIds()).toEqual(['venice-uncensored', 'glm-flash']);
      await user.click(star('venice-uncensored'));
      expect(starred.kept()).toEqual({ venice: [], payperq: [] });
      expect(star('venice-uncensored')).toHaveAttribute('aria-pressed', 'false');
    });

    it('stars a model of a list that is still updating, and without a key', async () => {
      const user = userEvent.setup();
      const starred = starring();
      open({ stars: starred.stars, provider: 'payperq', hasKey: { venice: true, payperq: false } });
      await screen.findByText('private/deepseek', { selector: '.model-id' });
      await user.click(star('private/deepseek'));
      expect(starred.kept().payperq).toEqual(['private/deepseek']);
    });

    it('says when no more stars can be added', async () => {
      const user = userEvent.setup();
      const full = Array.from({ length: MAX_STARRED_PER_PROVIDER }, (_, i) => `other-${i}`);
      const starred = starring({ venice: full, payperq: [] });
      // Every starred model is still listed, so none makes room.
      open({ stars: starred.stars }, (provider) => Promise.resolve(provider === 'venice' ? [...VENICE, ...full.map((id) => model(id))] : PPQ));
      await screen.findByText('glm-flash', { selector: '.model-id' });
      await user.click(star('glm-flash'));
      expect(starred.save).not.toHaveBeenCalled();
      expect(star('glm-flash')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByText(new RegExp(`עד ${MAX_STARRED_PER_PROVIDER} מודלים`))).toBeInTheDocument();
      await user.click(screen.getByRole('tab', { name: 'PayPerQ' }));
      expect(screen.queryByText(new RegExp(`עד ${MAX_STARRED_PER_PROVIDER} מודלים`))).not.toBeInTheDocument();
    });

    it("makes room for a new star by taking away those on models the provider no longer lists", async () => {
      const user = userEvent.setup();
      const gone = Array.from({ length: MAX_STARRED_PER_PROVIDER - 1 }, (_, i) => `gone-${i}`);
      const starred = starring({ venice: ['venice-uncensored', ...gone], payperq: ['private/deepseek'] });
      open({ stars: starred.stars });
      await screen.findByText('glm-flash', { selector: '.model-id' });
      await waitFor(() => expect(document.querySelector('.model-option[aria-disabled]')).toBeNull());
      await user.click(star('glm-flash'));
      expect(starred.kept()).toEqual({ venice: ['venice-uncensored', 'glm-flash'], payperq: ['private/deepseek'] });
      expect(star('glm-flash')).toHaveAttribute('aria-pressed', 'true');
    });

    it("doesn't write over a star changed elsewhere while the picker is open", async () => {
      const user = userEvent.setup();
      const starred = starring();
      open({ stars: starred.stars });
      await screen.findByText('glm-flash', { selector: '.model-id' });
      // Another tab of the site stars a PayPerQ model meanwhile.
      starred.stars.save({ venice: [], payperq: ['private/deepseek'] });
      await user.click(star('glm-flash'));
      expect(starred.kept()).toEqual({ venice: ['glm-flash'], payperq: ['private/deepseek'] });
    });

    it('does what the star showed, also when another tab changed that star meanwhile', async () => {
      const user = userEvent.setup();
      const starred = starring();
      open({ stars: starred.stars });
      await screen.findByText('glm-flash', { selector: '.model-id' });
      starred.stars.save({ venice: ['glm-flash'], payperq: [] });
      await user.click(star('glm-flash'));
      expect(starred.kept()).toEqual({ venice: ['glm-flash'], payperq: [] });
      expect(star('glm-flash')).toHaveAttribute('aria-pressed', 'true');
    });

    it('offers no stars where nothing keeps them', async () => {
      open();
      await screen.findByText('glm-flash', { selector: '.model-id' });
      expect(screen.queryByRole('button', { name: /^כוכב:/ })).not.toBeInTheDocument();
    });
  });
});
