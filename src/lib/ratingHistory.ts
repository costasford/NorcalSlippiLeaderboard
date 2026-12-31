import * as settings from '../../settings';

// Shape written by cron/fetchStats.ts's writeRatingHistory: one entry per
// daily snapshot (oldest first), with each player's arrays lined up against
// `dates` and null on days they had no snapshot entry.
export interface RatingHistory {
  dates: string[];
  players: Record<string, { rating: (number | null)[]; rank: (number | null)[] }>;
}

export interface RatingPoint {
  // An ISO date ('2026-12-31') for daily snapshots, or 'now' for the live rating.
  label: string;
  rating: number;
}

// Fetched lazily (only when someone opens a chart) and shared by every row,
// so opening a second player's chart doesn't download the file again. A
// failed fetch clears the cache so the next attempt can retry.
let cached: Promise<RatingHistory> | null = null;

export function loadRatingHistory(): Promise<RatingHistory> {
  if (!cached) {
    cached = fetch(`${settings.dataBaseUrl}/rating-history.json`)
      .then((res) => {
        if (!res.ok) throw new Error(`Rating history request failed: ${res.status}`);
        return res.json() as Promise<RatingHistory>;
      })
      .catch((error) => {
        cached = null;
        throw error;
      });
  }
  return cached;
}

// The daily snapshots are taken at the start of each day, so the live rating
// is appended as a final "now" point - otherwise today's movement wouldn't
// show up on the chart at all.
export function ratingSeries(
  history: RatingHistory,
  code: string,
  currentRating: number,
): RatingPoint[] {
  const entry = history.players[code];
  const points: RatingPoint[] = [];
  if (entry) {
    history.dates.forEach((date, i) => {
      const rating = entry.rating[i];
      // A null rank means the player had no counted sets yet that day, so
      // the "rating" is Slippi's starting placeholder (1100), not a real
      // one - plotting it would show a huge fake jump when they start
      // playing. (Snapshots from before rank was recorded are also null,
      // but those are older than the ~35-day retention window by now.)
      if (rating !== null && entry.rank[i] !== null) points.push({ label: date, rating });
    });
  }
  points.push({ label: 'now', rating: currentRating });
  return points;
}
