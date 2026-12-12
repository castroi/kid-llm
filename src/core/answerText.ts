/**
 * Turns an answer's text into blocks the screen can show safely: no HTML from the model
 * is ever used, only these few kinds. Maths, numbers with a sign or a unit, links and
 * code are marked left-to-right, because inside Hebrew text "3 + 5 = 8" would otherwise
 * be shown in the opposite order.
 */
export type Inline = { kind: 'text' | 'bold' | 'code' | 'ltr'; text: string } | StrikePart | LinkPart;

/**
 * Text the model struck through ("~~3 + 4 = 8~~"). `parts` is its text split again, so maths,
 * numbers with units and links inside it keep their own direction.
 */
export interface StrikePart {
  kind: 'strike';
  text: string;
  parts: Inline[];
}

/**
 * A web address the model wrote: bare, or as a markdown link "[label](address)". `text` is
 * the label (the address itself for a bare one). It becomes something to tap only in a
 * parent's own use (src/ui/AnswerText.tsx); otherwise it is shown as text.
 */
export interface LinkPart {
  kind: 'link';
  text: string;
  url: string;
}

export type Block =
  | { kind: 'code'; text: string }
  | { kind: 'line'; parts: Inline[]; heading: boolean }
  | { kind: 'table'; head: Inline[][]; rows: Inline[][][]; dir: 'rtl' | 'ltr' };

/**
 * A number, a number with a letter ("2x"), or a single letter standing for one ("x").
 * The repeats are bounded (no real number is longer): an unbounded one makes a long run
 * of digits cost time that grows with its square.
 */
const NUMBER = String.raw`[-+]?(?:[\d(][\d.,()]{0,30}[a-zA-Z]?|[a-zA-Z](?![a-zA-Z]))`;
/** "3/4 + 1/8 = 7/8", "7 ÷ 8 = 0.875", "11/11/2026". */
const EXPRESSION = String.raw`${NUMBER}(?:\s*[-+*/÷×=<>^]\s*${NUMBER})+%?`;
/** "-5", "+3", "50%", "12 km", "30°", "23 °F". */
const SIGNED_OR_UNIT = String.raw`[-+]\d[\d.,]{0,30}%?|\d[\d.,]{0,30}\s?(?:%|°[a-zA-Z]?|[a-zA-Z]{1,12}\b)`;
const INLINE = new RegExp(String.raw`\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|~~([^~\s](?:[^~\n]*[^~\s])?)~~|\[([^\]\n]{1,300})\]\((https?:\/\/(?:[^\s()]|\([^\s()]{0,200}\)){1,2000})\)|(https?:\/\/\S+)|(${EXPRESSION}|${SIGNED_OR_UNIT})`, 'g');

/** A Hebrew letter, final forms included (U+05D0–U+05EA). */
const HEBREW_LETTER = /[א-ת]/;

/** What may follow an address without being part of it. */
const ADDRESS_END = ';:!?\'"*\u05F4';

/**
 * A line longer than this is shown as plain text: a second guard on the time the patterns
 * above can take, whatever a model sends.
 */
export const MAX_INLINE_CHARS = 2_000;

/** An answer is parsed again with every piece that arrives; lines already seen cost nothing. */
const seen = new Map<string, Inline[]>();
const MAX_SEEN = 2_000;

/** Forgets the remembered lines, so answer text doesn't stay in memory after its chat is left or deleted. */
export function forgetParsed(): void {
  seen.clear();
}

/** One line's text, split into plain text, bold, struck-through, code and left-to-right runs. */
export function parseInline(line: string): Inline[] {
  if (line.length > MAX_INLINE_CHARS) return [{ kind: 'text', text: line }];
  const known = seen.get(line);
  if (known) return known;
  const parts = splitInline(line);
  if (seen.size >= MAX_SEEN) seen.clear();
  seen.set(line, parts);
  return parts;
}

