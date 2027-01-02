const http = require('http');
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const CONNECT_CODE_RE = /^[A-Z0-9]+#[0-9]+$/;
const MAX_FIELD_LENGTH = 200;
const MAX_BODY_BYTES = 5000;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 5;
// From everyone together, so many addresses can't flood the mods' channel.
const MAX_TOTAL_PER_WINDOW = 40;
const APPROVAL_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// The sites allowed to call this API from a browser. Access-Control-Allow-
// Origin can only name one origin, so the request's Origin is echoed back
// when it's on the list (and Vary: Origin keeps caches from serving one
// site's answer to another). Other origins get no header, so browsers block
// them; non-browser clients never send Origin and don't need it.
const DEFAULT_ALLOWED_ORIGINS = [
  'https://costasford.github.io',
  'https://costasford.com',
  'https://nsl.costasford.com',
];

function setCorsHeaders(req, res, allowedOrigins) {
  const { origin } = req.headers;
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sendHtml(res, status, title, message) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>`
    + `<body style="font-family: sans-serif; max-width: 32rem; margin: 4rem auto; text-align: center;">`
    + `<h1>${title}</h1><p>${message}</p></body></html>`);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      data += chunk;
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const truncate = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

// Breaks @everyone/@here/role/user mention parsing without otherwise
// mangling the text, so free-text fields can't be used to ping a server.
// Line breaks become spaces, so a field can't pass off text of its own as
// another line of the message.
const sanitizeForDiscord = (value) => value.replace(/\s+/g, ' ').replace(/@/g, '@​');

const base64url = (buffer) => buffer.toString('base64url');

// Plain Discord "Incoming Webhooks" (the kind created from channel settings)
// have no owning application identity, and Discord silently drops any
// `components` field sent through them - the request still succeeds (200,
// no error), the buttons just never appear. Posting through the bot's own
// token via the regular channel-message endpoint is the officially
// supported path for messages with components, confirmed against the real
// API: same button payload, webhook -> components: [], bot token -> real
// button objects came back.
const DISCORD_API_VERSION = 10;
function discordMessagesUrl(channelId) {
  return `https://discord.com/api/v${DISCORD_API_VERSION}/channels/${channelId}/messages`;
}

// Posts a message as the bot. Throws on a non-2xx so each caller decides
// whether a failure is fatal (tag requests) or best-effort (announcements).
async function postDiscordMessage({
  fetchImpl, botToken, channelId, body,
}) {
  const res = await fetchImpl(discordMessagesUrl(channelId), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bot ${botToken}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Discord responded ${res.status}`);
  }
}

// --- Slippi lookup, to give mods context on each request ---

const SLIPPI_GRAPHQL_URL = 'https://internal.slippi.gg/graphql';
// The request still posts if Slippi is slow; it just says the lookup failed.
const SLIPPI_LOOKUP_TIMEOUT_MS = 5000;
// A trimmed version of the query cron/slippi.ts uses: only what the
// message needs. Slippi returns getUser: null for a code with no account.
const SLIPPI_QUERY = `query UserProfilePageQuery($cc: String, $uid: String) {
  getUser(connectCode: $cc, fbUid: $uid) {
    displayName
    rankedNetplayProfile { ratingOrdinal wins losses characters { character gameCount } }
  }
}`;

/**
 * Returns { found: false } when Slippi has no account for the code, a
 * player summary when it does, or null when the lookup itself failed
 * (timeout, network, unexpected response) - so the message can tell
 * "this code doesn't exist" apart from "we couldn't check".
 */
async function lookupSlippiPlayer(fetchImpl, connectCode) {
  try {
    const res = await fetchImpl(SLIPPI_GRAPHQL_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        operationName: 'UserProfilePageQuery',
        query: SLIPPI_QUERY,
        variables: { cc: connectCode, uid: connectCode },
      }),
      signal: AbortSignal.timeout(SLIPPI_LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || !json.data) return null;
    const user = json.data.getUser;
    if (!user) return { found: false };

    const profile = user.rankedNetplayProfile;
    const topCharacter = ((profile && profile.characters) || [])
      .reduce((best, c) => (!best || c.gameCount > best.gameCount ? c : best), null);
    return {
      found: true,
      displayName: user.displayName,
      rating: profile ? profile.ratingOrdinal : null,
      wins: (profile && profile.wins) || 0,
      losses: (profile && profile.losses) || 0,
      topCharacter: topCharacter ? topCharacter.character : null,
    };
  } catch (error) {
    console.error('Slippi lookup failed:', error.message);
    return null;
  }
}

// Slippi display names are user-chosen, so neutralize Discord markdown
// (and mentions, via sanitizeForDiscord) before putting one in bold.
const escapeMarkdown = (value) => value.replace(/[\\*_`~|>]/g, '\\$&');

