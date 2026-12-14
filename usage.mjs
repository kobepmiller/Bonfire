import fs from 'node:fs';
import {transcriptRecord,conversation,readTail,pollAgents,endedTurn,TURN_MS} from './triage.mjs';
import os from 'node:os';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

const HOME = process.env.HOME || os.homedir();
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const CODEX_DIR = process.env.CODEX_HOME || path.join(HOME, '.codex');
const DAY = 864e5;
const MAX_AGE = 7 * DAY;
const HOUR = 3600000;
const BURNING_MS = 120000;

export function fireLevel(flow) {
  return Math.min(1, Math.log1p(Math.max(0, flow) / 0.35) / Math.log1p(12 / 0.35));
}
export function fireName(level) {
  return level < 0.02 ? 'cold ashes' : level < 0.15 ? 'ember' : level < 0.40 ? 'small fire'
    : level < 0.70 ? 'campfire' : level < 0.90 ? 'bonfire' : 'inferno';
}
export function fireState(heat, coalHeat) {
  const ratePerMin = heat / 1.25;
  const level = fireLevel(ratePerMin);
  return {
    heat, coalHeat, ratePerMin, level, fire: fireName(level),
    flameHeight: level < 0.15 ? 0 : level ** 1.6,
    coalLevel: coalHeat / (6 + coalHeat),
  };
}

// Keep fractions of a cent across charges. If greedy change exceeds 12
// sprites, stack like denominations so the visible value stays exact.
export function makeChange(usd, carry = 0) {
  const amount = Math.round(usd * 1e10) + carry;
  let cents = Math.floor(amount / 1e8);
  const groups = [];
  for (const value of [1000, 500, 100, 25, 10, 5, 1]) {
    const count = Math.floor(cents / value);
    if (count) groups.push({ cents: value, count });
    cents %= value;
  }
  const pieces = [];
  let extra = 12 - groups.length;
  for (const group of groups) {
    const singles = Math.min(extra, group.count - 1);
    extra -= singles;
    pieces.push({ cents: group.cents, count: group.count - singles });
    for (let i = 0; i < singles; i++) pieces.push({ cents: group.cents, count: 1 });
  }
  return { pieces, carry: amount % 1e8 };
}

// Preparing the full history preserves each session's change across window
// switches and replay starts. No read or mutation of the live reader here.
export function prepareHistory(records) {
  const carry = new Map();
  return records.slice().sort((a,b) => a.t - b.t).map(e => {
    const change = makeChange(e.usd, carry.get(e.key));
    carry.set(e.key, change.carry);
    return { ...e, pieces: change.pieces };
  });
}

// Half-open intervals. Anchor the busiest rolling hour on a charge (or the
// last possible start), so a peak spanning a clock-hour boundary is included.
export function replayRange(history, until, { busiest, from, speed = 30 } = {}) {
  const first = until - MAX_AGE;
  if (from != null && (from < first || from >= until)) throw Error('Choose a --from time within the last seven days.');
  let start = from ?? until - HOUR, end = until;
  if (busiest) {
    let sum = 0, best = 0, left = 0;
    for (const e of history) {
      if (e.t >= until) break;
      if (e.t < first) { left++; continue; }
      sum += e.usd;
      while (history[left].t <= e.t - HOUR) sum -= history[left++].usd;
      if (sum > best) {
        best = sum;
        start = Math.min(history[left].t, until - HOUR);
      }
    }
    end = start + HOUR;
  }
  const total = history.reduce((n,e) => n + (e.t >= start && e.t < end ? e.usd : 0), 0);
  return { start, end, speed, total };
}
export const WINDOWS = [
  { label: '1h', hours: 1, words: 'the last hour' },
  { label: '6h', hours: 6, words: 'the last 6 hours' },
  { label: '24h', hours: 24, words: 'the last 24 hours' },
];

