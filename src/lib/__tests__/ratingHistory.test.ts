import { RatingHistory, ratingSeries } from '../ratingHistory';

jest.mock('../../../settings', () => ({
  dataBaseUrl: 'https://example.test/leaderboard',
}));

const history: RatingHistory = {
  dates: ['2026-12-29', '2026-12-30', '2026-12-31'],
  players: {
    'A#1': { rating: [1000, null, 1040], rank: [3, null, 2] },
  },
};

describe('ratingSeries', () => {
  it('skips days with no data and ends with the live rating as "now"', () => {
    expect(ratingSeries(history, 'A#1', 1055)).toEqual([
      { label: '2026-12-29', rating: 1000 },
      { label: '2026-12-31', rating: 1040 },
      { label: 'now', rating: 1055 },
    ]);
  });

  it('skips days when the player had no rank yet (placeholder rating)', () => {
    const unrankedFirst: RatingHistory = {
      dates: ['2026-12-29', '2026-12-30', '2026-12-31'],
      players: { 'B#2': { rating: [1100, 1100, 1650], rank: [null, null, 40] } },
    };
    expect(ratingSeries(unrankedFirst, 'B#2', 1700)).toEqual([
      { label: '2026-12-31', rating: 1650 },
      { label: 'now', rating: 1700 },
    ]);
  });

  it('returns just the live rating for a player with no history yet', () => {
    expect(ratingSeries(history, 'NEW#1', 900)).toEqual([{ label: 'now', rating: 900 }]);
  });
});

describe('loadRatingHistory', () => {
  // The module caches the fetch at module level, so each test loads a
  // fresh copy to start with an empty cache.
  const freshLoader = () => {
    let mod: typeof import('../ratingHistory') | undefined;
    jest.isolateModules(() => {
      // eslint-disable-next-line global-require
      mod = require('../ratingHistory');
    });
    return mod!.loadRatingHistory;
  };

  const okResponse = { ok: true, json: () => Promise.resolve(history) };

  it('fetches once and shares the result across calls', async () => {
    global.fetch = jest.fn().mockResolvedValue(okResponse) as unknown as typeof fetch;
    const load = freshLoader();

    await expect(load()).resolves.toEqual(history);
    await load();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith('https://example.test/leaderboard/rating-history.json');
  });

  it('retries on the next call after a failed fetch', async () => {
    global.fetch = jest.fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce(okResponse) as unknown as typeof fetch;
    const load = freshLoader();

    await expect(load()).rejects.toThrow('404');
    await expect(load()).resolves.toEqual(history);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
