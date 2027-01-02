import * as syncFs from 'fs';
import * as path from 'path';
import {
  getPlayerDataThrottled, SlippiUser, SlippiRankedNetplayProfile,
} from './slippi';

const fs = syncFs.promises;

interface PlayerConfig {
  connectCodes: string[];
  lastUpdated: string;
  description: string;
}

// The roster lives in DATA_DIR (the same persistent volume the fetch output
// is written to) rather than baked into the image, so the tag-request
// approval flow can edit it without a rebuild+redeploy. cron/players.json
// (bundled in the image) is only the initial seed for a fresh volume.
const getRosterPath = () => {
  const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
  return path.join(dataDir, 'roster.json');
};

// Writes a copy, then swaps it in. A rename happens all at once, so a visitor
// or the next run sees the old file or the new one, never half of one, even if
// the container stops mid-write. The ending differs from tag-request-api's
// ".tmp", since both programs write roster.json.
const writeWhole = async (file: string, text: string) => {
  const copy = `${file}.partial`;
  await fs.writeFile(copy, text);
  await fs.rename(copy, file);
};

const seedRosterIfMissing = async (rosterPath: string) => {
  try {
    await fs.access(rosterPath);
  } catch {
    await fs.mkdir(path.dirname(rosterPath), { recursive: true });
    const seed = await fs.readFile(path.join(__dirname, 'players.json'), 'utf-8');
    await writeWhole(rosterPath, seed);
    console.log(`Seeded ${rosterPath} from the bundled default player list.`);
  }
};

export const getPlayerConnectCodes = async (): Promise<string[]> => {
  try {
    const configPath = getRosterPath();
    await seedRosterIfMissing(configPath);
    const configData = await fs.readFile(configPath, 'utf-8');
    const config: PlayerConfig = JSON.parse(configData);

    // Validate connect code format (should be XXXX#YYY)
    const validCodes = config.connectCodes.filter((code) => {
      const isValid = /^[A-Z0-9]+#[0-9]+$/.test(code);
      if (!isValid) {
        console.warn(`Invalid connect code format: ${code}`);
      }
      return isValid;
    });

    console.log(`Loaded ${validCodes.length} valid connect codes from config`);
    return validCodes;
  } catch (error) {
    console.error('Failed to load player config, falling back to empty array:', error);
    return [];
  }
};

// What the last run published, by connect code. Empty on the very first run.
const readLastPublished = async (): Promise<Map<string, SlippiUser>> => {
  try {
    const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
    const players: SlippiUser[] = JSON.parse(
      await fs.readFile(path.join(dataDir, 'players.json'), 'utf-8'),
    );
    return new Map(players.map((p) => [p.connectCode.code, p]));
  } catch {
    return new Map();
  }
};

export const getPlayers = async () => {
  try {
    const codes = await getPlayerConnectCodes();
    if (codes.length === 0) {
      throw new Error('No valid connect codes found');
    }

    console.log(`Found ${codes.length} player codes`);
    const lastPublished = await readLastPublished();

    // A failed lookup falls back to the player's last known stats. Dropping
    // them instead would move everyone below them up a rank until the next run.
    let failures = 0;
    const users = await Promise.all(codes.map(async (code) => {
      try {
        return (await getPlayerDataThrottled(code)).data.getUser;
      } catch (e) {
        failures += 1;
        console.error(`Failed to fetch data for ${code}:`, e instanceof Error ? e.message : e);
        return lastPublished.get(code) ?? null;
      }
    }));
    console.log(`Successfully fetched data for ${codes.length - failures}/${codes.length} players`);

    // Mostly old stats shouldn't go out as a fresh update. Stopping here keeps
    // the last good files, and their age sets off the stale-data warnings.
    if (failures > codes.length / 2) {
      throw new Error(`${failures} of ${codes.length} lookups failed`);
    }

    // getUser returns the User directly (no nested .user), and a valid
    // account may still have no rankedNetplayProfile if they haven't
    // played ranked this season - skip those rather than crash sorting.
    const unsortedPlayers = users.filter(
      (user): user is SlippiUser & { rankedNetplayProfile: SlippiRankedNetplayProfile } => (
        Boolean(user?.rankedNetplayProfile)
      ),
    );
    console.log(`${unsortedPlayers.length} of ${codes.length} codes returned ranked data`);

    return unsortedPlayers.sort(
      (p1, p2) => p2.rankedNetplayProfile.ratingOrdinal - p1.rankedNetplayProfile.ratingOrdinal,
    );
  } catch (error) {
    console.error('Error in getPlayers:', error);
    throw error;
  }
};

