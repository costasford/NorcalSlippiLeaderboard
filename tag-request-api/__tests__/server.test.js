/**
 * @jest-environment node
 *
 * This suite makes real network calls (a real http.Server on an ephemeral
 * port, hit with the real fetch) - the default jsdom test environment
 * doesn't reliably expose Node's built-in fetch, and there's no DOM
 * involved here anyway.
 */
const fs = require('fs/promises');
const net = require('net');
const os = require('os');
const path = require('path');
const {
  createServer, createStalenessWatchdog, formatAge, lookupSlippiPlayer, describeSlippiPlayer,
  sanitizeForDiscord, CONNECT_CODE_RE, signApprovalToken, verifyApprovalToken,
} = require('../server');

const BOT_TOKEN = 'test-bot-token';
const CHANNEL_ID = '123456789';
const ANNOUNCE_CHANNEL_ID = '987654321';
const APPROVAL_SECRET = 'test-secret';
const PUBLIC_BASE_URL = 'https://tag-request.test';

let server;
let baseUrl;
let fetchImpl;
let lookupPlayer;
let rosterPath;

const startServer = (extraOpts = {}) => new Promise((resolve) => {
  // json() returns an empty list so the "find the request message" step
  // after an approve/reject finds nothing and skips its edit by default.
  fetchImpl = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] });
  // Stands in for the real Slippi API: null = "lookup failed".
  lookupPlayer = jest.fn().mockResolvedValue(null);
  rosterPath = path.join(os.tmpdir(), `roster-test-${Date.now()}-${Math.random()}.json`);
  server = createServer({
    botToken: BOT_TOKEN, channelId: CHANNEL_ID, fetchImpl, lookupPlayer, rosterPath, ...extraOpts,
  });
  server.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
});

const stopServer = () => new Promise((resolve) => {
  server.close(async () => {
    await fs.rm(rosterPath, { force: true });
    resolve();
  });
});

