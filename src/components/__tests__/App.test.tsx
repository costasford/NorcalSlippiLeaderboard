import { render, screen } from '@testing-library/react';
import App from '../App';

jest.mock('../routes/home/HomePage', () => ({
  __esModule: true,
  default: () => <div>HomePage rendered</div>,
}));

describe('App', () => {
  it.each(['', '#/', '#/some/old/path'])('renders HomePage for URL hash "%s"', (hash) => {
    // Old links used a hash route (`.../#/`); with no router, any hash
    // should still land on the leaderboard rather than a blank page.
    window.location.hash = hash;

    render(<App />);

    expect(screen.getByText('HomePage rendered')).toBeInTheDocument();
  });
});