// 'CAPTAIN_FALCON' -> 'Captain Falcon'
const formatCharacter = (character) => character.toLowerCase().split('_')
  .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
  .join(' ');

const slippiProfileUrl = (connectCode) => {
  const [tag, number] = connectCode.split('#');
  return `https://slippi.gg/user/${tag.toLowerCase()}-${number}`;
};

function describeSlippiPlayer(connectCode, player) {
  if (player === null) return 'Slippi: lookup failed - check the code by hand.';
  if (!player.found) {
    return '⚠️ **No Slippi account found for this connect code** - double-check it before approving.';
  }
  const parts = [`Slippi: **${sanitizeForDiscord(escapeMarkdown(player.displayName))}**`];
  if (player.rating === null || player.wins + player.losses === 0) {
    parts.push('no ranked sets this season');
  } else {
    parts.push(`${Math.round(player.rating)} rating`, `${player.wins}W / ${player.losses}L`);
    if (player.topCharacter) parts.push(`mostly ${formatCharacter(player.topCharacter)}`);
  }
  // Angle brackets stop Discord from unfurling a big link preview.
  parts.push(`<${slippiProfileUrl(connectCode)}>`);
  return parts.join(' · ');
}

// Marks where the status line starts, so a second click (e.g. Reject after
// Approve, from a saved link) replaces the old status instead of stacking.
const STATUS_MARKER = '\n\n**Status:**';

// The cron job writes timestamp.json after every successful run (~11 min
// apart). An hour without one means several runs in a row failed or the
// job is down - long enough not to alert on one Slippi API hiccup.
const STALE_AFTER_MS = 60 * 60 * 1000;
const STALENESS_CHECK_EVERY_MS = 5 * 60 * 1000;

const formatAge = (ms) => {
  const totalMinutes = Math.floor(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 48) return `${Math.floor(hours / 24)} days`;
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
};

/**
 * Alerts once when the leaderboard data goes stale, and once more when it
 * recovers. It lives in this container rather than in the cron job because
 * a crashed or hung cron job can't report on itself; this one shares the
 * data volume and already holds the bot token.
 *
 * `alerted` is only flipped after notify() succeeds, so a failed post is
 * retried on the next check instead of being silently lost.
 */
function createStalenessWatchdog({
  timestampPath,
  notify,
  staleAfterMs = STALE_AFTER_MS,
  now = Date.now,
  readFile = (p) => fs.readFile(p, 'utf-8'),
}) {
  let alerted = false;

  const check = async () => {
    let updated = null;
    try {
      ({ updated } = JSON.parse(await readFile(timestampPath)));
    } catch (error) {
      // Missing or unreadable counts as stale - there's no data to trust.
    }
    const ageMs = typeof updated === 'number' ? now() - updated : Infinity;
    const stale = ageMs > staleAfterMs;

    if (stale && !alerted) {
      const when = Number.isFinite(ageMs)
        ? `The last update was ${formatAge(ageMs)} ago (${new Date(updated).toISOString().slice(0, 16).replace('T', ' ')} UTC).`
        : 'timestamp.json is missing or unreadable.';
      await notify(`⚠️ **Leaderboard data is stale.** ${when} The cron job may be down, or Slippi's API may be failing. Check \`docker logs norcalslippileaderboard-leaderboard-cron-1\` on the droplet.`);
      alerted = true;
    } else if (!stale && alerted) {
      await notify(`✅ **Leaderboard data is updating again** (last update ${formatAge(ageMs)} ago).`);
      alerted = false;
    }
    return { stale, ageMs };
  };

  return { check };
}

