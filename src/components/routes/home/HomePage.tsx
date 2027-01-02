import { useEffect, useMemo, useState } from 'react';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime'; // import plugin
import { Table } from '../../Table';
import { WeeklyMovers, WeeklyMoversData } from '../../WeeklyMovers';
import { ErrorBoundary } from '../../ErrorBoundary';
import { TagRequestForm } from '../../TagRequestForm';
import { Player, OldRankedProfile } from '../../../lib/player';
import * as settings from '../../../../settings';

dayjs.extend(relativeTime);

// The cron job updates the data roughly every 11 minutes, so an hour
// without an update means several runs in a row failed - worth warning
// visitors that the rankings they're looking at may be out of date.
// (Matches STALE_AFTER_MS in tag-request-api, which alerts the mods.)
export const STALE_AFTER_MS = 60 * 60 * 1000;

const setCount = (player: Player) => player.rankedNetplayProfile.wins
    + player.rankedNetplayProfile.losses;

const sortAndPopulatePlayers = (playerList: Player[]) => {
  const sortedPlayers = playerList.filter((p) => setCount(p))
    .concat(playerList.filter((p) => !setCount(p)));
  sortedPlayers.forEach((currentPlayer: Player, i: number) => {
    const modifiedPlayer = currentPlayer;
    if (setCount(modifiedPlayer) > 0) {
      modifiedPlayer.rankedNetplayProfile.rank = i + 1;
    }
  });
  return sortedPlayers;
};

interface HistorySnapshotEntry {
  code: string;
  rating: number;
  rank: number | null;
}

