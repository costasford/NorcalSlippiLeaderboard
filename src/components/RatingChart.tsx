import dayjs from 'dayjs';
import { RatingPoint } from '../lib/ratingHistory';

interface Props {
  points: RatingPoint[];
  playerName: string;
}

// Drawing size in SVG units. The SVG scales to its container through
// viewBox, so these set the proportions, not the on-screen pixels.
const WIDTH = 320;
const HEIGHT = 120;
const PAD_LEFT = 40; // room for the y-axis rating labels
const PAD_RIGHT = 12;
const PAD_Y = 12;

// Below this spread, a nearly flat rating would get stretched to fill the
// whole height and look like wild swings, so the y-range is widened to it.
const MIN_RATING_SPAN = 40;

const formatLabel = (label: string) => (label === 'now' ? 'Now' : dayjs(label).format('MMM D'));

export function RatingChart({ points, playerName }: Props) {
  if (points.length < 2) {
    return (
      <p className="text-gray-400 text-sm">
        Not enough rating history yet - check back after a few days.
      </p>
    );
  }

  const ratings = points.map((p) => p.rating);
  let min = Math.min(...ratings);
  let max = Math.max(...ratings);
  if (max - min < MIN_RATING_SPAN) {
    const mid = (max + min) / 2;
    min = mid - MIN_RATING_SPAN / 2;
    max = mid + MIN_RATING_SPAN / 2;
  }

  // Map a point's index to x (evenly spaced, left to right) and its rating
  // to y. SVG's y-axis points down, so the highest rating (max) maps to the
  // top padding and the lowest (min) to the bottom.
  const x = (i: number) => PAD_LEFT + (i * (WIDTH - PAD_LEFT - PAD_RIGHT)) / (points.length - 1);
  const y = (rating: number) => PAD_Y + ((max - rating) * (HEIGHT - 2 * PAD_Y)) / (max - min);

  const first = points[0];
  const last = points[points.length - 1];
  const delta = Math.round(last.rating - first.rating);
  const trendClass = delta >= 0 ? 'text-green-400' : 'text-red-400';
  const linePoints = points.map((p, i) => `${x(i).toFixed(1)},${y(p.rating).toFixed(1)}`).join(' ');

  return (
    <figure className="mx-auto w-full max-w-md">
      <figcaption className="text-gray-300 text-sm mb-1">
        {`Rating since ${formatLabel(first.label)}: `}
        <span className={trendClass}>{`${delta >= 0 ? '+' : ''}${delta}`}</span>
      </figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT + 16}`}
        className={`w-full ${trendClass}`}
        role="img"
        aria-label={`${playerName}'s rating went from ${Math.round(first.rating)} on ${formatLabel(first.label)} to ${Math.round(last.rating)} now.`}
      >
        {/* Faint guide lines at the top and bottom of the rating range */}
        <line x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={y(max)} y2={y(max)} className="stroke-gray-700" strokeWidth="1" />
        <line x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={y(min)} y2={y(min)} className="stroke-gray-700" strokeWidth="1" />
        <text x={PAD_LEFT - 6} y={y(max) + 4} textAnchor="end" className="fill-gray-400" fontSize="10">{Math.round(max)}</text>
        <text x={PAD_LEFT - 6} y={y(min) + 4} textAnchor="end" className="fill-gray-400" fontSize="10">{Math.round(min)}</text>

        <polyline points={linePoints} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        {points.map((p, i) => (
          <circle key={p.label} cx={x(i)} cy={y(p.rating)} r="2.5" fill="currentColor">
            {/* Native SVG tooltip on hover */}
            <title>{`${formatLabel(p.label)}: ${Math.round(p.rating)}`}</title>
          </circle>
        ))}

        <text x={x(0)} y={HEIGHT + 12} textAnchor="start" className="fill-gray-400" fontSize="10">{formatLabel(first.label)}</text>
        <text x={x(points.length - 1)} y={HEIGHT + 12} textAnchor="end" className="fill-gray-400" fontSize="10">{formatLabel(last.label)}</text>
      </svg>
    </figure>
  );
}
