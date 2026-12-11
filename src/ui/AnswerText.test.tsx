import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AnswerText } from './AnswerText';

describe('AnswerText', () => {
  it('shows a markdown table as a table, with its header, its rows and the marks inside cells', () => {
    render(<AnswerText text={'## השוואה\n| Aspect | Web Chat |\n|---|---|\n| Access | **Browser** UI |\n| Sum | 3 + 5 = 8 |'} />);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Aspect', 'Web Chat']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent))).toEqual([
      ['Access', 'Browser UI'],
      ['Sum', '3 + 5 = 8'],
    ]);
    expect(within(rows[0]).getByText('Browser').tagName).toBe('STRONG');
    expect(within(rows[1]).getByText('3 + 5 = 8').closest('bdi')).toHaveAttribute('dir', 'ltr');
    expect(table.textContent).not.toContain('|');
    expect(table).toHaveAttribute('dir', 'ltr');
    expect(screen.getByRole('region', { name: 'טבלה' })).toHaveAttribute('tabindex', '0');
  });

  it('shows struck text crossed out without its tildes, with maths inside it left to right, in a line and in a cell', () => {
    render(<AnswerText text={'התשובה ~~3 - 5 = 8~~ 3 - 5 = -2\n| שלב | תוצאה |\n|---|---|\n| ~~טעות~~ | 7 |'} />);
    const struck = screen.getByText('3 - 5 = 8');
    expect(struck.closest('bdi')).toHaveAttribute('dir', 'ltr');
    expect(struck.closest('del')).not.toBeNull();
    expect(within(screen.getByRole('table')).getByText('טעות').tagName).toBe('DEL');
    expect(document.body.textContent).not.toContain('~');
  });

  it('gives a Hebrew table its direction, and shows only a header while the rows are still being written', () => {
    render(<AnswerText text={'| נושא | תשובה |\n|---|---|'} />);
    const table = screen.getByRole('table');
    expect(table).toHaveAttribute('dir', 'rtl');
    expect(within(table).getAllByRole('columnheader')).toHaveLength(2);
    expect(table.querySelector('tbody')).toBeNull();
  });

  it('lets every cell read in its own direction, so "C++" keeps its order in a Hebrew table', () => {
    render(<AnswerText text={'| שפה | שנה |\n|---|---|\n| C++ | 1985 |'} />);
    const table = screen.getByRole('table');
    expect(table).toHaveAttribute('dir', 'rtl');
    for (const cell of [...within(table).getAllByRole('columnheader'), ...within(table).getAllByRole('cell')]) {
      expect(cell).toHaveAttribute('dir', 'auto');
    }
  });

  it('shows a long table as tables one after another, each with the header and the same direction', () => {
    // 1,000 cells at most: with 2 columns, 499 rows and the header.
    const rows = Array.from({ length: 502 }, (_, i) => `| ${i} | x |`).join('\n');
    render(<AnswerText text={`| מספר | ערך |\n|---|---|\n${rows}`} />);
    const tables = screen.getAllByRole('table');
    expect(tables).toHaveLength(2);
    for (const table of tables) {
      expect(table).toHaveAttribute('dir', 'rtl');
      expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['מספר', 'ערך']);
    }
    expect(tables.map((table) => within(table).getAllByRole('row').length - 1)).toEqual([499, 3]);
  });

  it('leaves an address in a cell as text for her, and makes it a link by its site only in a parent\'s own use', () => {
    const text = '| site |\n|---|\n| [here](https://example.com/a) |';
    const { unmount } = render(<AnswerText text={text} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('cell').textContent).toBe('here https://example.com/a');
    unmount();
    render(<AnswerText text={text} links />);
    const link = within(screen.getByRole('cell')).getByRole('link');
    expect(link).toHaveAttribute('href', 'https://example.com/a');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link.textContent).toBe('example.com');
  });

  it("in a parent's own use, hides a cell's label that names another site, and leaves an address with a user name as text", () => {
    render(<AnswerText text={'| site |\n|---|\n| [google.com](https://evil.example/x) |\n| https://google.com\\|@evil.example |'} links />);
    const [named, userName] = screen.getAllByRole('cell');
    // Shown only by the site it goes to.
    expect(named.textContent).toBe('evil.example');
    expect(within(named).getByRole('link')).toHaveAttribute('href', 'https://evil.example/x');
    // "\\|" is a "|" in the cell, so the address has a user name: it is never a link.
    expect(within(userName).queryByRole('link')).toBeNull();
    expect(userName.textContent).toBe('https://google.com|@evil.example');
  });
});