// Null for a file that isn't there yet (e.g. today's history, before the first
// cron run of the day) and for one that fails to load or can't be read. Only
// the player list is essential: without any other file the page just leaves
// out what that file adds.
const fetchJson = async (url: string) => {
  try {
    const res = await fetch(url);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
};

// A request can also hang without ever failing. The player list gets long enough
// for a slow phone. The other files get a little longer than the list took, so a
// slow connection still shows everything, and a stuck file holds nothing up.
export const PLAYERS_LIMIT_MS = 30 * 1000;
export const EXTRAS_LIMIT_MS = 3 * 1000;

// `request` is a fetchJson, so it never fails.
function orNullAfter(ms: number, request: ReturnType<typeof fetchJson>): typeof request {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    request.then((data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

export default function HomePage() {
  const [players, setPlayers] = useState<Player[] | null>(null);
  const [updatedAt, setUpdatedAt] = useState<dayjs.Dayjs | null>(null);
  const [updateDesc, setUpdateDesc] = useState('');
  const [isStale, setIsStale] = useState(false);
  const [error, setError] = useState(false);
  const [weeklyMovers, setWeeklyMovers] = useState<WeeklyMoversData | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    const load = async () => {
      try {
        const base = settings.dataBaseUrl;
        // Same UTC-date format cron uses for history/<date>.json, so this
        // always lands on today's snapshot regardless of the viewer's
        // timezone. Comparing against the start of today (rather than the
        // prior 8-minute cron run) is what lets the rank arrows and rating
        // +/- indicators stay visible for a meaningful stretch instead of
        // flickering for a single cycle.
        const today = new Date().toISOString().slice(0, 10);
        // All four start together; only the waiting differs.
        const playersRequest = fetchJson(`${base}/players.json`);
        const extraRequests = [
          fetchJson(`${base}/history/${today}.json`),
          fetchJson(`${base}/timestamp.json`),
          fetchJson(`${base}/weekly-movers.json`),
        ];

        const playersNew = await orNullAfter(PLAYERS_LIMIT_MS, playersRequest);
        if (!playersNew) {
          setError(true);
          return;
        }

        const [todayHistory, timestamp, movers] = await Promise.all(
          extraRequests.map((request) => orNullAfter(EXTRAS_LIMIT_MS, request)),
        );
        if (movers?.gainers && movers?.losers) {
          setWeeklyMovers(movers);
        }

        const oldDataByCode = new Map<string, OldRankedProfile>(
          (Array.isArray(todayHistory) ? todayHistory as HistorySnapshotEntry[] : []).map((p) => [
            p.code,
            { rank: p.rank, ratingOrdinal: p.rating },
          ]),
        );

        const rankedPlayers = sortAndPopulatePlayers(playersNew);
        rankedPlayers.forEach((currentPlayer) => {
          const modifiedPlayer = currentPlayer;
          const oldData = oldDataByCode.get(modifiedPlayer.connectCode.code);
          if (oldData) {
            modifiedPlayer.oldRankedNetplayProfile = oldData;
          }
        });

        setPlayers(rankedPlayers);
        if (timestamp?.updated) {
          const ts = dayjs(timestamp.updated);
          setUpdatedAt(ts);
          setUpdateDesc(ts.fromNow());
          setIsStale(dayjs().diff(ts) > STALE_AFTER_MS);
        }
      } catch (e) {
        setError(true);
      }
    };
    load();
  }, []);

  // continuously update the "updated X ago" label (and the stale warning,
  // so it appears on a tab left open, not just on a fresh load)
  useEffect(() => {
    if (!updatedAt) return undefined;
    const interval = setInterval(() => {
      setUpdateDesc(updatedAt.fromNow());
      setIsStale(dayjs().diff(updatedAt) > STALE_AFTER_MS);
    }, 1000 * 60);
    return () => {
      clearInterval(interval);
    };
  }, [updatedAt]);

  const filteredPlayers = useMemo(() => {
    if (!players) return players;
    const term = searchTerm.trim().toLowerCase();
    if (!term) return players;
    return players.filter(
      (p) => p.displayName.toLowerCase().includes(term)
        || p.connectCode.code.toLowerCase().includes(term),
    );
  }, [players, searchTerm]);

  return (
    <div className="flex flex-col items-center h-screen p-8">
      <h1 className="text-3xl m-4 text-center text-white">
        {settings.title}
      </h1>
      {error && (
        <div className="p-1 text-gray-300">
          Couldn&apos;t load leaderboard data right now - try refreshing in a bit.
        </div>
      )}
      {!error && !players && (
        <div className="p-1 text-gray-300">Loading leaderboard...</div>
      )}
      {players && (
        <>
          {updatedAt && (
            <div className="p-1 text-gray-300">
              {`Updated ${updateDesc}`}
            </div>
          )}
          {isStale && (
            <div role="status" className="m-2 px-3 py-2 max-w-md text-center text-sm rounded border border-amber-500 bg-amber-900/40 text-amber-200">
              {`Heads up: the rankings haven't updated since ${updateDesc}, so they may be out of date.`}
            </div>
          )}
          <TagRequestForm />
          {weeklyMovers && (
            <ErrorBoundary fallbackMessage="Couldn't show this week's movers - try refreshing.">
              <WeeklyMovers data={weeklyMovers} />
            </ErrorBoundary>
          )}
          <label htmlFor="player-search" className="w-full max-w-xs">
            <span className="sr-only">Search by tag or name</span>
            <input
              id="player-search"
              type="search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search by tag or name..."
              className="w-full mb-3 px-3 py-1.5 rounded bg-gray-800 text-gray-100 placeholder-gray-500 border border-gray-600 focus:outline-none focus:border-indigo-400"
            />
          </label>
          {filteredPlayers && filteredPlayers.length === 0 ? (
            <div className="p-1 text-gray-400">{`No players match "${searchTerm}".`}</div>
          ) : (
            <ErrorBoundary fallbackMessage="Something went wrong showing the leaderboard table. This usually means Slippi changed their API again - try refreshing, or check back later.">
              <Table players={filteredPlayers || []} />
            </ErrorBoundary>
          )}
        </>
      )}
      <div className="p-4 text-gray-300 flex flex-col">
        <div>Built by blorppppp & Modified by C4D</div>
        <div>
          <a
            href="https://www.buymeacoffee.com/blorppppp"
            target="_blank"
            rel="noreferrer"
            className="text-gray-400 hover:text-indigo-700 mr-2 hover:underline"
          >
            Buy the original author a coffee
          </a>
          ☕
        </div>
        <div>
          <a
            href="https://www.buymeacoffee.com/costasford"
            target="_blank"
            rel="noreferrer"
            className="text-gray-400 hover:text-indigo-700 mr-2 hover:underline"
          >
            Buy C4D a coffee
          </a>
          ☕
        </div>
      </div>
    </div>
  );
}
