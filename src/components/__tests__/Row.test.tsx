import { fireEvent, render, screen } from '@testing-library/react';
import { Row } from '../Row';
import { Player } from '../../lib/player';
import { loadRatingHistory } from '../../lib/ratingHistory';

jest.mock('../Characters', () => ({
  Characters: () => <div data-testid="characters" />,
}));

// Keep the real ratingSeries, but stub the network fetch.
jest.mock('../../lib/ratingHistory', () => ({
  ...jest.requireActual('../../lib/ratingHistory'),
  loadRatingHistory: jest.fn(),
}));
const loadRatingHistoryMock = loadRatingHistory as jest.Mock;

const basePlayer = (overrides: Partial<Player> = {}): Player => ({
  displayName: 'TestPlayer',
  connectCode: { code: 'TEST#123' },
  rankedNetplayProfile: {
    ratingOrdinal: 1000,
    ratingUpdateCount: 15,
    wins: 10,
    losses: 5,
    rank: 3,
    dailyGlobalPlacement: null,
    dailyRegionalPlacement: null,
    characters: [{ character: 'FOX', gameCount: 15 }],
  },
  ...overrides,
});

const renderRow = (player: Player) => render(
  <table>
    <tbody>
      <Row player={player} />
    </tbody>
  </table>,
);

