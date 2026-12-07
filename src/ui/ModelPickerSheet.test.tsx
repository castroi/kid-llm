import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AiProviderId } from '../ai/catalog';
import type { ModelInfo } from '../ai/models';
import type { ParentPick } from '../core/chat';
import { ModelPickerSheet, pickOf, searchFor, type ModelPickerSheetProps } from './ModelPickerSheet';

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

function open(props: Partial<ModelPickerSheetProps> = {}) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  const listModels = vi.fn((provider: AiProviderId) => Promise.resolve(LISTS[provider]));
  render(
    <ModelPickerSheet pick={undefined} provider="venice" model="chat-model" hasKey={{ venice: true, payperq: true }} hasMessages={false} listModels={listModels} onPick={onPick} onClose={onClose} {...props} />,
  );
  return { onPick, onClose, listModels };
}

const option = (id: string) => screen.getByRole('button', { name: new RegExp(id.replace('/', '\\/')) });

describe('ModelPickerSheet', () => {
  it("opens on the chat's provider, loads its list once, and shows only text models with their tags", async () => {
    const { listModels } = open();
    expect(screen.getByRole('dialog', { name: 'מודל לשיחה הזאת' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Venice AI' })).toHaveAttribute('aria-selected', 'true');
    await screen.findByText('glm-flash', { selector: '.model-id' });
    expect(screen.queryByText('flux-image', { selector: '.model-id' })).not.toBeInTheDocument();
    expect(within(option('venice-uncensored')).getByText('Uncensored')).toBeInTheDocument();
    expect(listModels).toHaveBeenCalledTimes(1);
    expect(listModels).toHaveBeenCalledWith('venice');
  });

  it('narrows the list by a whole tag, and says how many are shown', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText('glm-flash', { selector: '.model-id' });
    await user.type(screen.getByLabelText('סינון לפי שם או תג'), 'e2ee');
    expect(screen.queryByText('venice-uncensored', { selector: '.model-id' })).not.toBeInTheDocument();
    expect(screen.getByText('מודל אחד.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('סינון לפי שם או תג'));
    await user.type(screen.getByLabelText('סינון לפי שם או תג'), 'nothing-like-it');
    expect(screen.getByText('אין מודל מתאים.')).toBeInTheDocument();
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
    expect(listModels).toHaveBeenCalledWith('payperq');
    await user.click(option('private/deepseek'));
    expect(onPick).toHaveBeenCalledWith({ provider: 'payperq', model: 'private/deepseek', search: 'off', functionCalling: true });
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
      <ModelPickerSheet pick={undefined} provider="venice" model="m" hasKey={{ venice: true, payperq: true }} hasMessages={false} listModels={async () => []} onPick={vi.fn()} onClose={onClose} returnTo={{ current: opener }} />,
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
      <ModelPickerSheet pick={undefined} provider="venice" model="m" hasKey={{ venice: true, payperq: true }} hasMessages={false} listModels={async () => []} onPick={vi.fn()} onClose={vi.fn()} returnTo={{ current: opener }} />,
    );
    unmount();
    expect(stop).toHaveFocus();
    form.remove();
  });

  it("doesn't ask for a list that needs a missing key, and lets nothing be picked without a key", async () => {
    const user = userEvent.setup();
    const { onPick, listModels } = open({ hasKey: { venice: false, payperq: false } });
    expect(screen.getByText(/אין מפתח של Venice AI/)).toBeInTheDocument();
    expect(listModels).not.toHaveBeenCalled();
    // PayPerQ's list needs no key: it is shown, but nothing in it can be picked.
    await user.click(screen.getByRole('tab', { name: 'PayPerQ' }));
    await screen.findByText('private/deepseek', { selector: '.model-id' });
    expect(option('private/deepseek')).toHaveAttribute('aria-disabled', 'true');
    await user.click(option('private/deepseek'));
    expect(onPick).not.toHaveBeenCalled();
  });

  it("says when a list couldn't be loaded", async () => {
    open({ listModels: () => Promise.reject(new Error('offline')) });
    expect(await screen.findByText(/לא הצלחנו לטעון את רשימת המודלים של Venice AI/)).toBeInTheDocument();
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
      listModels: vi.fn(() => Promise.resolve(PPQ)),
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