// ---------------------------------------------------------------- prices
// USD per million tokens: [model id prefix, input, cached input, output, long tier].
// Long tier is [prompt tokens above which it applies, input, cached input, output].
// Cache writes are 1.25x input (2x for Claude's 1-hour cache). Fast mode is 2x.
// Claude API price list as of 2026-11-03.
// OpenAI: developers.openai.com/api/docs/pricing, read 2026-12-11.
const PRICES = [
  ['claude-fable-5-2', 8, 0.2, 40], ['claude-mythos-5-2', 8, 0.2, 40],
  ['claude-fable-5-1', 10, 0.25, 50], ['claude-mythos-5-1', 10, 0.25, 50],
  ['claude-fable-5', 10, 1, 50], ['claude-mythos-5', 10, 1, 50],
  ['claude-opus-5-5', 4, 0.2, 20], ['claude-opus-5', 5, 0.5, 25],
  ['claude-opus-4-8', 5, 0.5, 25], ['claude-opus-4-7', 5, 0.5, 25],
  ['claude-opus-4-6', 5, 0.5, 25], ['claude-opus-4-5', 5, 0.5, 25],
  ['claude-opus-4', 15, 1.5, 75],
  ['claude-sonnet-5-5', 2, 0.1, 10], ['claude-sonnet-5', 2, 0.2, 10],
  ['claude-sonnet-4', 3, 0.3, 15],
  ['claude-haiku-5-5', 0.1, 0.01, 0.5, [100000, 0.5, 0.05, 2.5]],
  ['claude-haiku-4-5', 1, 0.1, 5], ['claude-3-5-haiku', 0.8, 0.08, 4],
  ['gpt-6.3-astra', 8, 0.4, 40, [272000, 16, 0.8, 60]],
  ['gpt-6.2-astra', 8, 0.4, 40, [272000, 16, 0.8, 60]],
  ['gpt-6-astra', 10, 1, 50, [272000, 20, 2, 75]],
  ['gpt-6.1-sol', 2, 0.1, 10, [272000, 4, 0.2, 15]],
  ['gpt-5.6-sol', 5, 0.5, 30, [272000, 10, 1, 45]],
].sort((a, b) => b[0].length - a[0].length);

export function usd(model, fresh, cached, write5m, write1h, output, fast) {
  if (typeof model !== 'string') return null;
  const p = PRICES.find((row) => model.startsWith(row[0]));
  if (!p) return null;
  let [, pin, pcached, pout, long] = p;
  if (long && fresh + cached + write5m + write1h > long[0]) [, pin, pcached, pout] = long;
  const cost = (fresh * pin + cached * pcached + write5m * pin * 1.25 + write1h * pin * 2 + output * pout) / 1e6;
  return fast ? cost * 2 : cost;
}

// ---------------------------------------------------------------- sessions and spend
const sessions = new Map(); // "tool:id" -> session
const events = [];
const seen = new Map();
const titles = new Map();
let indexStamp;

// The first working directory identifies the project. Later activity bumps
// its rank even if the agent has since changed directories.
const launches=new Map();
function rememberFolder(key,file,cwd,t){
  const launch=launches.get(key);
  if(launch)launch.last=Math.max(launch.last,t);
  // Within a log, record order also works for undated session metadata.
  if(launch&&(launch.file===file||t>=launch.first))return;
  if(typeof cwd!=='string'||!path.isAbsolute(cwd)||/[\x00-\x1f\x7f]/.test(cwd))return;
  launches.set(key,{file,cwd:path.resolve(cwd),first:t,last:launch?.last??t});
}
function folderHistory(){
  const history=new Map();
  for(const {cwd,last} of launches.values()){
    if(last>(history.get(cwd)||0))history.set(cwd,last);
  }
  return history;
}
export function recentFolders(history){
  const result=[];
  for(const [cwd] of [...history].sort((a,b)=>b[1]-a[1])){
    try{if(fs.statSync(cwd).isDirectory())result.push(cwd);}catch{}
    if(result.length===5)break;
  }
  return result;
}

function session(tool, id, cwd) {
  const key = tool + ':' + id;
  let s = sessions.get(key);
  if (!s) sessions.set(key, (s = { key, tool, id, cwd: '', title: '' }));
  if (typeof cwd === 'string' && cwd) s.cwd = cwd;
  return s;
}

