import {
  render, screen, waitFor, fireEvent, act,
} from '@testing-library/react';
import HomePage, { EXTRAS_LIMIT_MS, PLAYERS_LIMIT_MS } from '../HomePage';
import { Player } from '../../../../lib/player';

let mockTableShouldThrow = false;

jest.mock('../../../Table', () => ({
  Table: ({ players }: { players: Player[] }) => {
    if (mockTableShouldThrow) {
      throw new Error('Table crashed');
    }
    return <div data-testid="table">{players.map((p) => p.displayName).join(',')}</div>;
  },
}));

jest.mock('../../../../../settings', () => ({
  title: 'Test Leaderboard',
  dataBaseUrl: 'https://example.test/leaderboard',
}));

const makePlayer = (
  name: string,
  code: string,
  rating: number,
  wins: number,
  losses: number,
): Player => ({
  displayName: name,
  connectCode: { code },
  rankedNetplayProfile: {
    ratingOrdinal: rating,
    ratingUpdateCount: wins + losses,
    wins,
    losses,
    dailyGlobalPlacement: null,
    dailyRegionalPlacement: null,
    characters: [],
  },
});

const players = [
  makePlayer('Alpha', 'ALPH#1', 2000, 10, 2),
  makePlayer('Beta', 'BETA#2', 1800, 5, 5),
  makePlayer('Charlie', 'CHAR#3', 1600, 3, 3),
];

const moversData = {
  comparisonDate: '2026-08-01',
  gainers: [{
    code: 'ALPH#1', name: 'Alpha', oldRating: 1900, newRating: 2000, delta: 100,
  }],
  losers: [{
    code: 'CHAR#3', name: 'Charlie', oldRating: 1700, newRating: 1600, delta: -100,
  }],
};

const todayForTest = new Date().toISOString().slice(0, 10);

const mockFetchResponses = (overrides: Record<string, unknown> = {}) => {
  const responses: Record<string, unknown> = {
    '/players.json': players,
    [`/history/${todayForTest}.json`]: [],
    '/timestamp.json': { updated: Date.now() },
    '/weekly-movers.json': moversData,
    ...overrides,
  };
  global.fetch = jest.fn((url: string) => {
    const key = Object.keys(responses).find((suffix) => url.endsWith(suffix));
    if (!key || responses[key] === null) {
      return Promise.resolve({ ok: false });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(responses[key]) });
  }) as unknown as typeof fetch;
};

// "Updated ..." is the last state update in the successful load path, so
// waiting for it (rather than an earlier one, like the table appearing)
// lets every queued state update settle before assertions run.
//
// This component still logs a handful of "not wrapped in act(...)"
// warnings during this suite (harmless - all assertions pass). It comes
// from load()'s setState calls firing after a native-fetch promise chain
// resolves outside of any React-tracked act() scope; several explicit
// flush/act-wrapping strategies were tried and none changed it, so it's
// left as known noise rather than working around it further. See PR/commit
// history for what was tried.
const renderAndWaitForLoad = async () => {
  render(<HomePage />);
  await waitFor(() => expect(screen.getByText(/^Updated /)).toBeInTheDocument());
};

