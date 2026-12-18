import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AiError, ENCLAVE_STEPS, type EnclaveReport } from '../../packages/llm-providers/src/providers';
import { EnclavePanel, NOT_CHECKED, SHOWN_BY_THE_PHONE, STEP_TEXT } from './EnclavePanel';

const PASSED: EnclaveReport = {
  passed: [...ENCLAVE_STEPS],
  failed: null,
  nonce: 'ab'.repeat(32),
  model: 'e2ee-model',
  keyAddress: `0x${'12'.repeat(20)}`,
  measurements: { version: 4, teeTcbSvn: '01'.repeat(16), mrSeam: '02'.repeat(48), mrTd: '03'.repeat(48), rtmr: ['04'.repeat(48), '05'.repeat(48), '06'.repeat(48), '07'.repeat(48)] },
};

const FAILED_AT_INTEL: EnclaveReport = {
  passed: ['answer', 'provider-verdict', 'nonce', 'model', 'not-debug', 'model-key'],
  failed: { step: 'intel', reason: 'not-verified', error: new AiError('not-verified', "TDX quote: the certificate chain does not lead to Intel's root") },
  nonce: 'cd'.repeat(32),
  model: 'e2ee-model',
  keyAddress: null,
  measurements: null,
};

function open(check: (signal: AbortSignal) => Promise<EnclaveReport>, extra: { copyText?: (text: string) => Promise<void>; onClose?: () => void } = {}) {
  return render(<EnclavePanel model="e2ee-model" check={check} copyText={extra.copyText ?? (async () => undefined)} now={() => Date.UTC(2026, 11, 5, 10, 0, 0)} onClose={extra.onClose ?? (() => undefined)} />);
}

const rowOf = (step: keyof typeof STEP_TEXT) => document.querySelector(`[data-step="${step}"]`) as HTMLElement;

describe("the parent's encryption panel", () => {
  it('runs a check when it opens and says so until the result comes', async () => {
    let finish: (report: EnclaveReport) => void = () => undefined;
    const check = vi.fn(() => new Promise<EnclaveReport>((resolve) => (finish = resolve)));
    open(check);
    expect(check).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('בודקים עכשיו');
    // Nothing is listed as checked before the check answered.
    expect(document.querySelector('[data-step]')).toBeNull();
    finish(PASSED);
    expect(await screen.findByText(/כל הבדיקות שהאפליקציה עושה עברו/)).toBeInTheDocument();
  });

  it('shows every step passed, what is not checked, and only the values the check read', async () => {
    open(async () => PASSED);
    // Green (`ok`) only for what the check showed: here every step.
    expect(await screen.findByText(/כל הבדיקות שהאפליקציה עושה עברו/)).toHaveClass('enclave-summary', 'ok');
    for (const step of ENCLAVE_STEPS) {
      expect(rowOf(step)).toHaveClass('passed');
      // Green only where the phone itself checked; Venice's word and the unsigned report keep their ✓ uncoloured.
      if (SHOWN_BY_THE_PHONE.includes(step)) expect(rowOf(step)).toHaveClass('ok');
      else expect(rowOf(step)).not.toHaveClass('ok');
      expect(rowOf(step)).toHaveTextContent(`עבר: ${STEP_TEXT[step]}`);
    }
    for (const text of NOT_CHECKED) expect(screen.getByText(text)).toBeInTheDocument();
    const values = document.querySelector('.enclave-values') as HTMLElement;
    expect(values).toHaveAttribute('dir', 'ltr');
    expect(within(values).getAllByRole('term').map((term) => term.textContent)).toEqual(['nonce', 'model', 'model key address', 'quote version', 'TEE_TCB_SVN', 'MRSEAM', 'MRTD', 'RTMR0', 'RTMR1', 'RTMR2', 'RTMR3']);
    expect(values).toHaveTextContent('03'.repeat(48));
    expect(values).toHaveTextContent(`0x${'12'.repeat(20)}`);
    expect(screen.getByText(/נבדק/, { selector: '.enclave-model' })).toBeInTheDocument();
  });

  it('a failed check: the step that failed and why, nothing after it counted as checked, and no enclave values', async () => {
    open(async () => FAILED_AT_INTEL);
    expect(await screen.findByText(/בדיקה נכשלה/)).not.toHaveClass('ok');
    expect(rowOf('model-key')).toHaveClass('passed');
    expect(rowOf('nonce')).toHaveClass('passed');
    expect(rowOf('nonce')).not.toHaveClass('ok');
    expect(rowOf('intel')).toHaveClass('failed');
    expect(rowOf('intel')).toHaveTextContent("the certificate chain does not lead to Intel's root");
    expect(rowOf('bound')).toHaveClass('not-reached');
    expect(rowOf('bound')).toHaveTextContent('לא נבדק:');
    const values = document.querySelector('.enclave-values') as HTMLElement;
    expect(within(values).getAllByRole('term').map((term) => term.textContent)).toEqual(['nonce', 'model']);
    expect(values).not.toHaveTextContent('MRTD');
  });

  it('a check that did not finish has no result at all', async () => {
    open(async () => {
      throw new AiError('timeout');
    });
    expect(await screen.findByText('הבדיקה לא הסתיימה, אז אין לה תוצאה.')).toBeInTheDocument();
    expect(document.querySelector('[data-step]')).toBeNull();
    expect(document.querySelector('.enclave-values')).toBeNull();
  });

  it('checks again from the start, with a new call', async () => {
    const check = vi.fn<(signal: AbortSignal) => Promise<EnclaveReport>>().mockResolvedValueOnce(FAILED_AT_INTEL).mockResolvedValueOnce(PASSED);
    open(check);
    await screen.findByText(/בדיקה נכשלה/);
    await userEvent.click(screen.getByRole('button', { name: 'לבדוק שוב' }));
    expect(await screen.findByText(/כל הבדיקות שהאפליקציה עושה עברו/)).toBeInTheDocument();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('copies the values it shows, with the model, and nothing else', async () => {
    const copyText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    open(async () => PASSED, { copyText });
    await screen.findByText(/כל הבדיקות שהאפליקציה עושה עברו/);
    await userEvent.click(screen.getByRole('button', { name: 'העתקת הערכים' }));
    expect(copyText).toHaveBeenCalledTimes(1);
    const copied = copyText.mock.calls[0][0];
    expect(copied.split('\n')[0]).toBe('model checked: e2ee-model');
    expect(copied).toContain(`MRTD: ${'03'.repeat(48)}`);
    expect(copied.split('\n')).toHaveLength(12);
    expect(await screen.findByRole('button', { name: 'הועתק' })).toBeInTheDocument();
  });

  it('closing stops a check still running, and its result is never shown', async () => {
    let seen: AbortSignal | undefined;
    const onClose = vi.fn();
    const { unmount } = open(
      (signal) => {
        seen = signal;
        return new Promise(() => undefined);
      },
      { onClose },
    );
    await userEvent.click(screen.getAllByRole('button', { name: 'סגירה' })[1]);
    expect(onClose).toHaveBeenCalled();
    unmount();
    await waitFor(() => expect(seen?.aborted).toBe(true));
  });
});