// Usage is a session signal even when no list price is available.
function addEvent(s, t, cost, tokens = 0, model = '') {
  const now = Date.now();
  if (!Number.isFinite(t) || t <= now - MAX_AGE || t > now + 60000) return;
  if (!Number.isSafeInteger(tokens) || tokens < 0) tokens = 0;
  if (!(cost > 0 && Number.isFinite(cost)) && !tokens) return;
  if (!Number.isFinite(cost) || cost < 0) cost = null;
  const event = { seq: sequence++, t, usd: cost || 0, unpriced: cost === null, tokens,
    key: s.key, tool: s.tool, model: plain(model) };
  events.push(event);
  return event;
}

// Normal spend frames carry only state. Keep historical messages solely for
// replay, where reading the live tail would reveal future turns.
let replayText, agents=new Map();
function transcript(s,file,o,complete=false,replied=false){
  const t=Date.parse(o.timestamp);
  if(!Number.isFinite(t))return;
  if(file.path.includes('/subagents/'))return;
  if(complete)s.complete=Math.max(s.complete||0,t);
  if(replied)s.replied=Math.max(s.replied||0,t);
  // A session's own transcript, never a subagent's: those hold only side-chain
  // messages, and a card pointed at one would find nothing to show.
  if(t>=(s.logTime||0)){s.log=file.path;s.logTime=t;}
  if(!replayText)return;
  const list=replayText.get(s.key)||[];
  const record=transcriptRecord(o,s.key,list.length);
  if(!record)return;
  list.push(record);
  replayText.set(s.key,list);
}

