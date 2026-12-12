'use strict';
/**
 * 逐鹿中原 · 联机服务端
 *
 * 硬性约束：CommonJS、零 npm 依赖，只用 node 内置模块（http / crypto / path / fs）。
 * 实时架构：下行 SSE（EventSource）+ 上行 fetch POST。不使用 WebSocket。
 *
 * 运行：
 *   node server.js                  # 127.0.0.1:3100
 *   PORT=8080 node server.js        # 环境变量
 *   node server.js --port 3100 --host 0.0.0.0
 *
 * 引擎契约（engine.js，由 engine-dev 提供）：
 *   module.exports = { meta, create, action, view }
 * 本文件不实现任何规则，只做「房间 / 座位 / 广播 / 鉴权」。
 */

const http = require('http');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

const PUBLIC_DIR = path.join(__dirname, 'public');

// 引擎文件路径。ZHULU_ENGINE 仅用于自测注入替身引擎，正常情况不要设置。
const ENGINE_PATH = process.env.ZHULU_ENGINE
  ? path.resolve(process.env.ZHULU_ENGINE)
  : path.join(__dirname, 'engine.js');

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉 I/O/0/1
const DEFAULT_PORT = 3100;
// 云托管会注入 PORT：此时必须绑 0.0.0.0 才能被反向代理访问；本地仍绑回环地址更安全
const DEFAULT_HOST = process.env.PORT ? '0.0.0.0' : '127.0.0.1';

const MAX_BODY = 128 * 1024; // 请求体上限 128KB
const MAX_CHAT = 100; // 聊天保留条数
const CHAT_GAP_MS = 500; // 同一玩家发言最小间隔
// 会话 cookie：小程序/内嵌浏览器可能拿不到自定义头，用 cookie 作为等价凭证
const SESSION_COOKIE = 'zl_tok';
const MAX_SPECTATORS = 10;
const PING_MS = 20000; // SSE 保活间隔
const EMPTY_ROOM_TTL = 10 * 60 * 1000; // 无人 10 分钟回收
const HARD_TTL = 2 * 60 * 60 * 1000; // 最长保留 2 小时
const GC_MS = 60000;

const SEAT_COLORS = ['#b93a20', '#0f766e', '#7c3aed', '#b45309', '#0369a1', '#be123c'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const ALLOWED_EXT = new Set(Object.keys(MIME));

// ---------------------------------------------------------------------------
// 内存状态
// ---------------------------------------------------------------------------

/** token -> { id, name, createdAt, lastSeenAt } */
const sessions = new Map();
/** roomCode -> room */
const rooms = new Map();

// 进程标识：托管环境若起了多个实例，靠它一眼看出请求被分到了不同进程
const INSTANCE_ID = crypto.randomBytes(4).toString('hex');

let playerSeq = 0;
let chatSeq = 0;

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function now() {
  return Date.now();
}

function randomCode() {
  let out = '';
  while (out.length < 6) {
    // 用 crypto 保证足够随机，mod 32 无偏
    out += ROOM_CODE_CHARS[crypto.randomInt(0, ROOM_CODE_CHARS.length)];
  }
  return out;
}

function newPlayerId() {
  playerSeq += 1;
  return 'p_' + playerSeq.toString(36) + crypto.randomBytes(2).toString('hex');
}

function newToken() {
  return crypto.randomBytes(16).toString('hex');
}

/** 昵称清洗：去首尾空格、去控制字符、按「字符」截断到 16（避免把 emoji 切成半个） */
function sanitizeName(raw) {
  let s = typeof raw === 'string' ? raw : '';
  s = s.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const chars = Array.from(s);
  if (chars.length > 16) s = chars.slice(0, 16).join('');
  return s;
}

function sanitizeRoomName(raw, fallback) {
  let s = typeof raw === 'string' ? raw : '';
  s = s.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (s.length > 20) s = s.slice(0, 20);
  return s || fallback;
}

function sanitizeChat(raw) {
  let s = typeof raw === 'string' ? raw : '';
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (s.length > 200) s = s.slice(0, 200);
  return s;
}

/**
 * 触发值只在开房时决定，与人数无关（v5.4）。
 * 合法区间 4–24，越界或非法就当没填，用默认 7。
 */
const DEFAULT_TRIGGER = 7;
const TRIGGER_MIN = 4;
const TRIGGER_MAX = 24;

function clampTrigger(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n)) return DEFAULT_TRIGGER;
  if (n < TRIGGER_MIN || n > TRIGGER_MAX) return DEFAULT_TRIGGER;
  return n;
}

// ---------------------------------------------------------------------------
// 引擎装载（支持热加载：engine.js 后到也能直接用）
// ---------------------------------------------------------------------------

let engineCache = null;
let engineMtime = 0;

function getEngine() {
  let st;
  try {
    st = fs.statSync(ENGINE_PATH);
  } catch (e) {
    engineCache = null;
    return null;
  }
  if (engineCache && st.mtimeMs === engineMtime) return engineCache;
  try {
    const resolved = require.resolve(ENGINE_PATH);
    delete require.cache[resolved];
    const mod = require(ENGINE_PATH);
    const ok =
      mod &&
      typeof mod.create === 'function' &&
      typeof mod.action === 'function' &&
      typeof mod.view === 'function' &&
      mod.meta &&
      typeof mod.meta === 'object';
    if (!ok) {
      console.error('[逐鹿中原] engine.js 导出不符合契约，已忽略');
      return engineCache;
    }
    engineCache = mod;
    engineMtime = st.mtimeMs;
    return engineCache;
  } catch (e) {
    console.error('[逐鹿中原] engine.js 加载失败：', e && e.message);
    return engineCache;
  }
}

// ---------------------------------------------------------------------------
// AI 策略模块（同 engine 一样热加载）
// ---------------------------------------------------------------------------

// 两套 AI：
//   basic = ai.js（启发式规则，快、稳，2026 年一直用到现在的陪练）
//   pro   = ai-pro.js（全局评估 + 1-ply 试算，实测对 basic 胜率高 8–10pp）
// 各自的 mtime 单独判断，改哪个热加载哪个，不影响另一个。
const AI_LEVELS = {
  basic: { file: path.join(__dirname, 'ai.js'), cache: null, mtime: 0 },
  pro: { file: path.join(__dirname, 'ai-pro.js'), cache: null, mtime: 0 },
};

