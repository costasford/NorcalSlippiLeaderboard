import {
  render, screen, fireEvent, waitFor,
} from '@testing-library/react';
import { TagRequestForm } from '../TagRequestForm';

jest.mock('../../../settings', () => ({
  tagRequestUrl: 'https://example.test/tag-request',
}));

const openForm = () => {
  render(<TagRequestForm />);
  fireEvent.click(screen.getByText('Request a tag be added or removed'));
};

const fillConnectCode = (value: string) => {
  fireEvent.change(screen.getByLabelText('Slippi connect code'), { target: { value } });
};

beforeEach(() => {
  global.fetch = jest.fn();
});

describe('TagRequestForm', () => {
  it('starts collapsed, showing only the toggle', () => {
    render(<TagRequestForm />);
    expect(screen.getByText('Request a tag be added or removed')).toBeInTheDocument();
    expect(screen.queryByLabelText('Slippi connect code')).not.toBeInTheDocument();
  });

  it('expands to show the form fields when clicked', () => {
    openForm();
    expect(screen.getByLabelText('What would you like?')).toBeInTheDocument();
    expect(screen.getByLabelText('Slippi connect code')).toBeInTheDocument();
    expect(screen.getByLabelText('Player name (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('Anything else we should know? (optional)')).toBeInTheDocument();
  });

  it('still offers a GitHub Issues link for people who prefer it', () => {
    openForm();
    const link = screen.getByText('or use GitHub');
    expect(link).toHaveAttribute(
      'href',
      'https://github.com/costasford/NorcalSlippiLeaderboard/issues/new?template=tag-request.yml',
    );
  });

  it('collapses back to the toggle when Cancel is clicked', () => {
    openForm();
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.getByText('Request a tag be added or removed')).toBeInTheDocument();
    expect(screen.queryByLabelText('Slippi connect code')).not.toBeInTheDocument();
  });

  it('rejects an invalid connect code without calling fetch', async () => {
    openForm();
    fillConnectCode('not a code');
    fireEvent.click(screen.getByText('Send'));

    expect(await screen.findByText('Enter a valid connect code, e.g. ABCD#123.')).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('submits the expected payload for a valid request', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });

    openForm();
    fireEvent.change(screen.getByLabelText('What would you like?'), { target: { value: 'remove' } });
    fillConnectCode('abcd#123');
    fireEvent.change(screen.getByLabelText('Player name (optional)'), { target: { value: 'Test Player' } });
    fireEvent.change(
      screen.getByLabelText('Anything else we should know? (optional)'),
      { target: { value: 'this is me' } },
    );
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
    const [url, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('https://example.test/tag-request');
    expect(JSON.parse(options.body)).toEqual({
      action: 'remove',
      connectCode: 'ABCD#123',
      displayName: 'Test Player',
      context: 'this is me',
    });
  });

  it('shows a success message and resets the form after a successful submission', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });

    openForm();
    fillConnectCode('abcd#123');
    fireEvent.click(screen.getByText('Send'));

    expect(await screen.findByText('Thanks! Your request has been sent.')).toBeInTheDocument();
  });

  it('shows the server-provided error message on failure', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'Too many requests. Please try again later.' }),
    });

    openForm();
    fillConnectCode('abcd#123');
    fireEvent.click(screen.getByText('Send'));

    expect(await screen.findByText('Too many requests. Please try again later.')).toBeInTheDocument();
  });

  it('can send a second request without reloading, starting from an empty form', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });

    openForm();
    fireEvent.change(screen.getByLabelText('What would you like?'), { target: { value: 'remove' } });
    fillConnectCode('abcd#123');
    fireEvent.change(screen.getByLabelText('Player name (optional)'), { target: { value: 'First Player' } });
    fireEvent.click(screen.getByText('Send'));
    fireEvent.click(await screen.findByText('Send another request'));

    expect(screen.queryByText('Thanks! Your request has been sent.')).not.toBeInTheDocument();
    expect(screen.getByLabelText('What would you like?')).toHaveValue('add');
    expect(screen.getByLabelText('Slippi connect code')).toHaveValue('');
    expect(screen.getByLabelText('Player name (optional)')).toHaveValue('');

    fillConnectCode('wxyz#789');
    fireEvent.click(screen.getByText('Send'));
    expect(await screen.findByText('Thanks! Your request has been sent.')).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse((global.fetch as jest.Mock).mock.calls[1][1].body)).toEqual({
      action: 'add', connectCode: 'WXYZ#789', displayName: '', context: '',
    });
  });

  it('announces success through a status area that was there from the start', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });

    render(<TagRequestForm />);
    const statusArea = screen.getByRole('status');
    expect(statusArea).toBeEmptyDOMElement();

    fireEvent.click(screen.getByText('Request a tag be added or removed'));
    fillConnectCode('abcd#123');
    fireEvent.click(screen.getByText('Send'));

    await waitFor(() => expect(statusArea).toHaveTextContent('Thanks! Your request has been sent.'));
    expect(statusArea).toBeInTheDocument();
  });

  it('announces an error, and clears it on edit so the next one is announced too', async () => {
    openForm();
    fillConnectCode('bad');
    fireEvent.click(screen.getByText('Send'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid connect code, e.g. ABCD#123.');

    fillConnectCode('still bad');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Send'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('moves focus to what replaced the button that was pressed', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });

    openForm();
    expect(screen.getByLabelText('What would you like?')).toHaveFocus();

    screen.getByText('Send').focus();
    fillConnectCode('abcd#123');
    fireEvent.click(screen.getByText('Send'));
    expect(await screen.findByText('Send another request')).toHaveFocus();
  });

  it('moves focus back to the open button on Cancel, but not on page load', () => {
    render(<TagRequestForm />);
    expect(document.body).toHaveFocus();

    fireEvent.click(screen.getByText('Request a tag be added or removed'));
    screen.getByText('Cancel').focus();
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.getByText('Request a tag be added or removed')).toHaveFocus();
  });

  it('drops an old error on Cancel, so reopening starts at the first field', async () => {
    openForm();
    fillConnectCode('bad');
    fireEvent.click(screen.getByText('Send'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    screen.getByText('Cancel').focus();
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Request a tag be added or removed'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('limits free text to the 200 characters the server keeps', () => {
    openForm();
    expect(screen.getByLabelText('Player name (optional)')).toHaveAttribute('maxlength', '200');
    expect(screen.getByLabelText('Anything else we should know? (optional)')).toHaveAttribute('maxlength', '200');
  });

  it('leaves focus alone when the person has moved on to something else', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });

    render(
      <>
        <TagRequestForm />
        <input aria-label="search" />
      </>,
    );
    fireEvent.click(screen.getByText('Request a tag be added or removed'));
    fillConnectCode('abcd#123');
    fireEvent.click(screen.getByText('Send'));
    screen.getByLabelText('search').focus();

    expect(await screen.findByText('Send another request')).toBeInTheDocument();
    expect(screen.getByLabelText('search')).toHaveFocus();
  });
});