function splitInline(line: string): Inline[] {
  const parts: Inline[] = [];
  const push = (kind: 'text' | 'bold' | 'code' | 'ltr', text: string) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (kind === 'text' && last?.kind === 'text') last.text += text;
    else parts.push({ kind, text });
  };
  let from = 0;
  // Its own copy: struck text is split again inside this loop, which would move a shared one's place.
  const inline = new RegExp(INLINE.source, 'g');
  for (let match = inline.exec(line); match; match = inline.exec(line)) {
    const [whole, code, bold, strike, label, labelled, link, maths] = match;
    // "מ-14:20", "ל-12 km": a hyphen after a Hebrew letter joins a prefix to the number, it is
    // not a minus. It stays with the word, and what follows it is matched again on its own.
    if (maths !== undefined && /^[-+]/.test(whole) && HEBREW_LETTER.test(line[match.index - 1] ?? '')) {
      inline.lastIndex = match.index + 1;
      continue;
    }
    push('text', line.slice(from, match.index));
    from = match.index + whole.length;
    if (code !== undefined) push('code', code);
    else if (bold !== undefined) push('bold', bold);
    // Holds no "~", so splitting it again can't go deeper than once.
    else if (strike !== undefined) parts.push({ kind: 'strike', text: strike, parts: splitInline(strike) });
    else if (labelled !== undefined) parts.push({ kind: 'link', text: label.trim() || labelled, url: labelled });
    // Part of a word ("src=x"), not maths. Checked here and not with a look-behind in the
    // pattern, which older iPhones (before iOS 16.4) can't read at all.
    else if (maths !== undefined && /[a-zA-Z\d]/.test(line[match.index - 1] ?? '')) push('text', whole);
    else {
      // A sentence's own full stop or comma stays with the sentence, not with the number or link.
      // After an address, so do the other marks that end a sentence or a quote, markdown's
      // stars, and a closing bracket the address didn't open.
      const run = link ?? maths;
      // Brackets still open in the address: a ")" past them closes the sentence's own bracket.
      let open = 0;
      if (link !== undefined) for (const char of run) open += char === '(' ? 1 : char === ')' ? -1 : 0;
      let end = run.length;
      while (end > 0) {
        const char = run[end - 1];
        if (char === ')' && link !== undefined && open < 0) open++;
        else if (!(char === '.' || char === ',' || (link !== undefined && ADDRESS_END.includes(char)))) break;
        end--;
      }
      if (link !== undefined) {
        const url = run.slice(0, end);
        if (url.length > 'https://'.length) parts.push({ kind: 'link', text: url, url });
        else push('text', url);
      } else push('ltr', run.slice(0, end));
      push('text', run.slice(end));
    }
  }
  push('text', line.slice(from));
  return parts;
}

/**
 * Characters nobody sees that change the order text is shown in, or hide inside it:
 * direction overrides and marks, zero-width characters. A model could use them to make
 * a line read differently from what it says; they are removed before anything is shown or copied.
 * The zero-width joiner (U+200D) stays: it changes no direction, and emoji made of several parts need it.
 */