function normalizeAiLevel(x) {
  return x === 'basic' ? 'basic' : 'pro';   // 默认高级：房主不选就是最强的
}

function getAI(level) {
  const key = normalizeAiLevel(level);
  const slot = AI_LEVELS[key];
  let st;
  try {
    st = fs.statSync(slot.file);
  } catch (e) {
    // 高级 AI 文件缺失时退回基础 AI，绝不让牌桌因为一个文件没部署就停摆
    return key === 'pro' ? getAI('basic') : slot.cache;
  }
  if (slot.cache && st.mtimeMs === slot.mtime) return slot.cache;
  try {
    const resolved = require.resolve(slot.file);
    delete require.cache[resolved];
    const mod = require(slot.file);
    if (mod && typeof mod.pickAction === 'function') {
      slot.cache = mod;
      slot.mtime = st.mtimeMs;
    }
    return slot.cache;
  } catch (e) {
    console.error('[逐鹿中原] ' + path.basename(slot.file) + ' 加载失败：', e && e.message);
    if (key === 'pro') return getAI('basic');
    return slot.cache;
  }
}

function engineMeta() {  const eng = getEngine();
  const meta = eng && eng.meta ? eng.meta : null;
  return {
    id: (meta && meta.id) || 'zhulu',
    name: (meta && meta.name) || '逐鹿中原',
    tagline: (meta && meta.tagline) || '三国运筹',
    emoji: (meta && meta.emoji) || '🏯',
    minPlayers: Number((meta && meta.minPlayers) || 3),
    maxPlayers: Number((meta && meta.maxPlayers) || 6),
    seatLabels: (meta && Array.isArray(meta.seatLabels) && meta.seatLabels) || ['一', '二', '三', '四', '五', '六'],
    rules: (meta && Array.isArray(meta.rules) && meta.rules) || [],
    ready: !!eng,
  };
}

// ---------------------------------------------------------------------------
// HTTP 辅助
// ---------------------------------------------------------------------------

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, error, code) {
  sendJson(res, status, { error, code: code || 'ERROR' });
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        finish({ error: '请求体过大', code: 'BODY_TOO_LARGE' });
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return finish({ data: {} });
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return finish({ data: {} });
      try {
        const parsed = JSON.parse(raw);
        finish({ data: parsed && typeof parsed === 'object' ? parsed : {} });
      } catch (e) {
        finish({ error: '请求体不是合法 JSON', code: 'BAD_JSON' });
      }
    });
    req.on('error', () => finish({ error: '读取请求失败', code: 'BAD_REQUEST' }));
  });
}

/** 从 Cookie 头里取某个键（托管网关会改写 Authorization，故保留 cookie 兜底） */
function cookieOf(req, key) {
  const raw = req.headers['cookie'];
  if (!raw) return '';
  for (const part of String(raw).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === key) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

/**
 * 令牌候选列表，按优先级：Authorization → ?token= → cookie。
 *
 * 托管网关（如公网发布的反向代理）会给请求注入它自己的
 * `Authorization: Bearer sit_...`，把客户端带的令牌顶掉。所以不能只取第一个，
 * 必须逐个比对会话表，命中哪个用哪个。
 */
function tokenCandidates(req, query) {
  const out = [];
  const auth = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(auth).trim());
  if (m && m[1]) out.push(m[1].trim());
  if (query) {
    const q = query.get('token');
    if (q) out.push(String(q).trim());
  }
  const ck = cookieOf(req, SESSION_COOKIE);
  if (ck) out.push(ck);
  return out.filter(Boolean);
}

/** 返回 { session } 或 { error } */
function authOf(req, query) {
  const list = tokenCandidates(req, query);
  for (const token of list) {
    const s = sessions.get(token);
    if (s) {
      s.lastSeenAt = now();
      return { session: s, token };
    }
  }
  if (list.length === 0) return { error: '登录状态已失效', code: 'UNAUTHORIZED' };
  return { error: '登录状态已失效', code: 'UNAUTHORIZED' };
}

// ---------------------------------------------------------------------------
// 房间
// ---------------------------------------------------------------------------

function newRoom({ code, name, hostId, trigger, heroes, aiLevel }) {
  const room = {
    code,
    name,
    hostId,
    trigger,
    heroes: !!heroes,   // 主公技：可选规则，默认关闭
    aiLevel: normalizeAiLevel(aiLevel),   // 补位 AI 的难度（basic | pro）
    phase: 'lobby', // lobby | playing | over
    round: 1,
    rev: 1,
    createdAt: now(),
    updatedAt: now(),
    members: [], // { id, name, seat, isSpectator, joinedAt, connected, streams:Set, wins, lastChatAt }
    state: null, // 引擎 state
    chat: [],
    history: [],
  };
  rooms.set(code, room);
  return room;
}

function playersOf(room) {
  return room.members.filter((m) => !m.isSpectator).sort((a, b) => a.seat - b.seat);
}

function spectatorsOf(room) {
  return room.members.filter((m) => m.isSpectator);
}

function findMember(room, playerId) {
  return room.members.find((m) => m.id === playerId) || null;
}

function freeSeat(room) {
  const used = new Set(playersOf(room).map((m) => m.seat));
  const max = engineMeta().maxPlayers;
  for (let i = 0; i < max; i += 1) {
    if (!used.has(i)) return i;
  }
  return -1;
}

/**
 * 开局前把座位压紧成 0..n-1。
 * 原因：引擎按数组下标分配 seat（players[i] → seat i），而房间座位可能因中途有人
 * 离开而变稀疏（如 0、2）。不压紧会导致 engine.view({seat:2}) 读到 undefined。
 */
function compactSeats(room) {
  const players = playersOf(room);
  players.forEach((m, i) => {
    m.seat = i;
  });
  return players;
}

function addMember(room, session, { asSpectator }) {
  const meta = engineMeta();
  const players = playersOf(room);
  const spect = spectatorsOf(room);
  const wantSit = !asSpectator;
  const canSit = wantSit && room.phase === 'lobby' && players.length < meta.maxPlayers;
  const seat = canSit ? freeSeat(room) : -1;
  if (!canSit && spect.length >= MAX_SPECTATORS) {
    return { error: '房间里已经挤满了，稍后再试', code: 'ROOM_FULL' };
  }
  const member = {
    id: session.id,
    name: session.name,
    seat,
    isSpectator: seat < 0,
    joinedAt: now(),
    connected: false,
    streams: new Set(),
    wins: 0,
    lastChatAt: 0,
  };
  room.members.push(member);
  room.updatedAt = now();
  pushSystem(
    room,
    member.isSpectator ? `👀 ${member.name} 进入观战` : `${meta.seatLabels[seat] || '?'} 号位 · ${member.name} 入座`
  );
  if (!room.hostId) {
    room.hostId = member.id;
    member.isHostLead = true;
  }
  return { member };
}