// Each source is a folder of .jsonl logs, the substrings that mark a line worth
// parsing, and a function that turns one parsed line into spend.
const SOURCES = [
  {
    // Claude Code: the CLI, the desktop app and the IDE extensions all write these.
    dir: path.join(CLAUDE_DIR, 'projects'),
    markers: ['"usage"', '"ai-title"', '"custom-title"', '"assistant"', '"user"', '"cwd"'],
    line(o, file) {
      if (o.type === 'custom-title' || o.type === 'ai-title') {
        const s = session('claude', o.sessionId);
        if (o.customTitle) s.custom = o.customTitle;
        else if (o.aiTitle) s.title = o.aiTitle;
        return;
      }
      const m = o.message;
      if(o.sessionId&&!o.isSidechain&&(o.type==='assistant'||o.type==='user')&&m?.model!=='<synthetic>'){
        transcript(session('claude',o.sessionId,o.cwd),file,o,o.type==='assistant'&&m?.role==='assistant',o.type==='user');
      }
      const u = m && m.usage;
      if (!u || !o.sessionId || !m.model) return;
      // Claude forks can copy the same response into a new session's
      // transcript. Keep its original source even when the fork was read first.
      const id = m.id || o.requestId || (o.sessionId + '|' + o.timestamp);
      const prior = seen.get(id);
      if (prior) {
        if (file.created < prior.created) {
          prior.event.key = session('claude',o.sessionId,o.cwd).key;
          prior.created = file.created;
          prepared = [];
        }
        return;
      }
      const cc = u.cache_creation || {};
      const w1h = cc.ephemeral_1h_input_tokens || 0;
      const w5m = cc.ephemeral_5m_input_tokens ?? (u.cache_creation_input_tokens || 0) - w1h;
      const cost = usd(m.model, u.input_tokens || 0, u.cache_read_input_tokens || 0, w5m, w1h, u.output_tokens || 0, u.speed === 'fast');
      if (m.model === '<synthetic>') return;
      const tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + w5m + w1h + (u.output_tokens || 0);
      const event = addEvent(session('claude',o.sessionId,o.cwd),Date.parse(o.timestamp),cost,tokens,m.model);
      if (event) seen.set(id,{event,created:file.created});
    },
  },
  {
    // Codex CLI. Its input count includes the cached part.
    dir: path.join(CODEX_DIR, 'sessions'),
    markers: ['"session_meta"', '"turn_context"', '"token_count"', '"agent_message"', '"input_text"', '"output_text"', '"task_started"', '"task_complete"', '"user_message"', '"function_call"', '"custom_tool_call"', '"mcp_tool_call"', '"tool_call"', '"web_search_call"', '"function_call_output"', '"custom_tool_call_output"'],
    line(o, file) {
      const p = o.payload || {};
      if (o.type === 'session_meta') {
        file.sid = p.id || p.session_id;
        file.model = p.model || file.model;
        file.cwd = p.cwd;
      } else if (o.type === 'turn_context') {
        file.model = p.model || file.model;
        if (p.cwd) file.cwd = p.cwd;
      } else if ((o.type==='event_msg'&&['task_started','task_complete','user_message','agent_message'].includes(p.type))||
                 (o.type==='response_item'&&(p.type==='message'&&['assistant','user'].includes(p.role)||p.type?.endsWith?.('_call')||p.type?.endsWith?.('_call_output')))) {
        transcript(session('codex',file.sid||path.basename(file.path,'.jsonl'),file.cwd),file,o,
          p.type==='task_complete',p.type==='task_started'||p.type==='user_message');
      } else if (p.type === 'token_count' && p.info) {
        const u = p.info.last_token_usage;
        const total = p.info.total_token_usage && p.info.total_token_usage.total_tokens;
        if (!u || (total != null && total === file.total)) return; // Codex repeats the same count
        file.total = total;
        const cached = u.cached_input_tokens || 0;
        const written = u.cache_write_input_tokens || 0;
        const fresh = Math.max(0, (u.input_tokens || 0) - cached - written);
        const cost = usd(file.model || '', fresh, cached, written, 0, u.output_tokens || 0);
        addEvent(session('codex', file.sid || path.basename(file.path, '.jsonl'), file.cwd), Date.parse(o.timestamp), cost,
          u.total_tokens || (u.input_tokens || 0) + (u.output_tokens || 0), file.model);
      }
    },
  },
  {
    // Anything else: append {"ts","usd","session","label"} lines to ~/.bonfire/feed.jsonl.
    dir: path.join(HOME, '.bonfire'),
    filename: 'feed.jsonl',
    markers: ['"usd"'],
    line(o) {
      const s = session('feed', String(o.session || 'feed'));
      if (o.label) s.title = String(o.label);
      addEvent(s, Date.parse(o.ts) || Date.now(), Number(o.usd), Number(o.tokens) || 0);
    },
  },
];

// ---------------------------------------------------------------- reading the logs
const files = new Map(); // path -> { path, src, size, offset, carry, queued, mtime }
let queue = []; // files with unread bytes, newest first
let bytesTotal = 0;
let bytesDone = 0;

function walk(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
    unreadable.delete(dir);
  } catch (err) {
    if (err.code !== 'ENOENT') unreadable.add(dir);
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
}

function discover() {
  const cutoff = Date.now() - MAX_AGE;
  for (const src of SOURCES) {
    const found = [];
    if (src.filename) found.push(path.join(src.dir, src.filename));
    else walk(src.dir, found);
    for (const p of found) {
      let st;
      try {
        st = fs.lstatSync(p);
        if (!st.isFile()) continue;
      } catch (err) {
        if (err.code !== 'ENOENT') unreadable.add(p);
        continue;
      }
      if (st.mtimeMs < cutoff) continue;
      let f = files.get(p);
      if (!f) files.set(p, (f = { path: p, src, created: st.birthtimeMs || st.mtimeMs, size: 0, offset: 0, carry: null, queued: false, mtime: 0 }));
      if (st.size === f.size && !unreadable.has(p)) continue;
      if (st.size < f.size) {
        bytesTotal -= f.size - f.offset;
        f.size = f.offset = 0;
        f.carry = null;
      }
      bytesTotal += st.size - f.size;
      f.size = st.size;
      f.mtime = st.mtimeMs;
      if (!f.queued) queue.push(f);
      f.queued = true;
    }
  }
  queue.sort((a, b) => b.mtime - a.mtime);
}

