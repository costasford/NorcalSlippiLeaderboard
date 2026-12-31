import { render, screen } from '@testing-library/react';
import { RatingChart } from '../RatingChart';

const points = [
  { label: '2026-12-01', rating: 1000 },
  { label: '2026-12-15', rating: 1100 },
  { label: 'now', rating: 1080.6 },
];

describe('RatingChart', () => {
  it('plots one point per rating and labels the overall change', () => {
    const { container } = render(<RatingChart points={points} playerName="Moj" />);

    const line = container.querySelector('polyline')!;
    expect(line.getAttribute('points')!.split(' ')).toHaveLength(3);
    expect(container.querySelectorAll('circle')).toHaveLength(3);
    expect(screen.getByText('+81')).toHaveClass('text-green-400');
  });

  it('describes the trend for screen readers', () => {
    render(<RatingChart points={points} playerName="Moj" />);
    expect(screen.getByRole('img')).toHaveAccessibleName(
      "Moj's rating went from 1000 on Dec 1 to 1081 now.",
    );
  });

  it('shows a drop in red', () => {
    render(<RatingChart points={[{ label: '2026-12-01', rating: 1200 }, { label: 'now', rating: 1150 }]} playerName="X" />);
    expect(screen.getByText('-50')).toHaveClass('text-red-400');
  });

  it('draws a flat rating without dividing by zero', () => {
    const { container } = render(
      <RatingChart points={[{ label: '2026-12-01', rating: 1500 }, { label: 'now', rating: 1500 }]} playerName="X" />,
    );
    expect(container.querySelector('polyline')!.getAttribute('points')).not.toMatch(/NaN|Infinity/);
  });

  it('says there is not enough history with fewer than two points', () => {
    render(<RatingChart points={[{ label: 'now', rating: 1500 }]} playerName="X" />);
    expect(screen.getByText(/Not enough rating history yet/)).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
