import { describe, expect, it } from 'vitest';
import { MAX_INLINE_CHARS, MAX_TABLE_CELLS, MAX_TABLE_COLUMNS, parseAnswer, parseInline, plainText } from './answerText';

const kinds = (line: string) => parseInline(line).map((part) => `${part.kind}:${part.text}`);

describe('parseInline', () => {
  it('keeps maths left to right inside Hebrew text, and leaves the full stop with the sentence', () => {
    expect(kinds('נהפוך את 3/4 לשמיניות: 3/4 = 6/8.')).toEqual(['text:נהפוך את ', 'ltr:3/4', 'text: לשמיניות: ', 'ltr:3/4 = 6/8', 'text:.']);
    expect(kinds('7 ÷ 8 = 0.875')).toEqual(['ltr:7 ÷ 8 = 0.875']);
    expect(kinds('2x + 3 = 7')).toEqual(['ltr:2x + 3 = 7']);
    expect(kinds('x = 5 וגם a + b = c')).toEqual(['ltr:x = 5', 'text: וגם ', 'ltr:a + b = c']);
  });

  it('keeps a number with a sign or a unit together', () => {
    expect(kinds('הטמפרטורה היא -5 מעלות, או 23 °F, מרחק 12 km')).toEqual(['text:הטמפרטורה היא ', 'ltr:-5', 'text: מעלות, או ', 'ltr:23 °F', 'text:, מרחק ', 'ltr:12 km']);
    expect(kinds('כלומר 87.5%.')).toEqual(['text:כלומר ', 'ltr:87.5%', 'text:.']);
  });

  it('reads a hyphen after a Hebrew prefix as part of the word, not as a minus', () => {
    expect(kinds('עכשיו חסרי מ-14:20 עוד 5 שעות.')).toEqual(['text:עכשיו חסרי מ-14:20 עוד 5 שעות.']);
    expect(kinds('נוסיף ל-9:20:')).toEqual(['text:נוסיף ל-9:20:']);
    expect(kinds('ב-15:00 וגם ש-14:20')).toEqual(['text:ב-15:00 וגם ש-14:20']);
    expect(kinds('נסענו ל-12 km')).toEqual(['text:נסענו ל-', 'ltr:12 km']);
    expect(kinds('נוסיף ל-9 + 3 = 12')).toEqual(['text:נוסיף ל-', 'ltr:9 + 3 = 12']);
    expect(kinds('בערך ב-+3')).toEqual(['text:בערך ב-', 'ltr:+3']);
  });

  it('still keeps a real minus after a space with its number', () => {
    expect(kinds('פחות -5 מעלות')).toEqual(['text:פחות ', 'ltr:-5', 'text: מעלות']);
    expect(kinds('~~מ-14:20~~')).toEqual(['strike:מ-14:20']);
  });

  it('leaves plain numbers in a sentence alone', () => {
    expect(kinds('בשנת 2026 היו 3 חתולים')).toEqual(['text:בשנת 2026 היו 3 חתולים']);
  });

  it('marks bold and code, and a bare address as a link without the sentence\'s full stop', () => {
    expect(kinds('התשובה היא **7/8**, נכון?')).toEqual(['text:התשובה היא ', 'bold:7/8', 'text:, נכון?']);
    expect(kinds('ראי https://example.com/a?b=1. וגם `print(1)`')).toEqual(['text:ראי ', 'link:https://example.com/a?b=1', 'text:. וגם ', 'code:print(1)']);
  });

  it('marks text between "~~" as struck through, and leaves a single "~" alone', () => {
    expect(kinds('How can I add ~~skills~~ skill support')).toEqual(['text:How can I add ', 'strike:skills', 'text: skill support']);
    expect(kinds('בערך ~5 דקות')).toEqual(['text:בערך ~5 דקות']);
  });

  it('keeps maths and links inside struck text in their own direction', () => {
    expect(parseInline('התשובה ~~3 - 5 = 8~~ 3 - 5 = -2')).toEqual([
      { kind: 'text', text: 'התשובה ' },
      { kind: 'strike', text: '3 - 5 = 8', parts: [{ kind: 'ltr', text: '3 - 5 = 8' }] },
      { kind: 'text', text: ' ' },
      { kind: 'ltr', text: '3 - 5 = -2' },
    ]);
    expect(parseInline('~~ראי https://a.com/x~~')[0]).toEqual({
      kind: 'strike',
      text: 'ראי https://a.com/x',
      parts: [{ kind: 'text', text: 'ראי ' }, { kind: 'link', text: 'https://a.com/x', url: 'https://a.com/x' }],
    });
  });

  it('strikes nothing when "~~" has a space just inside it', () => {
    expect(kinds('a ~~ b ~~ c')).toEqual(['text:a ~~ b ~~ c']);
    expect(kinds('~~a b~~')).toEqual(['strike:a b']);
  });

  it('reads a markdown link as its label and its address', () => {
    expect(parseInline('לחצי [כאן לחיפוש](https://www.google.com/search?q=x+y) עכשיו')).toEqual([
      { kind: 'text', text: 'לחצי ' },
      { kind: 'link', text: 'כאן לחיפוש', url: 'https://www.google.com/search?q=x+y' },
      { kind: 'text', text: ' עכשיו' },
    ]);
  });

  it('leaves a closing bracket the address did not open with the sentence, and keeps one it did', () => {
    expect(kinds('(ראי https://a.com/x).')).toEqual(['text:(ראי ', 'link:https://a.com/x', 'text:).']);
    expect(kinds('https://en.wikipedia.org/wiki/Cat_(disambiguation)')).toEqual(['link:https://en.wikipedia.org/wiki/Cat_(disambiguation)']);
    expect(kinds('https://')).toEqual(['text:https://']);
    expect(kinds('(https://a.com/w_(x)).')).toEqual(['text:(', 'link:https://a.com/w_(x)', 'text:).']);
  });

  it('keeps a pair of brackets inside a markdown link\'s address', () => {
    expect(parseInline('[חתול](https://en.wikipedia.org/wiki/Cat_(x))')).toEqual([{ kind: 'link', text: 'חתול', url: 'https://en.wikipedia.org/wiki/Cat_(x)' }]);
  });

  it('leaves the marks that end a sentence or a quote, and markdown stars, out of a bare address', () => {
    for (const end of [';', ':', '!', '?', "'", '"', '**', '\u05F4', '?!']) {
      expect(kinds(`https://a.com/x${end}`)).toEqual(['link:https://a.com/x', `text:${end}`]);
    }
  });

  it('gives back text it has nothing to say about, also when it is empty', () => {
    expect(kinds('שלום, מה נשמע?')).toEqual(['text:שלום, מה נשמע?']);
    expect(kinds('')).toEqual([]);
  });

  it('never produces HTML: tags in an answer stay text', () => {
    expect(kinds('<img src=x onerror=alert(1)>')).toEqual(['text:<img src=x onerror=alert(1)>']);
  });

  it('does not take a letter inside a word for maths', () => {
    expect(kinds('src=x and max=5')).toEqual(['text:src=x and max=5']);
    expect(kinds('x = 5')).toEqual(['ltr:x = 5']);
  });
});

