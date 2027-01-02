import { render, screen, fireEvent } from '@testing-library/react';
import { Characters } from '../Characters';
import { Player, CharacterStats } from '../../lib/player';

jest.mock('../Character', () => ({
  Character: ({ stats }: { stats: CharacterStats }) => (
    <div data-testid="character">{stats.character}</div>
  ),
}));

jest.mock('../../lib/useMediaQuery', () => ({
  useMediaQuery: jest.fn(() => true),
}));

const makePlayer = (characters: CharacterStats[]): Player => ({
  displayName: 'TestPlayer',
  connectCode: { code: 'TEST#123' },
  rankedNetplayProfile: {
    ratingOrdinal: 1000,
    ratingUpdateCount: 10,
    wins: 5,
    losses: 5,
    dailyGlobalPlacement: null,
    dailyRegionalPlacement: null,
    characters,
  },
});

const characterList = (count: number): CharacterStats[] => Array.from(
  { length: count },
  (_, i) => ({ character: `CHAR_${i}`, gameCount: count - i }),
);

describe('Characters', () => {
  it('shows all characters when there are few enough not to condense', () => {
    render(<Characters player={makePlayer(characterList(4))} totalGames={10} />);
    expect(screen.getAllByTestId('character')).toHaveLength(4);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('sorts characters by game count descending', () => {
    const shuffled: CharacterStats[] = [
      { character: 'LOW', gameCount: 1 },
      { character: 'HIGH', gameCount: 10 },
      { character: 'MID', gameCount: 5 },
    ];
    render(<Characters player={makePlayer(shuffled)} totalGames={16} />);
    const rendered = screen.getAllByTestId('character').map((el) => el.textContent);
    expect(rendered).toEqual(['HIGH', 'MID', 'LOW']);
  });

  it('condenses to the top 3 with a "+N more" toggle when there are more than 4', () => {
    render(<Characters player={makePlayer(characterList(6))} totalGames={21} />);
    expect(screen.getAllByTestId('character')).toHaveLength(3);
    expect(screen.getByText('+3')).toBeInTheDocument();
    expect(screen.getByText('more')).toBeInTheDocument();
  });

  it('expands to show every character when the toggle is clicked', () => {
    render(<Characters player={makePlayer(characterList(6))} totalGames={21} />);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getAllByTestId('character')).toHaveLength(6);
    expect(screen.getByText('Hide')).toBeInTheDocument();
  });

  it('collapses back to the condensed view when "Hide" is clicked', () => {
    render(<Characters player={makePlayer(characterList(6))} totalGames={21} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(screen.getByText('Hide'));
    expect(screen.getAllByTestId('character')).toHaveLength(3);
  });

  it('uses a real <button> element for the toggle, not a hand-rolled div/role pattern', () => {
    // A real <button> gets correct Enter/Space keyboard activation for
    // free from the browser - no custom onKeyDown handler needed or
    // meaningfully testable through jsdom's fireEvent, which doesn't
    // simulate the browser's native "Enter/Space triggers click" behavior.
    render(<Characters player={makePlayer(characterList(6))} totalGames={21} />);
    expect(screen.getByRole('button').tagName).toBe('BUTTON');
  });

  it('gives the expand/collapse toggle an accessible name describing what it does', () => {
    render(<Characters player={makePlayer(characterList(6))} totalGames={21} />);
    expect(screen.getByRole('button', { name: 'Show all 6 characters' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: 'Show fewer characters' })).toBeInTheDocument();
  });

  it('keeps keyboard focus on the toggle when it is pressed', () => {
    render(<Characters player={makePlayer(characterList(6))} totalGames={21} />);
    screen.getByRole('button').focus();

    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: 'Show fewer characters' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: 'Show all 6 characters' })).toHaveFocus();
  });
});
