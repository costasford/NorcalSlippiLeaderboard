import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { sync as rimrafSync } from 'rimraf';
import { getPlayerDataThrottled } from '../slippi';
import { main } from '../fetchStats';

jest.mock('../slippi', () => ({
  getPlayerDataThrottled: jest.fn(),
}));

const getPlayerDataThrottledMock = getPlayerDataThrottled as jest.Mock;

const playerConfig = (connectCodes: string[]) => JSON.stringify({
  connectCodes,
  lastUpdated: '2026-01-01',
  description: 'test config',
});

let tmpDir: string;
let dataDir: string;
let connectCodesJson: string;

// getPlayerConnectCodes reads a hardcoded cron/players.json path we can't
// inject a directory for, so this only fakes that one read (by path
// suffix) and lets every other fs.promises.readFile call - including the
// real ones main() makes via recordHistorySnapshot/writeWeeklyMovers -
// hit the real filesystem in a throwaway temp dir.
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsl-main-'));
  dataDir = path.join(tmpDir, 'data');
  process.env.DATA_DIR = dataDir;
  connectCodesJson = playerConfig(['ABCD#123']);

  const realReadFile = fs.promises.readFile.bind(fs.promises);
  jest.spyOn(fs.promises, 'readFile').mockImplementation(((filePath: fs.PathLike, ...rest: unknown[]) => {
    if (typeof filePath === 'string' && filePath.endsWith('players.json') && !filePath.startsWith(dataDir)) {
      return Promise.resolve(connectCodesJson);
    }
    return (realReadFile as (...args: unknown[]) => Promise<unknown>)(filePath, ...rest);
  }) as typeof fs.promises.readFile);

  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  process.exitCode = undefined;
});

afterEach(() => {
  delete process.env.DATA_DIR;
  rimrafSync(tmpDir);
  jest.restoreAllMocks();
  process.exitCode = undefined;
});

const readJson = (...parts: string[]) => JSON.parse(fs.readFileSync(path.join(dataDir, ...parts), 'utf-8'));

describe('main', () => {
  it('writes players.json and timestamp.json on a successful run', async () => {
    getPlayerDataThrottledMock.mockResolvedValue({
      data: {
        getUser: {
          displayName: 'Someone', connectCode: { code: 'ABCD#123' }, rankedNetplayProfile: { ratingOrdinal: 1500 },
        },
      },
    });

    await main();

    expect(readJson('players.json')).toHaveLength(1);
    expect(readJson('timestamp.json').updated).toEqual(expect.any(Number));
    expect(process.exitCode).toBeUndefined();
  });

  it('does not write players.json when no configured player has ranked data', async () => {
    getPlayerDataThrottledMock.mockResolvedValue({
      data: { getUser: { displayName: 'Someone', connectCode: { code: 'ABCD#123' }, rankedNetplayProfile: null } },
    });

    await main();

    expect(fs.existsSync(path.join(dataDir, 'players.json'))).toBe(false);
    expect(process.exitCode).toBeUndefined();
  });

  describe('when some lookups fail', () => {
    const player = (code: string, ratingOrdinal: number) => ({
      displayName: code,
      connectCode: { code },
      rankedNetplayProfile: { ratingOrdinal, wins: 10, losses: 5 },
    });
    const found = (code: string, rating: number) => ({ data: { getUser: player(code, rating) } });
    const publishedCodes = () => readJson('players.json')
      .map((p: { connectCode: { code: string } }) => p.connectCode.code);

    beforeEach(() => {
      connectCodesJson = playerConfig(['TOP#1', 'MID#2', 'LOW#3']);
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(
        path.join(dataDir, 'players.json'),
        JSON.stringify([player('TOP#1', 2000), player('MID#2', 1500), player('LOW#3', 1000)]),
      );
    });

    it('keeps a player on the board with their last known stats', async () => {
      getPlayerDataThrottledMock.mockImplementation((code: string) => (
        code === 'TOP#1' ? Promise.reject(new Error('timeout')) : Promise.resolve(found(code, 1600))
      ));

      await main();

      expect(publishedCodes()).toEqual(['TOP#1', 'MID#2', 'LOW#3']);
      expect(readJson('players.json')[0].rankedNetplayProfile.ratingOrdinal).toBe(2000);
    });

    it('still updates everyone else when Slippi answers one lookup with an error', async () => {
      getPlayerDataThrottledMock.mockImplementation((code: string) => Promise.resolve(
        code === 'TOP#1' ? { errors: [{ message: 'busy' }] } : found(code, 1600),
      ));

      await main();

      expect(process.exitCode).toBeUndefined();
      expect(readJson('players.json')[1].rankedNetplayProfile.ratingOrdinal).toBe(1600);
    });

    it('publishes nothing, so the data goes stale, when most lookups fail', async () => {
      getPlayerDataThrottledMock.mockImplementation((code: string) => (
        code === 'LOW#3' ? Promise.resolve(found(code, 1600)) : Promise.reject(new Error('down'))
      ));

      await main();

      expect(publishedCodes()).toEqual(['TOP#1', 'MID#2', 'LOW#3']);
      expect(fs.existsSync(path.join(dataDir, 'timestamp.json'))).toBe(false);
      expect(process.exitCode).toBe(1);
    });
  });

  it('sets a non-zero exit code and writes no leaderboard output when there are no valid connect codes', async () => {
    connectCodesJson = playerConfig([]);

    await main();

    // dataDir itself now exists - getPlayerConnectCodes seeds roster.json
    // there on first run regardless of whether the roster ends up empty.
    expect(fs.existsSync(path.join(dataDir, 'players.json'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'timestamp.json'))).toBe(false);
    expect(process.exitCode).toBe(1);
  });
});