const HIDDEN = /[\u061C\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** A markdown table's second line: "|---|:--:|---|". At least one "|", so a lone "---" is not one. */
const TABLE_RULE = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$|^\|\s*:?-+:?\s*\|$/;

/**
 * A table's size limits. Every cell is parsed again with each piece of the answer that
 * arrives, and is one entry in the remembered lines: a table a model loops on can't
 * freeze the phone or empty that memory. Rows past `MAX_TABLE_CELLS` go on in another
 * table under the same header, so a long table is never shown as raw "|" lines.
 */
export const MAX_TABLE_COLUMNS = 20;
export const MAX_TABLE_CELLS = 1_000;

/**
 * A table row's cells: split on every "|" except "\\|", which is a "|" inside its cell
 * (in `code` too), as GitHub reads tables. A "`" never joins cells.
 */
function tableCells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < row.length; i++) {
    const char = row[i];
    if (char === '\\' && row[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (char === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells;
}

/** A line that starts another kind of block (a heading, a list item, a quote) ends a table. */
const OTHER_BLOCK = /^(?:#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|>|```)/;

/**
 * Hebrew or Arabic letters, and Latin ones: the first of either sets a table's direction.
 * Not "×" and "÷" (U+00D7, U+00F7), nor Arabic digits (U+0660–U+0669, U+06F0–U+06F9).
 */
const STRONG = /([\u0590-\u065F\u066A-\u06EF\u06FA-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF])|([A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F])/;

/**
 * Which way a table reads: by the first letter in its header; right to left when it has
 * none, like the app. Only the header, so a table doesn't turn round while its rows arrive.
 * Worked out here because a table's dir="auto" skips every cell that sets its own direction.
 */
function tableDirection(head: Inline[][]): 'rtl' | 'ltr' {
  for (const cell of head)
    for (const part of cell) {
      // Maths, code and a bare address are shown in their own box, and set no direction.
      if (part.kind === 'ltr' || part.kind === 'code' || (part.kind === 'link' && part.text === part.url)) continue;
      const found = STRONG.exec(part.text);
      if (found) return found[1] ? 'rtl' : 'ltr';
    }
  return 'rtl';
}

/** Whether `line` and `next` start a markdown table: a row of cells, then its rule line. */
function startsTable(line: string, next: string | undefined): boolean {
  if (next === undefined || !line.includes('|') || line.length > MAX_INLINE_CHARS || next.length > MAX_INLINE_CHARS) return false;
  if (OTHER_BLOCK.test(line) || !TABLE_RULE.test(next)) return false;
  const width = tableCells(line).length;
  return width <= MAX_TABLE_COLUMNS && tableCells(next).length === width;
}

/** The whole answer as blocks: code blocks (between ``` lines), tables and lines of text. */
export function parseAnswer(text: string): Block[] {
  const blocks: Block[] = [];
  let code: string[] | null = null;
  const lines = text.replace(HIDDEN, '').split('\n');
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    if (raw.trim().startsWith('```')) {
      if (code) {
        blocks.push({ kind: 'code', text: code.join('\n') });
        code = null;
      } else {
        code = [];
      }
      continue;
    }
    if (code) {
      code.push(raw);
      continue;
    }
    let line = raw.trim();
    if (!line) continue;
    if (startsTable(line, lines[index + 1]?.trim())) {
      const width = tableCells(line).length;
      // Every row gets the header's number of cells: a short row is filled, a long one cut.
      const cellsOf = (row: string) => {
        const cells = tableCells(row);
        return Array.from({ length: width }, (_, i) => parseInline(cells[i] ?? ''));
      };
      const head = cellsOf(line);
      const dir = tableDirection(head);
      const maxRows = Math.max(1, Math.floor(MAX_TABLE_CELLS / width) - 1);
      let rows: Inline[][][] = [];
      index += 2;
      while (index < lines.length) {
        const row = lines[index].trim();
        if (!row.includes('|') || OTHER_BLOCK.test(row) || row.length > MAX_INLINE_CHARS) break;
        if (rows.length === maxRows) {
          blocks.push({ kind: 'table', head, rows, dir });
          rows = [];
        }
        rows.push(cellsOf(row));
        index++;
      }
      index--;
      blocks.push({ kind: 'table', head, rows, dir });
      continue;
    }
    const heading = /^#{1,6}\s+/.test(line);
    if (heading) line = line.replace(/^#{1,6}\s+/, '');
    // A list item keeps its place with a bullet the reader knows.
    line = line.replace(/^[-*]\s+/, '• ');
    blocks.push({ kind: 'line', parts: parseInline(line), heading });
  }
  // Still being written: a code block whose closing line hasn't arrived yet.
  if (code) blocks.push({ kind: 'code', text: code.join('\n') });
  return blocks;
}

/**
 * A part as plain text: a labelled link keeps its address, after the label, and struck text
 * keeps its "~~", so a withdrawn value doesn't read as one that holds.
 */
function partText(part: Inline): string {
  if (part.kind === 'strike') return `~~${part.parts.map(partText).join('')}~~`;
  return part.kind === 'link' && part.text !== part.url ? `${part.text} (${part.url})` : part.text;
}

/** The answer as plain text for "העתקה": without the markdown signs. */
export function plainText(text: string): string {
  return parseAnswer(text)
    .map((block, index, blocks) => {
      if (block.kind === 'code') return block.text;
      if (block.kind === 'line') return block.parts.map(partText).join('');
      const row = (cells: Inline[][]) => cells.map((cell) => cell.map(partText).join('')).join(' | ');
      // A long table goes on in another block under the same header; the copy has it once.
      const previous = blocks[index - 1];
      const continued = previous?.kind === 'table' && previous.head === block.head;
      return (continued ? block.rows : [block.head, ...block.rows]).map(row).join('\n');
    })
    .join('\n');
}
