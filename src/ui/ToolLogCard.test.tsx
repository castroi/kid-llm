import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { LoggedToolCall } from '../storage/toolLog';
import { fakeParent } from '../test/fakeParent';
import { ToolLogCard } from './ToolLogCard';

const CALL: LoggedToolCall = { id: 'a', at: 1_700_000_000_000, server: 'https://transit.foondy.uk/mcp', name: 'geocode', sent: '{"query":"חיפה"}', parentUse: false, outcome: 'answered', result: 'Haifa 32.8', resultChars: 10 };

describe('the record of tool calls in the parent area', () => {
  it('shows each call: the tool, the server, who used the app, what was sent and what came back', () => {
    const { parent } = fakeParent({ toolLog: [{ ...CALL, id: 'b', name: 'directions', outcome: 'stopped', parentUse: true, result: undefined, resultChars: undefined }, CALL] });
    render(<ToolLogCard parent={parent} />);
    expect(screen.getByText(/הקריאות שנרשמו \(2\)/)).toBeInTheDocument();
    const entry = (name: string) => within(screen.getByText(name).closest('details') as HTMLElement);
    expect(entry('geocode').getByText('{"query":"חיפה"}')).toBeInTheDocument();
    expect(entry('geocode').getByText('Haifa 32.8')).toBeInTheDocument();
    expect(entry('geocode').getByText('https://transit.foondy.uk/mcp')).toBeInTheDocument();
    expect(entry('geocode').getByText('הילדה')).toBeInTheDocument();
    expect(entry('geocode').queryByText(/התווים הראשונים/)).toBeNull();
    expect(entry('directions').getByText(/נעצרה אחרי שנשלחה/)).toBeInTheDocument();
    expect(entry('directions').getByText('הורים')).toBeInTheDocument();
    expect(entry('directions').queryByText('מה חזר')).toBeNull();
  });

  it('says when only the start of a result is kept, and when nothing was recorded', () => {
    const { unmount } = render(<ToolLogCard parent={fakeParent({ toolLog: [{ ...CALL, resultChars: 9_000 }] }).parent} />);
    expect(screen.getByText('נשמרו 10 התווים הראשונים מתוך 9,000.')).toBeInTheDocument();
    unmount();
    render(<ToolLogCard parent={fakeParent().parent} />);
    expect(screen.getByText('עוד לא נרשמו קריאות.')).toBeInTheDocument();
  });
});