// ---------------------------------------------------------------------------
// AI 玩家
// ---------------------------------------------------------------------------

const AI_NAMES = ['曹操', '刘备', '孙权', '诸葛亮', '周瑜', '司马懿', '关羽', '赵云', '郭嘉', '陆逊'];
let aiSeq = 0;

/** 找一个没被占用的 AI 名字 */
function pickAiName(room) {
  const used = new Set(room.members.map((m) => m.name));
  const pool = AI_NAMES.filter((n) => !used.has(n));
  if (pool.length) return pool[Math.floor(Math.random() * pool.length)];
  aiSeq += 1;
  return 'AI·' + aiSeq;
}

/**
 * 往房间里加一个 AI 玩家（占一个座位）。
 * AI 是「虚拟成员」：没有 token、不连 SSE，由服务端在它的回合代打。
 */
function addAiPlayer(room) {
  const meta = engineMeta();
  const players = playersOf(room);
  if (room.phase !== 'lobby') return { error: '对局开始后不能加 AI', code: 'NOT_LOBBY' };
  if (players.length >= meta.maxPlayers) return { error: `座位已满（最多 ${meta.maxPlayers} 人）`, code: 'SEATS_FULL' };

  const seat = freeSeat(room);
  if (seat < 0) return { error: '没有空座位了', code: 'SEATS_FULL' };

  aiSeq += 1;
  const member = {
    id: 'ai_' + aiSeq + '_' + Math.random().toString(36).slice(2, 7),
    name: pickAiName(room),
    seat,
    isSpectator: false,
    isAI: true,
    joinedAt: now() + aiSeq, // 保证排在真人玩家之后
    connected: true,         // AI 永远在线
    streams: new Set(),
    wins: 0,
    lastChatAt: 0,
  };
  room.members.push(member);
  room.updatedAt = now();
  pushSystem(room, `🤖 ${member.name}（AI）入座`);
  return { member };
}

/** 房间里是否有 AI */
function hasAi(room) {
  return room.members.some((m) => m.isAI);
}

/** 当前该行动的是不是 AI；是则返回该成员 */
function currentAi(room) {
  if (room.phase !== 'playing' || !room.state) return null;
  const seat = room.state.turnSeat;
  if (seat == null || seat < 0) return null;
  return room.members.find((m) => m.isAI && m.seat === seat) || null;
}

function pushSystem(room, text) {
  chatSeq += 1;
  room.chat.push({
    id: 'c_' + chatSeq,
    kind: 'system',
    playerId: null,
    name: null,
    seq: chatSeq,
    text,
    at: now(),
  });
  if (room.chat.length > MAX_CHAT) room.chat.splice(0, room.chat.length - MAX_CHAT);
}

function transferHost(room) {
  const players = playersOf(room);
  const pool = players.length ? players : room.members.slice();
  if (!pool.length) return null;
  pool.sort((a, b) => a.joinedAt - b.joinedAt);
  room.hostId = pool[0].id;
  return pool[0];
}

// ---------------------------------------------------------------------------
// RoomView 组装（每人一份，隐藏别人的手牌）
// ---------------------------------------------------------------------------

function memberDto(room, m) {
  return {
    id: m.id,
    name: m.name,
    seat: m.seat,
    isHost: m.id === room.hostId,
    isSpectator: m.isSpectator,
    isAI: !!m.isAI,
    connected: !!m.connected,
    wins: m.wins || 0,
    color: m.seat >= 0 ? SEAT_COLORS[m.seat % SEAT_COLORS.length] : '#8a7663',
  };
}

function configOf(room) {
  const meta = engineMeta();
  const players = playersOf(room);
  const spect = spectatorsOf(room);
  const canStart =
    room.phase === 'lobby' && players.length >= meta.minPlayers && players.length <= meta.maxPlayers;
  let startBlockedReason = '';
  if (room.phase !== 'lobby') startBlockedReason = '对局已经开始了';
  else if (players.length < meta.minPlayers)
    startBlockedReason = `还差 ${meta.minPlayers - players.length} 人，至少 ${meta.minPlayers} 人才能开局`;
  else if (players.length > meta.maxPlayers) startBlockedReason = `人数超过上限 ${meta.maxPlayers}`;
  return {
    minPlayers: meta.minPlayers,
    maxPlayers: meta.maxPlayers,
    playerCount: players.length,
    spectatorCount: spect.length,
    canStart,
    startBlockedReason,
    engineReady: meta.ready,
    canJoin: room.phase === 'lobby' && players.length < meta.maxPlayers,
    canJoinAsSpectator: spect.length < MAX_SPECTATORS,
  };
}

function gameViewOf(room, seat) {
  if (room.phase === 'lobby' || !room.state) return null;
  const eng = getEngine();
  if (!eng) return null;
  try {
    return eng.view({ state: room.state, seat });
  } catch (e) {
    console.error('[逐鹿中原] engine.view 抛错：', e && e.message);
    return { error: '牌桌渲染失败', hint: '引擎异常，请刷新或稍后重试', log: [] };
  }
}

function roomView(room, viewer) {
  const meta = engineMeta();
  const seat = viewer && !viewer.isSpectator ? viewer.seat : -1;
  return {
    code: room.code,
    name: room.name,
    trigger: room.trigger,
    heroes: room.heroes === true,
    aiLevel: normalizeAiLevel(room.aiLevel),
    phase: room.phase,
    round: room.round,
    rev: room.rev,
    hostId: room.hostId,
    createdAt: room.createdAt,
    serverTime: now(),
    meta,
    members: room.members.map((m) => memberDto(room, m)),
    me: viewer ? memberDto(room, viewer) : null,
    chat: room.chat.slice(-MAX_CHAT),
    history: room.history.slice(0, 20),
    config: configOf(room),
    gameView: gameViewOf(room, seat),
  };
}