interface HistorySnapshotEntry {
  code: string;
  name: string;
  rating: number;
  rank: number | null;
}

export const HISTORY_RETENTION_DAYS = 35;
export const WEEKLY_MOVERS_TARGET_DAYS = 7;

interface SnapshottablePlayer {
  displayName: string;
  connectCode: { code: string };
  rankedNetplayProfile: { ratingOrdinal: number; wins: number; losses: number } | null;
}

// Mirrors the frontend's sortAndPopulatePlayers: only players with at least
// one counted set this season get a rank - an untouched placement rating
// isn't a ladder position yet, so it's left out of the ranking (though its
// rating is still recorded, since weekly-movers doesn't care about rank).
export const toSnapshot = (players: SnapshottablePlayer[]): HistorySnapshotEntry[] => {
  type RankedSnapshottablePlayer = SnapshottablePlayer & {
    rankedNetplayProfile: { ratingOrdinal: number; wins: number; losses: number }
  };
  const ranked = players.filter(
    (p): p is RankedSnapshottablePlayer => Boolean(p?.rankedNetplayProfile),
  );

  const rankByCode = new Map(
    ranked
      .filter((p) => p.rankedNetplayProfile.wins + p.rankedNetplayProfile.losses > 0)
      .sort((a, b) => b.rankedNetplayProfile.ratingOrdinal - a.rankedNetplayProfile.ratingOrdinal)
      .map((p, i): [string, number] => [p.connectCode.code, i + 1]),
  );

  return ranked.map((p) => ({
    code: p.connectCode.code,
    name: p.displayName,
    rating: p.rankedNetplayProfile.ratingOrdinal,
    rank: rankByCode.get(p.connectCode.code) ?? null,
  }));
};

interface Snapshot {
  date: string;
  entries: HistorySnapshotEntry[];
}

const readSnapshot = async (file: string): Promise<HistorySnapshotEntry[]> => {
  const entries = JSON.parse(await fs.readFile(file, 'utf-8'));
  if (!Array.isArray(entries)) throw new Error('not a list of players');
  return entries;
};

// Every retained snapshot, oldest first. A damaged one is left out with a
// warning: it should cost its own day, not every chart until it's pruned.
const readSnapshots = async (historyDir: string): Promise<Snapshot[]> => {
  const files = (await fs.readdir(historyDir))
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
  const snapshots = await Promise.all(files.map(async (file) => {
    try {
      return { date: file.slice(0, 10), entries: await readSnapshot(path.join(historyDir, file)) };
    } catch (error) {
      console.warn(`Skipping unreadable history snapshot ${file}:`, error instanceof Error ? error.message : error);
      return null;
    }
  }));
  return snapshots.filter((snapshot): snapshot is Snapshot => snapshot !== null);
};

