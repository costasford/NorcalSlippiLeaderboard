import { useState, useMemo } from 'react';
import { useMediaQuery } from '../lib/useMediaQuery';
import { Player } from '../lib/player';
import { Character } from './Character';

interface Props {
  player: Player
  totalGames: number
}

const CONDENSED_SIZE = 3;

export function Characters({ player, totalGames }: Props) {
  const isSm = useMediaQuery('(min-width: 640px)');

  const [expand, setExpand] = useState(false);

  const codeToId = (code: string) => {
    const parts = code.split('#');
    return `${parts[0].toLowerCase()}-${parts[1]}`;
  };

  const characters = useMemo(() => player.rankedNetplayProfile.characters
    .sort((a, b) => b.gameCount - a.gameCount), [player]);

  const shouldCondense = characters.length > CONDENSED_SIZE + 1;
  const condensed = shouldCondense && !expand;
  const visible = condensed ? characters.slice(0, CONDENSED_SIZE) : characters;

  const expandLabel = isSm ? (
    <>
      <div>
        +
        {characters.length - CONDENSED_SIZE}
      </div>
      <div>more</div>
    </>
  ) : '+';
  const condenseLabel = isSm ? 'Hide' : '-';

  return (
    <div className="flex flex-wrap items-center justify-center">
      {visible.map((c) => (
        <Character
          id={codeToId(player.connectCode.code)}
          key={c.character}
          totalGames={totalGames}
          stats={c}
        />
      ))}
      {/* One button for both states. Swapping in a second one would drop
          keyboard focus every time it's pressed. */}
      {shouldCondense && (
        <button
          type="button"
          aria-label={condensed ? `Show all ${characters.length} characters` : 'Show fewer characters'}
          className="md:mx-1 mx-0.5 p-1 rounded-full border-gray-300 md:border-2 border border-dashed md:h-12 md:w-12 h-4 w-4 text-xs flex flex-col items-center justify-center hover:border-solid hover:text-gray-500 hover:border-gray-500"
          onClick={() => setExpand(condensed)}
        >
          {condensed ? expandLabel : condenseLabel}
        </button>
      )}
    </div>
  );
}