// Signs {action, code, exp} into a compact, tamper-evident token so the
// Approve/Reject links in the Discord message can carry out (or discard) a
// specific request without any server-side session state. Anyone with the
// secret can forge one, but the secret never leaves the server - the token
// is only as sensitive as the private Discord channel it's posted into.
function signApprovalToken(secret, payload) {
  const body = base64url(Buffer.from(JSON.stringify(payload)));
  const sig = base64url(crypto.createHmac('sha256', secret).update(body).digest());
  return `${body}.${sig}`;
}

function verifyApprovalToken(secret, token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expectedSig = base64url(crypto.createHmac('sha256', secret).update(body).digest());
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8'));
  } catch (error) {
    return null;
  }
  if (typeof payload.exp !== 'number' || Date.now() > payload.exp) return null;
  if (payload.action !== 'add' && payload.action !== 'remove') return null;
  if (!CONNECT_CODE_RE.test(payload.code || '')) return null;
  return payload;
}

// Only a missing file counts as an empty roster. Any other failure is thrown,
// so an approval can't replace a roster it couldn't read with a single code.
async function readRoster(rosterPath) {
  try {
    return JSON.parse(await fs.readFile(rosterPath, 'utf-8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { connectCodes: [], lastUpdated: '', description: 'Auto-created by tag-request-api.' };
  }
}

async function writeRoster(rosterPath, roster) {
  await fs.mkdir(path.dirname(rosterPath), { recursive: true });
  // Write a copy, then swap it in: the cron job reads this file too, and a
  // rename means it sees the old roster or the new one, never half of one.
  const tempPath = `${rosterPath}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(roster, null, 2));
  await fs.rename(tempPath, rosterPath);
}

// Applies an approved add/remove to the shared roster file. Idempotent -
// approving the same token twice (e.g. a double click) is a harmless no-op
// the second time, which is what lets the token stay stateless rather than
// needing a "have we already used this one" store.
async function updateRoster(rosterPath, { action, code }) {
  const roster = await readRoster(rosterPath);
  const codes = new Set(roster.connectCodes || []);
  const hadCode = codes.has(code);
  if (action === 'add') codes.add(code);
  else codes.delete(code);

  const changed = action === 'add' ? !hadCode : hadCode;
  if (changed) {
    await writeRoster(rosterPath, {
      ...roster,
      connectCodes: [...codes],
      lastUpdated: new Date().toISOString(),
    });
  }
  return changed;
}

// Approvals run one at a time. Each one reads the roster, changes it and
// writes it back, so two at once would both start from the same list and the
// second write would drop the first one's change.
let lastApproval = Promise.resolve();
function applyApproval(rosterPath, payload) {
  const result = lastApproval.then(() => updateRoster(rosterPath, payload));
  // A failed approval shouldn't block the ones queued behind it.
  lastApproval = result.catch(() => {});
  return result;
}

// Who is asking. Every request arrives through Caddy, so the socket's address
// is Caddy's own. Caddy discards any X-Forwarded-For a visitor sends and puts
// the address it saw there; the last entry is the one the nearest proxy added.
const clientAddress = (req) => (
  (req.headers['x-forwarded-for'] || '').split(',').pop().trim()
  || req.socket.remoteAddress
  || 'unknown'
);

// null for an address that isn't valid, such as "//host:bad".
const parseUrl = (value) => {
  try {
    return new URL(value, 'http://localhost');
  } catch (error) {
    return null;
  }
};

/**
 * Builds a Node http.Server for the tag-request endpoint.
 * Exported as a factory (rather than a single top-level server instance)
 * so it can be constructed with test doubles - a fake fetchImpl and an
 * isolated rate-limit map - without needing a real Discord bot token or
 * bleeding rate-limit state between test cases.
 */
function createServer({
  botToken,
  channelId,
  announceChannelId = null,
  allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
  fetchImpl = fetch,
  // Injectable so tests don't hit Slippi's real API.
  lookupPlayer = (connectCode) => lookupSlippiPlayer(fetchImpl, connectCode),
  requestLog = new Map(),
  approvalSecret = null,
  publicBaseUrl = null,
  rosterPath = path.join(__dirname, 'data', 'roster.json'),
}) {
  const isRateLimited = (ip) => {
    const now = Date.now();
    // Forget visitors whose requests have all expired, so the log can't grow forever.
    requestLog.forEach((times, key) => {
      const recent = times.filter((t) => now - t < WINDOW_MS);
      if (recent.length) requestLog.set(key, recent);
      else requestLog.delete(key);
    });
    const mine = requestLog.get(ip) || [];
    const total = [...requestLog.values()].reduce((sum, times) => sum + times.length, 0);
    if (mine.length >= MAX_REQUESTS_PER_WINDOW || total >= MAX_TOTAL_PER_WINDOW) return true;
    requestLog.set(ip, [...mine, now]);
    return false;
  };

  const buildApprovalComponents = (action, connectCode) => {
    if (!approvalSecret || !publicBaseUrl) return undefined;
    const token = signApprovalToken(approvalSecret, {
      action,
      code: connectCode,
      exp: Date.now() + APPROVAL_TOKEN_TTL_MS,
    });
    const approveUrl = `${publicBaseUrl}/tag-request/approve?token=${encodeURIComponent(token)}`;
    const rejectUrl = `${publicBaseUrl}/tag-request/reject?token=${encodeURIComponent(token)}`;
    return [{
      type: 1,
      components: [
        {
          type: 2, style: 5, label: 'Approve', url: approveUrl,
        },
        {
          type: 2, style: 5, label: 'Reject', url: rejectUrl,
        },
      ],
    }];
  };

  const handleTagRequest = async (req, res) => {
    if (isRateLimited(clientAddress(req))) {
      sendJson(res, 429, { error: 'Too many requests. Please try again later.' });
      return;
    }

    let body;
    try {
      body = JSON.parse(await readBody(req, MAX_BODY_BYTES));
    } catch (error) {
      sendJson(res, 400, { error: 'Invalid request body.' });
      return;
    }

    let action = null;
    if (body.action === 'add' || body.action === 'remove') {
      action = body.action;
    }
    const connectCode = typeof body.connectCode === 'string'
      ? body.connectCode.trim().toUpperCase()
      : '';
    const displayName = sanitizeForDiscord(truncate(body.displayName, MAX_FIELD_LENGTH).trim());
    const context = sanitizeForDiscord(truncate(body.context, MAX_FIELD_LENGTH).trim());

    if (!action || !CONNECT_CODE_RE.test(connectCode)) {
      sendJson(res, 400, { error: 'A valid action and connect code (e.g. ABCD#123) are required.' });
      return;
    }

    // Both run in parallel; neither can fail the request (lookupPlayer
    // returns null on error, and an unreadable roster counts as empty here
    // because it's only used for a note in the message).
    const [player, roster] = await Promise.all([
      lookupPlayer(connectCode),
      readRoster(rosterPath).catch(() => ({ connectCodes: [] })),
    ]);
    const onRoster = (roster.connectCodes || []).includes(connectCode);

    const lines = [
      `**${action === 'add' ? 'Add' : 'Remove'} tag request**`,
      `Connect code: \`${connectCode}\``,
    ];
    if (displayName) lines.push(`Name: ${displayName}`);
    if (context) lines.push(`Context: ${context}`);
    lines.push(describeSlippiPlayer(connectCode, player));
    if (action === 'add' && onRoster) lines.push('ℹ️ Already on the leaderboard - approving changes nothing.');
    if (action === 'remove' && !onRoster) lines.push('ℹ️ Not on the leaderboard - nothing to remove.');

    try {
      await postDiscordMessage({
        fetchImpl,
        botToken,
        channelId,
        body: {
          content: lines.join('\n'),
          components: buildApprovalComponents(action, connectCode),
        },
      });
    } catch (error) {
      console.error('Failed to post tag request to Discord:', error);
      sendJson(res, 502, { error: 'Could not deliver the request right now. Please try again later.' });
      return;
    }

    sendJson(res, 200, { ok: true });
  };

  // Best-effort - a failed announcement shouldn't turn an already-successful
  // approval into an error page, so failures are logged and swallowed here
  // rather than propagated to the caller.
  const announceApproval = async (payload) => {
    if (!announceChannelId) return;
    const verb = payload.action === 'add' ? 'added to' : 'removed from';
    try {
      await postDiscordMessage({
        fetchImpl,
        botToken,
        channelId: announceChannelId,
        body: { content: `\`${payload.code}\` was ${verb} the Melee leaderboard.` },
      });
    } catch (error) {
      console.error('Failed to post leaderboard announcement:', error);
    }
  };

  // Best-effort, like announcements: edits the original request message to
  // show how it was handled and removes its buttons. Link buttons don't say
  // which message they came from, so it finds the message by matching the
  // signed token in its button URLs against recent channel messages.
  const markRequestHandled = async (token, status) => {
    try {
      const listRes = await fetchImpl(`${discordMessagesUrl(channelId)}?limit=100`, {
        headers: { authorization: `Bot ${botToken}` },
      });
      if (!listRes.ok) throw new Error(`Discord responded ${listRes.status}`);
      const messages = await listRes.json();

      const linksToToken = (message) => (message.components || []).some(
        (row) => (row.components || []).some((button) => {
          try {
            return new URL(button.url).searchParams.get('token') === token;
          } catch (error) {
            return false;
          }
        }),
      );
      const message = Array.isArray(messages) ? messages.find(linksToToken) : null;
      if (!message) {
        console.warn('Request message not found in the last 100 - skipping status edit.');
        return;
      }

      const original = message.content.split(STATUS_MARKER)[0];
      const editRes = await fetchImpl(`${discordMessagesUrl(channelId)}/${message.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bot ${botToken}` },
        body: JSON.stringify({ content: `${original}${STATUS_MARKER} ${status}`, components: [] }),
      });
      if (!editRes.ok) throw new Error(`Discord responded ${editRes.status}`);
    } catch (error) {
      console.error('Failed to mark tag request as handled:', error);
    }
  };

  const handleApprovalLink = async (req, res, { apply }) => {
    if (!approvalSecret) {
      sendHtml(res, 500, 'Not configured', 'Approval links are not enabled on this server.');
      return;
    }

    const { searchParams } = new URL(req.url, 'http://localhost');
    const token = searchParams.get('token');
    const payload = verifyApprovalToken(approvalSecret, token);
    if (!payload) {
      sendHtml(res, 400, 'Link expired or invalid', 'This approval link is no longer valid.');
      return;
    }

    // Discord renders <t:unix:f> in each viewer's own timezone.
    const when = `<t:${Math.floor(Date.now() / 1000)}:f>`;

    if (!apply) {
      await markRequestHandled(token, `❌ Rejected ${when} - no changes made.`);
      sendHtml(res, 200, 'Rejected', `No changes made for \`${payload.code}\`.`);
      return;
    }

    const changed = await applyApproval(rosterPath, payload);
    if (changed) await announceApproval(payload);
    const verb = payload.action === 'add' ? 'added to' : 'removed from';
    await markRequestHandled(token, changed
      ? `✅ Approved ${when} - ${verb} the leaderboard.`
      : `✅ Approved ${when} - no change needed (already ${payload.action === 'add' ? 'on' : 'off'} the roster).`);
    const detail = changed
      ? `\`${payload.code}\` will be ${verb} the leaderboard within 8 minutes.`
      : `\`${payload.code}\` was already ${payload.action === 'add' ? 'on' : 'off'} the roster - no change needed.`;
    sendHtml(res, 200, 'Approved', detail);
  };

  return http.createServer(async (req, res) => {
    setCorsHeaders(req, res, allowedOrigins);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = parseUrl(req.url);
    if (!url) {
      sendJson(res, 400, { error: 'Invalid address.' });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/tag-request') {
      try {
        await handleTagRequest(req, res);
      } catch (error) {
        console.error('Unexpected error handling tag request:', error);
        sendJson(res, 500, { error: 'Unexpected error.' });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/tag-request/approve') {
      try {
        await handleApprovalLink(req, res, { apply: true });
      } catch (error) {
        console.error('Unexpected error applying approval:', error);
        sendHtml(res, 500, 'Unexpected error', 'Something went wrong applying this request.');
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/tag-request/reject') {
      try {
        await handleApprovalLink(req, res, { apply: false });
      } catch (error) {
        console.error('Unexpected error processing rejection:', error);
        sendHtml(res, 500, 'Unexpected error', 'Something went wrong processing this request.');
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found.' });
  });
}

module.exports = {
  createServer,
  createStalenessWatchdog,
  formatAge,
  lookupSlippiPlayer,
  describeSlippiPlayer,
  sanitizeForDiscord,
  CONNECT_CODE_RE,
  signApprovalToken,
  verifyApprovalToken,
};

if (require.main === module) {
  const botToken = process.env.DISCORD_BOT_TOKEN;
  const channelId = process.env.DISCORD_CHANNEL_ID;
  if (!botToken || !channelId) {
    console.error('DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID must both be set - refusing to start.');
    process.exit(1);
  }

  if (!process.env.APPROVAL_SECRET) {
    console.warn('APPROVAL_SECRET is not set - tag requests will be posted without Approve/Reject buttons.');
  }

  const port = process.env.PORT || 3001;
  const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
  const server = createServer({
    botToken,
    channelId,
    announceChannelId: process.env.DISCORD_ANNOUNCE_CHANNEL_ID || null,
    // Comma-separated, e.g. "https://costasford.com,https://nsl.costasford.com".
    allowedOrigins: process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
      : DEFAULT_ALLOWED_ORIGINS,
    approvalSecret: process.env.APPROVAL_SECRET || null,
    publicBaseUrl: process.env.PUBLIC_BASE_URL || null,
    rosterPath: path.join(dataDir, 'roster.json'),
  });
  server.listen(port, () => {
    console.log(`tag-request-api listening on ${port}`);
  });

  const alertChannelId = process.env.DISCORD_ALERT_CHANNEL_ID;
  if (alertChannelId) {
    const watchdog = createStalenessWatchdog({
      timestampPath: path.join(dataDir, 'timestamp.json'),
      notify: (content) => postDiscordMessage({
        fetchImpl: fetch, botToken, channelId: alertChannelId, body: { content },
      }),
    });
    const runCheck = () => watchdog.check().catch((error) => {
      console.error('Staleness check failed (will retry):', error);
    });
    runCheck();
    setInterval(runCheck, STALENESS_CHECK_EVERY_MS);
    console.log('Staleness watchdog enabled.');
  } else {
    console.warn('DISCORD_ALERT_CHANNEL_ID is not set - stale-data alerts are disabled.');
  }
}