// One snapshot per calendar day, kept for HISTORY_RETENTION_DAYS, so we can
// compare "now" against "about a week ago" for a biggest-movers view.
export async function recordHistorySnapshot(historyDir: string, snapshot: HistorySnapshotEntry[]) {
  await fs.mkdir(historyDir, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const todayFile = path.join(historyDir, `${today}.json`);

  try {
    // Read, not just looked for: a damaged file is replaced while it's still today.
    await readSnapshot(todayFile);
    console.log(`History snapshot for ${today} already exists, skipping.`);
  } catch {
    await writeWhole(todayFile, JSON.stringify(snapshot, null, 2));
    console.log(`Wrote history snapshot for ${today}.`);
  }

  const cutoff = Date.now() - HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const files = await fs.readdir(historyDir);
  await Promise.all(files.map(async (file) => {
    const match = file.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
    if (!match) return;
    if (new Date(`${match[1]}T00:00:00Z`).getTime() < cutoff) {
      await fs.unlink(path.join(historyDir, file));
      console.log(`Pruned old history snapshot ${file}.`);
    }
  }));
}

// Compares the latest snapshot against the oldest one that's at least a
// week old (or the oldest we have, if less than a week of history exists
// yet) and writes the top gainers/losers for the frontend to show.
export async function writeWeeklyMovers(dataDir: string, historyDir: string) {
  const snapshots = await readSnapshots(historyDir);

  if (snapshots.length < 2) {
    console.log('Not enough history yet for weekly movers.');
    return;
  }

  const latest = snapshots[snapshots.length - 1];
  const targetTime = Date.now() - WEEKLY_MOVERS_TARGET_DAYS * 24 * 60 * 60 * 1000;
  // snapshots is sorted oldest -> newest, so among those old enough to
  // qualify, the LAST one is the one closest to exactly a week ago. Using
  // the first (oldest) would keep widening the comparison window toward
  // the full retention period as more history accumulates.
  const qualifying = snapshots.filter(
    ({ date }) => new Date(`${date}T00:00:00Z`).getTime() <= targetTime,
  );
  const comparison = qualifying.length ? qualifying[qualifying.length - 1] : snapshots[0];

  if (comparison === latest) {
    console.log('Only one history snapshot exists so far - skipping weekly movers.');
    return;
  }

  // A null rank means the player had no counted sets yet, so their "rating"
  // is Slippi's 1100 placeholder. Comparing against it would list anyone who
  // simply started playing as a huge gainer. The same goes for the latest
  // snapshot: if a season reset clears the set counts, people who haven't
  // played yet could show up as huge fallers.
  const comparisonMap = new Map(
    comparison.entries.filter((p) => p.rank !== null).map((p) => [p.code, p]),
  );

  const movers = latest.entries
    .filter((p) => p.rank !== null && comparisonMap.has(p.code))
    .map((p) => {
      const old = comparisonMap.get(p.code)!;
      return {
        code: p.code,
        name: p.name,
        oldRating: old.rating,
        newRating: p.rating,
        delta: Math.round((p.rating - old.rating) * 10) / 10,
      };
    })
    .sort((a, b) => b.delta - a.delta);

  // Checking the direction keeps a quiet week from listing someone who gained
  // points as a faller, or the same person in both lists.
  const gainers = movers.filter((p) => p.delta > 0).slice(0, 5);
  const losers = movers.filter((p) => p.delta < 0).slice(-5).reverse();

  await writeWhole(
    path.join(dataDir, 'weekly-movers.json'),
    JSON.stringify({ comparisonDate: comparison.date, gainers, losers }, null, 2),
  );
  console.log(`Wrote weekly movers (comparing against ${comparison.date}).`);
}

export interface RatingHistory {
  // One entry per daily snapshot, oldest first.
  dates: string[];
  // Arrays line up with `dates`; null where the player had no snapshot entry
  // that day (not tracked yet, or no ranked profile).
  players: Record<string, { rating: (number | null)[]; rank: (number | null)[] }>;
}

// Folds every retained daily snapshot into one file, so the frontend can
// chart any player's last ~month with a single fetch instead of one request
// per day. Cheap to rebuild each run: at most HISTORY_RETENTION_DAYS small files.
export async function writeRatingHistory(dataDir: string, historyDir: string) {
  const snapshots = await readSnapshots(historyDir);
  const dates = snapshots.map(({ date }) => date);
  const players: RatingHistory['players'] = {};

  snapshots.forEach(({ entries }, dayIndex) => {
    entries.forEach((entry) => {
      if (!players[entry.code]) {
        players[entry.code] = {
          rating: Array(dates.length).fill(null),
          rank: Array(dates.length).fill(null),
        };
      }
      // One decimal is plenty for a chart and keeps the file small.
      players[entry.code].rating[dayIndex] = Math.round(entry.rating * 10) / 10;
      // Snapshots from before rank was recorded have no `rank` field.
      players[entry.code].rank[dayIndex] = entry.rank ?? null;
    });
  });

  const history: RatingHistory = { dates, players };
  await writeWhole(path.join(dataDir, 'rating-history.json'), JSON.stringify(history));
  console.log(`Wrote rating history (${dates.length} days, ${Object.keys(players).length} players).`);
}

export async function main() {
  try {
    console.log('Starting player fetch.');
    const players = await getPlayers();

    if (!players.length) {
      console.log('Error fetching player data. Terminating.');
      return;
    }

    console.log('Player fetch complete.');

    const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    const currentFile = path.join(dataDir, 'players.json');
    const timestampFile = path.join(dataDir, 'timestamp.json');

    await writeWhole(currentFile, JSON.stringify(players, null, 2));
    await writeWhole(timestampFile, JSON.stringify({ updated: Date.now() }, null, 2));
    console.log(`Wrote ${players.length} players to ${currentFile}`);

    const historyDir = path.join(dataDir, 'history');
    await recordHistorySnapshot(historyDir, toSnapshot(players));
    await writeWeeklyMovers(dataDir, historyDir);
    await writeRatingHistory(dataDir, historyDir);
  } catch (error) {
    console.error('Fatal error in main:', error);
    process.exitCode = 1;
  }
}

// Guarded so requiring this module from tests (to exercise the exported
// history/weekly-movers helpers) doesn't kick off a real fetch run.
if (require.main === module) {
  main();
}