/** 向房间里所有 SSE 连接推送各自视角的整包 RoomView */
function broadcast(room) {
  room.updatedAt = now();
  for (const m of room.members) {
    if (!m.streams || m.streams.size === 0) continue;
    let payload;
    try {
      payload = 'event: room\ndata: ' + JSON.stringify(roomView(room, m)) + '\n\n';
    } catch (e) {
      console.error('[逐鹿中原] 序列化 RoomView 失败：', e && e.message);
      continue;
    }
    for (const res of m.streams) {
      try {
        res.write(payload);
      } catch (e) {
        /* 连接已断，close 事件会清理 */
      }
    }
  }
}

/** 只推某一个人（比如刚连上） */
function sendTo(res, room, member, event, extra) {
  try {
    const payload = JSON.stringify(roomView(room, member));
    res.write(`event: ${event || 'room'}\ndata: ${payload}\n\n`);
  } catch (e) {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// AI 回合驱动
// ---------------------------------------------------------------------------

const AI_STEP_DELAY = Number(process.env.ZHULU_AI_DELAY || 900); // 每步间隔，便于观战
const AI_MAX_ACTIONS_PER_TURN = 24; // 防死循环

/**
 * 一步 AI：如果该 AI 行动，就替他走一步，返回是否做了动作。
 * 设计要点：
 *  - AI 与真人共用同一套 engine.action 校验，非法动作会被拒绝（作弊不了）。
 *  - 任何引擎报错都兜住，绝不让 AI 把服务端打崩。
 */
function aiStep(room) {
  if (room.phase !== 'playing' || !room.state) return false;
  const eng = getEngine();
  const ai = getAI(room.aiLevel);
  if (!eng || !ai) return false;

  const bot = currentAi(room);
  if (!bot) return false;

  let acted = false;

  // ---- 先试试打「不占行动」的计谋（每回合最多打 1 张，避免滚雪球） ----
  if ((bot.moteTurns || 0) !== room.state.turnSeat + ':' + room.state.round) {
    const moteAct = ai.pickAction(room.state, bot.seat, eng, 'mote');
    if (moteAct) {
      const r = eng.action({ state: room.state, seat: bot.seat, action: moteAct });
      if (r && !r.error && r.state) {
        room.state = r.state;
        room.rev += 1;
        bot.moteTurns = room.state.turnSeat + ':' + room.state.round;
        acted = true;
      }
    }
  }

  // ---- 主行动 ----
  const act = ai.pickAction(room.state, bot.seat, eng, 'turn');
  if (act) {
    const r = eng.action({ state: room.state, seat: bot.seat, action: act });
    if (r && !r.error && r.state) {
      room.state = r.state;
      room.rev += 1;
      acted = true;
    } else if (r && r.error) {
      // 计划被拒 → 退化为最保守的动作，保证不会卡住
      const fallback = eng.action({ state: room.state, seat: bot.seat, action: { type: 'endTurn' } });
      if (fallback && !fallback.error && fallback.state) {
        room.state = fallback.state;
        room.rev += 1;
        acted = true;
      }
    }
  }

  if (!acted) {
    // 什么都做不了 → 结束回合，避免僵死
    const r = eng.action({ state: room.state, seat: bot.seat, action: { type: 'endTurn' } });
    if (r && !r.error && r.state) {
      room.state = r.state;
      room.rev += 1;
      acted = true;
    }
  }

  if (acted) {
    room.aiSteps = (room.aiSteps || 0) + 1;
    finishGame(room);
    broadcast(room);
  }
  return acted;
}

/**
 * 驱动 AI 连续行动，直到轮到真人或对局结束。
 * 用 setTimeout 分步执行，让 SSE 能把中间过程推给观战者。
 */
function pumpAi(room) {
  if (!room || room.phase !== 'playing') return;
  if (room.aiTimer) return; // 已有排程

  const schedule = () => {
    room.aiTimer = null;
    if (!room || !rooms.has(room.code)) return;
    if (room.phase !== 'playing') return;
    const bot = currentAi(room);
    if (!bot) return; // 轮到真人了，停下

    let guard = 0;
    let did = false;
    // 同一 AI 连续行动（例如一回合内多次动作）也逐条推
    while (guard < AI_MAX_ACTIONS_PER_TURN) {
      guard += 1;
      const b = currentAi(room);
      if (!b) break;
      const moved = aiStep(room);
      if (!moved) {
        // 走不动了，强行结束该 AI 回合
        const eng = getEngine();
        if (eng) {
          const r = eng.action({ state: room.state, seat: b.seat, action: { type: 'endTurn' } });
          if (r && !r.error && r.state) {
            room.state = r.state;
            room.rev += 1;
            finishGame(room);
            broadcast(room);
          } else break;
        } else break;
      }
      did = true;
      // 一步一停：交给下一个 tick，观战者能看到过程
      break;
    }

    if (did && currentAi(room)) {
      room.aiTimer = setTimeout(schedule, AI_STEP_DELAY);
      if (room.aiTimer.unref) room.aiTimer.unref();
    }
  };

  room.aiTimer = setTimeout(schedule, AI_STEP_DELAY);
  if (room.aiTimer.unref) room.aiTimer.unref();
}

// ---------------------------------------------------------------------------
// 对局流程
// ---------------------------------------------------------------------------

function detectOver(room) {
  const st = room.state;
  if (!st) return null;
  // 引擎的 resign 分支可能只置 state.phase='over' 而不写 state.over，
  // 所以两者任一命中都算结束。
  const phaseOver = st.phase === 'over';
  if (!st.over && !phaseOver) return null;
  const over = st.over || {};
  const players = playersOf(room);
  let winnerSeats = [];
  if (Array.isArray(over.winnerSeats)) winnerSeats = over.winnerSeats;
  else if (Array.isArray(over.winners)) winnerSeats = over.winners;
  else if (Number.isInteger(over.winner)) winnerSeats = [over.winner];
  else if (Number.isInteger(over.winnerSeat)) winnerSeats = [over.winnerSeat];
  // 兜底：引擎只置了 phase 但没给 winnerSeats 时，用「认输后仍在场」的人
  if (!winnerSeats.length && st.phase === 'over' && Array.isArray(st.players)) {
    winnerSeats = st.players.filter((p) => !p.out).map((p) => p.seat);
  }
  const names = winnerSeats
    .map((s) => {
      const p = players.find((x) => x.seat === s);
      return p ? p.name : null;
    })
    .filter(Boolean);
  const draw = !!over.draw;
  return { over, names, draw };
}

function finishGame(room) {
  if (room.phase === 'over') return;
  const info = detectOver(room);
  if (!info) return;
  room.phase = 'over';
  room.rev += 1;
  const players = playersOf(room);
  let result;
  if (info.draw || info.names.length === 0) {
    if (info.names.length > 1) {
      result = info.names.join('、') + ' 并列称王';
      for (const p of players) if (info.names.includes(p.name)) p.wins = (p.wins || 0) + 1;
    } else {
      result = info.over.title || '对局结束';
    }
  } else {
    result = info.over.title || info.names.join('、') + ' 称王';
    for (const p of players) if (info.names.includes(p.name)) p.wins = (p.wins || 0) + 1;
  }
  room.history.unshift({ round: room.round, result, at: now() });
  if (room.history.length > 20) room.history.length = 20;
  pushSystem(room, '🎉 ' + result);
}

// ---------------------------------------------------------------------------
// 路由：API
// ---------------------------------------------------------------------------

async function handleApi(req, res, pathname, query) {
  const parts = pathname.split('/').filter(Boolean); // ['api', ...]

  // --- 健康检查 ---
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      rooms: rooms.size,
      sessions: sessions.size,
      uptime: Math.round(process.uptime()),
      engineReady: engineMeta().ready,
      inst: INSTANCE_ID,
      pid: process.pid,
    });
  }

  // --- 玩法元数据 ---
  if (req.method === 'GET' && pathname === '/api/meta') {
    return sendJson(res, 200, { meta: engineMeta() });
  }

  // --- 创建会话 ---
  if (req.method === 'POST' && pathname === '/api/session') {
    const body = await readBody(req);
    if (body.error) return sendError(res, 400, body.error, body.code);
    let name = sanitizeName(body.data.name);
    if (!name) name = '玩家' + String(crypto.randomInt(1000, 9999));
    const token = newToken();
    const player = { id: newPlayerId(), name, createdAt: now() };
    sessions.set(token, { ...player, lastSeenAt: now() });
    res.setHeader(
      'Set-Cookie',
      SESSION_COOKIE + '=' + token + '; Path=/; Max-Age=' + 30 * 24 * 3600 + '; HttpOnly; SameSite=Lax'
    );
    return sendJson(res, 200, { token, player: { id: player.id, name: player.name } });
  }

  // --- 当前身份 ---
  if (req.method === 'GET' && pathname === '/api/me') {
    const auth = authOf(req, query);
    if (auth.error) return sendError(res, 401, auth.error, auth.code);
    return sendJson(res, 200, { player: { id: auth.session.id, name: auth.session.name } });
  }

  // --- 公开房间列表 ---
  if (req.method === 'GET' && pathname === '/api/rooms') {
    const meta = engineMeta();
    const list = [];
    for (const room of rooms.values()) {
      const players = playersOf(room);
      list.push({
        code: room.code,
        name: room.name,
        phase: room.phase,
        round: room.round,
        trigger: room.trigger,
        playerCount: players.length,
        maxPlayers: meta.maxPlayers,
        minPlayers: meta.minPlayers,
        spectatorCount: spectatorsOf(room).length,
        maxSpectators: MAX_SPECTATORS,
        hostName: (findMember(room, room.hostId) || {}).name || '—',
        createdAt: room.createdAt,
      });
    }
    list.sort((a, b) => b.createdAt - a.createdAt);
    return sendJson(res, 200, { rooms: list.slice(0, 30), meta });
  }

  // --- 建房 ---
  if (req.method === 'POST' && pathname === '/api/rooms') {
    const auth = authOf(req, query);
    if (auth.error) return sendError(res, 401, auth.error, auth.code);
    const body = await readBody(req);
    if (body.error) return sendError(res, 400, body.error, body.code);
    const meta = engineMeta();
    const name = sanitizeRoomName(body.data.name, auth.session.name + ' 的战场');
    const trigger = clampTrigger(body.data.trigger);
    const heroes = body.data.heroes === true;
    const aiLevel = normalizeAiLevel(body.data.aiLevel);
    let code = randomCode();
    let guard = 0;
    while (rooms.has(code) && guard < 100) {
      code = randomCode();
      guard += 1;
    }
    const room = newRoom({ code, name, hostId: auth.session.id, trigger, heroes, aiLevel });
    const added = addMember(room, auth.session, { asSpectator: false });
    if (added.error) {
      rooms.delete(code);
      return sendError(res, 400, added.error, added.code);
    }
    pushSystem(room, `🏯 房间「${name}」建立，触发值 ${trigger} 座州郡`);
    return sendJson(res, 200, { room: roomView(room, added.member), code });
  }

  // --- /api/rooms/:code/xxx ---
  if (parts.length >= 3 && parts[1] === 'rooms') {
    const code = String(parts[2] || '').toUpperCase();
    const room = rooms.get(code);
    const sub = parts[3] || '';

    if (!room) {
      return sendError(res, 404, '房间不存在或已关闭', 'ROOM_NOT_FOUND');
    }

    // SSE 流
    if (req.method === 'GET' && sub === 'stream') {
      const auth = authOf(req, query);
      if (auth.error) return sendError(res, 401, auth.error, auth.code);
      const member = findMember(room, auth.session.id);
      if (!member) return sendError(res, 403, '你还没有加入这个房间', 'NOT_MEMBER');
      return attachStream(req, res, room, member);
    }

    // 读状态
    if (req.method === 'GET' && (sub === 'state' || sub === '')) {
      const auth = authOf(req, query);
      if (auth.error) return sendError(res, 401, auth.error, auth.code);
      const member = findMember(room, auth.session.id);
      if (!member) {
        return sendJson(res, 200, {
          joined: false,
          preview: {
            code: room.code,
            name: room.name,
            phase: room.phase,
            trigger: room.trigger,
            playerCount: playersOf(room).length,
            spectators: spectatorsOf(room).length,
            canJoin: configOf(room).canJoin,
            canJoinAsSpectator: configOf(room).canJoinAsSpectator,
          },
        });
      }
      return sendJson(res, 200, { joined: true, room: roomView(room, member) });
    }

    // 以下动作都要身份
    const auth = authOf(req, query);
    if (auth.error) return sendError(res, 401, auth.error, auth.code);
    const session = auth.session;

    // 起事预演：前端自选人物时实时问「还差几张 / 要不要吃神器」，不改状态
    if (req.method === 'POST' && sub === 'preview-uprising') {
      const mem = findMember(room, session.id);
      if (!mem) return sendError(res, 403, '你还没有加入这个房间', 'NOT_MEMBER');
      if (mem.isSpectator) return sendError(res, 403, '观战者不能操作', 'SPECTATOR');
      if (room.phase !== 'playing') return sendError(res, 400, '对局还没开始或已经结束', 'NOT_PLAYING');
      const eng = getEngine();
      if (!eng || typeof eng.previewUprising !== 'function') {
        return sendError(res, 503, '规则引擎尚未就绪', 'ENGINE_NOT_READY');
      }
      const body = await readBody(req);
      if (body.error) return sendError(res, 400, body.error, body.code);
      const d = body.data || {};
      let preview;
      try {
        preview = eng.previewUprising(room.state, mem.seat, {
          zhouId: d.zhouId,
          fieldIds: Array.isArray(d.fieldIds) ? d.fieldIds : undefined,
          useArtifact: d.useArtifact === true,
        });
      } catch (e) {
        console.error('[逐鹿中原] previewUprising 抛错：', e);
        return sendError(res, 500, '引擎异常，预演失败', 'ENGINE_ERROR');
      }
      if (!preview || preview.error) {
        return sendError(res, 400, (preview && preview.error) || '预演失败', 'PREVIEW_FAILED');
      }
      return sendJson(res, 200, { preview });
    }

    // 加入房间
    if (req.method === 'POST' && sub === 'join') {
      const body = await readBody(req);
      if (body.error) return sendError(res, 400, body.error, body.code);
      let member = findMember(room, session.id);
      if (member) {
        // 重连：沿用原座位
        broadcast(room);
        return sendJson(res, 200, { room: roomView(room, member), rejoined: true });
      }
      if (room.phase === 'over') {
        // 结束后默认变观战，等房主再来一局
      }
      const added = addMember(room, session, { asSpectator: !!body.data.asSpectator });
      if (added.error) return sendError(res, 400, added.error, added.code);
      member = added.member;
      broadcast(room);
      return sendJson(res, 200, {
        room: roomView(room, member),
        spectator: member.isSpectator,
      });
    }

    const member = findMember(room, session.id);

    // 观战者入座：大厅里还有空位时，把观战身份转成玩家
    if (req.method === 'POST' && sub === 'sit') {
      if (!member) return sendError(res, 403, '你还没有加入这个房间', 'NOT_MEMBER');
      if (!member.isSpectator) {
        // 已经在座，前端重试/双击都当成功处理，不报错
        return sendJson(res, 200, { room: roomView(room, member), seat: member.seat, already: true });
      }
      if (room.phase !== 'lobby') {
        return sendError(res, 400, '对局已经开始了，只能等下一局再入座', 'NOT_LOBBY');
      }
      const meta = engineMeta();
      if (playersOf(room).length >= meta.maxPlayers) {
        return sendError(res, 400, `座位已满（最多 ${meta.maxPlayers} 人）`, 'SEATS_FULL');
      }
      const seat = freeSeat(room);
      if (seat < 0) return sendError(res, 400, '没有空座位了', 'SEATS_FULL');
      member.seat = seat;
      member.isSpectator = false;
      room.updatedAt = now();
      room.rev += 1;
      pushSystem(room, `${meta.seatLabels[seat] || '?'} 号位 · ${member.name} 入座（原观战）`);
      broadcast(room);
      return sendJson(res, 200, { room: roomView(room, member), seat });
    }

    // 离开
    if (req.method === 'POST' && sub === 'leave') {
      if (!member) return sendJson(res, 200, { ok: true });
      if (room.phase === 'playing' && !member.isSpectator) {
        return sendError(res, 400, '对局进行中不能离开，可以先认输', 'CANNOT_LEAVE');
      }
      removeMember(room, member);
      return sendJson(res, 200, { ok: true });
    }

    // 加 AI 玩家
    if (req.method === 'POST' && sub === 'addai') {
      if (!member) return sendError(res, 403, '你还没有加入这个房间', 'NOT_MEMBER');
      if (session.id !== room.hostId) return sendError(res, 403, '只有房主可以添加 AI', 'NOT_HOST');
      if (room.phase !== 'lobby') return sendError(res, 400, '对局开始后不能加 AI', 'NOT_LOBBY');
      const added = addAiPlayer(room);
      if (added.error) return sendError(res, 400, added.error, added.code);
      broadcast(room);
      return sendJson(res, 200, { room: roomView(room, member), ai: memberDto(room, added.member) });
    }

    // 移除 AI 玩家
    if (req.method === 'POST' && sub === 'removeai') {
      if (!member) return sendError(res, 403, '你还没有加入这个房间', 'NOT_MEMBER');
      if (session.id !== room.hostId) return sendError(res, 403, '只有房主可以移除 AI', 'NOT_HOST');
      if (room.phase !== 'lobby') return sendError(res, 400, '对局开始后不能移除 AI', 'NOT_LOBBY');
      const body = await readBody(req);
      if (body.error) return sendError(res, 400, body.error, body.code);
      const aiId = body.data.id;
      const idx = room.members.findIndex((m) => m.isAI && m.id === aiId);
      if (idx < 0) return sendError(res, 404, '找不到这个 AI', 'AI_NOT_FOUND');
      const gone = room.members[idx];
      room.members.splice(idx, 1);
      pushSystem(room, `🤖 ${gone.name}（AI）离座`);
      broadcast(room);
      return sendJson(res, 200, { room: roomView(room, member) });
    }

    // 开始对局
    if (req.method === 'POST' && sub === 'start') {
      if (!member) return sendError(res, 403, '你还没有加入这个房间', 'NOT_MEMBER');
      if (session.id !== room.hostId) return sendError(res, 403, '只有房主可以开始对局', 'NOT_HOST');
      const players = playersOf(room);
      const meta = engineMeta();
      const eng = getEngine();
      if (!eng) return sendError(res, 503, '规则引擎尚未就绪，请稍后再试', 'ENGINE_NOT_READY');
      if (room.phase !== 'lobby') return sendError(res, 400, '对局已经开始了', 'CANNOT_START');
      if (players.length < meta.minPlayers)
        return sendError(res, 400, `至少需要 ${meta.minPlayers} 名玩家才能开局`, 'CANNOT_START');
      if (players.length > meta.maxPlayers)
        return sendError(res, 400, `最多 ${meta.maxPlayers} 名玩家`, 'CANNOT_START');
      // 座位压紧成 0..n-1，避免中途有人离开造成的空号让引擎读到 undefined
      compactSeats(room);
      let state;
      try {
        state = eng.create({
          players: playersOf(room).map((p) => ({ id: p.id, name: p.name, seat: p.seat })),
          trigger: room.trigger,
          heroes: room.heroes === true,
        });
      } catch (e) {
        console.error('[逐鹿中原] engine.create 抛错：', e);
        return sendError(res, 500, '开局失败：引擎异常', 'ENGINE_ERROR');
      }
      if (!state || typeof state !== 'object') {
        return sendError(res, 500, '开局失败：引擎没有返回状态', 'ENGINE_ERROR');
      }
      room.state = state;
      room.phase = 'playing';
      room.rev += 1;
      room.aiSteps = 0;
      pushSystem(
        room,
        `⚔️ 对局开始：${playersOf(room).length} 方诸侯入场，触发值 ${state.trigger || room.trigger}`
        + (room.heroes ? '，已开启主公技' : '')
      );
      broadcast(room);
      pumpAi(room);
      return sendJson(res, 200, { room: roomView(room, member) });
    }

    // 执行动作
    if (req.method === 'POST' && sub === 'action') {
      if (!member) return sendError(res, 403, '你还没有加入这个房间', 'NOT_MEMBER');
      if (member.isSpectator) return sendError(res, 403, '观战者不能操作', 'SPECTATOR');
      if (room.phase !== 'playing') return sendError(res, 400, '对局还没开始或已经结束', 'NOT_PLAYING');
      const eng = getEngine();
      if (!eng) return sendError(res, 503, '规则引擎尚未就绪', 'ENGINE_NOT_READY');
      const body = await readBody(req);
      if (body.error) return sendError(res, 400, body.error, body.code);
      const action = body.data.action;
      if (!action || typeof action !== 'object' || typeof action.type !== 'string') {
        return sendError(res, 400, '动作格式不对', 'BAD_ACTION');
      }
      let result;
      try {
        result = eng.action({ state: room.state, seat: member.seat, action });
      } catch (e) {
        console.error('[逐鹿中原] engine.action 抛错：', e);
        return sendError(res, 500, '引擎异常，动作未生效', 'ENGINE_ERROR');
      }
      if (!result || typeof result !== 'object') {
        return sendError(res, 500, '引擎没有返回结果', 'ENGINE_ERROR');
      }
      if (result.error) return sendError(res, 400, String(result.error), 'ILLEGAL_ACTION');
      if (result.state && typeof result.state === 'object') {
        room.state = result.state;
        room.rev += 1;
      }
      finishGame(room);
      broadcast(room);
      // 若下一个轮到 AI，自动接管
      if (room.phase === 'playing') pumpAi(room);
      return sendJson(res, 200, { ok: true, room: roomView(room, member) });
    }

    // 聊天
    if (req.method === 'POST' && sub === 'chat') {
      if (!member) return sendError(res, 403, '你还没有加入这个房间', 'NOT_MEMBER');
      const body = await readBody(req);
      if (body.error) return sendError(res, 400, body.error, body.code);
      const text = sanitizeChat(body.data.text);
      if (!text) return sendError(res, 400, '说点什么吧', 'EMPTY_CHAT');
      const t = now();
      if (t - (member.lastChatAt || 0) < CHAT_GAP_MS) {
        return sendError(res, 429, '说慢一点，喘口气', 'TOO_FAST');
      }
      member.lastChatAt = t;
      chatSeq += 1;
      room.chat.push({
        id: 'c_' + chatSeq,
        kind: 'chat',
        playerId: member.id,
        name: member.name,
        seq: chatSeq,
        text,
        at: t,
      });
      if (room.chat.length > MAX_CHAT) room.chat.splice(0, room.chat.length - MAX_CHAT);
      broadcast(room);
      return sendJson(res, 200, { ok: true, chat: room.chat.slice(-MAX_CHAT) });
    }

    // 再来一局
    if (req.method === 'POST' && sub === 'rematch') {
      if (!member) return sendError(res, 403, '你还没有加入这个房间', 'NOT_MEMBER');
      if (session.id !== room.hostId) return sendError(res, 403, '只有房主可以重开', 'NOT_HOST');
      if (room.phase !== 'over') return sendError(res, 400, '这一局还没结束', 'NOT_OVER');
      room.phase = 'lobby';
      room.round += 1;
      room.state = null;
      room.rev += 1;
      if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
      pushSystem(room, `🔁 第 ${room.round} 局准备中`);
      broadcast(room);
      return sendJson(res, 200, { room: roomView(room, member) });
    }

    return sendError(res, 404, '没有这个接口', 'NO_ROUTE');
  }

  return sendError(res, 404, '没有这个接口', 'NO_ROUTE');
}

