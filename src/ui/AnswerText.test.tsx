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
    expect(screen.queryByText(/\|/)).toBeNull();
    expect(table).toHaveAttribute('dir', 'ltr');
    expect(screen.getByRole('region', { name: 'טבלה' })).toHaveAttribute('tabindex', '0');
  });

  it('gives a Hebrew table its direction, and shows only a header while the rows are still being written', () => {
    render(<AnswerText text={'| נושא | תשובה |\n|---|---|'} />);
    const table = screen.getByRole('table');
    expect(table).toHaveAttribute('dir', 'rtl');
    expect(within(table).getAllByRole('columnheader')).toHaveLength(2);
    expect(table.querySelector('tbody')).toBeNull();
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
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
});
