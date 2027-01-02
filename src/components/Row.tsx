import { useState } from 'react';
import { Player } from '../lib/player';
import { getRank } from '../lib/ranks';
import { loadRatingHistory, ratingSeries, RatingHistory } from '../lib/ratingHistory';
import { Characters } from './Characters';
import { RatingChart } from './RatingChart';

interface Props {
  player: Player
}

// Below this many counted sets, a rating hasn't seen enough games to be
// very stable yet - worth flagging so a fresh, still-moving rating isn't
// read the same as an established one.
const LOW_SET_COUNT_THRESHOLD = 10;

export function Row({ player }: Props) {
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<RatingHistory | null>(null);
  const [historyError, setHistoryError] = useState(false);

  // Fetch on first open only; loadRatingHistory caches across rows.
  const toggleHistory = () => {
    const opening = !showHistory;
    setShowHistory(opening);
    if (opening && !history) {
      setHistoryError(false);
      loadRatingHistory().then(setHistory).catch(() => setHistoryError(true));
    }
  };

  const codeToId = (code: string) => {
    const parts = code.split('#');
    return `${parts[0].toLowerCase()}-${parts[1]}`;
  };

  const codeToUrlSlug = (code: string) => `https://slippi.gg/user/${codeToId(code)}`;

  const changeIndicator = (change: number, indicators: string[]) => (
    <span className={`px-1 md:text-sm text-xs ${change > 0 ? 'text-green-500' : 'text-red-500'}`}>
      {change > 0 ? indicators[0] : indicators[1]}
      {Math.abs(change)}
    </span>
  );

  const changeArrow = (change: number) => changeIndicator(change, ['▲ ', '▼ ']);

  const changePlusMinus = (change: number) => changeIndicator(change, ['+', '-']);

  const getRankChange = (playerData: Player) => {
    if (
      !playerData.oldRankedNetplayProfile?.rank
      || !playerData.rankedNetplayProfile.rank
    ) {
      return null;
    }
    return playerData.oldRankedNetplayProfile.rank - playerData.rankedNetplayProfile.rank;
  };

  const getRatingChange = (playerData: Player) => {
    // No old rank means no counted sets yet at the start of today, so the old
    // rating is Slippi's 1100 placeholder and there's no real change to show.
    if (
      !playerData.oldRankedNetplayProfile?.rank
      || !playerData.oldRankedNetplayProfile.ratingOrdinal
    ) {
      return null;
    }
    // The page shows whole ratings, so compare whole ratings. Rounding the
    // difference down instead made gains 1 too small and losses 1 too big.
    return Math.floor(playerData.rankedNetplayProfile.ratingOrdinal)
      - Math.floor(playerData.oldRankedNetplayProfile.ratingOrdinal);
  };

  const playerRank = getRank(player);
  const isActive = playerRank.name !== 'None';
  const totalGames = (player.rankedNetplayProfile.characters || [])
    .reduce((acc, val) => acc + val.gameCount, 0);
  const rankChange = getRankChange(player);
  const ratingChange = getRatingChange(player);
  const historyPanelId = `history-${codeToId(player.connectCode.code)}`;

  const renderHistory = () => {
    if (historyError) {
      return <p className="text-red-300 text-sm">Couldn&apos;t load rating history - try again in a bit.</p>;
    }
    if (!history) {
      return <p className="text-gray-400 text-sm">Loading rating history...</p>;
    }
    return (
      <RatingChart
        points={ratingSeries(
          history,
          player.connectCode.code,
          player.rankedNetplayProfile.ratingOrdinal,
        )}
        playerName={player.displayName}
      />
    );
  };

  return (
    <>
      <tr className={`${playerRank.bgClass} border-separate border-spacing-2 border-b-2 border-gray-600`}>
        <td className="md:text-2xl text-gray-300 md:px-6 md:py-4 md:p-1 whitespace-nowrap">
          <div>{isActive && `#${player.rankedNetplayProfile.rank}`}</div>
          {rankChange ? changeArrow(rankChange) : null}
          {' '}

        </td>
        <td className="text-gray-100 md:px-6 md:py-4 p-1 whitespace-nowrap text-center overflow-hidden lg:max-w-full md:max-w-[15rem] max-w-[min(7.5rem,calc(100vw-14.5rem))] text-ellipsis">
          <a
            className="md:text-xl text-sm max-w-xs text-gray-300 hover:text-gray-500 hover:underline"
            href={codeToUrlSlug(player.connectCode.code)}
            target="_blank"
            rel="noreferrer"
          >
            {player.displayName}
          </a>
          <div className="text-gray-300 text-xs">{player.connectCode.code}</div>
          {isActive && (
          <button
            type="button"
            onClick={toggleHistory}
            aria-expanded={showHistory}
            aria-controls={historyPanelId}
            aria-label={`${showHistory ? 'Hide' : 'Show'} rating history for ${player.displayName}`}
            className="mt-1 text-xs text-indigo-300 hover:text-indigo-100 hover:underline"
          >
            {showHistory ? 'History ▴' : 'History ▾'}
          </button>
          )}
        </td>
        <td className="md:text-xl text-sm text-gray-900 md:px-6 md:py-4 p-1 whitespace-nowrap text-center">

          {playerRank.iconUrl && (
          <div className="flex items-center justify-center">
            <img className="md:h-10 md:w-10 h-6 w-6 drop-shadow" src={playerRank.iconUrl} alt={`${playerRank.name} rank icon`} />
          </div>
          )}
          <div className="md:text-lg text-xs max-w-xs text-gray-300 uppercase">
            {playerRank.name}
          </div>
          <div className="text-gray-300 md:text-sm text-xs">
            {isActive && Math.floor(player.rankedNetplayProfile.ratingOrdinal)}
            {isActive && (ratingChange ? changePlusMinus(ratingChange) : null)}
          </div>
          {isActive && player.rankedNetplayProfile.ratingUpdateCount < LOW_SET_COUNT_THRESHOLD && (
          <div
            className="text-gray-400 text-[10px] md:text-xs italic whitespace-normal"
            title="This player already has a real rank, but their rating is based on very few sets and may still be settling."
          >
            {`Rating still settling (${player.rankedNetplayProfile.ratingUpdateCount} sets)`}
          </div>
          )}
        </td>
        <td className="md:text-sm text-xs text-gray-300 md:px-6 md:py-4 py-1  md:max-w-[18rem] max-w-[3rem]">
          <Characters player={player} totalGames={totalGames} />
        </td>
        <td className="md:text-xl text-gray-300 text-sm md:px-6 md:py-4 md:p-1 whitespace-nowrap">
          {Boolean(totalGames) && (
          <>
            <span className="text-green-500">{player.rankedNetplayProfile.wins ?? 0}</span>
            <span className="md:p-1">/</span>
            <span className="text-red-500">{player.rankedNetplayProfile.losses ?? 0}</span>
          </>
          )}
        </td>
      </tr>
      {showHistory && (
        <tr id={historyPanelId} className="bg-gray-900 border-b-2 border-gray-600">
          <td colSpan={5} className="p-3">{renderHistory()}</td>
        </tr>
      )}
    </>
  );
}