function readSome(budget) {
  while (budget > 0 && queue.length) {
    const f = queue[0];
    const want = Math.min(budget, 8 << 20, f.size - f.offset);
    const buf = Buffer.allocUnsafe(want);
    let got = 0;
    let fd;
    try {
      fd = fs.openSync(f.path, 'r');
      got = fs.readSync(fd, buf, 0, want, f.offset);
      unreadable.delete(f.path);
    } catch {
      unreadable.add(f.path);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    f.offset += got;
    bytesDone += got;
    budget -= got;
    if (got) scan(f, buf.subarray(0, got));
    if (!got || f.offset >= f.size) {
      queue.shift();
      f.queued = false;
      if (!got && f.offset < f.size) {
        bytesTotal -= f.size - f.offset;
        f.size = f.offset;
      }
    }
  }
}

// Logs run to gigabytes, mostly tool output. Search the raw bytes for the
// markers and parse only the lines that hold one.
function scan(f, chunk) {
  let buf = f.carry ? Buffer.concat([f.carry, chunk]) : chunk;
  const end = buf.lastIndexOf(10);
  f.carry = end === buf.length - 1 ? null : Buffer.from(buf.subarray(end + 1));
  if (end < 0) return;
  buf = buf.subarray(0, end + 1);
  const starts = new Set();
  for (const m of f.src.markers) {
    for (let i = buf.indexOf(m); i >= 0; i = buf.indexOf(m, buf.indexOf(10, i) + 1)) {
      starts.add(buf.lastIndexOf(10, i) + 1);
    }
  }
  for (const s of [...starts].sort((a, b) => a - b)) {
    let o;
    try {
      o = JSON.parse(buf.toString('utf8', s, buf.indexOf(10, s)));
    } catch {
      continue;
    }
    if(o&&typeof o==='object'){
      f.src.line(o,f);
      if(!f.src.filename&&!o.isSidechain&&!f.path.includes('/subagents/')){
        const claude=f.src===SOURCES[0];
        const key=claude?'claude:'+(o.sessionId||f.path):'codex:'+(f.sid||f.path);
        const cwd=claude?o.cwd:f.cwd;
        const t=Date.parse(o.timestamp||o.payload?.timestamp);
        if(Number.isFinite(t)||cwd)rememberFolder(key,f.path,cwd,Number.isFinite(t)?t:f.mtime);
      }
    }
  }
}

// Claude Code keeps one small file per running session: pid, name, status.
let live = new Map(); // claude session id -> registry record
const unreadable = new Set();
function readRegistry() {
  // Thread titles distinguish conversations opened in the same workspace.
  try {
    const index = path.join(CODEX_DIR, 'session_index.jsonl');
    const stamp = fs.statSync(index).mtimeMs;
    if (stamp !== indexStamp) {
      for (const line of fs.readFileSync(index, 'utf8').split('\n')) {
        if (!line) continue;
        try {
          const r = JSON.parse(line);
          if (r.id && r.thread_name) titles.set(r.id, plain(r.thread_name));
        } catch {}
      }
      indexStamp = stamp;
    }
  } catch {}
  const dir = path.join(CLAUDE_DIR, 'sessions');
  const next = new Map();
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {}
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (!Number.isInteger(r.pid) || r.pid <= 0) continue;
      process.kill(r.pid, 0); // throws when the process is gone
      next.set(r.sessionId, r);
    } catch {}
  }
  live = next;
}

// ---------------------------------------------------------------- the numbers on screen
const plain = (s) => String(s).replace(/[^\x20-\x7e]/g, '').trim().slice(0, 256);
function nameOf(s) {
  const r = s.tool === 'claude' && live.get(s.id);
  return plain(s.custom || (r && r.name) || (s.tool === 'codex' && titles.get(s.id)) || s.title || path.basename(s.cwd || '')) || plain(s.id);
}