describe('HomePage', () => {
  beforeEach(() => {
    mockFetchResponses();
  });

  afterEach(() => {
    mockTableShouldThrow = false;
  });

  it('shows a loading state before data arrives', () => {
    render(<HomePage />);
    expect(screen.getByText('Loading leaderboard...')).toBeInTheDocument();
  });

  it('keeps the header, updated time, and search box visible when the table crashes', async () => {
    mockTableShouldThrow = true;
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    await renderAndWaitForLoad();

    expect(screen.getByText('Test Leaderboard')).toBeInTheDocument();
    expect(screen.getByText(/^Updated /)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search by tag or name...')).toBeInTheDocument();
    expect(screen.getByText(
      /Something went wrong showing the leaderboard table/,
    )).toBeInTheDocument();
    expect(screen.queryByTestId('table')).not.toBeInTheDocument();

    consoleSpy.mockRestore();
  });

  it('renders the player list and update time after loading', async () => {
    await renderAndWaitForLoad();
    expect(screen.getByTestId('table')).toHaveTextContent('Alpha');
    expect(screen.getByTestId('table')).toHaveTextContent('Beta');
    expect(screen.getByTestId('table')).toHaveTextContent('Charlie');
  });

  it('shows the weekly movers panel when data is available', async () => {
    await renderAndWaitForLoad();
    expect(screen.getByText('Biggest gainers this week')).toBeInTheDocument();
    expect(screen.getByText('Biggest fallers this week')).toBeInTheDocument();
  });

  it('hides the weekly movers panel when no weekly-movers data exists yet', async () => {
    mockFetchResponses({ '/weekly-movers.json': null });
    await renderAndWaitForLoad();
    expect(screen.queryByText('Biggest gainers this week')).not.toBeInTheDocument();
  });

  it('has an accessible name for the search box, not just a placeholder', async () => {
    // Placeholder text isn't reliably exposed as an accessible name to
    // screen readers - this confirms the <label> association actually
    // works, which getByPlaceholderText alone wouldn't catch.
    await renderAndWaitForLoad();
    expect(screen.getByLabelText('Search by tag or name')).toBe(
      screen.getByPlaceholderText('Search by tag or name...'),
    );
  });

  it('filters the visible players by display name', async () => {
    await renderAndWaitForLoad();

    fireEvent.change(screen.getByPlaceholderText('Search by tag or name...'), {
      target: { value: 'beta' },
    });

    expect(screen.getByTestId('table')).toHaveTextContent('Beta');
    expect(screen.getByTestId('table')).not.toHaveTextContent('Alpha');
    expect(screen.getByTestId('table')).not.toHaveTextContent('Charlie');
  });

  it('filters the visible players by connect code', async () => {
    await renderAndWaitForLoad();

    fireEvent.change(screen.getByPlaceholderText('Search by tag or name...'), {
      target: { value: 'char#3' },
    });

    expect(screen.getByTestId('table')).toHaveTextContent('Charlie');
    expect(screen.getByTestId('table')).not.toHaveTextContent('Alpha');
  });

  it('shows a no-match message and hides the table when nothing matches', async () => {
    await renderAndWaitForLoad();

    fireEvent.change(screen.getByPlaceholderText('Search by tag or name...'), {
      target: { value: 'zzz-nope' },
    });

    expect(screen.getByText('No players match "zzz-nope".')).toBeInTheDocument();
    expect(screen.queryByTestId('table')).not.toBeInTheDocument();
  });

  it('clearing the search restores the full list', async () => {
    await renderAndWaitForLoad();

    const input = screen.getByPlaceholderText('Search by tag or name...');
    fireEvent.change(input, { target: { value: 'beta' } });
    fireEvent.change(input, { target: { value: '' } });

    expect(screen.getByTestId('table')).toHaveTextContent('Alpha');
    expect(screen.getByTestId('table')).toHaveTextContent('Beta');
    expect(screen.getByTestId('table')).toHaveTextContent('Charlie');
  });

  it('requests today\'s history snapshot for rank/rating comparisons, not the old previous-run file', async () => {
    await renderAndWaitForLoad();
    const requestedUrls = (global.fetch as jest.Mock).mock.calls.map(([url]) => url);
    expect(requestedUrls.some(
      (url: string) => url.endsWith(`/history/${todayForTest}.json`),
    )).toBe(true);
    expect(requestedUrls.some(
      (url: string) => url.endsWith('/players-previous.json'),
    )).toBe(false);
  });

  it('does not warn about stale data when it was updated recently', async () => {
    await renderAndWaitForLoad();
    expect(screen.queryByText(/haven't updated/)).not.toBeInTheDocument();
  });

  it('warns that rankings may be out of date when the data is over an hour old', async () => {
    mockFetchResponses({ '/timestamp.json': { updated: Date.now() - 2 * 60 * 60 * 1000 } });
    await renderAndWaitForLoad();
    expect(screen.getByText(/haven't updated since 2 hours ago/)).toBeInTheDocument();
  });

  it('shows an error message when the players fetch fails', async () => {
    mockFetchResponses({ '/players.json': null });
    render(<HomePage />);
    await waitFor(() => expect(
      screen.getByText(/Couldn't load leaderboard data right now/),
    ).toBeInTheDocument());
  });

  describe.each([
    ['cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['is cut off', () => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError('Unexpected end')) })],
  ])('when one file %s', (_, broken) => {
    const breakFile = (suffix: string) => {
      const working = global.fetch;
      global.fetch = jest.fn((url: string) => (
        url.endsWith(suffix) ? broken() : working(url)
      )) as unknown as typeof fetch;
    };

    it.each([
      '/weekly-movers.json', '/timestamp.json', `/history/${todayForTest}.json`,
    ])('still shows the rankings without %s', async (suffix) => {
      breakFile(suffix);
      render(<HomePage />);
      expect(await screen.findByTestId('table')).toHaveTextContent('Alpha,Beta,Charlie');
      expect(screen.queryByText(/Couldn't load/)).not.toBeInTheDocument();
    });

    it('shows the error when it is the player list', async () => {
      breakFile('/players.json');
      render(<HomePage />);
      expect(await screen.findByText(/Couldn't load leaderboard data right now/)).toBeInTheDocument();
    });
  });

  describe('when a file takes long or never answers', () => {
    // How many milliseconds each file takes; the others answer at once.
    const delayFiles = (delays: Record<string, number>) => {
      const working = global.fetch;
      global.fetch = jest.fn(async (url: string) => {
        const slow = Object.keys(delays)
          .sort((a, b) => b.length - a.length)
          .find((suffix) => url.endsWith(suffix));
        if (slow) await new Promise((resolve) => { setTimeout(resolve, delays[slow]); });
        return working(url);
      }) as unknown as typeof fetch;
    };
    const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    const NEVER = 24 * 60 * 60 * 1000;

    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    it.each([
      '/weekly-movers.json', '/timestamp.json', `/history/${todayForTest}.json`,
    ])('shows the rankings without waiting for %s', async (suffix) => {
      delayFiles({ [suffix]: NEVER });
      render(<HomePage />);
      await pass(EXTRAS_LIMIT_MS);
      expect(screen.getByTestId('table')).toHaveTextContent('Alpha,Beta,Charlie');
      expect(screen.queryByText(/Couldn't load/)).not.toBeInTheDocument();
    });

    it('shows everything on a slow connection, where every file takes long', async () => {
      const slow = PLAYERS_LIMIT_MS - 1000;
      delayFiles({ '.json': slow, '/weekly-movers.json': slow + EXTRAS_LIMIT_MS - 1000 });
      render(<HomePage />);
      await pass(slow - 1);
      expect(screen.getByText('Loading leaderboard...')).toBeInTheDocument();
      await pass(EXTRAS_LIMIT_MS);
      expect(screen.getByTestId('table')).toHaveTextContent('Alpha,Beta,Charlie');
      expect(screen.getByText(/^Updated /)).toBeInTheDocument();
      expect(screen.getByText('+100')).toBeInTheDocument();
    });

    it('says so when the player list never comes', async () => {
      delayFiles({ '/players.json': NEVER });
      render(<HomePage />);
      await pass(PLAYERS_LIMIT_MS);
      expect(screen.getByText(/Couldn't load leaderboard data right now/)).toBeInTheDocument();
      expect(screen.queryByText('Loading leaderboard...')).not.toBeInTheDocument();
    });
  });

  it('says nothing about the update time when it is unknown', async () => {
    mockFetchResponses({ '/timestamp.json': null });
    render(<HomePage />);
    await screen.findByTestId('table');
    expect(screen.queryByText(/^Updated/)).not.toBeInTheDocument();
  });
});