function removeMember(room, member) {
  const wasHost = room.hostId === member.id;
  if (member.streams) {
    for (const res of member.streams) {
      try {
        res.write('event: gone\ndata: {"reason":"你已离开房间"}\n\n');
        res.end();
      } catch (e) {
        /* ignore */
      }
    }
    member.streams.clear();
  }
  room.members = room.members.filter((m) => m.id !== member.id);
  if (!room.members.length) {
    rooms.delete(room.code);
    return;
  }
  pushSystem(room, `👋 ${member.name} 离开了房间`);
  if (wasHost) {
    const next = transferHost(room);
    if (next) pushSystem(room, `🔑 ${next.name} 成为新房主`);
  }
  broadcast(room);
}

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------

function attachStream(req, res, room, member) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write('retry: 2000\n\n');
  res.write('event: hello\ndata: {"ok":true}\n\n');

  member.streams.add(res);
  const wasOffline = !member.connected;
  member.connected = true;
  // 立刻推一条完整快照
  sendTo(res, room, member, 'room');
  // 别人也要看到他上线了
  if (wasOffline) {
    for (const m of room.members) {
      if (m === member || !m.streams || !m.streams.size) continue;
      let payload;
      try {
        payload = 'event: room\ndata: ' + JSON.stringify(roomView(room, m)) + '\n\n';
      } catch (e) {
        continue;
      }
      for (const r2 of m.streams) {
        try {
          r2.write(payload);
        } catch (e) {
          /* ignore */
        }
      }
    }
  }

  const cleanup = () => {
    member.streams.delete(res);
    if (member.streams.size === 0) {
      member.connected = false;
      if (rooms.get(room.code) === room) broadcast(room); // 通知其他人「掉线」
    }
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

// ---------------------------------------------------------------------------
// 静态文件
// ---------------------------------------------------------------------------

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendError(res, 405, '不支持的请求方法', 'METHOD_NOT_ALLOWED');
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }
  const rel = pathname === '/' ? '/index.html' : pathname;
  let relSafe;
  try {
    relSafe = decodeURIComponent(rel);
  } catch (e) {
    return sendError(res, 400, '请求地址不合法', 'BAD_URL');
  }
  if (relSafe.indexOf('\0') >= 0) return sendError(res, 400, '请求地址不合法', 'BAD_URL');
  const abs = path.resolve(PUBLIC_DIR, '.' + path.posix.normalize(relSafe));
  if (abs !== PUBLIC_DIR && !abs.startsWith(PUBLIC_DIR + path.sep)) {
    return sendError(res, 403, '禁止访问', 'FORBIDDEN');
  }
  const ext = path.extname(abs).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    return sendError(res, 404, '找不到这个文件', 'NOT_FOUND');
  }
  fs.readFile(abs, (err, buf) => {
    if (err) return sendError(res, 404, '找不到这个文件', 'NOT_FOUND');
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    res.end(buf);
  });
}