export const money = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function ago(ms) {
  const s = ms / 1000;
  return s < 60 ? `${s | 0}s` : s < 3600 ? `${(s / 60) | 0}m` : s < 172800 ? `${(s / 3600) | 0}h` : `${(s / 86400) | 0}d`;
}
export function stateAt(history, now, index = 0, { after = now, metadata = new Map(), appended = Infinity, since = -Infinity } = {}) {
  const win = WINDOWS[index], from = now - win.hours * HOUR;
  const rows = new Map();
  let heat = 0, coalHeat = 0, hourlySpend=0;
  for (const e of history) {
    if (e.t > now) break;
    const age = now - e.t;
    if(age<HOUR)hourlySpend+=e.usd;
    const fast = e.usd * Math.exp(-age / 75000);
    const slow = e.usd * Math.exp(-age / 600000);
    heat += fast;
    coalHeat += slow;
    if (e.t <= from) continue;
    let s = rows.get(e.key);
    if (!s) {
      const meta = metadata.get(e.key) || {};
      s = { key: e.key, name: meta.name || e.name || e.key, tool: e.tool || 'feed',
        cwd: meta.cwd, pid: meta.pid, spent: 0, tokens: 0, unpriced: 0, heat: 0,
        coalHeat: 0, lastSpend: -Infinity, fresh: 0, charges: [] };
      rows.set(e.key,s);
    }
    s.last = e.t;
    s.model = e.model || '';
    s.spent += e.usd;
    s.tokens += e.tokens || 0;
    if (e.unpriced) s.unpriced++;
    s.heat += fast;
    s.coalHeat += slow;
    if (e.usd > 0) {
      s.lastSpend = e.t;
      if (e.t > after || (e.seq >= appended && e.t >= since)) {
        s.fresh += e.usd;
        s.charges.push({ t: e.t, usd: e.usd, pieces: e.pieces });
      }
    }
  }
  const list = [...rows.values()].sort((a,b) => b.last - a.last);
  for (const s of list) {
    Object.assign(s, fireState(s.heat, s.coalHeat));
    s.perMin = s.ratePerMin;
    const end=metadata.get(s.key)?.completed;
    if(s.spent>0 && end>=s.lastSpend && end<=now && now-end<TURN_MS){
      s.yourTurn=end;
      const job=metadata.get(s.key)?.jobId;
      if(job&&job!==s.key.slice(7)&&/^[\w][\w-]*$/.test(job))s.jobId=job;
    }
    // Heat still follows the original spend clock. A completed turn only
    // changes the lantern's presentation and rank.
    s.burning = now - s.lastSpend < BURNING_MS;
    const quiet = ago(now - s.last);
    s.status = s.yourTurn ? 'your turn '+ago(now-s.yourTurn) : s.burning ? money(s.perMin) + '/min'
      : !s.spent && s.unpriced ? 'unpriced'
      : (metadata.get(s.key)?.ended ? 'ended ' : 'paused ') + quiet;
  }
  const sum = field => list.reduce((n,s) => n + s[field], 0);
  return {
    index, window: win.label, windows: WINDOWS.map(w => w.label), words: win.words,
    ...fireState(heat,coalHeat), hourlySpend, total: sum('spent'), nInWindow: list.length, tokens: sum('tokens'),
    nBurning: list.filter(s=>s.burning).length, unpriced: sum('unpriced'),
    reading: null, unreadable: 0, sessions: list,
  };
}

let prepared = [], sequence = 0;
function historyAt(now) {
  if (prepared.length !== events.length) {
    // Prune only when new data arrives. The sequence survives pruning.
    let keep = 0;
    for (const e of events) if (e.t >= now - MAX_AGE) events[keep++] = e;
    events.length = keep;
    prepared = prepareHistory(events);
  }
  return prepared;
}

function describe(replay) {
  const metadata = new Map();
  for (const s of sessions.values()) {
    const pid = !replay && s.tool === 'claude' ? live.get(s.id)?.pid : undefined;
    const completed=replay?undefined:endedTurn(s,live.get(s.id),agents);
    const jobId=s.tool==='claude'&&completed?agents.get(s.id)?.jobId:undefined;
    metadata.set(s.key,{name:nameOf(s),cwd:s.cwd,pid,completed,jobId,ended:!replay&&!pid&&s.tool==='claude'});
  }
  return metadata;
}

