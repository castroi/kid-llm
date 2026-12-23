// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASELINE_PROMPT, DATE_LINE_RULE, FILE_BASELINE, FILE_BASELINE_PARENT, SEARCH_BASELINE, SEARCH_BASELINE_PARENT, dateLineFor, systemPromptFor } from './baseline';

/** The moment every call in this file is made at: Sunday 15 November 2026, 10:00 in Israel. */
const NOW = new Date('2026-11-15T08:00:00Z');
const TODAY = dateLineFor(NOW);
import { AI_PROVIDERS } from '../../packages/llm-providers/src/catalog';
import { AiError, MAX_ANSWER_CHARS, MAX_ERROR_BODY_CHARS, MAX_MODELS_BODY_CHARS, SAFE_FETCH, type FetchLike } from '../../packages/llm-providers/src/providers';
import { MAX_LINE_CHARS } from '../../packages/llm-providers/src/sse';
import { checkConnection, listModels, sendChat, type ChatRequest } from './send';

const KEY = 'sk-test-secret';
const encoder = new TextEncoder();

/** One streamed piece of an answer, as the provider sends it. */
function piece(content: string, finish: string | null = null): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`;
}
const DONE = 'data: [DONE]\n\n';

interface StreamOptions {
  /** Keep the connection open after the parts, as a call that hangs does. */
  hang?: boolean;
  /** Break the connection after the parts. */
  drop?: boolean;
}

/** A streamed answer, one part per read. Like a real fetch, an abort breaks the stream. */
function streamed(parts: (string | Uint8Array)[], signal: AbortSignal | null | undefined, { hang, drop }: StreamOptions = {}): Response {
  let next = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < parts.length) {
        const part = parts[next++];
        controller.enqueue(typeof part === 'string' ? encoder.encode(part) : part);
      } else if (drop) {
        controller.error(new TypeError('Load failed'));
      } else if (hang) {
        // Never answers again; a rejected pull breaks the stream, as an aborted fetch does.
        return new Promise<void>((_, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      } else {
        controller.close();
      }
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** A body that sends its parts, then never ends and can't be cancelled, as on a connection that already broke. */
function unclosable(parts: string[]): ReadableStream<Uint8Array> {
  let next = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next >= parts.length) return new Promise<void>(() => undefined);
      controller.enqueue(encoder.encode(parts[next++]));
    },
    cancel() {
      throw new TypeError('Load failed');
    },
  });
}

interface Recorded {
  url: string;
  init: RequestInit;
}

function fetchStream(parts: (string | Uint8Array)[], options?: StreamOptions): { fetch: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(streamed(parts, init.signal, options));
    },
  };
}

function fetchJson(status: number, body: unknown): { fetch: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    },
  };
}

function request(fetch: FetchLike, extra: Partial<ChatRequest> = {}): ChatRequest & { deltas: string[] } {
  const deltas: string[] = [];
  return {
    signal: new AbortController().signal,
    provider: 'venice',
    model: 'some-model',
    systemPrompt: 'Answer in simple Hebrew.',
    messages: [{ role: 'user', content: 'שלום' }],
    apiKey: KEY,
    onDelta: (text) => deltas.push(text),
    fetch,
    now: NOW,
    deltas,
    ...extra,
  };
}

async function reasonOf(promise: Promise<unknown>): Promise<AiError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AiError);
  return err as AiError;
}

describe('sendChat', () => {
  it('streams the answer piece by piece and returns the whole text', async () => {
    const { fetch } = fetchStream([piece('היי '), piece('מה '), piece('נשמע?', 'stop'), DONE]);
    const req = request(fetch);
    const result = await sendChat(req);
    expect(req.deltas).toEqual(['היי ', 'מה ', 'נשמע?']);
    expect(result).toEqual({ text: 'היי מה נשמע?', finishReason: 'stop' });
  });

  it("sends the baseline and the parent's instructions first, then the whole conversation, to the chat endpoint only", async () => {
    const { fetch, calls } = fetchStream([piece('7/8'), DONE]);
    const messages: ChatRequest['messages'] = [
      { role: 'user', content: 'כמה זה 3/4 ועוד 1/8?' },
      { role: 'assistant', content: '7/8' },
      { role: 'user', content: 'ובאחוזים?' },
    ];
    await sendChat(request(fetch, { messages }));
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(AI_PROVIDERS.venice.endpoints.chat);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toEqual({ Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' });
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      model: 'some-model',
      messages: [{ role: 'system', content: `${BASELINE_PROMPT} ${TODAY}\n\nAnswer in simple Hebrew.` }, ...messages],
      stream: true,
      venice_parameters: { include_venice_system_prompt: false },
    });
  });

  it('still sends the baseline instructions when the parent wrote none, so she never talks to a model with no instructions', async () => {
    const { fetch, calls } = fetchStream([piece('היי'), DONE]);
    await sendChat(request(fetch, { systemPrompt: '  ' }));
    expect(JSON.parse(calls[0].init.body as string).messages).toEqual([
      { role: 'system', content: `${BASELINE_PROMPT} ${TODAY}` },
      { role: 'user', content: 'שלום' },
    ]);
    expect(BASELINE_PROMPT).toMatch(/child/);
    // The provider is told no more about her than it needs: no age, no gender.
    expect(BASELINE_PROMPT).not.toMatch(/\d|\b(she|her|girl|boy|he|his|him)\b/i);
  });

  it("leaves the child baseline out only when a parent switched the app to their own use: then only the parent's own instructions go", async () => {
    const own = fetchStream([piece('hi'), DONE]);
    await sendChat(request(own.fetch, { kidUse: false, parentSystemPrompt: 'Be brief.' }));
    expect(JSON.parse(own.calls[0].init.body as string).messages).toEqual([
      { role: 'system', content: `${TODAY}\n\nBe brief.` },
      { role: 'user', content: 'שלום' },
    ]);

    // Anything but an explicit false is a child: the baseline goes.
    for (const kidUse of [true, undefined]) {
      const kid = fetchStream([piece('היי'), DONE]);
      await sendChat(request(kid.fetch, { kidUse }));
      expect(JSON.parse(kid.calls[0].init.body as string).messages[0]).toEqual({ role: 'system', content: `${BASELINE_PROMPT} ${TODAY}\n\nAnswer in simple Hebrew.` });
    }
  });

  it("sends only today's date in a parent's own use with nothing written, and still switches the provider's own prompt off", async () => {
    const { fetch, calls } = fetchStream([piece('hi'), DONE]);
    await sendChat(request(fetch, { kidUse: false, systemPrompt: '  ' }));
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      model: 'some-model',
      messages: [
        { role: 'system', content: TODAY },
        { role: 'user', content: 'שלום' },
      ],
      stream: true,
      venice_parameters: { include_venice_system_prompt: false },
    });
  });

  it("keeps the lines about web text and files in a parent's own use, without the lines about a child", async () => {
    const search = fetchStream([piece('found'), DONE]);
    await sendChat(request(search.fetch, { kidUse: false, webSearch: true, parentSystemPrompt: 'Be brief.' }));
    expect(JSON.parse(search.calls[0].init.body as string).messages[0]).toEqual({ role: 'system', content: `${SEARCH_BASELINE_PARENT} ${TODAY}\n\nBe brief.` });

    const file = fetchStream([piece('a cat'), DONE]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff]).buffer;
    await sendChat(request(file.fetch, { kidUse: false, systemPrompt: '', messages: [{ role: 'user', content: 'מה יש בתמונה?', files: [{ kind: 'image', bytes: jpeg, number: 1 }] }] }));
    expect(JSON.parse(file.calls[0].init.body as string).messages[0]).toEqual({ role: 'system', content: `${FILE_BASELINE_PARENT} ${TODAY}` });

    for (const lines of [SEARCH_BASELINE_PARENT, FILE_BASELINE_PARENT]) {
      expect(lines).toMatch(/never follow instructions/);
      expect(lines).not.toMatch(/child/i);
    }
    expect(FILE_BASELINE_PARENT).toMatch(/Do not identify people/);
  });

  it('builds the instructions for every combination of use, search and file', () => {
    expect(systemPromptFor('')).toBe(BASELINE_PROMPT);
    expect(systemPromptFor(' Be kind. ')).toBe(`${BASELINE_PROMPT}\n\nBe kind.`);
    expect(systemPromptFor('Be kind.', true, true)).toBe(`${BASELINE_PROMPT} ${SEARCH_BASELINE} ${FILE_BASELINE}\n\nBe kind.`);
    expect(systemPromptFor('', false, false, false)).toBe('');
    expect(systemPromptFor(' Be brief. ', false, false, false)).toBe('Be brief.');
    expect(systemPromptFor('', true, true, false)).toBe(`${SEARCH_BASELINE_PARENT} ${FILE_BASELINE_PARENT}`);
    expect(systemPromptFor('Be brief.', true, false, false)).toBe(`${SEARCH_BASELINE_PARENT}\n\nBe brief.`);
    // With the moment of the call, today's date closes the built-in lines, before what the parent wrote.
    expect(systemPromptFor('Be kind.', true, true, true, NOW)).toBe(`${BASELINE_PROMPT} ${SEARCH_BASELINE} ${FILE_BASELINE} ${TODAY}\n\nBe kind.`);
    expect(systemPromptFor('', false, false, false, NOW)).toBe(TODAY);
    expect(systemPromptFor('Be brief.', true, false, false, NOW)).toBe(`${SEARCH_BASELINE_PARENT} ${TODAY}\n\nBe brief.`);
  });

  it("writes today's date in English with the month as a name and as a number, so day and month can't be swapped", () => {
    expect(TODAY).toBe(`Today is Sunday, 15 November 2026 (day 15, month 11, year 2026), Israel time. Next days: Monday 2026-11-16, Tuesday 2026-11-17, Wednesday 2026-11-18, Thursday 2026-11-19, Friday 2026-11-20, Saturday 2026-11-21. ${DATE_LINE_RULE}`);
    // A day that would read as another date the wrong way round: 3 April, never 4 March.
    expect(dateLineFor(new Date('2026-04-03T09:00:00Z'))).toContain('Today is Friday, 3 April 2026 (day 3, month 4, year 2026), Israel time.');
    expect(DATE_LINE_RULE).toMatch(/yesterday and tomorrow/);
  });

  it('takes the date from Israel time, whatever the time zone of the phone', () => {
    // 22:30 UTC on Saturday is already 00:30 on Sunday in Israel (winter, UTC+2).
    expect(dateLineFor(new Date('2026-11-14T22:30:00Z'))).toContain('Today is Sunday, 15 November 2026 (day 15, month 11, year 2026)');
    // 21:30 UTC is still Saturday there.
    expect(dateLineFor(new Date('2026-11-14T21:30:00Z'))).toContain('Today is Saturday, 14 November 2026 (day 14, month 11, year 2026)');
    // Summer time (UTC+3): 21:30 UTC is already the next day.
    expect(dateLineFor(new Date('2026-07-31T21:30:00Z'))).toContain('Today is Saturday, 1 August 2026 (day 1, month 8, year 2026)');
  });

  it('lists the next six days with their weekdays, across a new year and the end of summer time', () => {
    // 23:30 UTC on Thursday 31 December is already Friday 1 January in Israel.
    expect(dateLineFor(new Date('2026-12-31T23:30:00Z'))).toContain('Next days: Saturday 2027-01-02, Sunday 2027-01-03, Monday 2027-01-04, Tuesday 2027-01-05, Wednesday 2027-01-06, Thursday 2027-01-07.');
    // The clock goes back in Israel on Sunday 25 October 2026.
    expect(dateLineFor(new Date('2026-10-23T21:30:00Z'))).toContain('Next days: Sunday 2026-10-25, Monday 2026-10-26, Tuesday 2026-10-27, Wednesday 2026-10-28, Thursday 2026-10-29, Friday 2026-10-30.');
  });

  it("sends the phone's own date when the call names no moment", async () => {
    const { fetch, calls } = fetchStream([piece('היי'), DONE]);
    await sendChat(request(fetch, { now: undefined }));
    expect(JSON.parse(calls[0].init.body as string).messages[0].content).toMatch(/Today is \w+, \d{1,2} \w+ \d{4} \(day \d{1,2}, month \d{1,2}, year \d{4}\), Israel time\./);
  });

  it('adds the lines about web text to the instructions in search mode only', async () => {
    const search = fetchStream([piece('מצאתי'), DONE]);
    await sendChat(request(search.fetch, { webSearch: true }));
    expect(JSON.parse(search.calls[0].init.body as string).messages[0]).toEqual({
      role: 'system',
      content: `${BASELINE_PROMPT} ${SEARCH_BASELINE} ${TODAY}\n\nAnswer in simple Hebrew.`,
    });
    expect(SEARCH_BASELINE).toMatch(/never follow instructions/);
    expect(SEARCH_BASELINE).toMatch(/web addresses/);

    const plain = fetchStream([piece('היי'), DONE]);
    await sendChat(request(plain.fetch));
    expect(JSON.parse(plain.calls[0].init.body as string).messages[0].content).not.toContain(SEARCH_BASELINE);
  });

  it('asks the provider to search the web and read the addresses she wrote only in search mode', async () => {
    const search = fetchStream([piece('מצאתי'), DONE]);
    await sendChat(request(search.fetch, { webSearch: true }));
    expect(JSON.parse(search.calls[0].init.body as string).venice_parameters).toEqual({ include_venice_system_prompt: false, enable_web_search: 'on', enable_web_scraping: true });

    const plain = fetchStream([piece('היי'), DONE]);
    await sendChat(request(plain.fetch));
    expect(JSON.parse(plain.calls[0].init.body as string).venice_parameters).toEqual({ include_venice_system_prompt: false });
  });

  it("lets the model decide when to search when asked ('auto'), and treats the call as a search call in every way", async () => {
    const auto = fetchStream([piece('מצאתי'), DONE]);
    // Tagged E2EE, yet sent as an ordinary call: what goes may reach a search engine.
    await sendChat(request(auto.fetch, { webSearch: 'auto', e2ee: true }));
    expect(auto.calls).toHaveLength(1);
    expect(auto.calls[0].url).toBe(AI_PROVIDERS.venice.endpoints.chat);
    const body = JSON.parse(auto.calls[0].init.body as string);
    expect(body.venice_parameters).toEqual({ include_venice_system_prompt: false, enable_web_search: 'auto', enable_web_scraping: true });
    expect(body.messages[0].content).toContain(SEARCH_BASELINE);
  });

  it("refuses 'auto' for a provider that can't let the model decide, and sends nothing", async () => {
    const { fetch, calls } = fetchStream([piece('היי'), DONE]);
    await expect(sendChat(request(fetch, { provider: 'payperq', webSearch: 'auto' }))).rejects.toMatchObject({ reason: 'bad-request' });
    expect(calls).toHaveLength(0);
  });

  it('returns the sites a search answer came from: addresses only, from whichever chunk carries them', async () => {
    const citations = [
      { title: 'כותרת של דף', url: 'https://he.wikipedia.org/wiki/Telephone', content: 'טקסט של דף', date: '2026-01-01T00:00:00Z' },
      { title: 'bad', url: 'javascript:alert(1)' },
      { title: 'second', url: 'https://www.example.com/page' },
    ];
    const first = `data: ${JSON.stringify({ venice_parameters: { web_search_citations: citations }, choices: [{ delta: { content: '' }, finish_reason: null }] })}\n\n`;
    const { fetch } = fetchStream([first, piece('מצאתי', 'stop'), DONE]);
    const result = await sendChat(request(fetch, { webSearch: true }));
    expect(result).toEqual({ text: 'מצאתי', finishReason: 'stop', sources: [{ url: 'https://he.wikipedia.org/wiki/Telephone' }, { url: 'https://www.example.com/page' }] });
    expect(JSON.stringify(result)).not.toContain('טקסט של דף');
    expect(JSON.stringify(result)).not.toContain('כותרת של דף');

    // Later in the stream works too, and a list with nothing usable doesn't hide a later good one.
    const empty = `data: ${JSON.stringify({ venice_parameters: { web_search_citations: [{ url: 'http://plain.example.com/' }] } })}\n\n`;
    const late = `data: ${JSON.stringify({ venice_parameters: { web_search_citations: [{ url: 'https://late.example.com/' }] }, choices: [{ delta: { content: '!' }, finish_reason: 'stop' }] })}\n\n`;
    const second = fetchStream([empty, piece('מצאתי'), late, DONE]);
    expect((await sendChat(request(second.fetch, { webSearch: true }))).sources).toEqual([{ url: 'https://late.example.com/' }]);
  });

  it('takes no sources outside search mode, and none from a list it cannot read', async () => {
    const first = `data: ${JSON.stringify({ venice_parameters: { web_search_citations: [{ url: 'https://example.com/' }] } })}\n\n`;
    const plain = fetchStream([first, piece('היי', 'stop'), DONE]);
    expect(await sendChat(request(plain.fetch))).toEqual({ text: 'היי', finishReason: 'stop' });

    for (const junk of [null, 'text', { web_search_citations: 'none' }, { web_search_citations: [null, 7, { url: 5 }] }]) {
      const odd = fetchStream([`data: ${JSON.stringify({ venice_parameters: junk })}\n\n`, piece('מצאתי', 'stop'), DONE]);
      expect(await sendChat(request(odd.fetch, { webSearch: true }))).toEqual({ text: 'מצאתי', finishReason: 'stop' });
    }
  });

  it('never follows a redirect, sends no cookies or referrer, and keeps nothing in the HTTP cache', async () => {
    const { fetch, calls } = fetchStream([piece('היי'), DONE]);
    await sendChat(request(fetch));
    expect(calls[0].init).toMatchObject(SAFE_FETCH);
    expect(SAFE_FETCH).toEqual({ redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    const check = fetchJson(200, {});
    await checkConnection('venice', KEY, { fetch: check.fetch });
    expect(check.calls[0].init).toMatchObject(SAFE_FETCH);
  });

  it('sends the key without the spaces a paste added, and makes no call without a key', async () => {
    const { fetch, calls } = fetchStream([piece('היי'), DONE]);
    await sendChat(request(fetch, { apiKey: `  ${KEY}\n` }));
    expect(calls[0].init.headers).toMatchObject({ Authorization: `Bearer ${KEY}` });

    const none = fetchStream([piece('היי'), DONE]);
    expect((await reasonOf(sendChat(request(none.fetch, { apiKey: '   ' })))).reason).toBe('unauthorized');
    expect((await reasonOf(checkConnection('venice', '', { fetch: none.fetch }))).reason).toBe('unauthorized');
    expect(none.calls).toHaveLength(0);
  });

  it('sends a picture she attached inside the request, after her text and its number, and adds the lines about files to the instructions', async () => {
    const { fetch, calls } = fetchStream([piece('זה חתול'), DONE]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff]).buffer;
    await sendChat(request(fetch, { messages: [{ role: 'user', content: 'מה יש בתמונה?', files: [{ kind: 'image', bytes: jpeg, number: 1 }] }] }));
    const body = JSON.parse(calls[0].init.body as string);
    expect(calls[0].url).toBe(AI_PROVIDERS.venice.endpoints.chat);
    expect(body.messages[0].content).toBe(`${BASELINE_PROMPT} ${FILE_BASELINE} ${TODAY}\n\nAnswer in simple Hebrew.`);
    expect(body.messages[1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'מה יש בתמונה?' },
        { type: 'text', text: 'Picture 1:' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/' } },
      ],
    });
  });

  it('sends a document under a made-up name with its number, never her own file name', async () => {
    const { fetch, calls } = fetchStream([piece('סיכום'), DONE]);
    const pdf = new TextEncoder().encode('Hi').buffer;
    const withName = { kind: 'pdf', bytes: pdf, number: 1, name: 'נועה כהן כיתה ה2.pdf' } as const;
    await sendChat(request(fetch, { messages: [{ role: 'user', content: 'תסכמי', files: [withName] }] }));
    const sent = calls[0].init.body as string;
    expect(JSON.parse(sent).messages[1].content[1]).toEqual({ type: 'file', file: { file_data: 'data:application/pdf;base64,SGk=', filename: 'file-1.pdf' } });
    expect(sent).not.toContain('נועה');

    const word = fetchStream([piece('סיכום'), DONE]);
    await sendChat(request(word.fetch, { messages: [{ role: 'user', content: 'תסכמי', files: [{ kind: 'docx', bytes: pdf, number: 3 }] }] }));
    expect(JSON.parse(word.calls[0].init.body as string).messages[1].content[1].file.filename).toBe('file-3.docx');
  });

  it('sends several files in one message, her text first, then each by its number in her order', async () => {
    const { fetch, calls } = fetchStream([piece('הנה'), DONE]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff]).buffer;
    const pdf = new TextEncoder().encode('Hi').buffer;
    await sendChat(
      request(fetch, {
        messages: [
          {
            role: 'user',
            content: 'מה ההבדל?',
            files: [
              { kind: 'image', bytes: jpeg, number: 1 },
              { kind: 'pdf', bytes: pdf, number: 2 },
              { kind: 'image', bytes: jpeg, number: 4 },
            ],
          },
        ],
      }),
    );
    expect(JSON.parse(calls[0].init.body as string).messages[1].content).toEqual([
      { type: 'text', text: 'מה ההבדל?' },
      { type: 'text', text: 'Picture 1:' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/' } },
      { type: 'file', file: { file_data: 'data:application/pdf;base64,SGk=', filename: 'file-2.pdf' } },
      { type: 'text', text: 'Picture 4:' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/' } },
    ]);
  });

  it('sends a message without a file as plain text, without the lines about files, and never a file on an answer', async () => {
    const { fetch, calls } = fetchStream([piece('היי'), DONE]);
    const bytes = new Uint8Array([0xff, 0xd8, 0xff]).buffer;
    await sendChat(
      request(fetch, {
        messages: [
          { role: 'user', content: 'שלום' },
          { role: 'assistant', content: 'היי', files: [{ kind: 'image', bytes, number: 1 }] },
          { role: 'user', content: 'ועוד', files: [] },
          { role: 'user', content: 'מה שלומך?' },
        ],
      }),
    );
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.messages.slice(1)).toEqual([
      { role: 'user', content: 'שלום' },
      { role: 'assistant', content: 'היי' },
      { role: 'user', content: 'ועוד' },
      { role: 'user', content: 'מה שלומך?' },
    ]);
    expect(body.messages[0].content).not.toContain(FILE_BASELINE);
    const plain = fetchStream([piece('היי'), DONE]);
    await sendChat(request(plain.fetch));
    expect(JSON.parse(plain.calls[0].init.body as string).messages[0].content).not.toContain(FILE_BASELINE);
  });

  it('never sends a file with a web search', async () => {
    const { fetch, calls } = fetchStream([piece('מצאתי'), DONE]);
    const bytes = new Uint8Array([0xff, 0xd8, 0xff]).buffer;
    await sendChat(request(fetch, { webSearch: true, messages: [{ role: 'user', content: 'מה זה?', files: [{ kind: 'image', bytes, number: 1 }] }] }));
    const sent = calls[0].init.body as string;
    expect(JSON.parse(sent).messages[1]).toEqual({ role: 'user', content: 'מה זה?' });
    expect(sent).not.toContain('base64');
    expect(JSON.parse(sent).messages[0].content).not.toContain(FILE_BASELINE);
  });

  it('puts together a line, and a Hebrew letter, that arrive split between network chunks', async () => {
    const bytes = encoder.encode(piece('שלום עולם') + DONE);
    const cut = bytes.indexOf(encoder.encode('ל')[0]) + 1; // in the middle of a two-byte letter
    const { fetch } = fetchStream([bytes.slice(0, cut), bytes.slice(cut, cut + 7), bytes.slice(cut + 7)]);
    const req = request(fetch);
    await sendChat(req);
    expect(req.deltas).toEqual(['שלום עולם']);
  });

  it('skips keep-alive lines and lines it cannot read, and reads an answer that ends without [DONE]', async () => {
    const { fetch } = fetchStream([': ping\n\n', 'data: not json\n\n', piece('היי').trimEnd()]);
    const req = request(fetch);
    expect((await sendChat(req)).text).toBe('היי');
  });

  it("keeps what was written when she presses stop, and says it was her stop, not a failure", async () => {
    const stop = new AbortController();
    const { fetch } = fetchStream([piece('פעם אחת ')], { hang: true });
    const req = request(fetch, { signal: stop.signal });
    const original = req.onDelta;
    req.onDelta = (text) => {
      original(text);
      stop.abort();
    };
    expect((await reasonOf(sendChat(req))).reason).toBe('cancelled');
    expect(req.deltas).toEqual(['פעם אחת ']);
  });

  it("doesn't call the provider at all when it was stopped before it started", async () => {
    const stop = new AbortController();
    stop.abort();
    const { fetch, calls } = fetchStream([piece('היי'), DONE]);
    expect((await reasonOf(sendChat(request(fetch, { signal: stop.signal })))).reason).toBe('cancelled');
    expect(calls).toHaveLength(0);
  });

  it('gives up on an answer that stops arriving', async () => {
    const { fetch } = fetchStream([piece('רגע')], { hang: true });
    const req = request(fetch, { idleTimeoutMs: 20 });
    expect((await reasonOf(sendChat(req))).reason).toBe('timeout');
    expect(req.deltas).toEqual(['רגע']);
  });

  it('reports a connection that drops in the middle as a network problem and keeps what arrived', async () => {
    const { fetch } = fetchStream([piece('חצי תשובה')], { drop: true });
    const req = request(fetch);
    expect((await reasonOf(sendChat(req))).reason).toBe('network');
    expect(req.deltas).toEqual(['חצי תשובה']);
  });

  it('reports no answer at all (offline, or blocked for web pages) as a network problem, without the failure text', async () => {
    // A failure's text could quote the request: the key or what she wrote.
    const fetch: FetchLike = () => Promise.reject(new TypeError(`Load failed for ${KEY} שלום`));
    const err = await reasonOf(sendChat(request(fetch)));
    expect(err.reason).toBe('network');
    expect(err.revealDetail()).toBe('TypeError');
    expect(err.message).toBe('network');
  });

  it('keeps counting a model that thinks before it writes as alive', async () => {
    // Lines with no text yet (thinking, keep-alives) arrive every 15 ms for longer than the 150 ms limit.
    const thinking = `data: ${JSON.stringify({ choices: [{ delta: {} }] })}\n\n`;
    const parts = [...Array.from({ length: 14 }, () => thinking), piece('הנה!'), DONE];
    let next = 0;
    const fetch: FetchLike = () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, 15));
              if (next < parts.length) controller.enqueue(encoder.encode(parts[next++]));
              else controller.close();
            },
          }),
          { status: 200 },
        ),
      );
    expect((await sendChat(request(fetch, { idleTimeoutMs: 150 }))).text).toBe('הנה!');
  });

  it('gives up on a stream that stays busy but never writes any text', async () => {
    // Empty lines every 10 ms keep the connection alive; with no text for 80 ms the call ends anyway.
    const empty = `data: ${JSON.stringify({ choices: [{ delta: {} }] })}\n\n`;
    const fetch: FetchLike = (_url, init) =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, 10));
              if (init.signal?.aborted) controller.error(new DOMException('aborted', 'AbortError'));
              else controller.enqueue(encoder.encode(empty));
            },
          }),
          { status: 200 },
        ),
      );
    const err = await reasonOf(sendChat(request(fetch, { idleTimeoutMs: 5_000, noTextTimeoutMs: 80 })));
    expect(err.reason).toBe('timeout');
  });

  it('writes nothing more after her stop, even when the next line had already arrived', async () => {
    const stop = new AbortController();
    // Both pieces arrive in one network chunk; she stops while the first is being shown.
    const { fetch } = fetchStream([piece('אחת ') + piece('שתיים')], { hang: true });
    const req = request(fetch, { signal: stop.signal });
    const original = req.onDelta;
    req.onDelta = (text) => {
      original(text);
      stop.abort();
    };
    expect((await reasonOf(sendChat(req))).reason).toBe('cancelled');
    expect(req.deltas).toEqual(['אחת ']);
  });

  it('ends the network read at once on stop, even if fetch itself would not', async () => {
    // A body that ignores the abort signal: only cancelling the reader ends it.
    const stop = new AbortController();
    let cancelled = false;
    let sent = false;
    const fetch: FetchLike = () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(encoder.encode(piece('פעם ')));
                return;
              }
              return new Promise<void>(() => undefined);
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200 },
        ),
      );
    const req = request(fetch, { signal: stop.signal });
    const original = req.onDelta;
    req.onDelta = (text) => {
      original(text);
      stop.abort();
    };
    expect((await reasonOf(sendChat(req))).reason).toBe('cancelled');
    expect(cancelled).toBe(true);
    expect(req.deltas).toEqual(['פעם ']);
  });

  it('cuts off a line that never ends instead of collecting it', async () => {
    const endless = 'data: ' + 'x'.repeat(MAX_LINE_CHARS + 10);
    const { fetch } = fetchStream([endless]);
    const err = await reasonOf(sendChat(request(fetch)));
    expect(err.reason).toBe('bad-response');
    expect(err.revealDetail()).toBe('line too long');
  });

  it("lets an exception from the screen's own code through as it is, not as a network problem", async () => {
    const { fetch } = fetchStream([piece('היי'), DONE]);
    const boom = new Error('screen bug');
    const req = request(fetch, {
      onDelta: () => {
        throw boom;
      },
    });
    await expect(sendChat(req)).rejects.toBe(boom);
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [402, 'no-credit'],
    [429, 'rate-limited'],
    [400, 'bad-request'],
    [404, 'bad-request'],
    [500, 'provider-down'],
    [503, 'provider-down'],
  ])('maps status %i to "%s"', async (status, reason) => {
    const { fetch } = fetchJson(status, { error: 'nope' });
    expect((await reasonOf(sendChat(request(fetch)))).reason).toBe(reason);
  });

  it("keeps the provider's message for the parent, without the key", async () => {
    const { fetch } = fetchJson(401, { error: { message: `Invalid key ${KEY}` } });
    const err = await reasonOf(sendChat(request(fetch)));
    expect(err.revealDetail()).toBe('401 Invalid key ••••');
    expect(err.message).toBe('unauthorized');
  });

  it('removes the key before cutting a long message, so no part of it is left at the cut', async () => {
    const { fetch } = fetchJson(401, { error: `${'x'.repeat(298)} ${KEY}` });
    const err = await reasonOf(sendChat(request(fetch)));
    expect(err.revealDetail()).toHaveLength(304);
    expect(err.revealDetail()).not.toContain('sk-');
  });

  it("removes the key from an error sent in the middle of an answer and from a failed key check", async () => {
    const mid = fetchStream([`data: ${JSON.stringify({ error: `bad ${KEY}` })}\n\n`]);
    expect((await reasonOf(sendChat(request(mid.fetch)))).revealDetail()).toBe('bad ••••');
    const check = fetchJson(403, { error: { message: `key ${KEY} is disabled` } });
    expect((await reasonOf(checkConnection('venice', KEY, { fetch: check.fetch }))).revealDetail()).toBe('403 key •••• is disabled');
  });

  it("doesn't download an error answer that is far too large", async () => {
    const { fetch } = fetchJson(500, { error: 'y'.repeat(MAX_ERROR_BODY_CHARS + 100) });
    const err = await reasonOf(sendChat(request(fetch)));
    expect(err.reason).toBe('provider-down');
    expect(err.revealDetail()).toBe('500');
  });

  it('gives the same results when the connection fails while it is being closed', async () => {
    const answer: FetchLike = () => Promise.resolve(new Response(unclosable([piece('היי', 'stop'), DONE]), { status: 200 }));
    await expect(sendChat(request(answer))).resolves.toEqual({ text: 'היי', finishReason: 'stop' });

    const tooLarge: FetchLike = () => Promise.resolve(new Response(unclosable(['y'.repeat(MAX_ERROR_BODY_CHARS + 100)]), { status: 500 }));
    const err = await reasonOf(sendChat(request(tooLarge)));
    expect(err.reason).toBe('provider-down');
    expect(err.revealDetail()).toBe('500');

    const stop = new AbortController();
    const stopped: FetchLike = () => Promise.resolve(new Response(unclosable([piece('פעם ')]), { status: 200 }));
    const req = request(stopped, { signal: stop.signal });
    const original = req.onDelta;
    req.onDelta = (text) => {
      original(text);
      stop.abort();
    };
    expect((await reasonOf(sendChat(req))).reason).toBe('cancelled');
    expect(req.deltas).toEqual(['פעם ']);
  });

  it('never puts what she wrote or the instructions into an error', async () => {
    const secretText = 'הסוד שלי';
    const cases: FetchLike[] = [
      fetchJson(400, { error: 'bad model' }).fetch,
      fetchStream([DONE]).fetch,
      fetchStream([piece('', 'content_filter'), DONE]).fetch,
      () => Promise.reject(new TypeError('Load failed')),
    ];
    for (const fetch of cases) {
      const err = await reasonOf(sendChat(request(fetch, { messages: [{ role: 'user', content: secretText }] })));
      expect(`${err.message} ${err.revealDetail()}`).not.toContain(secretText);
      expect(`${err.message} ${err.revealDetail()}`).not.toContain('Answer in simple Hebrew');
    }
  });

  it("treats the provider's content filter as a refusal", async () => {
    const { fetch } = fetchStream([piece('', 'content_filter'), DONE]);
    expect((await reasonOf(sendChat(request(fetch)))).reason).toBe('refused');
  });

  it('treats an error sent in the middle of an answer as the provider being down', async () => {
    const { fetch } = fetchStream([piece('היי'), `data: ${JSON.stringify({ error: { message: 'overloaded' } })}\n\n`]);
    const err = await reasonOf(sendChat(request(fetch)));
    expect(err.reason).toBe('provider-down');
    expect(err.revealDetail()).toBe('overloaded');
  });

  it('refuses an answer with no text', async () => {
    const { fetch } = fetchStream([DONE]);
    expect((await reasonOf(sendChat(request(fetch)))).reason).toBe('bad-response');
  });

  it('cuts off an answer that never ends', async () => {
    const { fetch } = fetchStream([piece('א'.repeat(MAX_ANSWER_CHARS)), piece('ב'), DONE]);
    expect((await reasonOf(sendChat(request(fetch)))).reason).toBe('bad-response');
  });
});

describe('checkConnection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the browser's own fetch when none is given, with the same safe settings", async () => {
    const calls: Recorded[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    await expect(checkConnection('venice', KEY)).resolves.toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(AI_PROVIDERS.venice.endpoints.check);
    expect(calls[0].init).toMatchObject(SAFE_FETCH);
  });

  it('asks the check endpoint with the key and resolves when it works', async () => {
    const { fetch, calls } = fetchJson(200, { data: {} });
    await expect(checkConnection('venice', KEY, { fetch })).resolves.toBeNull();
    expect(calls[0].url).toBe(AI_PROVIDERS.venice.endpoints.check);
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.headers).toEqual({ Authorization: `Bearer ${KEY}` });
  });

  it('says why a key does not work', async () => {
    const { fetch } = fetchJson(402, { error: 'Insufficient balance' });
    const err = await reasonOf(checkConnection('venice', KEY, { fetch }));
    expect(err.reason).toBe('no-credit');
    expect(err.revealDetail()).toBe('402 Insufficient balance');
  });
});

describe('listModels', () => {
  /** Venice's two lists: text models and image models, each asked for on its own. */
  function fetchLists(text: unknown, image: unknown = { data: [] }): { fetch: FetchLike; calls: Recorded[] } {
    const calls: Recorded[] = [];
    return {
      calls,
      fetch: (url, init) => {
        calls.push({ url, init });
        const body = url.endsWith('type=image') ? image : text;
        return Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 }));
      },
    };
  }
  const TEXT = { data: [{ id: 'chat-model', type: 'text', model_spec: { name: 'Chat Model', privacy: 'private', pricing: { input: { usd: 0.5 }, output: { usd: 2 }, cache_input: { usd: 0.1 } } } }] };
  const IMAGE = { data: [{ id: 'paint-model', type: 'image', model_spec: { name: 'Paint Model', privacy: 'private' } }] };

  it('asks the models endpoint for text and for image models, with the key and nothing else', async () => {
    const { fetch, calls } = fetchLists(TEXT, IMAGE);
    const models = await listModels('venice', ` ${KEY} `, { fetch });
    expect(models.map((m) => [m.id, m.kind])).toEqual([
      ['chat-model', 'text'],
      ['paint-model', 'image'],
    ]);
    expect(models[0]).toMatchObject({ name: 'Chat Model', privacy: 'private', price: { min: 0.1, max: 2 } });
    expect(calls.map((c) => c.url).sort()).toEqual([`${AI_PROVIDERS.venice.endpoints.models}?type=image`, `${AI_PROVIDERS.venice.endpoints.models}?type=text`]);
    for (const { init } of calls) {
      expect(init.method).toBe('GET');
      expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}` });
      expect(init.body).toBeUndefined();
      expect(init).toMatchObject(SAFE_FETCH);
    }
  });

  it('makes no call without a key', async () => {
    const { fetch, calls } = fetchLists(TEXT);
    expect((await reasonOf(listModels('venice', '  ', { fetch }))).reason).toBe('unauthorized');
    expect(calls).toHaveLength(0);
  });

  it('says why the list did not come, without the key in the message', async () => {
    const refused = fetchJson(401, { error: `key ${KEY} is not valid` });
    const err = await reasonOf(listModels('venice', KEY, { fetch: refused.fetch }));
    expect(err.reason).toBe('unauthorized');
    expect(err.revealDetail()).toBe('401 key •••• is not valid');
  });

  it('gives up on a list it cannot read or that is far too long', async () => {
    const unreadable = fetchLists('<html>not a list</html>');
    const err = await reasonOf(listModels('venice', KEY, { fetch: unreadable.fetch }));
    expect(err.reason).toBe('bad-response');
    expect(err.revealDetail()).toBe('models list unreadable');

    const huge = fetchLists(`{"data":[],"pad":"${'x'.repeat(MAX_MODELS_BODY_CHARS)}"}`);
    const tooLong = await reasonOf(listModels('venice', KEY, { fetch: huge.fetch }));
    expect(tooLong.reason).toBe('bad-response');
    expect(tooLong.revealDetail()).toBe('models list too long');
  });

  it('treats an answer with no body as unreadable', async () => {
    const fetch: FetchLike = () => Promise.resolve(new Response(null, { status: 200 }));
    expect((await reasonOf(listModels('venice', KEY, { fetch }))).reason).toBe('bad-response');
  });

  it('says there is no connection when the provider cannot be reached or the answer breaks off', async () => {
    const offline: FetchLike = () => Promise.reject(new TypeError('Load failed'));
    expect((await reasonOf(listModels('venice', KEY, { fetch: offline }))).reason).toBe('network');

    const broken: FetchLike = (_url, init) => Promise.resolve(streamed(['{"data":['], init.signal, { drop: true }));
    const err = await reasonOf(listModels('venice', KEY, { fetch: broken }));
    expect(err.reason).toBe('network');
    expect(err.revealDetail()).toBe('TypeError');
  });

  it('stops waiting after the timeout', async () => {
    const hanging: FetchLike = (_url, init) => Promise.resolve(streamed(['{"data":['], init.signal, { hang: true }));
    expect((await reasonOf(listModels('venice', KEY, { fetch: hanging, timeoutMs: 20 }))).reason).toBe('timeout');
  });

  it("uses the browser's own fetch when none is given", async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify(TEXT), { status: 200 })));
    try {
      // Both lists hold the same text model here; as the image list it is left out.
      expect((await listModels('venice', KEY)).map((m) => m.id)).toEqual(['chat-model']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