// ---------------------------------------------------------------------------
// 主处理
// ---------------------------------------------------------------------------

function createApp() {
  const server = http.createServer((req, res) => {
    let parsed;
    try {
      parsed = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    } catch (e) {
      return sendError(res, 400, '请求地址不合法', 'BAD_URL');
    }
    const pathname = parsed.pathname;
    const query = parsed.searchParams;

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');

    if (pathname.startsWith('/api/')) {
      Promise.resolve(handleApi(req, res, pathname, query)).catch((e) => {
        console.error('[逐鹿中原] API 未捕获异常：', e);
        if (!res.headersSent) sendError(res, 500, '服务器开小差了', 'INTERNAL');
        else {
          try {
            res.end();
          } catch (_) {
            /* ignore */
          }
        }
      });
      return;
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      return serveStatic(req, res, pathname);
    }
    if (req.method === 'GET') return serveStatic(req, res, pathname);
    return sendError(res, 405, '不支持的请求方法', 'METHOD_NOT_ALLOWED');
  });

  // SSE 保活
  const pingTimer = setInterval(() => {
    const t = JSON.stringify({ t: now() });
    for (const room of rooms.values()) {
      for (const m of room.members) {
        if (!m.streams) continue;
        for (const res of m.streams) {
          try {
            res.write('event: ping\ndata: ' + t + '\n\n');
          } catch (e) {
            /* ignore */
          }
        }
      }
    }
  }, PING_MS);
  pingTimer.unref && pingTimer.unref();

  // GC
  const gcTimer = setInterval(() => {
    const t = now();
    for (const [code, room] of rooms) {
      const hasLive = room.members.some((m) => m.streams && m.streams.size > 0);
      const empty = room.members.length === 0;
      const idle = t - room.updatedAt;
      if (empty || (!hasLive && idle > EMPTY_ROOM_TTL) || idle > HARD_TTL) {
        for (const m of room.members) {
          for (const res of m.streams || []) {
            try {
              res.write('event: gone\ndata: {"reason":"房间已关闭"}\n\n');
              res.end();
            } catch (e) {
              /* ignore */
            }
          }
        }
        rooms.delete(code);
      }
    }
    // 清理过老会话
    if (sessions.size > 5000) {
      const cutoff = t - 24 * 3600 * 1000;
      for (const [token, s] of sessions) {
        if ((s.lastSeenAt || 0) < cutoff) sessions.delete(token);
      }
    }
  }, GC_MS);
  gcTimer.unref && gcTimer.unref();

  server.on('close', () => {
    clearInterval(pingTimer);
    clearInterval(gcTimer);
  });

  return server;
}