export function snapshot(index = 0, now = Date.now(), cursor = {}) {
  const state = stateAt(historyAt(now), now, index, { ...cursor, metadata: describe(false) });
  state.reading = queue.length && bytesTotal ? Math.floor(100 * bytesDone / bytesTotal) : null;
  state.unreadable = unreadable.size;
  return state;
}

export function scanAll() {
  discover();
  readSome(Infinity);
  readRegistry();
  return historyAt(Date.now());
}

export function replayFrame(history, range, elapsed, index, after = range.start - 1, metadata) {
  const time = range.start + Math.floor(elapsed * range.speed);
  const now = Math.min(time, range.end - 1);
  const state = stateAt(history, now, index, { after, metadata });
  state.replay = { ...range, now, done: now >= range.end - 1 };
  return state;
}

if (parentPort && workerData?.bonfireReader) startReader(parentPort, workerData);
export function startReader(port, { index = 0, replay } = {}) {
  replayText=replay?new Map():null;
  let nextAgents=0, polling=false,recent=[],nextFolders=0;
  let visible=new Set(), clock=0;
  let nextScan = 0, nextFrame = 0, range, started, metadata;
  // While the initial scan is in progress, only animate arrivals since
  // startup. Afterward, the sequence catches appends with late timestamps.
  let after = Date.now(), since = after, appended = 0;
  function send() {
    let state;
    if (range) {
      const elapsed = after < range.start ? 0 : performance.now()-started;
      state = replayFrame(prepared, range, elapsed, index, after, metadata);
      after = state.replay.now;
      state.unreadable = unreadable.size;
    } else if (replay) {
      state = stateAt([], Date.now(), index);
      state.reading = Math.floor(100 * bytesDone / (bytesTotal || 1));
    } else {
      const now = Date.now();
      state = snapshot(index, now, { after, appended, since });
      if(now>=nextFolders||!queue.length&&since!==-Infinity){
        recent=recentFolders(folderHistory());
        nextFolders=now+2000;
      }
      state.folders=recent;
      appended = sequence;
      if (!queue.length) since = -Infinity;
      after = now;
    }
    visible=new Set(state.sessions.map(s=>s.key));
    clock=state.replay?.now??after;
    port.postMessage(state);
    return state.replay?.done;
  }
  port.on('message', i => {
    if(i?.kind==='preview'){
      let item=null;
      if(visible.has(i.key)){
        if(replay)item=conversation(replayText.get(i.key)||[],clock);
        else item=readTail(sessions.get(i.key)?.log,i.key);
      }
      port.postMessage({kind:'preview',id:i.id,item:item||null});
      return;
    }
    if(i?.kind==='answered'&&!replay&&visible.has(i.key)){
      const s=sessions.get(i.key);
      if(s)s.replied=Date.now();
      send();
      return;
    }
    if (Number.isInteger(i) && WINDOWS[i]) { index = i; send(); }
  });
  function tick() {
    const now = Date.now();
    if (now >= nextScan && !range) {
      discover();
      readRegistry();
      nextScan = replay ? Infinity : now + 1000;
    }
    readSome(32 << 20);
    if(!replay&&!polling&&now>=nextAgents&&Array.from(sessions.values()).some(s=>
      s.tool==='claude'&&now-s.complete<TURN_MS&&(!live.has(s.id)||live.get(s.id).kind==='bg'||live.get(s.id).jobId))){
      nextAgents=now+10000;polling=true;
      pollAgents(states=>{agents=states;polling=false;});
    }
    if (replay && !range && !queue.length) {
      for(const list of replayText.values())list.sort((a,b)=>a.t-b.t);
      range = replayRange(historyAt(now), now, replay);
      metadata = describe(true);
      after = range.start - 1;
      started = performance.now();
    }
    if (now >= nextFrame || !queue.length) {
      if (send()) return;
      nextFrame = now + 400;
    }
    setTimeout(tick, queue.length ? 5 : replay ? 50 : 500);
  }
  tick();
}
