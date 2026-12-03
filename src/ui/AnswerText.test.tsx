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
  });
});