describe('parseAnswer', () => {
  it('splits an answer into headings, lines, list items and code blocks', () => {
    const blocks = parseAnswer('# כותרת\n\nשורה\n- פריט\n```python\nprint(1)\nx = 2\n```\nסוף');
    expect(blocks).toEqual([
      { kind: 'line', heading: true, parts: [{ kind: 'text', text: 'כותרת' }] },
      { kind: 'line', heading: false, parts: [{ kind: 'text', text: 'שורה' }] },
      { kind: 'line', heading: false, parts: [{ kind: 'text', text: '• פריט' }] },
      { kind: 'code', text: 'print(1)\nx = 2' },
      { kind: 'line', heading: false, parts: [{ kind: 'text', text: 'סוף' }] },
    ]);
  });

  it('shows a code block that is still being written', () => {
    expect(parseAnswer('הנה:\n```\nprint(1)')).toEqual([
      { kind: 'line', heading: false, parts: [{ kind: 'text', text: 'הנה:' }] },
      { kind: 'code', text: 'print(1)' },
    ]);
  });

  it('is empty for an empty answer', () => {
    expect(parseAnswer('')).toEqual([]);
    expect(parseAnswer('  \n \n')).toEqual([]);
  });
});

describe('a hostile or broken answer', () => {
  it('is parsed quickly however long its runs of digits, brackets or commas are', () => {
    const started = performance.now();
    for (const line of ['1'.repeat(200_000), '('.repeat(200_000), '1.'.repeat(100_000), `http://a${','.repeat(200_000)}`, `${'1'.repeat(MAX_INLINE_CHARS - 1)}x`]) {
      parseAnswer(line);
    }
    // Many lines just under the limit, as a long answer re-parsed while it is written.
    const many = Array.from({ length: 100 }, (_, i) => `${i} ${'9'.repeat(MAX_INLINE_CHARS - 10)}`).join('\n');
    parseAnswer(many);
    parseAnswer(`${many}\nעוד שורה`);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it('shows a line that is too long as plain text', () => {
    const long = `3 + 5 = 8 ${'א'.repeat(MAX_INLINE_CHARS)}`;
    expect(parseInline(long)).toEqual([{ kind: 'text', text: long }]);
  });

  it('removes hidden characters that reverse or hide text, on screen and in what is copied', () => {
    const tricky = 'בטוח\u202Eלא\u202C \u200Bלגמרי\u2066!\u2069\uFEFF';
    expect(parseAnswer(tricky)).toEqual([{ kind: 'line', heading: false, parts: [{ kind: 'text', text: 'בטוחלא לגמרי!' }] }]);
    expect(plainText(tricky)).toBe('בטוחלא לגמרי!');
    // An emoji made of joined parts stays whole.
    expect(plainText('כל הכבוד 👩\u200D🚀')).toBe('כל הכבוד 👩\u200D🚀');
  });
});

describe('plainText', () => {
  it('copies a labelled link with its address', () => {
    expect(plainText('ראי [כאן](https://a.com/x) ו-https://b.com')).toBe('ראי כאן (https://a.com/x) ו-https://b.com');
    expect(plainText('המחיר ~~50 ₪~~ 40 ₪, ~~ראי [כאן](https://a.com/x)~~')).toBe('המחיר ~~50 ₪~~ 40 ₪, ~~ראי כאן (https://a.com/x)~~');
  });

  it('is the answer without the markdown signs, for copying', () => {
    expect(plainText('**מודגש** ו`קוד`\n```\nx=1\n```\n## כותרת')).toBe('מודגש וקוד\nx=1\nכותרת');
  });
});

describe('tables', () => {
  const cells = (row: ReturnType<typeof parseInline>[]) => row.map((cell) => cell.map((part) => part.text).join(''));
  /** The answer's first block, which the test expects to be a table. */
  const firstTable = (text: string) => {
    const [block] = parseAnswer(text);
    if (block.kind !== 'table') throw new Error(`a ${block.kind}, not a table`);
    return block;
  };

  it('reads a markdown table as a header and rows, filling a short row and cutting a long one', () => {
    const table = firstTable('| Aspect | Web Chat | Harness |\n|---|:--|---:|\n| Access | Browser UI | API calls |\n| Short | only |\n| a | b | c | extra |');
    expect(cells(table.head)).toEqual(['Aspect', 'Web Chat', 'Harness']);
    expect(table.rows.map(cells)).toEqual([
      ['Access', 'Browser UI', 'API calls'],
      ['Short', 'only', ''],
      ['a', 'b', 'c'],
    ]);
  });

  it('keeps bold, maths and code inside a cell, and an escaped "|" inside its cell, in code too', () => {
    const table = firstTable('a | b\n--|--\n**x** | 3 + 5 = 8\n`a\\|b` | c \\| d');
    expect(table.rows[0][0]).toEqual([{ kind: 'bold', text: 'x' }]);
    expect(table.rows[0][1]).toEqual([{ kind: 'ltr', text: '3 + 5 = 8' }]);
    expect(table.rows[1].map((cell) => cell.map((part) => `${part.kind}:${part.text}`))).toEqual([['code:a|b'], ['text:c | d']]);
  });

  it('ends a table at a blank line or a line with no "|", and needs its rule line', () => {
    expect(parseAnswer('| a | b |\n|---|---|\n| 1 | 2 |\n\nאחרי').map((block) => block.kind)).toEqual(['table', 'line']);
    expect(parseAnswer('| a | b |\n|---|---|\n| 1 | 2 |\nאחרי').map((block) => block.kind)).toEqual(['table', 'line']);
    // Still being written: the rule line hasn't arrived, or doesn't match the header.
    expect(parseAnswer('| a | b |').map((block) => block.kind)).toEqual(['line']);
    expect(parseAnswer('| a | b |\n|---|').map((block) => block.kind)).toEqual(['line', 'line']);
    expect(parseAnswer('a\n---').map((block) => block.kind)).toEqual(['line', 'line']);
    expect(parseAnswer('| a |\n|---|')[0].kind).toBe('table');
  });

  it('never lets a lone "`" join cells, and keeps a trailing "\\|" in its cell', () => {
    const table = firstTable("| it`s | b |\n|---|---|\n| don`t | x \\|");
    expect(cells(table.head)).toEqual(['it`s', 'b']);
    expect(table.rows.map(cells)).toEqual([['don`t', 'x |']]);
  });

  it('ends a table at a heading, a list item, a quote or a code block, even with a "|" in it', () => {
    const table = '| a | b |\n|---|---|\n| 1 | 2 |\n';
    for (const after of ['## x | y', '- x | y', '1. x | y', '> x | y']) {
      expect(parseAnswer(table + after).map((block) => block.kind)).toEqual(['table', 'line']);
    }
    expect(parseAnswer(table + '```\nx | y\n```').map((block) => block.kind)).toEqual(['table', 'code']);
    // A list item or heading with a "|" is not a table's header either.
    expect(parseAnswer('- a | b\n|---|---|')[0].kind).toBe('line');
  });

  it('ends a table at a row longer than a line may be, and refuses a header or rule line that long', () => {
    const long = `| ${'x'.repeat(MAX_INLINE_CHARS)} |`;
    expect(parseAnswer(`| a |\n|---|\n${long}`).map((block) => block.kind)).toEqual(['table', 'line']);
    expect(parseAnswer(`${long}\n|---|`).map((block) => block.kind)).toEqual(['line', 'line']);
    expect(parseAnswer(`| a |\n|${'-'.repeat(MAX_INLINE_CHARS)}|`).map((block) => block.kind)).toEqual(['line', 'line']);
  });

  it('reads a table right to left by the first letter of its header, not by maths, code, "×" or "÷"', () => {
    const dir = (text: string) => firstTable(text).dir;
    expect(dir('| נושא | Answer |\n|---|---|')).toBe('rtl');
    expect(dir('| Aspect | תשובה |\n|---|---|')).toBe('ltr');
    expect(dir('| Él | x |\n|---|---|')).toBe('ltr');
    expect(dir('| 2x + 1 | `code` | מה |\n|---|---|---|')).toBe('rtl');
    expect(dir('| × | חלוקה |\n|---|---|')).toBe('rtl');
    expect(dir('| ÷ | ת |\n|---|---|')).toBe('rtl');
    // Arabic digits set no direction, so the "x" after them does.
    expect(dir('| ١٢ | x |\n|---|---|')).toBe('ltr');
    // A header with no letters: right to left, and it stays so when rows with letters arrive.
    expect(dir('| 1 | 2 |\n|---|---|\n| x | y |')).toBe('rtl');
  });

  it('ends a table without outer "|" at a row that starts like a list item, as GitHub does', () => {
    expect(parseAnswer('סימן | שם\n--|--\n+ | חיבור').map((block) => block.kind)).toEqual(['table', 'line']);
  });

  it('keeps a table a model loops on small: too many columns is text, a long table goes on under the same header', () => {
    const wide = Array.from({ length: MAX_TABLE_COLUMNS + 1 }, () => 'a').join(' | ');
    const wideRule = Array.from({ length: MAX_TABLE_COLUMNS + 1 }, () => '-').join('|');
    expect(parseAnswer(`${wide}\n${wideRule}`).map((block) => block.kind)).toEqual(['line', 'line']);
    const header = Array.from({ length: 10 }, () => 'h').join(' | ');
    const rule = Array.from({ length: 10 }, () => '-').join('|');
    const row = Array.from({ length: 10 }, () => 'r').join(' | ');
    const long = parseAnswer(`${header}\n${rule}\n${`${row}\n`.repeat(250)}אחרי`);
    // 1,000 cells of 10 columns is 100 rows, one of them the header: 99 rows a block.
    expect(MAX_TABLE_CELLS / 10 - 1).toBe(99);
    expect(long.map((block) => (block.kind === 'table' ? block.rows.length : block.kind))).toEqual([99, 99, 52, 'line']);
    const [first, ...rest] = long.slice(0, 3);
    for (const block of rest) {
      // The same header and direction as the first block.
      expect(block.kind === 'table' && first.kind === 'table' && block.head === first.head && block.dir === first.dir).toBe(true);
    }
  });

  it('parses a table with many columns, again and again as an answer streams, as fast as one column of the same size', () => {
    // Rows near the longest a line may be: 20 cells of about 100 characters, or one of about 2,000.
    const table = (columns: number, width: number) => {
      const row = '|' + Array.from({ length: columns }, () => ` ${'x'.repeat(width)} `).join('|') + '|';
      return `${row}\n|${'-|'.repeat(columns)}\n${`${row}\n`.repeat(50)}`;
    };
    // The fastest of a few runs, so a pause of the machine running the tests doesn't count.
    const stream = (text: string) => {
      let fastest = Infinity;
      for (let run = 0; run < 3; run++) {
        const started = performance.now();
        for (let piece = 1_000; piece <= text.length; piece += 1_000) parseAnswer(text.slice(0, piece));
        fastest = Math.min(fastest, performance.now() - started);
      }
      return fastest;
    };
    // Both run the same code, so a slow machine or coverage slows both alike: they take about
    // as long, while splitting each row once per column made the wide one many times as slow.
    const narrow = stream(table(1, 1_995));
    const wide = stream(table(MAX_TABLE_COLUMNS, 95));
    expect(wide).toBeLessThan(4 * Math.max(narrow, 1));
    // And neither may come near freezing the phone, even on a slow machine with coverage on.
    expect(wide).toBeLessThan(5_000);
  });

  it('copies a table as rows of cells, with the header of a long one only once', () => {
    expect(plainText('| a | **b** |\n|---|---|\n| 1 | 2 |')).toBe('a | b\n1 | 2');
    const rows = Array.from({ length: 502 }, (_, i) => `| ${i} | x |`);
    expect(plainText(`| a | b |\n|---|---|\n${rows.join('\n')}`).split('\n')).toEqual(['a | b', ...rows.map((_, i) => `${i} | x`)]);
    // Two tables one after another, each with its own header, keep both.
    expect(plainText('| a |\n|---|\n| 1 |\n\n| a |\n|---|\n| 2 |')).toBe('a\n1\na\n2');
  });

  it('removes hidden direction characters before it looks for a table', () => {
    const table = firstTable('|\u202E a\u200F |\u2066 b |\n|-\u200B--|---|\n| 1\u202D | 2 |');
    expect(cells(table.head)).toEqual(['a', 'b']);
    expect(table.rows.map(cells)).toEqual([['1', '2']]);
  });
});