describe('Row', () => {
  it('shows the rank number, name, connect code, and rank tier for an active player', () => {
    renderRow(basePlayer());
    expect(screen.getByText('#3')).toBeInTheDocument();
    expect(screen.getByText('TestPlayer')).toBeInTheDocument();
    expect(screen.getByText('TEST#123')).toBeInTheDocument();
    expect(screen.getByText('Bronze III')).toBeInTheDocument();
  });

  it('links the player name to their Slippi profile, opening in a new tab', () => {
    renderRow(basePlayer());
    const link = screen.getByText('TestPlayer').closest('a');
    expect(link).toHaveAttribute('href', 'https://slippi.gg/user/test-123');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });

  it('shows win/loss counts with distinct styling', () => {
    renderRow(basePlayer());
    expect(screen.getByText('10')).toHaveClass('text-green-500');
    expect(screen.getByText('5')).toHaveClass('text-red-500');
  });

  it('does not show a rank number for a player with no ranked games', () => {
    const player = basePlayer({
      rankedNetplayProfile: {
        ratingOrdinal: 0,
        ratingUpdateCount: 0,
        wins: 0,
        losses: 0,
        dailyGlobalPlacement: null,
        dailyRegionalPlacement: null,
        characters: [],
      },
    });
    renderRow(player);
    expect(screen.queryByText(/^#/)).not.toBeInTheDocument();
    expect(screen.getByText('None')).toBeInTheDocument();
  });

  it('shows a rank-improvement arrow when the rank number decreased', () => {
    const player = basePlayer({
      oldRankedNetplayProfile: { rank: 5, ratingOrdinal: 1000 },
    });
    renderRow(player);
    expect(screen.getByText('▲', { exact: false })).toHaveTextContent('▲ 2');
  });

  it('shows a rank-drop arrow when the rank number increased', () => {
    const player = basePlayer({
      rankedNetplayProfile: { ...basePlayer().rankedNetplayProfile, rank: 8 },
      oldRankedNetplayProfile: { rank: 5, ratingOrdinal: 1000 },
    });
    renderRow(player);
    expect(screen.getByText('▼', { exact: false })).toHaveTextContent('▼ 3');
  });

  it('shows a rating gain indicator with the correct value', () => {
    const player = basePlayer({
      oldRankedNetplayProfile: { rank: 3, ratingOrdinal: 950 },
    });
    renderRow(player);
    expect(screen.getByText('+50')).toBeInTheDocument();
  });

  it('shows a rating loss indicator with the correct value', () => {
    const player = basePlayer({
      oldRankedNetplayProfile: { rank: 3, ratingOrdinal: 1080 },
    });
    renderRow(player);
    expect(screen.getByText('-80')).toBeInTheDocument();
  });

  it.each([
    ['gain', 2046.67, 2067.5, '2067', '+21'],
    ['loss', 2448.83, 2421.67, '2421', '-27'],
  ])('shows a %s that matches the whole ratings on the page', (_, before, now, rating, change) => {
    renderRow(basePlayer({
      rankedNetplayProfile: { ...basePlayer().rankedNetplayProfile, ratingOrdinal: now },
      oldRankedNetplayProfile: { rank: 3, ratingOrdinal: before },
    }));
    expect(screen.getByText(change).parentElement).toHaveTextContent(`${rating}${change}`);
  });

  it('shows no rating change when the whole rating has not moved', () => {
    renderRow(basePlayer({
      rankedNetplayProfile: { ...basePlayer().rankedNetplayProfile, ratingOrdinal: 1500.2 },
      oldRankedNetplayProfile: { rank: 3, ratingOrdinal: 1500.6 },
    }));
    expect(screen.getByText('1500')).toHaveTextContent(/^1500$/);
  });

  it('does not show change indicators when there is no previous snapshot', () => {
    renderRow(basePlayer());
    expect(screen.queryByText('▲', { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText('▼', { exact: false })).not.toBeInTheDocument();
  });

  it('shows no change indicators when the old snapshot has no rank', () => {
    // A null old rank means the player hadn't played any sets yet when
    // today's snapshot was taken, so its rating is Slippi's 1100
    // placeholder and the difference isn't a real gain or loss.
    const player = basePlayer({
      rankedNetplayProfile: { ...basePlayer().rankedNetplayProfile, ratingOrdinal: 1590 },
      oldRankedNetplayProfile: { rank: null, ratingOrdinal: 1100 },
    });
    renderRow(player);
    expect(screen.queryByText('▲', { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText('▼', { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText('+490')).not.toBeInTheDocument();
  });

  it('flags a low set count as still settling', () => {
    const player = basePlayer({
      rankedNetplayProfile: { ...basePlayer().rankedNetplayProfile, ratingUpdateCount: 4 },
    });
    renderRow(player);
    expect(screen.getByText('Rating still settling (4 sets)')).toBeInTheDocument();
  });

  it('does not flag a player with an established set count', () => {
    renderRow(basePlayer());
    expect(screen.queryByText(/still settling/)).not.toBeInTheDocument();
  });

  it('does not flag an unranked player even with a low count', () => {
    const player = basePlayer({
      rankedNetplayProfile: {
        ratingOrdinal: 0,
        ratingUpdateCount: 0,
        wins: 0,
        losses: 0,
        dailyGlobalPlacement: null,
        dailyRegionalPlacement: null,
        characters: [],
      },
    });
    renderRow(player);
    expect(screen.queryByText(/still settling/)).not.toBeInTheDocument();
  });
});

describe('Row rating history', () => {
  const history = {
    dates: ['2026-12-01', '2026-12-15'],
    players: { 'TEST#123': { rating: [900, 950], rank: [5, 4] } },
  };

  beforeEach(() => {
    loadRatingHistoryMock.mockReset();
  });

  it('opens a chart panel under the row and fetches history on first open', async () => {
    loadRatingHistoryMock.mockResolvedValue(history);
    renderRow(basePlayer());

    const button = screen.getByRole('button', { name: 'Show rating history for TestPlayer' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(button);

    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Loading rating history...')).toBeInTheDocument();
    // 900 on Dec 1 -> the live 1000 rating from basePlayer
    expect(await screen.findByRole('img', { name: /rating went from/ })).toHaveAccessibleName(
      "TestPlayer's rating went from 900 on Dec 1 to 1000 now.",
    );
  });

  it('closes again, and reopening reuses the data already loaded', async () => {
    loadRatingHistoryMock.mockResolvedValue(history);
    renderRow(basePlayer());
    const button = screen.getByRole('button', { name: /rating history/ });

    // The rank icon is also an <img>, so pick out the chart by its name.
    const chart = { name: /rating went from/ };
    fireEvent.click(button);
    await screen.findByRole('img', chart);
    fireEvent.click(button);
    expect(screen.queryByRole('img', chart)).not.toBeInTheDocument();
    fireEvent.click(button);

    expect(screen.getByRole('img', chart)).toBeInTheDocument();
    expect(loadRatingHistoryMock).toHaveBeenCalledTimes(1);
  });

  it('shows an error message if the history fails to load', async () => {
    loadRatingHistoryMock.mockRejectedValue(new Error('404'));
    renderRow(basePlayer());

    fireEvent.click(screen.getByRole('button', { name: /rating history/ }));

    expect(await screen.findByText(/Couldn't load rating history/)).toBeInTheDocument();
  });

  it('has no history button for a player with no ranked games', () => {
    renderRow(basePlayer({
      rankedNetplayProfile: {
        ratingOrdinal: 0,
        ratingUpdateCount: 0,
        wins: 0,
        losses: 0,
        dailyGlobalPlacement: null,
        dailyRegionalPlacement: null,
        characters: [],
      },
    }));
    expect(screen.queryByRole('button', { name: /rating history/ })).not.toBeInTheDocument();
  });
});
