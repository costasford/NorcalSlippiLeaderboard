import {
  FormEvent, useEffect, useRef, useState,
} from 'react';
import * as settings from '../../settings';

type Action = 'add' | 'remove';
type Status = 'idle' | 'submitting' | 'success' | 'error';

const CONNECT_CODE_RE = /^[A-Z0-9]+#[0-9]+$/;
// tag-request-api cuts free text off here (its MAX_FIELD_LENGTH). Stopping at
// the same length lets people see that, instead of losing the end unnoticed.
const MAX_TEXT_LENGTH = 200;

const inputClassName = 'w-full px-2 py-1.5 rounded bg-gray-900 text-gray-100 placeholder-gray-500 border border-gray-600 focus:outline-none focus:border-indigo-400 text-sm';
const labelClassName = 'text-xs text-gray-400';
const linkButtonClassName = 'text-sm text-gray-400 hover:text-indigo-400 hover:underline mb-2';

export function TagRequestForm() {
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<Action>('add');
  const [connectCode, setConnectCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [context, setContext] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const actionRef = useRef<HTMLSelectElement>(null);
  const sendAnotherRef = useRef<HTMLButtonElement>(null);

  // Opening, cancelling and sending the form all remove the button that was
  // just pressed, which would drop keyboard and screen reader users back at the
  // top of the page. Only step in when focus really was lost, so this never
  // pulls someone out of the search box.
  useEffect(() => {
    const justClosed = wasOpen.current && !open;
    wasOpen.current = open;
    if (document.activeElement !== document.body) return;
    if (status === 'success') sendAnotherRef.current?.focus();
    else if (status === 'idle' && open) actionRef.current?.focus();
    else if (justClosed) openButtonRef.current?.focus();
  }, [status, open]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const normalizedCode = connectCode.trim().toUpperCase();

    if (!CONNECT_CODE_RE.test(normalizedCode)) {
      setStatus('error');
      setErrorMessage('Enter a valid connect code, e.g. ABCD#123.');
      return;
    }

    setStatus('submitting');
    try {
      const res = await fetch(settings.tagRequestUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action,
          connectCode: normalizedCode,
          displayName: displayName.trim(),
          context: context.trim(),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Something went wrong. Please try again.');
      }

      setStatus('success');
      setAction('add');
      setConnectCode('');
      setDisplayName('');
      setContext('');
    } catch (err) {
      setStatus('error');
      setErrorMessage(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    }
  };

  const sendAnother = () => {
    setStatus('idle');
    setOpen(true);
  };

  const cancel = () => {
    setOpen(false);
    if (status === 'error') setStatus('idle');
  };

  // Clearing an old error as soon as the code is edited also means a second
  // bad code is announced again: an alert whose text hasn't changed is silent.
  const handleCodeChange = (value: string) => {
    setConnectCode(value);
    if (status === 'error') setStatus('idle');
  };

  const openButton = (
    <button ref={openButtonRef} type="button" onClick={() => setOpen(true)} className={linkButtonClassName}>
      Request a tag be added or removed
    </button>
  );

  const sendAnotherButton = (
    <button ref={sendAnotherRef} type="button" onClick={sendAnother} className={linkButtonClassName}>
      Send another request
    </button>
  );

  const form = (
    <form
      onSubmit={handleSubmit}
      className="w-full max-w-xs mb-3 p-3 rounded bg-gray-800 border border-gray-600 flex flex-col gap-2"
    >
      <label className={labelClassName} htmlFor="tag-request-action">
        What would you like?
        <select
          id="tag-request-action"
          ref={actionRef}
          className={inputClassName}
          value={action}
          onChange={(e) => setAction(e.target.value as Action)}
        >
          <option value="add">Add a tag</option>
          <option value="remove">Remove a tag</option>
        </select>
      </label>

      <label className={labelClassName} htmlFor="tag-request-code">
        Slippi connect code
        <input
          id="tag-request-code"
          type="text"
          required
          value={connectCode}
          onChange={(e) => handleCodeChange(e.target.value)}
          placeholder="ABCD#123"
          className={inputClassName}
        />
      </label>

      <label className={labelClassName} htmlFor="tag-request-name">
        Player name (optional)
        <input
          id="tag-request-name"
          type="text"
          value={displayName}
          maxLength={MAX_TEXT_LENGTH}
          onChange={(e) => setDisplayName(e.target.value)}
          className={inputClassName}
        />
      </label>

      <label className={labelClassName} htmlFor="tag-request-context">
        Anything else we should know? (optional)
        <textarea
          id="tag-request-context"
          value={context}
          maxLength={MAX_TEXT_LENGTH}
          onChange={(e) => setContext(e.target.value)}
          rows={2}
          className={inputClassName}
        />
      </label>

      {status === 'error' && (
        <div role="alert" className="text-xs text-red-400">{errorMessage}</div>
      )}

      <div className="flex items-center justify-between gap-2 mt-1">
        <button
          type="button"
          onClick={cancel}
          className="text-xs text-gray-400 hover:underline"
        >
          Cancel
        </button>
        <div className="flex items-center gap-3">
          <a
            href="https://github.com/costasford/NorcalSlippiLeaderboard/issues/new?template=tag-request.yml"
            target="_blank"
            rel="noreferrer"
            className="text-xs text-gray-500 hover:text-indigo-400 hover:underline"
          >
            or use GitHub
          </a>
          <button
            type="submit"
            disabled={status === 'submitting'}
            className="text-sm px-3 py-1 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white"
          >
            {status === 'submitting' ? 'Sending...' : 'Send'}
          </button>
        </div>
      </div>
    </form>
  );

  let content = openButton;
  if (status === 'success') content = sendAnotherButton;
  else if (open) content = form;

  return (
    <div className="w-full flex flex-col items-center">
      {/* Always on the page, even when empty: screen readers only announce
          text that appears inside a status area they already know about. */}
      <div role="status" className="text-sm text-gray-300 text-center">
        {status === 'success' && 'Thanks! Your request has been sent.'}
      </div>
      {content}
    </div>
  );
}