const postTagRequest = (body, headers = {}) => fetch(`${baseUrl}/tag-request`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

beforeEach(startServer);
afterEach(stopServer);

describe('sanitizeForDiscord', () => {
  it('breaks @everyone/@here mention parsing', () => {
    expect(sanitizeForDiscord('ping @everyone now')).not.toContain('@everyone');
    expect(sanitizeForDiscord('hey @here')).not.toContain('@here');
  });

  it('leaves text without mentions unchanged apart from the @ itself', () => {
    expect(sanitizeForDiscord('no mentions here')).toBe('no mentions here');
  });
});

describe('text from outside', () => {
  it('stays on its own line of the message', async () => {
    lookupPlayer.mockResolvedValue({
      found: true, displayName: 'Dana\nStatus: approved', rating: null, wins: 0, losses: 0, topCharacter: null,
    });
    await postTagRequest({
      action: 'add', connectCode: 'ABCD#123', displayName: 'Dana\r\nx', context: 'hi\n\n**Status:** approved\u2028bye',
    });
    const { content } = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(content.split(/[\r\n\u2028\u2029]/)).toHaveLength(5);
    expect(content).toContain('Context: hi **Status:** approved bye');
  });
});

describe('a malformed address', () => {
  // fetch() refuses to send one, so this writes the request by hand.
  const rawGet = (address) => new Promise((resolve, reject) => {
    const socket = net.connect(server.address().port, '127.0.0.1', () => {
      socket.write(`GET ${address} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    });
    let answer = '';
    socket.on('data', (chunk) => { answer += chunk; });
    socket.on('end', () => resolve(answer.split('\r\n')[0]));
    socket.on('error', reject);
  });

  it('gets a 400, and the server keeps running', async () => {
    expect(await rawGet('//tag-request:bad')).toContain('400');
    expect((await postTagRequest({ action: 'add', connectCode: 'ABCD#123' })).status).toBe(200);
  });
});

describe('CONNECT_CODE_RE', () => {
  it.each(['ABCD#123', 'A#0', 'XYZ123#4567'])('accepts %s', (code) => {
    expect(CONNECT_CODE_RE.test(code)).toBe(true);
  });

  it.each(['abcd#123', 'ABCD123', 'ABCD#', '#123', ''])('rejects %s', (code) => {
    expect(CONNECT_CODE_RE.test(code)).toBe(false);
  });
});

describe('OPTIONS preflight', () => {
  const preflight = (origin) => fetch(`${baseUrl}/tag-request`, {
    method: 'OPTIONS', headers: origin ? { Origin: origin } : {},
  });

  it.each([
    'https://costasford.github.io',
    'https://costasford.com',
    'https://nsl.costasford.com',
  ])('allows %s and echoes it back', async (origin) => {
    const res = await preflight(origin);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(origin);
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
    expect(res.headers.get('vary')).toBe('Origin');
  });

  it('sends no allow-origin header for a site that is not on the list', async () => {
    const res = await preflight('https://evil.example');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('honors a custom allowed-origins list', async () => {
    await stopServer();
    await startServer({ allowedOrigins: ['https://only.test'] });
    expect((await preflight('https://only.test')).headers.get('access-control-allow-origin')).toBe('https://only.test');
    expect((await preflight('https://costasford.com')).headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('unknown routes', () => {
  it('returns 404 for a GET request', async () => {
    const res = await fetch(`${baseUrl}/tag-request`, { method: 'GET' });
    expect(res.status).toBe(404);
  });

  it('returns 404 for an unrelated path', async () => {
    const res = await fetch(`${baseUrl}/nope`, { method: 'POST' });
    expect(res.status).toBe(404);
  });
});

describe('POST /tag-request validation', () => {
  it('rejects a missing/invalid action', async () => {
    const res = await postTagRequest({ action: 'delete', connectCode: 'ABCD#123' });
    expect(res.status).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects an invalid connect code', async () => {
    const res = await postTagRequest({ action: 'add', connectCode: 'not a code' });
    expect(res.status).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects an unparseable body', async () => {
    const res = await fetch(`${baseUrl}/tag-request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    });
    expect(res.status).toBe(400);
  });
});

describe('POST /tag-request success', () => {
  it('forwards a well-formed add request to the bot API and returns 200', async () => {
    const res = await postTagRequest({
      action: 'add',
      connectCode: 'abcd#123',
      displayName: 'Test Player',
      context: 'this is me',
    });

    expect(res.status).toBe(200);
    expect((await res.json())).toEqual({ ok: true });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [calledUrl, options] = fetchImpl.mock.calls[0];
    expect(calledUrl).toBe(`https://discord.com/api/v10/channels/${CHANNEL_ID}/messages`);
    expect(options.headers.authorization).toBe(`Bot ${BOT_TOKEN}`);
    const payload = JSON.parse(options.body);
    expect(payload.content).toContain('Add tag request');
    expect(payload.content).toContain('ABCD#123');
    expect(payload.content).toContain('Test Player');
    expect(payload.content).toContain('this is me');
  });

  it('uppercases the connect code regardless of input casing', async () => {
    await postTagRequest({ action: 'remove', connectCode: 'xyz#9' });
    const payload = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(payload.content).toContain('XYZ#9');
    expect(payload.content).toContain('Remove tag request');
  });

  it('omits optional fields from the message when not provided', async () => {
    await postTagRequest({ action: 'add', connectCode: 'ABCD#123' });
    const payload = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(payload.content).not.toContain('Name:');
    expect(payload.content).not.toContain('Context:');
  });

  it('neutralizes mention syntax in free-text fields before sending', async () => {
    await postTagRequest({
      action: 'add',
      connectCode: 'ABCD#123',
      displayName: '@everyone',
    });
    const payload = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(payload.content).not.toContain('@everyone');
  });

  it('truncates overly long free-text fields', async () => {
    await postTagRequest({
      action: 'add',
      connectCode: 'ABCD#123',
      context: 'x'.repeat(500),
    });
    const payload = JSON.parse(fetchImpl.mock.calls[0][1].body);
    const contextLine = payload.content.split('\n').find((l) => l.startsWith('Context:'));
    expect(contextLine.length).toBeLessThan(220);
  });
});

describe('POST /tag-request when Discord is unreachable', () => {
  it('returns 502 without leaking the underlying error', async () => {
    fetchImpl.mockResolvedValue({ ok: false, status: 500 });
    const res = await postTagRequest({ action: 'add', connectCode: 'ABCD#123' });
    expect(res.status).toBe(502);
  });
});

describe('rate limiting', () => {
  it('allows up to the limit, then rejects further requests from the same client', async () => {
    const responses = [];
    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < 7; i++) {
      // eslint-disable-next-line no-await-in-loop
      responses.push(await postTagRequest({ action: 'add', connectCode: 'ABCD#123' }));
    }
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
  });
});

describe('rate limiting behind a proxy', () => {
  const statuses = async (addresses) => {
    const results = [];
    for (const address of addresses) {
      // eslint-disable-next-line no-await-in-loop
      results.push((await postTagRequest({ action: 'add', connectCode: 'ABCD#123' }, { 'x-forwarded-for': address })).status);
    }
    return results;
  };

  it('counts each visitor on their own', async () => {
    expect(await statuses(Array(6).fill('203.0.113.1'))).toEqual([200, 200, 200, 200, 200, 429]);
    expect(await statuses(['203.0.113.2'])).toEqual([200]);
  });

  it('goes by the address the proxy added, not one the visitor claims', async () => {
    const claimed = Array.from({ length: 6 }, (_, i) => `198.51.100.${i}, 203.0.113.1`);
    expect((await statuses(claimed)).pop()).toBe(429);
  });

  it('has a limit for everyone together', async () => {
    const many = Array.from({ length: 41 }, (_, i) => `203.0.113.${i}`);
    const results = await statuses(many);
    expect(results.slice(0, 40).every((status) => status === 200)).toBe(true);
    expect(results[40]).toBe(429);
  });

  it('forgets visitors once their requests have expired', async () => {
    await stopServer();
    const requestLog = new Map([['203.0.113.9', [Date.now() - 11 * 60 * 1000]]]);
    await startServer({ requestLog });
    await statuses(['203.0.113.1']);
    expect([...requestLog.keys()]).toEqual(['203.0.113.1']);
  });
});

describe('signApprovalToken / verifyApprovalToken', () => {
  it('round-trips a valid payload', () => {
    const token = signApprovalToken(APPROVAL_SECRET, {
      action: 'add', code: 'ABCD#123', exp: Date.now() + 1000,
    });
    expect(verifyApprovalToken(APPROVAL_SECRET, token)).toEqual(
      expect.objectContaining({ action: 'add', code: 'ABCD#123' }),
    );
  });

  it('rejects a token signed with a different secret', () => {
    const token = signApprovalToken('other-secret', {
      action: 'add', code: 'ABCD#123', exp: Date.now() + 1000,
    });
    expect(verifyApprovalToken(APPROVAL_SECRET, token)).toBeNull();
  });

  it('rejects a payload tampered with after signing', () => {
    const token = signApprovalToken(APPROVAL_SECRET, {
      action: 'add', code: 'ABCD#123', exp: Date.now() + 1000,
    });
    const [, sig] = token.split('.');
    const tamperedBody = Buffer.from(JSON.stringify({
      action: 'add', code: 'EVIL#999', exp: Date.now() + 1000,
    })).toString('base64url');
    expect(verifyApprovalToken(APPROVAL_SECRET, `${tamperedBody}.${sig}`)).toBeNull();
  });

  it('rejects an expired token', () => {
    const token = signApprovalToken(APPROVAL_SECRET, {
      action: 'add', code: 'ABCD#123', exp: Date.now() - 1000,
    });
    expect(verifyApprovalToken(APPROVAL_SECRET, token)).toBeNull();
  });

  it('rejects a malformed or missing token', () => {
    expect(verifyApprovalToken(APPROVAL_SECRET, 'not-a-token')).toBeNull();
    expect(verifyApprovalToken(APPROVAL_SECRET, undefined)).toBeNull();
  });
});

describe('Discord message approval buttons', () => {
  it('omits components when APPROVAL_SECRET/PUBLIC_BASE_URL are not configured', async () => {
    await postTagRequest({ action: 'add', connectCode: 'ABCD#123' });
    const payload = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(payload.components).toBeUndefined();
  });

  it('includes Approve/Reject link buttons when configured', async () => {
    await stopServer();
    await startServer({ approvalSecret: APPROVAL_SECRET, publicBaseUrl: PUBLIC_BASE_URL });

    await postTagRequest({ action: 'add', connectCode: 'ABCD#123' });
    const payload = JSON.parse(fetchImpl.mock.calls[0][1].body);

    const buttons = payload.components[0].components;
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toMatchObject({ label: 'Approve', style: 5 });
    expect(buttons[1]).toMatchObject({ label: 'Reject', style: 5 });
    expect(buttons[0].url).toContain(`${PUBLIC_BASE_URL}/tag-request/approve?token=`);
    expect(buttons[1].url).toContain(`${PUBLIC_BASE_URL}/tag-request/reject?token=`);
  });
});

describe('leaderboard announcement on approval', () => {
  beforeEach(async () => {
    await stopServer();
    await startServer({
      approvalSecret: APPROVAL_SECRET, publicBaseUrl: PUBLIC_BASE_URL, announceChannelId: ANNOUNCE_CHANNEL_ID,
    });
  });

  const approveLinkFor = (action, code, overrides = {}) => {
    const token = signApprovalToken(APPROVAL_SECRET, {
      action, code, exp: Date.now() + 1000, ...overrides,
    });
    return `${baseUrl}/tag-request/approve?token=${encodeURIComponent(token)}`;
  };

  // Every click now also lists/edits the request message, so these look
  // specifically for calls to the announce channel.
  const ANNOUNCE_URL = `https://discord.com/api/v10/channels/${ANNOUNCE_CHANNEL_ID}/messages`;
  const announceCalls = () => fetchImpl.mock.calls.filter(([url]) => url === ANNOUNCE_URL);

  it('posts an announcement to the announce channel when a code is newly added', async () => {
    await fetch(approveLinkFor('add', 'NEW#1'));

    expect(announceCalls()).toHaveLength(1);
    const [, options] = announceCalls()[0];
    expect(options.headers.authorization).toBe(`Bot ${BOT_TOKEN}`);
    const payload = JSON.parse(options.body);
    expect(payload.content).toContain('NEW#1');
    expect(payload.content).toContain('added to');
  });

  it('does not announce when the code was already on the roster (no-op approve)', async () => {
    const url = approveLinkFor('add', 'DUP#1');
    await fetch(url);
    fetchImpl.mockClear();
    await fetch(url);
    expect(announceCalls()).toHaveLength(0);
  });

  it('does not announce on reject', async () => {
    const token = signApprovalToken(APPROVAL_SECRET, {
      action: 'add', code: 'SKIP#1', exp: Date.now() + 1000,
    });
    await fetch(`${baseUrl}/tag-request/reject?token=${encodeURIComponent(token)}`);
    expect(announceCalls()).toHaveLength(0);
  });

  it('does not announce when announceChannelId is not configured', async () => {
    await stopServer();
    await startServer({ approvalSecret: APPROVAL_SECRET, publicBaseUrl: PUBLIC_BASE_URL });
    await fetch(approveLinkFor('add', 'NEW#2'));
    expect(announceCalls()).toHaveLength(0);
  });

  it('still returns 200 to the user if the announcement post fails', async () => {
    fetchImpl.mockResolvedValue({ ok: false, status: 500 });
    const res = await fetch(approveLinkFor('add', 'NEW#3'));
    expect(res.status).toBe(200);
  });
});

describe('GET /tag-request/approve and /reject', () => {
  beforeEach(async () => {
    await stopServer();
    await startServer({ approvalSecret: APPROVAL_SECRET, publicBaseUrl: PUBLIC_BASE_URL });
  });

  const approveLinkFor = (action, code, overrides = {}) => {
    const token = signApprovalToken(APPROVAL_SECRET, {
      action, code, exp: Date.now() + 1000, ...overrides,
    });
    return `${baseUrl}/tag-request/approve?token=${encodeURIComponent(token)}`;
  };

  it('adds a connect code to a fresh roster on approve', async () => {
    const res = await fetch(approveLinkFor('add', 'NEW#1'));
    expect(res.status).toBe(200);
    const roster = JSON.parse(await fs.readFile(rosterPath, 'utf-8'));
    expect(roster.connectCodes).toContain('NEW#1');
  });

  it('is idempotent - approving the same add twice does not duplicate the code', async () => {
    const url = approveLinkFor('add', 'DUP#1');
    await fetch(url);
    await fetch(url);
    const roster = JSON.parse(await fs.readFile(rosterPath, 'utf-8'));
    expect(roster.connectCodes.filter((c) => c === 'DUP#1')).toHaveLength(1);
  });

  it('removes a connect code on approve', async () => {
    await fs.writeFile(rosterPath, JSON.stringify({ connectCodes: ['GONE#1', 'STAY#2'] }));
    const res = await fetch(approveLinkFor('remove', 'GONE#1'));
    expect(res.status).toBe(200);
    const roster = JSON.parse(await fs.readFile(rosterPath, 'utf-8'));
    expect(roster.connectCodes).toEqual(['STAY#2']);
  });

  it('removing an absent code is a harmless no-op', async () => {
    await fs.writeFile(rosterPath, JSON.stringify({ connectCodes: ['STAY#2'] }));
    const res = await fetch(approveLinkFor('remove', 'ABSENT#1'));
    expect(res.status).toBe(200);
    const roster = JSON.parse(await fs.readFile(rosterPath, 'utf-8'));
    expect(roster.connectCodes).toEqual(['STAY#2']);
  });

  it('keeps every code when several requests are approved at the same moment', async () => {
    await fs.writeFile(rosterPath, JSON.stringify({ connectCodes: ['OLD#1', 'OLD#2'] }));
    const added = ['NEW#1', 'NEW#2', 'NEW#3', 'NEW#4'];
    await Promise.all(added.map((code) => fetch(approveLinkFor('add', code))));
    const roster = JSON.parse(await fs.readFile(rosterPath, 'utf-8'));
    expect([...roster.connectCodes].sort()).toEqual([...added, 'OLD#1', 'OLD#2']);
  });

  it('reports an error instead of replacing a roster it cannot read', async () => {
    const halfWritten = '{"connectCodes": ["OLD#1", "OLD';
    await fs.writeFile(rosterPath, halfWritten);
    const res = await fetch(approveLinkFor('add', 'NEW#1'));
    expect(res.status).toBe(500);
    expect(await fs.readFile(rosterPath, 'utf-8')).toBe(halfWritten);
  });

  it('rejects an expired token with 400 and makes no change', async () => {
    const res = await fetch(approveLinkFor('add', 'NOPE#1', { exp: Date.now() - 1000 }));
    expect(res.status).toBe(400);
    await expect(fs.access(rosterPath)).rejects.toThrow();
  });

  it('the reject link verifies the token but never touches the roster', async () => {
    const token = signApprovalToken(APPROVAL_SECRET, {
      action: 'add', code: 'SKIP#1', exp: Date.now() + 1000,
    });
    const res = await fetch(`${baseUrl}/tag-request/reject?token=${encodeURIComponent(token)}`);
    expect(res.status).toBe(200);
    await expect(fs.access(rosterPath)).rejects.toThrow();
  });

  it('returns 500 for approve links when approvals are not configured', async () => {
    await stopServer();
    await startServer();

    const token = signApprovalToken('irrelevant-since-unconfigured', {
      action: 'add', code: 'ABCD#123', exp: Date.now() + 1000,
    });
    const res = await fetch(`${baseUrl}/tag-request/approve?token=${encodeURIComponent(token)}`);
    expect(res.status).toBe(500);
  });
});

describe('formatAge', () => {
  it.each([
    [5 * 60000, '5m'],
    [65 * 60000, '1h 5m'],
    [3 * 24 * 3600000, '3 days'],
  ])('formats %p ms as %p', (ms, expected) => {
    expect(formatAge(ms)).toBe(expected);
  });
});

describe('createStalenessWatchdog', () => {
  const HOUR = 60 * 60 * 1000;
  const T0 = Date.UTC(2026, 11, 31, 12, 0);

  // A controllable clock + timestamp file, so a test can jump time forward
  // and "write" a new cron run without touching the filesystem.
  const setup = ({ updated = T0, notify = jest.fn().mockResolvedValue() } = {}) => {
    const state = { now: T0, updated };
    const watchdog = createStalenessWatchdog({
      timestampPath: '/data/timestamp.json',
      notify,
      now: () => state.now,
      readFile: async () => {
        if (state.updated === null) throw new Error('ENOENT');
        return JSON.stringify({ updated: state.updated });
      },
    });
    return { state, watchdog, notify };
  };

  it('stays quiet while data is fresh', async () => {
    const { state, watchdog, notify } = setup();
    state.now = T0 + 30 * 60000;
    expect((await watchdog.check()).stale).toBe(false);
    expect(notify).not.toHaveBeenCalled();
  });

  it('alerts once when data goes stale, not on every check', async () => {
    const { state, watchdog, notify } = setup();
    state.now = T0 + HOUR + 60000;
    await watchdog.check();
    state.now += 5 * 60000;
    await watchdog.check();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatch(/stale.*1h 1m ago \(2026-12-31 12:00 UTC\)/);
  });

  it('posts a recovery message once data updates again', async () => {
    const { state, watchdog, notify } = setup();
    state.now = T0 + 2 * HOUR;
    await watchdog.check();
    state.updated = state.now - 60000;
    await watchdog.check();
    await watchdog.check();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[1][0]).toMatch(/updating again/);
  });

  it('treats a missing timestamp file as stale', async () => {
    const { watchdog, notify } = setup({ updated: null });
    expect((await watchdog.check()).stale).toBe(true);
    expect(notify.mock.calls[0][0]).toMatch(/missing or unreadable/);
  });

  it('retries the alert on the next check if posting it failed', async () => {
    const notify = jest.fn()
      .mockRejectedValueOnce(new Error('Discord responded 500'))
      .mockResolvedValue();
    const { state, watchdog } = setup({ notify });
    state.now = T0 + 2 * HOUR;
    await expect(watchdog.check()).rejects.toThrow('Discord responded 500');
    await watchdog.check();
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe('describeSlippiPlayer', () => {
  const ranked = {
    found: true, displayName: 'Moj', rating: 2566.4, wins: 310, losses: 33, topCharacter: 'CAPTAIN_FALCON',
  };

  it('summarizes a ranked player with a profile link', () => {
    expect(describeSlippiPlayer('MOJ#383', ranked)).toBe(
      'Slippi: **Moj** · 2566 rating · 310W / 33L · mostly Captain Falcon · <https://slippi.gg/user/moj-383>',
    );
  });

  it('says when a player has no ranked sets this season', () => {
    expect(describeSlippiPlayer('NEW#1', {
      ...ranked, rating: null, wins: 0, losses: 0, topCharacter: null,
    })).toBe('Slippi: **Moj** · no ranked sets this season · <https://slippi.gg/user/new-1>');
  });

  it('warns when no Slippi account exists for the code', () => {
    expect(describeSlippiPlayer('ZZZ#1', { found: false })).toMatch(/No Slippi account found/);
  });

  it('says the lookup failed rather than guessing', () => {
    expect(describeSlippiPlayer('ZZZ#1', null)).toMatch(/lookup failed/);
  });

  it('neutralizes markdown and mentions in the Slippi display name', () => {
    const line = describeSlippiPlayer('X#1', { ...ranked, displayName: '**@everyone**' });
    expect(line).toContain('Slippi: **\\*\\*@​everyone\\*\\***');
    expect(line).not.toContain('@everyone');
  });
});

describe('lookupSlippiPlayer', () => {
  const respond = (body, ok = true) => jest.fn().mockResolvedValue({ ok, json: async () => body });

  it('reports a code with no Slippi account as not found', async () => {
    expect(await lookupSlippiPlayer(respond({ data: { getUser: null } }), 'ZZZ#1')).toEqual({ found: false });
  });

  it('summarizes a found player, picking their most-played character', async () => {
    const fetchStub = respond({
      data: {
        getUser: {
          displayName: 'Moj',
          rankedNetplayProfile: {
            ratingOrdinal: 2566, wins: 10, losses: 2,
            characters: [{ character: 'FALCO', gameCount: 3 }, { character: 'FOX', gameCount: 40 }],
          },
        },
      },
    });
    expect(await lookupSlippiPlayer(fetchStub, 'MOJ#383')).toEqual({
      found: true, displayName: 'Moj', rating: 2566, wins: 10, losses: 2, topCharacter: 'FOX',
    });
    const [url, options] = fetchStub.mock.calls[0];
    expect(url).toBe('https://internal.slippi.gg/graphql');
    expect(JSON.parse(options.body).variables).toEqual({ cc: 'MOJ#383', uid: 'MOJ#383' });
  });

  it('returns null (lookup failed) on an HTTP error or a network failure', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await lookupSlippiPlayer(respond({}, false), 'A#1')).toBeNull();
    expect(await lookupSlippiPlayer(jest.fn().mockRejectedValue(new Error('timeout')), 'A#1')).toBeNull();
    console.error.mockRestore();
  });
});

describe('POST /tag-request Slippi and roster context', () => {
  const postedContent = () => JSON.parse(fetchImpl.mock.calls[0][1].body).content;

  it('includes the Slippi summary in the Discord message', async () => {
    lookupPlayer.mockResolvedValue({
      found: true, displayName: 'Moj', rating: 2566, wins: 1, losses: 0, topCharacter: 'FOX',
    });
    await postTagRequest({ action: 'add', connectCode: 'moj#383' });
    expect(lookupPlayer).toHaveBeenCalledWith('MOJ#383');
    expect(postedContent()).toContain('Slippi: **Moj** · 2566 rating · 1W / 0L · mostly Fox');
  });

  it('notes when an add request is already on the leaderboard', async () => {
    await fs.writeFile(rosterPath, JSON.stringify({ connectCodes: ['ABCD#123'] }));
    await postTagRequest({ action: 'add', connectCode: 'ABCD#123' });
    expect(postedContent()).toContain('Already on the leaderboard');
  });

  it('notes when a remove request is not on the leaderboard', async () => {
    await postTagRequest({ action: 'remove', connectCode: 'ABCD#123' });
    expect(postedContent()).toContain('Not on the leaderboard');
  });

  it('adds no roster note in the normal case', async () => {
    await postTagRequest({ action: 'add', connectCode: 'ABCD#123' });
    expect(postedContent()).not.toMatch(/on the leaderboard/);
  });
});

describe('marking the request message as handled', () => {
  const MESSAGES_URL = `https://discord.com/api/v10/channels/${CHANNEL_ID}/messages`;

  beforeEach(async () => {
    await stopServer();
    await startServer({ approvalSecret: APPROVAL_SECRET, publicBaseUrl: PUBLIC_BASE_URL });
  });

  // A channel message whose buttons carry `token`, like the ones the
  // server posts, plus fetch responses for listing and editing.
  const serveChannel = (token, content = '**Add tag request**\nConnect code: `NEW#1`') => {
    const link = (path) => `${PUBLIC_BASE_URL}/tag-request/${path}?token=${encodeURIComponent(token)}`;
    const messages = [
      { id: '111', content: 'some other request', components: [] },
      {
        id: '222',
        content,
        components: [{ type: 1, components: [{ url: link('approve') }, { url: link('reject') }] }],
      },
    ];
    fetchImpl.mockImplementation(async (url) => (url === `${MESSAGES_URL}?limit=100`
      ? { ok: true, json: async () => messages }
      : { ok: true, status: 200, json: async () => ({}) }));
  };
  const edits = () => fetchImpl.mock.calls.filter(([, options]) => options && options.method === 'PATCH');
  const tokenFor = (action, code) => signApprovalToken(APPROVAL_SECRET, {
    action, code, exp: Date.now() + 60000,
  });

  it('marks the matching message approved and removes its buttons', async () => {
    const token = tokenFor('add', 'NEW#1');
    serveChannel(token);

    await fetch(`${baseUrl}/tag-request/approve?token=${encodeURIComponent(token)}`);

    expect(edits()).toHaveLength(1);
    const [url, options] = edits()[0];
    expect(url).toBe(`${MESSAGES_URL}/222`);
    const body = JSON.parse(options.body);
    expect(body.components).toEqual([]);
    expect(body.content).toMatch(/^\*\*Add tag request\*\*\nConnect code: `NEW#1`\n\n\*\*Status:\*\* ✅ Approved <t:\d+:f> - added to the leaderboard\.$/);
  });

  it('marks it rejected on reject', async () => {
    const token = tokenFor('add', 'NEW#1');
    serveChannel(token);

    await fetch(`${baseUrl}/tag-request/reject?token=${encodeURIComponent(token)}`);

    expect(JSON.parse(edits()[0][1].body).content).toMatch(/❌ Rejected <t:\d+:f> - no changes made\.$/);
  });

  it('replaces an earlier status instead of stacking a second one', async () => {
    const token = tokenFor('add', 'NEW#1');
    serveChannel(token, '**Add tag request**\n\n**Status:** ❌ Rejected <t:1:f> - no changes made.');

    await fetch(`${baseUrl}/tag-request/approve?token=${encodeURIComponent(token)}`);

    const { content } = JSON.parse(edits()[0][1].body);
    expect(content.match(/\*\*Status:\*\*/g)).toHaveLength(1);
    expect(content).toContain('✅ Approved');
  });

  it('skips the edit, but still approves, when the message is not found', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    serveChannel(tokenFor('add', 'OTHER#1'));

    const res = await fetch(`${baseUrl}/tag-request/approve?token=${encodeURIComponent(tokenFor('add', 'NEW#1'))}`);

    expect(res.status).toBe(200);
    expect(edits()).toHaveLength(0);
    const roster = JSON.parse(await fs.readFile(rosterPath, 'utf-8'));
    expect(roster.connectCodes).toContain('NEW#1');
    console.warn.mockRestore();
  });
});
