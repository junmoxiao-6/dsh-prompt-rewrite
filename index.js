/**
 * Host half of `dsh-prompt-rewrite`.
 *
 * The edit action itself is a Web-client concern: the Client bundle replaces the
 * durable `user` Chat node renderer and, on save, forks the Session at the
 * message's prefix, re-submits the rewritten text and swaps the visible
 * conversation to the replacement.
 *
 * Because DSH Session logs are append-only, a rewrite physically creates a new
 * Session. Restoring the previous version therefore has to archive/unarchive
 * Sessions, and that bookkeeping needs a small durable store shared by every
 * browser — this half owns it plus the same-origin JSON routes the Client uses:
 *
 *   GET  /api/prompt-rewrite/chain?session=<id>
 *        → { versions, index, canUndo, canRedo, current }
 *   POST /api/prompt-rewrite/record   { from, to, seq? }
 *        → record one rewrite edge (drops any redo versions after `from`)
 *   POST /api/prompt-rewrite/move     { session, dir: 'undo' | 'redo' }
 *        → { target, version, versions, canUndo, canRedo }
 *
 * The state file lives under `$DSH_HOME/prompt-rewrite/chains.json` and holds
 * only Session ids and an index; it never stores conversation content.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const ROUTE_PREFIX = '/api/prompt-rewrite';
const STATE_VERSION = 1;
const MAX_BODY = 64 * 1024;
const MAX_SESSION_ID = 256;

/** Root of the durable plugin state. */
function stateDir() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.length > 0
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh');
  return join(home, 'prompt-rewrite');
}

function statePath() {
  return join(stateDir(), 'chains.json');
}

function emptyState() {
  return { version: STATE_VERSION, chains: [], bySession: {} };
}

function loadState() {
  try {
    const raw = JSON.parse(readFileSync(statePath(), 'utf8'));
    if (raw === null || typeof raw !== 'object' || raw.version !== STATE_VERSION) return emptyState();
    const chains = Array.isArray(raw.chains) ? raw.chains.filter(chain => chain !== null && typeof chain === 'object' && Array.isArray(chain.sessions)) : [];
    const bySession = raw.bySession !== null && typeof raw.bySession === 'object' && !Array.isArray(raw.bySession) ? raw.bySession : {};
    const state = { version: STATE_VERSION, chains, bySession };
    // Drop mappings whose chain no longer exists or no longer holds the session.
    for (const [sessionId, index] of Object.entries(state.bySession)) {
      const chain = state.chains[index];
      if (chain === undefined || !chain.sessions.includes(sessionId)) delete state.bySession[sessionId];
    }
    for (let index = 0; index < state.chains.length; index += 1) {
      const chain = state.chains[index];
      if (chain.sessions.length === 0) continue;
      if (typeof chain.index !== 'number' || !Number.isInteger(chain.index)) chain.index = chain.sessions.length - 1;
      chain.index = Math.min(Math.max(chain.index, 0), chain.sessions.length - 1);
      for (const sessionId of chain.sessions) state.bySession[sessionId] = index;
    }
    return state;
  } catch {
    return emptyState();
  }
}

function saveState(state) {
  mkdirSync(dirname(statePath()), { recursive: true });
  const temporary = statePath() + '.tmp';
  writeFileSync(temporary, JSON.stringify(state), 'utf8');
  renameSync(temporary, statePath());
}

function chainIndexOf(state, sessionId) {
  const index = state.bySession[sessionId];
  return typeof index === 'number' && state.chains[index] !== undefined ? index : undefined;
}

function chainView(state, sessionId) {
  const index = chainIndexOf(state, sessionId);
  if (index === undefined) return { versions: 1, index: 0, canUndo: false, canRedo: false, current: sessionId };
  const chain = state.chains[index];
  return {
    versions: chain.sessions.length,
    index: chain.index,
    canUndo: chain.index > 0,
    canRedo: chain.index < chain.sessions.length - 1,
    current: chain.sessions[chain.index],
  };
}

/**
 * Record one rewrite: `to` replaces `from`. Any redo versions after `from` are
 * dropped first, so editing an older restored version starts a new future.
 */
function recordRewrite(state, from, to, seq) {
  if (typeof from !== 'string' || typeof to !== 'string') throw new Error('from and to must be session ids');
  if (from.length === 0 || to.length === 0 || from.length > MAX_SESSION_ID || to.length > MAX_SESSION_ID) {
    throw new Error('invalid session id');
  }
  if (from === to) throw new Error('a rewrite needs two different sessions');
  let index = chainIndexOf(state, from);
  if (index === undefined) {
    index = state.chains.push({ sessions: [from], index: 0, edits: {} }) - 1;
    state.bySession[from] = index;
  }
  const chain = state.chains[index];
  if (chain.index < chain.sessions.length - 1) {
    for (const dropped of chain.sessions.slice(chain.index + 1)) delete state.bySession[dropped];
    chain.sessions = chain.sessions.slice(0, chain.index + 1);
  }
  if (!chain.sessions.includes(to)) {
    chain.sessions.push(to);
    state.bySession[to] = index;
  }
  chain.index = chain.sessions.indexOf(to);
  chain.edits = chain.edits !== null && typeof chain.edits === 'object' ? chain.edits : {};
  if (typeof seq === 'number' && Number.isFinite(seq)) chain.edits[to] = { seq };
  delete chain.edits[from];
  saveState(state);
  return chainView(state, to);
}

/** Move the chain cursor by one version and return the target view. */
function moveVersion(state, sessionId, direction) {
  const index = chainIndexOf(state, sessionId);
  if (index === undefined) throw new Error('this conversation has no rewrite history');
  const chain = state.chains[index];
  const delta = direction === 'undo' ? -1 : direction === 'redo' ? 1 : undefined;
  if (delta === undefined) throw new Error('direction must be undo or redo');
  const target = chain.index + delta;
  if (target < 0) throw new Error('already at the first version');
  if (target >= chain.sessions.length) throw new Error('already at the latest version');
  chain.index = target;
  saveState(state);
  return {
    target: chain.sessions[target],
    version: target + 1,
    versions: chain.sessions.length,
    canUndo: target > 0,
    canRedo: target < chain.sessions.length - 1,
  };
}

function sendJson(res, status, value) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Route one same-origin request under ROUTE_PREFIX. */
async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://dsh.invalid');
  const route = url.pathname.startsWith(ROUTE_PREFIX) ? url.pathname.slice(ROUTE_PREFIX.length) : '';
  const method = (req.method || 'GET').toUpperCase();
  try {
    if (route === '/chain' && method === 'GET') {
      const sessionId = url.searchParams.get('session');
      if (sessionId === null || sessionId === '') return sendJson(res, 400, { error: 'session is required' });
      return sendJson(res, 200, chainView(loadState(), sessionId));
    }
    if (route === '/record' && method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const state = loadState();
      const view = recordRewrite(state, body.from, body.to, body.seq);
      return sendJson(res, 200, view);
    }
    if (route === '/move' && method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (typeof body.session !== 'string' || body.session === '') return sendJson(res, 400, { error: 'session is required' });
      const state = loadState();
      return sendJson(res, 200, moveVersion(state, body.session, body.dir));
    }
    return sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    return sendJson(res, 400, { error: (error && error.message) || String(error) });
  }
}

export function apply(ctx) {
  try {
    ctx.inject(['webServer'], scoped => {
      scoped.effect(() => scoped.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: (req, res) => {
          void handle(req, res);
        },
      }), 'dsh-prompt-rewrite: chain routes');
    });
  } catch {
    // A Host without webServer simply loses restore history; editing still works.
  }
}