function parseArgv(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--port' || a === '-p') out.port = argv[++i];
    else if (a.startsWith('--port=')) out.port = a.slice(7);
    else if (a === '--host' || a === '-H') out.host = argv[++i];
    else if (a.startsWith('--host=')) out.host = a.slice(7);
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

/**
 * 启动服务。返回 Promise<{ server, host, port, url }>。
 * port 传 0 时由系统分配（测试用），实际端口从返回值里取。
 */
function start(options) {
  const opts = options || {};
  const argv = parseArgv(process.argv.slice(2));
  if (argv.help) {
    console.log('用法：node server.js [--port 3100] [--host 127.0.0.1]');
  }
  const rawPort = opts.port !== undefined ? opts.port : argv.port !== undefined ? argv.port : process.env.PORT;
  const rawHost = opts.host !== undefined ? opts.host : argv.host !== undefined ? argv.host : process.env.HOST;

  let port = rawPort === undefined || rawPort === '' ? DEFAULT_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('[逐鹿中原] 端口不合法，回退到默认 ' + DEFAULT_PORT);
    port = DEFAULT_PORT;
  }
  const host = typeof rawHost === 'string' && rawHost.trim() ? rawHost.trim() : DEFAULT_HOST;

  const server = createApp();

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = addr && typeof addr === 'object' ? addr.port : port;
      const shown = host === '0.0.0.0' ? '127.0.0.1' : host;
      const url = `http://${shown}:${actualPort}`;
      const meta = engineMeta();
      console.log('');
      console.log('  🏯  逐鹿中原 · 联机服务已启动');
      console.log('  →  ' + url);
      console.log('  →  监听 ' + host + ':' + actualPort);
      console.log('  →  规则引擎：' + (meta.ready ? '已就绪（' + meta.name + '）' : '尚未就绪（等待 engine.js）'));
      console.log('');
      resolve({ server, host, port: actualPort, url });
    });
  });
}

module.exports = {
  start,
  createApp,
  // 供测试使用
  _internals: {
    rooms,
    sessions,
    getEngine,
    sanitizeName,
    engineMeta,
  },
};

if (require.main === module) {
  start().catch((e) => {
    console.error('[逐鹿中原] 启动失败：', e && e.message);
    process.exitCode = 1;
  });
}
