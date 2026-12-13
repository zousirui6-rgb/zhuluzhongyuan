/* ==========================================================================
   逐鹿中原 · 前端（原生 ES module，无构建、无外链）
   数据流：SSE 收整包 RoomView → 全量重绘；操作用 fetch POST 上送。
   ========================================================================== */

import { initTutorial, openTutorial, closeTutorial } from './tutorial.js';

// ------------------------------------------------------------------ 常量

const LS_TOKEN = 'zl_token';
const LS_NAME = 'zl_name';
const LS_SESSION = 'zl_session';
const LS_LAST_ROOM = 'zl_last_room';

const FACTION = {
  wei: { name: '魏', color: '#1f4e79', soft: '#e3ecf6' },
  shu: { name: '蜀', color: '#a02c1f', soft: '#f8e4e1' },
  wu: { name: '吴', color: '#17685f', soft: '#dff0ed' },
  qun: { name: '群', color: '#7a6338', soft: '#f2ecdd' },
};
const TYPE = {
  wu: { name: '武', color: '#8f2b18' },
  wen: { name: '文', color: '#1f5f7d' },
  mou: { name: '谋', color: '#5d3a86' },
};
const PHASE_TEXT = { lobby: '待开局', playing: '对局中', over: '已结束' };

// ------------------------------------------------------------------ 状态

const S = {
  token: '',
  player: null,
  code: '',
  view: null, // RoomView
  es: null, // EventSource
  connected: false,
  pollTimer: null,

  // 本地 UI 选择态（每回合/每次操作后清空）
  ui: {
    mode: null, // null | 'discard' | 'chain' | 'uprising' | 'mote'
    selectedCards: [], // 手牌 id（弃牌换粮）
    chainCards: [], // [{cardId, strong}]（出牌连锁，按顺序）
    selectedZhou: null, // 起事目标
    useArtifact: false, // 起事是否用神器补缺
    linkUprising: false, // 是否为连锁起事
    selectedMote: null, // 选中的计谋 id
    moteTargets: [], // 计谋目标 seat 数组（1 或 2 人）
    moteZhou: null, // 计谋指定的州郡 id
    moteCards: [], // 计谋需要指定的手牌（如走为上计）
    moteFieldId: null, // 计谋需要指定的面前区牌（如暗度陈仓 / 偷梁换柱）
    motePickField: false, // 美人计：从对手面前区弃
    motePickIndex: null, // 指桑骂槐：指定弃对手第几张手牌
    fieldPicks: [], // 起事：自选参战的人物 id
    preview: null, // 起事预演结果（服务端算，前端只显示）
    collectOpen: false, // 名将收集明细框是否展开（纯本地 UI 态）
  },
  renderedLogLen: 0,
  lastRev: -1,
  lastGameViewKey: '',
  lastOverRound: -1, // 已弹过结算的局号，避免每帧重复弹窗
};

// ------------------------------------------------------------------ DOM 便捷

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
};
const show = (node, on) => {
  if (!node) return;
  node.hidden = !on;
};
const esc = (s) => String(s == null ? '' : s);

// ------------------------------------------------------------------ 网络

async function api(method, path, body, retried) {
  const headers = {};
  if (S.token) headers['Authorization'] = 'Bearer ' + S.token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw Object.assign(new Error('网络断了，检查一下连接'), { code: 'NETWORK' });
  }
  let data = null;
  const txt = await res.text();
  if (txt) {
    try {
      data = JSON.parse(txt);
    } catch (e) {
      data = null;
    }
  }
  // 401 不直接甩给用户：云托管重启进程后，服务端的会话表是空的，
  // 浏览器里存的旧 token 必然失效。这里静默重建一次会话，再重试这一次请求。
  if (res.status === 401 && !retried && path !== '/api/session') {
    const nick = (S.player && S.player.name) || localStorage.getItem(LS_NAME) || '';
    S.token = '';
    S.player = null;
    try {
      await ensureSession(nick);
    } catch (e) {
      /* 建会话也失败，往下走正常报错 */
    }
    if (S.token) return api(method, path, body, true);
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || '请求失败（' + res.status + '）');
    err.code = (data && data.code) || 'HTTP_' + res.status;
    err.status = res.status;
    throw err;
  }
  return data || {};
}

async function ensureSession(name) {
  const nick = (name || '').trim();
  if (S.token && S.player && (!nick || S.player.name === nick)) return S.player;
  const out = await api('POST', '/api/session', { name: nick });
  S.token = out.token;
  S.player = out.player;
  localStorage.setItem(LS_TOKEN, S.token);
  localStorage.setItem(LS_NAME, S.player.name);
  localStorage.setItem(LS_SESSION, JSON.stringify({ token: S.token, player: S.player }));
  return S.player;
}

function restoreSession() {
  try {
    const raw = localStorage.getItem(LS_SESSION);
    if (raw) {
      const o = JSON.parse(raw);
      if (o && o.token && o.player) {
        S.token = o.token;
        S.player = o.player;
        return;
      }
    }
    const t = localStorage.getItem(LS_TOKEN);
    if (t) S.token = t;
  } catch (e) {
    /* ignore */
  }
}

function clearSession() {
  S.token = '';
  S.player = null;
  try {
    localStorage.removeItem(LS_TOKEN);
    localStorage.removeItem(LS_SESSION);
    localStorage.removeItem(LS_LAST_ROOM);
  } catch (e) {
    /* ignore */
  }
}

// ------------------------------------------------------------------ toast

let toastTimer = null;
function toast(msg, kind) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.className = 'zl-toast is-show' + (kind === 'err' ? ' is-err' : kind === 'ok' ? ' is-ok' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.className = 'zl-toast';
  }, kind === 'err' ? 3600 : 2200);
}

// ------------------------------------------------------------------ 弹层

function modal(title, bodyNodeOrText, actions) {
  const wrap = $('modal');
  $('modalTitle').textContent = title;
  const body = $('modalBody');
  body.innerHTML = '';
  if (typeof bodyNodeOrText === 'string') body.textContent = bodyNodeOrText;
  else if (bodyNodeOrText) body.appendChild(bodyNodeOrText);
  const acts = $('modalActions');
  acts.innerHTML = '';
  (actions || [{ label: '知道了', primary: true }]).forEach((a) => {
    const b = el('button', 'zl-btn' + (a.primary ? ' zl-btn-primary' : ''), a.label);
    b.type = 'button';
    b.addEventListener('click', () => {
      wrap.hidden = true;
      if (typeof a.onClick === 'function') a.onClick();
    });
    acts.appendChild(b);
  });
  wrap.hidden = false;
}

function closeModal() {
  const wrap = $('modal');
  if (wrap) wrap.hidden = true;
}

// ------------------------------------------------------------------ 卡牌大图

/**
 * 州郡/计谋卡在牌桌上只有一百多像素宽，印在卡面上的条件和规则必然看不清。
 * 点一下卡（或角上的 ⤢）就把整张卡放大到视口放得下的最大尺寸，
 * 点卡面之外的空白处 / 按 Esc 返回，不进任何操作状态。
 *
 * o = { src, alt, kicker, title, text, actions:[{label, primary, onClick}] }
 */
function openCardZoom(o) {
  const wrap = $('cardZoom');
  if (!wrap) return;
  const opt = o || {};

  const img = $('zoomImg');
  const art = img.parentNode;
  art.hidden = !opt.src;
  if (opt.src) {
    img.src = opt.src;
    img.alt = [opt.title, opt.kicker].filter(Boolean).join(' ');
  } else {
    img.removeAttribute('src');
  }

  $('zoomKicker').textContent = opt.kicker || '';
  $('zoomTitle').textContent = opt.title || '卡牌';
  const txt = $('zoomText');
  txt.textContent = opt.text || '';
  txt.hidden = !opt.text;

  const acts = $('zoomActs');
  acts.innerHTML = '';
  (opt.actions || []).forEach((a) => {
    const b = el('button', 'zl-btn' + (a.primary ? ' zl-btn-primary' : ''), a.label);
    b.type = 'button';
    b.addEventListener('click', () => {
      closeCardZoom();
      if (typeof a.onClick === 'function') a.onClick();
    });
    acts.appendChild(b);
  });

  wrap.hidden = false;
  document.body.classList.add('is-zoomed');
  const card = wrap.querySelector('.zl-zoom-card');
  if (card) card.focus({ preventScroll: true });
}

function closeCardZoom() {
  const wrap = $('cardZoom');
  if (!wrap || wrap.hidden) return;
  wrap.hidden = true;
  document.body.classList.remove('is-zoomed');
}

// ------------------------------------------------------------------ 路由（hash）

function parseRoute() {
  const h = location.hash.replace(/^#/, '');
  if (/^\/tutorial$/.test(h)) return { screen: 'tutorial' };
  const m = /^\/room\/([A-Za-z0-9]{4,8})$/.exec(h);
  if (m) return { screen: 'room', code: m[1].toUpperCase() };
  return { screen: 'home' };
}

function goRoom(code) {
  location.hash = '#/room/' + code;
}

function goHome() {
  if (location.hash) location.hash = '#/';
  else renderRoute();
}

// ------------------------------------------------------------------ 各自动作

async function doCreateRoom() {
  const nick = readNameFrom('nickInput');
  if (!nick) {
    toast('先报上你的名号', 'err');
    const el2 = $('nickInput');
    if (el2) el2.focus();
    return;
  }
  const roomName = $('roomNameInput').value;
  const triggerEl = $('triggerInput');
  const trigger = triggerEl ? Number(triggerEl.value) : undefined;
  const heroesEl = $('heroesInput');
  const heroes = heroesEl ? heroesEl.checked === true : false;
  const aiLevelEl = $('aiLevelInput');
  const aiLevel = aiLevelEl && aiLevelEl.value === 'basic' ? 'basic' : 'pro';
  const btn = $('createBtn');
  btn.disabled = true;
  try {
    await ensureSession(nick);
    localStorage.setItem(LS_NAME, S.player.name);
    syncNameInputs(S.player.name);
    const out = await api('POST', '/api/rooms', { name: roomName, trigger, heroes, aiLevel });
    const code = (out.room && out.room.code) || out.code;
    if (!code) throw new Error('服务端没有返回房间号');
    sessionStorage.setItem('zl_joined_' + code, '1');
    toast('房间开好了：' + code, 'ok');
    goRoom(code);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

async function doJoinRoom(codeRaw, opts) {
  const code = String(codeRaw || '').trim().toUpperCase();
  const spectate = !!(opts && opts.spectate);
  if (code.length < 4) {
    toast('房间号是 6 位，检查一下？', 'err');
    return;
  }
  const nick = readNameFrom('nickInputJoin');
  if (!nick) {
    toast('先报上你的名号', 'err');
    const el2 = $('nickInputJoin');
    if (el2) el2.focus();
    return;
  }
  try {
    await ensureSession(nick);
    localStorage.setItem(LS_NAME, S.player.name);
    syncNameInputs(S.player.name);
    await api('POST', '/api/rooms/' + code + '/join', spectate ? { asSpectator: true } : {});
    sessionStorage.setItem('zl_joined_' + code, '1');
    if (spectate) toast('已进入观战：只看不打，随时可以入座', 'ok');
    goRoom(code);
  } catch (e) {
    if (e.code === 'ROOM_NOT_FOUND') toast('房间不存在或已关闭', 'err');
    else toast(e.message, 'err');
  }
}

async function loadRooms() {
  const box = $('roomList');
  if (!box) return;
  try {
    const out = await api('GET', '/api/rooms');
    const list = out.rooms || [];
    box.innerHTML = '';
    if (!list.length) {
      box.appendChild(el('p', 'zl-empty', '还没有人开桌。不如你来开第一桌？'));
      return;
    }
    list.forEach((r) => {
      const card = el('div', 'zl-room-item');
      const btn = el('button', 'zl-room-main');
      btn.type = 'button';
      const top = el('div', 'zl-room-item-top');
      top.appendChild(el('span', 'zl-room-item-code', r.code));
      top.appendChild(el('span', 'zl-room-item-name', r.name || '无名战场'));
      btn.appendChild(top);
      const bot = el('div', 'zl-room-item-bottom');
      const full = r.playerCount >= r.maxPlayers;
      const tag =
        r.phase === 'playing' ? 'zl-tag zl-tag-live' : full ? 'zl-tag zl-tag-full' : 'zl-tag zl-tag-lobby';
      const tagText = r.phase === 'playing' ? '对局中' : full ? '已满' : '等待中';
      bot.appendChild(el('span', tag, tagText));
      bot.appendChild(el('span', '', r.playerCount + ' 人' + (r.spectatorCount ? ' · 观战 ' + r.spectatorCount : '')));
      bot.appendChild(el('span', '', '触发 ' + r.trigger));
      btn.appendChild(bot);
      // 对局中的桌子点进去只能看，直接按观战处理
      btn.addEventListener('click', () => doJoinRoom(r.code, { spectate: r.phase !== 'lobby' }));
      card.appendChild(btn);

      const watch = el('button', 'zl-room-watch');
      watch.type = 'button';
      watch.title = '以观战身份进入：只看不打，能看牌桌和战报';
      watch.appendChild(el('span', 'zl-room-watch-ico', '👀'));
      watch.appendChild(el('span', 'zl-room-watch-txt', '观战'));
      watch.addEventListener('click', () => doJoinRoom(r.code, { spectate: true }));
      card.appendChild(watch);
      box.appendChild(card);
    });
  } catch (e) {
    box.innerHTML = '';
    box.appendChild(el('p', 'zl-empty', '房间列表加载失败：' + e.message));
  }
}

// ------------------------------------------------------------------ 房间连接

function enterRoom(code, opts) {
  const wantSpectate = !!(opts && opts.spectate);
  S.code = code;
  S.view = null;
  S.lastRev = -1;
  S.renderedLogLen = 0;
  S.lastOverRound = -1; // 换房间要重置，否则新房间第 1 局结束不会弹结算
  resetUi();
  show($('home'), false);
  show($('room'), true);
  $('tbCode').textContent = code;
  $('hintText').textContent = '入座中…';

  // 先确保入座（join 是幂等的：已在房间里会直接返回原座位）
  (async () => {
    try {
      await api('POST', '/api/rooms/' + code + '/join', wantSpectate ? { asSpectator: true } : {});
    } catch (e) {
      if (e.code === 'ROOM_NOT_FOUND') {
        toast('房间不存在或已关闭', 'err');
        goHome();
        return;
      }
      // 房间满了 / 对局已开始 → 退一步当观战者
      try {
        await api('POST', '/api/rooms/' + code + '/join', { asSpectator: true });
        toast(e.code === 'ROOM_FULL' ? '房间坐满了，先进去观战' : '对局已经开始，以观战身份进入', 'ok');
      } catch (e2) {
        toast(e2.message || e.message, 'err');
        goHome();
        return;
      }
    }
    if (S.code === code) openStream(code);
  })();
}

function leaveRoom() {
  closeStream();
  const code = S.code;
  if (code) {
    api('POST', '/api/rooms/' + code + '/leave', {}).catch(() => {});
  }
  S.code = '';
  S.view = null;
  goHome();
}

function closeStream() {
  stopPollFallback();
  if (S.es) {
    try {
      S.es.close();
    } catch (e) {
      /* ignore */
    }
    S.es = null;
  }
  setConnected(false);
}

function setConnected(on) {
  S.connected = on;
  const dot = $('connDot');
  const txt = $('connText');
  if (dot) dot.className = 'zl-dot ' + (on ? 'is-on' : 'is-off');
  if (txt) txt.textContent = on ? '已连接' : '重连中';
}

function openStream(code) {
  closeStream();
  if (!S.token) {
    toast('登录状态丢了，回首页重进一次', 'err');
    goHome();
    return;
  }
  const url = '/api/rooms/' + code + '/stream?token=' + encodeURIComponent(S.token);
  const es = new EventSource(url);
  S.es = es;

  // ---- SSE 兜底轮询 ----
  // 公网反代（如 Cloudflare 隧道）可能缓冲 SSE，导致收不到推送。
  // 一旦「连接建立后 X 秒内没有任何数据」或「SSE 报错」，就自动切到 HTTP 轮询，
  // 保证公网/局域网都能正常联机（只是刷新频率略低）。
  S.lastPushAt = Date.now();
  startPollFallback(code);

  es.addEventListener('room', (ev) => {
    let data;
    try {
      data = JSON.parse(ev.data);
    } catch (e) {
      return;
    }
    S.lastPushAt = Date.now();
    setConnected(true);
    applyView(data);
  });
  es.addEventListener('hello', () => {
    S.lastPushAt = Date.now();
    setConnected(true);
  });
  es.addEventListener('ping', () => {
    S.lastPushAt = Date.now();
  });
  es.addEventListener('gone', (ev) => {
    let reason = '房间已关闭';
    try {
      reason = JSON.parse(ev.data).reason || reason;
    } catch (e) {
      /* ignore */
    }
    closeStream();
    toast(reason, 'err');
    S.code = '';
    goHome();
  });
  es.onerror = () => {
    setConnected(false);
    // EventSource 会自己重连；若彻底关闭则重新拉一次状态兜底
    if (es.readyState === EventSource.CLOSED) {
      setTimeout(() => {
        if (S.code === code && S.es === es) {
          openStream(code);
        }
      }, 1500);
    }
  };
}

// ------------------------------------------------------------------ 轮询兜底

let pollTimer = null;

function startPollFallback(code) {
  stopPollFallback();
  pollTimer = setInterval(async () => {
    if (S.code !== code || !S.token) return;
    // SSE 最近 8 秒内有推送 → 说明实时正常，不必轮询
    if (S.lastPushAt && Date.now() - S.lastPushAt < 8000) return;
    try {
      const out = await api('GET', '/api/rooms/' + code + '/state?token=' + encodeURIComponent(S.token));
      if (out && out.joined && out.room) {
        setConnected(true);
        applyView(out.room);
      }
    } catch (e) {
      /* 轮询失败静默，下个周期再试 */
    }
  }, 2000);
}

function stopPollFallback() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

// ------------------------------------------------------------------ 应用状态

function applyView(view) {
  if (!view || view.code !== S.code) return;
  const prevGameView = S.view && S.view.gameView;
  S.view = view;
  S.lastRev = view.rev;

  // 我的待决动作变了 → 清掉本地选择态，避免选到失效的牌
  const prevPendingId = prevGameView && prevGameView.pending ? prevGameView.pending.kind : '';
  const nextPendingId = view.gameView && view.gameView.pending ? view.gameView.pending.kind : '';
  if (prevPendingId !== nextPendingId) resetSelection();

  // 起事进行中：面前区可能被别的手段改动，清掉失效选择并重新预演
  if (S.ui.mode === 'uprising' && view.gameView) {
    const fieldIds = new Set(((view.gameView.myField) || []).map((c) => c.id));
    const before = S.ui.fieldPicks.length;
    S.ui.fieldPicks = S.ui.fieldPicks.filter((id) => fieldIds.has(id));
    if (S.ui.fieldPicks.length !== before || !S.ui.preview) refreshUprisingPreview();
  }

  renderAll();
}

function resetSelection() {
  S.ui.mode = null;
  S.ui.selectedCards = [];
  S.ui.chainCards = [];
  S.ui.selectedZhou = null;
  S.ui.useArtifact = false;
  S.ui.linkUprising = false;
  S.ui.selectedMote = null;
  S.ui.moteTargets = [];
  S.ui.moteZhou = null;
  S.ui.moteCards = [];
  S.ui.moteFieldId = null;
  S.ui.motePickField = false;
  S.ui.motePickIndex = null;
  S.ui.fieldPicks = [];
  S.ui.preview = null;
}

function resetUi() {
  resetSelection();
}

// ------------------------------------------------------------------ 动作发送

let sending = false;
async function sendAction(action, errMsg) {
  if (sending) return;
  if (!S.code) return;
  sending = true;
  try {
    await api('POST', '/api/rooms/' + S.code + '/action', { action });
    resetSelection();
  } catch (e) {
    toast(e.message || '这一步走不通', 'err');
    if (errMsg) console.warn(errMsg, action, e.code);
  } finally {
    sending = false;
  }
}

// ------------------------------------------------------------------ 渲染：整体

function renderAll() {
  const v = S.view;
  if (!v) return;
  // 起事/用计时给中栏打标记：州郡卡收小，操作面板拿回竖直空间
  const center = document.querySelector('.zl-center');
  if (center) center.classList.toggle('is-operating', !!S.ui.mode);
  // 大厅中栏只有「入座名单 + 州郡占位」，内容撑不满一屏，交给 CSS 居中
  if (center) center.classList.toggle('is-lobby', v.phase === 'lobby');
  renderTopbar(v);
  renderBoard(v);
  renderPlayers(v);
  renderMe(v);
  renderCollections(v);
  renderActions(v);
  renderSidebar(v);
  renderChat(v);
  fitCenter();
  if (v.phase === 'over') maybeShowResult(v);
}

/**
 * 空间不够时的自动让位：
 * 操作面板（主公技 + 若干选项）一高，牌桌可滚区就变矮，面前区会被压成一条缝。
 * 这里量一次——牌桌内容明显超出可视高度，就给中栏加 is-tight，州郡卡自动收小一号，
 * 把高度让给面前区与手牌；不超出就还原，平时还是大卡面的牌桌。
 */
function fitCenter() {
  const center = document.querySelector('.zl-center');
  const scroll = center && center.querySelector('.zl-center-scroll');
  if (!center || !scroll) return;
  center.classList.remove('is-tight');
  // 视口太矮/太窄时整页滚动，不需要压缩牌面
  if (window.innerHeight >= 900 && window.innerWidth > 1080) {
    if (scroll.scrollHeight > scroll.clientHeight + 12) {
      center.classList.add('is-tight');
      // 收小后还富余很多就还原：别为了几像素白白牺牲州郡卡面
      if (scroll.scrollHeight < scroll.clientHeight - 64) center.classList.remove('is-tight');
    }
  }
  // 牌桌滚得动时给一道底影：下面还有东西，不是被裁掉了
  scroll.classList.toggle('is-scrollable', scroll.scrollHeight > scroll.clientHeight + 4);
}

function mySeat(v) {
  return v.me && !v.me.isSpectator ? v.me.seat : -1;
}

function gv(v) {
  return (v && v.gameView) || null;
}

/** 轮到我了吗（含「行动已用完但仍可结束回合/连锁起事」） */
function canIOperate(v) {
  if (!v || v.phase !== 'playing') return false;
  if (!v.me || v.me.isSpectator) return false;
  const g = gv(v);
  if (!g || g.over) return false;
  return !!g.myTurn;
}

/** 三个主动行动是否还能执行（引擎的 canAct = 轮到我 && 行动未用完） */
function canMainAct(v) {
  if (!canIOperate(v)) return false;
  const g = gv(v);
  if (typeof g.canAct === 'boolean') return g.canAct;
  return !g.turnDone;
}

// ------------------------------------------------------------------ 渲染：顶栏

function renderTopbar(v) {
  $('tbCode').textContent = v.code;
  $('tbRoomName').textContent = v.name || '';
  const g = gv(v);
  const isSpect = !!(v.me && v.me.isSpectator);
  const roleEl = $('tbRole');
  if (roleEl) {
    roleEl.hidden = !isSpect;
    if (isSpect) roleEl.textContent = '👀 观战';
  }
  let hint = '等待房主开始对局…';
  if (v.phase === 'playing') hint = isSpect ? '观战中 · 只看不打' : (g && g.hint) || '对局进行中';
  else if (v.phase === 'over') hint = '本局已结束';
  else if (!v.config.engineReady) hint = '规则引擎正在装载，请稍候…';
  else if (v.config.canStart) hint = '人齐了，房主可以开始';
  else hint = v.config.startBlockedReason || '等待其他诸侯入座…';
  $('hintText').textContent = hint;

  const turnSeat = g && Number.isInteger(g.turnSeat) ? g.turnSeat : -1;
  if (v.phase === 'playing' && turnSeat >= 0) {
    const p = (v.members || []).find((m) => m.seat === turnSeat && !m.isSpectator);
    $('turnText').textContent = '当前行动：' + (p ? p.name : '第 ' + (turnSeat + 1) + ' 位');
  } else if (v.phase === 'lobby') {
    $('turnText').textContent = v.config.playerCount + ' 人已入座 · 人齐点开始';
  } else {
    $('turnText').textContent = '';
  }
}

// ------------------------------------------------------------------ 渲染：中央州郡

function renderBoard(v) {
  const row = $('zhouRow');
  row.innerHTML = '';
  const g = gv(v);
  const board = (g && Array.isArray(g.board) ? g.board : []).slice(0, 4);

  if (v.phase === 'lobby') {
    for (let i = 0; i < 4; i += 1) {
      const ph = el('div', 'zl-zhou is-empty', '洗牌中…');
      row.appendChild(ph);
    }
    $('deckInfo').textContent = '';
    $('feltHint').textContent = '开局后中央摆 4 座州郡，占满触发值后本大轮打完再战最后一轮';
    return;
  }

  // 引擎给的是 canUprising: [{zhouId, missing, value}]，转成快速查找表
  const takeMap = new Map();
  const upList = (g && Array.isArray(g.canUprising) ? g.canUprising : []) || [];
  upList.forEach((x) => takeMap.set(x.zhouId, x));
  const myTurn = !!(g && g.myTurn);

  board.forEach((z) => {
    const take = takeMap.get(z.id);
    const isPlayable = myTurn && !!take && !z.blocked;
    // 只要轮到我、城没被封，就能点开看条件——凑不凑得齐由面板里的预演条实时告诉你
    const canInspect = myTurn && !z.blocked && !z.locked;
    // 一律做成按钮：任何时候点一下都是「看大图」，轮到我时大图里多一个「以此城起事」
    const node = el('button', 'zl-zhou zl-zhou-art' + (isPlayable ? ' is-playable' : canInspect ? ' is-inspect' : ''));
    node.type = 'button';
    node.dataset.zhou = z.id;
    if (S.ui.selectedZhou === z.id) node.classList.add('is-selected');
    if (z.locked) node.classList.add('is-taken');

    // 卡面图（州郡名/条件/分值已印在图上）
    const img = new Image();
    img.className = 'zl-zhou-img';
    img.src = zhouArt(z.id);
    img.alt = (z.name || '') + ' ' + (z.value != null ? z.value + '分' : '') + ' ' + reqTextOf(z);
    img.decoding = 'async';
    img.addEventListener('error', () => {
      // 图片缺失时退回纯文字排版
      if (img.parentNode) img.parentNode.removeChild(img);
      node.classList.remove('zl-zhou-art');
      node.appendChild(el('span', 'zl-zhou-score', z.value != null ? z.value : '?'));
      node.appendChild(el('span', 'zl-zhou-name', z.name || '—'));
      node.appendChild(el('span', 'zl-zhou-req', reqTextOf(z)));
    });
    node.appendChild(img);

    // 分值角标：卡面右上那圈「N 分」在 138px 宽时只剩几个像素，玩家反馈看不清，
    // 一律用 DOM 角标顶上去（计谋推过分时以引擎值为准，卡面印的是原始值）
    if (z.value != null) {
      // 带上「分」字：桌面上到处是「N 张」，光一个数字容易被读成张数
      const scoreTag = el('span', 'zl-zhou-score', z.value + '分');
      const baseNote = z.baseValue != null && z.baseValue !== z.value ? `（原 ${z.baseValue} 分）` : '';
      scoreTag.title = `起事可得 ${z.value} 分` + baseNote;
      node.appendChild(scoreTag);
    }

    // 条件叠加条：常显，卡面图印的条件字同样太小
    const reqText = reqTextOf(z);
    if (reqText) {
      const reqLine = el('div', 'zl-zhou-reqline');
      // 「可起事」以前是卡片底部一枚悬浮小票，条件条常显后会和它打架，
      // 改成条件条内部的一枚标签：跟着条一起长高，永不重叠
      if (isPlayable) reqLine.appendChild(el('span', 'zl-req-can', '可起事'));
      reqLine.appendChild(el('b', '', totalOfNeed(z) + '张｜'));
      // 窄卡一行只放得下 7–9 个字：每个条件单独 nowrap（「蜀势力×4」不许拆开），
      // 只允许在「＋」前换行，且把 ＋ 挂在后一个条件头上，行首才是 ＋ 而不是行尾飘一个
      reqText.split(/\s*＋\s*/).forEach((part, i) => {
        const p = part.replace(/\s*×\s*/g, '×').trim();
        if (!p) return;
        reqLine.appendChild(el('span', 'zl-req-part', (i ? '＋' : '') + p));
      });
      node.appendChild(reqLine);
    }

    // 角标：放大镜（看大图）
    const zoom = el('span', 'zl-zhou-zoom', '⤢');
    zoom.title = '看大图（也可以直接点卡面）';
    zoom.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      openZhouPreview(z, { canInspect, take });
    });
    node.appendChild(zoom);

    const tags = el('div', 'zl-zhou-tags');
    if (z.value != null && z.baseValue != null && z.value !== z.baseValue)
      tags.appendChild(el('span', 'zl-zhou-badge is-ok', '原 ' + z.baseValue + ' 分'));
    if (z.locked) tags.appendChild(el('span', 'zl-zhou-badge', '本回合封城'));
    if (z.blocked) tags.appendChild(el('span', 'zl-zhou-badge', '空城计封锁'));
    if (z.valueBonusMine) tags.appendChild(el('span', 'zl-zhou-badge is-ok', '你+1分'));
    if (take && take.missing > 0) tags.appendChild(el('span', 'zl-zhou-badge is-ok', '可顶神器'));
    if (take && !take.missing) tags.appendChild(el('span', 'zl-zhou-badge is-ok', '可起事'));
    if (tags.childNodes.length) node.appendChild(tags);

    // 点卡面 = 看大图；要起事在大图里点按钮，避免「想读一眼条件」被误当成起事
    node.addEventListener('click', () => openZhouPreview(z, { canInspect, take }));
    row.appendChild(node);
  });

  // 空位补齐成 4 格
  for (let i = board.length; i < 4; i += 1) {
    row.appendChild(el('div', 'zl-zhou is-empty', '牌堆已空'));
  }

  const dc = g && g.deckCounts;
  $('deckInfo').textContent = dc
    ? `牌堆 州郡 ${num(dc.zhou)} · 武将 ${num(dc.wu)} · 计谋 ${num(dc.mo)}`
    : '';
  // 毡面左右那两叠牌：牌堆剩多少，看着就知道还剩几手
  setDeckPile('deckPile', 'deckPileNum', dc && dc.zhou, 8);
  setDeckPile('deckPileWu', 'deckPileWuNum', dc && dc.wu, 12);

  let foot = '';
  if (g && g.turnDone && g.pending && g.pending.kind === 'chainDone')
    foot = `刚出过牌：可花 ${num(g.pending.cost)} 粮「连锁起事」，立刻用面前区占城`;
  else if (myTurn && takeMap.size === 0 && upList.length === 0)
    foot = '现在没有能起事的州郡——先攒兵，或弃牌换粮';
  $('feltHint').textContent = foot;
}

const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : '—');

/**
 * 毡面上的牌堆：数量进卡片，摸到快见底时转橘色（提醒该抢最后一轮了）。
 * 没有牌堆数据（大厅、观战）就整叠收起来，别留一个空壳在桌上。
 */
function setDeckPile(pileId, numId, left, lowAt) {
  const pile = $(pileId);
  if (!pile) return;
  const n = Number(left);
  pile.hidden = !Number.isFinite(n);
  if (!Number.isFinite(n)) return;
  $(numId).textContent = String(n);
  pile.classList.toggle('is-low', n <= lowAt);
}

/**
 * 把一排手牌摆成扇面：以中轴为心，越靠外转得越多、落得越低。
 * 手牌上限只有 3 张，开角给到 ±4° 就够看出「一把牌」，再大就点不准了。
 */
function fanOut(row) {
  const cards = [...row.children].filter((n) => n.classList.contains('zl-card'));
  const n = cards.length;
  if (n < 2) {
    cards.forEach((c) => { c.style.removeProperty('--rot'); c.style.removeProperty('--dy'); });
    return;
  }
  const step = Math.min(4, 20 / (n - 1));
  cards.forEach((c, i) => {
    const k = i - (n - 1) / 2;
    c.style.setProperty('--rot', (k * step).toFixed(2) + 'deg');
    c.style.setProperty('--dy', (k * k * 1.4).toFixed(1) + 'px');
  });
}

/**
 * 计谋卡图路径：/motes/mNN.webp，NN 为两位编号（01..36）
 * 图包未覆盖或加载失败时由调用方回退到纯文字卡面。
 */
function moteArt(no) {
  const n = Number(no);
  if (!Number.isFinite(n) || n < 1 || n > 36) return '';
  return '/motes/m' + String(n).padStart(2, '0') + '.webp';
}

/** 州郡卡图路径：/zhous/zNN.webp（z01..z36），失败时调用方退回文字版 */
function zhouArt(id) {
  const m = /^z(\d{2})$/.exec(String(id || ''));
  if (!m) return '';
  const n = Number(m[1]);
  if (n < 1 || n > 36) return '';
  return '/zhous/' + String(id).toLowerCase() + '.webp';
}

/** 州郡卡大图：把条件看清楚；轮到我且城没封时，大图里可以直接起事 */
function openZhouPreview(z, opts) {
  if (!z) return;
  const o = opts || {};
  const take = o.take;
  const acts = [];
  if (o.canInspect) {
    acts.push({
      label: take && take.missing > 0 ? '用神器补缺起事' : '以这座城起事',
      primary: true,
      onClick: () => {
        // 大图开着的时候对局可能已经变了（别人出牌/换城），按最新状态再确认一次
        const g = gv(S.view);
        const board = (g && Array.isArray(g.board) ? g.board : []) || [];
        if (!board.some((x) => x.id === z.id)) {
          toast('这座城已经换掉了', 'err');
          return;
        }
        const now = ((g && g.canUprising) || []).find((x) => x.zhouId === z.id);
        enterUprising(S.view, z.id, { useArtifact: !!(now && now.missing > 0) });
      },
    });
  }
  acts.push({ label: '关闭' });

  const notes = [];
  if (z.locked) notes.push('本回合封城');
  if (z.blocked) notes.push('空城计封锁');
  if (z.valueBonusMine) notes.push('这张 +1 分是你用计谋推上去的');
  if (take && take.missing > 0) notes.push('面前区还缺 ' + take.missing + ' 张，可用神器顶');
  if (take && !take.missing) notes.push('面前的兵够了，可以起事');
  const need = totalOfNeed(z);
  const score = z.value != null ? z.value + ' 分' : '';
  const old = z.baseValue != null && z.baseValue !== z.value ? ' · 原 ' + z.baseValue + ' 分' : '';

  openCardZoom({
    src: zhouArt(z.id),
    kicker: '州郡' + (score ? ' · ' + score + old : ''),
    title: z.name || '—',
    text:
      '所需条件：' + (reqTextOf(z) || '—') + (need ? '（共 ' + need + ' 张）' : '') +
      (notes.length ? '\n' + notes.join(' · ') : ''),
    actions: acts,
  });
}

/** 计谋卡大图：整张卡 + 完整规则文字，可同时直接出手 */
function openMotePreview(m, opts) {
  if (!m) return;
  const o = opts || {};
  const acts = [];
  if (o.playable) {
    const on = S.ui.selectedMote === m.id;
    acts.push({ label: on ? '取消选中' : '用这张计谋', primary: true, onClick: () => onMoteClick(m) });
  }
  acts.push({ label: '关闭' });
  openCardZoom({
    src: moteArt(m.no),
    kicker: '计谋 · 第 ' + num(m.no) + ' 计',
    title: m.name || '—',
    text: m.text || '',
    actions: acts,
  });
}

/** 州郡要求文本：优先人类可读的 reqText，req 是对象时不要直接拼进 DOM */
function reqTextOf(z) {
  if (!z) return '';
  if (z.reqText) return String(z.reqText);
  if (typeof z.req === 'string') return z.req;
  if (typeof z.text === 'string') return z.text;
  return '';
}

/** 该州郡一共要几张牌（= 条件数），用于卡面叠加条 */
function totalOfNeed(z) {
  const need = z && Array.isArray(z.need) ? z.need : [];
  const n = need.reduce((s, a) => s + (Number(a && a.count) || 0), 0);
  return n > 0 ? n : 0;
}

// ------------------------------------------------------------------ 渲染：各家

function miniCard(card) {
  const f = FACTION[card.faction] || { name: '?', color: '#8a7663' };
  const node = el('span', 'zl-mini-card', TYPE[card.type] ? TYPE[card.type].name : '?');
  node.style.background = f.color;
  node.title = `${f.name}·${TYPE[card.type] ? TYPE[card.type].name : '?'} ${card.name}`;
  return node;
}

// 面前区归类：势力（魏蜀吴群）→ 类型（武文谋）→ 名字。
// 牌一多就是一堆混着的，按这个顺序排，同势力的牌自然连成一段，
// 五虎 / 五子 / 虎臣 这些收集差谁，扫一眼就看得出来。
const FACTION_ORDER = ['wei', 'shu', 'wu', 'qun'];
const TYPE_ORDER = { wu: 0, wen: 1, mou: 2 };

function factionOf(key) {
  return FACTION[key] || { name: '杂', color: '#8a7663' };
}

/** 把面前区的牌分成若干段（每段同一势力），段内已按类型、名字排好 */
function fieldGroups(cards) {
  const list = (Array.isArray(cards) ? cards : []).slice();
  const rank = (c) => {
    const i = FACTION_ORDER.indexOf(c.faction);
    return i < 0 ? FACTION_ORDER.length : i;
  };
  const typeRank = (c) => (TYPE_ORDER[c.type] === undefined ? 9 : TYPE_ORDER[c.type]);
  list.sort((a, b) => {
    const d = rank(a) - rank(b);
    if (d) return d;
    const t = typeRank(a) - typeRank(b);
    if (t) return t;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
  });
  const groups = [];
  list.forEach((c) => {
    const key = FACTION_ORDER.indexOf(c.faction) >= 0 ? c.faction : 'other';
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.cards.push(c);
    else groups.push({ key: key, cards: [c] });
  });
  return groups;
}

/** 「魏5 蜀4 吴2」：面前区按势力归类后的张数，写进标题，省得自己数 */
function fieldSummary(cards) {
  return fieldGroups(cards)
    .map((g) => factionOf(g.key).name + g.cards.length)
    .join(' ');
}

// 环绕牌桌：对手按顺时针坐成「左 → 上排 → 右」。
// 上排几个、两侧各几个，按人数定死，别让 JS 去猜坐标。
// 两人对局就是「隔桌对坐」：全塞上排的话，桌上只有一排凳子，围着的感觉就没了。
const RING_PLAN = {
  1: ['t'],
  2: ['l', 'r'],
  3: ['l', 't', 'r'],
  4: ['l', 't', 't', 'r'],
  5: ['l', 't', 't', 't', 'r'],
};

function renderPlayers(v) {
  const ring = $('seatRing');
  if (!ring) return;
  ring.innerHTML = '';

  const g = gv(v);
  const seatMe = mySeat(v);
  const labels = (v.meta && v.meta.seatLabels) || [];
  const viewPlayers = (g && Array.isArray(g.players) ? g.players : []) || [];
  const turnSeat = g && Number.isInteger(g.turnSeat) ? g.turnSeat : -1;

  // 大厅阶段还没有对局数据：席位留空，只靠中央的座位表点人数
  if (!viewPlayers.length) return;

  // 对手按「离我的座次距离」排：下家坐右手第一位，之后左右交替，围着州郡散开
  const n = Math.max(viewPlayers.length, 1);
  const distOf = (seat) => {
    if (seatMe < 0) return seat + 1;
    const d = (seat - seatMe + n) % n;
    return d === 0 ? n : d;
  };
  const others = viewPlayers
    .filter((p) => p.seat !== seatMe)
    .slice()
    .sort((a, b) => distOf(a.seat) - distOf(b.seat));

  const plan = RING_PLAN[others.length] || [];
  // 观战者没有自己的座位：环形席位只当「谁坐哪」的位置标记，
  // 数值明细交给下方那张观战视角表，两边不重复列同一批数字
  ring.classList.toggle('is-spectator', !!(v.me && v.me.isSpectator));
  const colOf = { l: 'zl-seat-left', t: 'zl-seat-top', r: 'zl-seat-right' };
  const cols = {};
  // 只建有人的那一侧：空容器会白白吃掉 172px 的列宽，州郡面板就被挤窄了
  plan.forEach((where) => {
    const cls = colOf[where];
    if (cols[cls]) return;
    const box = el('div', cls);
    ring.appendChild(box);
    cols[cls] = box;
  });

  others.forEach((p, i) => {
    const node = playerCardNode(v, p, { labels, turnSeat, seatMe });
    node.classList.add('zl-seat');
    const where = plan[i] || 't';
    node.dataset.slot = where;
    // 左右两侧的席位是「竖着摆在桌边」的窄垫：内部必须换一套排法
    if (where === 'l' || where === 'r') node.classList.add('is-side');
    cols[colOf[where]].appendChild(node);
  });

  // 自己的座位卡不重复摆：信息集中在中央行动台
}

/** 一位诸侯的座位卡：座次、名字、四项资源、面前区、已占州郡 */
function playerCardNode(v, p, opts) {
  const o = opts || {};
  const labels = o.labels || [];
  const member = (v.members || []).find((m) => m.seat === p.seat && !m.isSpectator);

  const node = el('div', 'zl-player');
  node.style.setProperty('--seat', (member && member.color) || '#8a7663');
  if (p.seat === o.turnSeat && v.phase === 'playing') node.classList.add('is-turn');
  if (member && !member.connected) node.classList.add('is-off');
  if (member) node.style.borderLeftColor = member.color;

  node.appendChild(el('span', 'zl-pennant'));

  const head = el('div', 'zl-player-head');
  head.appendChild(el('span', 'zl-player-seat', labels[p.seat] || String(p.seat + 1)));
  head.appendChild(el('span', 'zl-player-name', p.name || '—'));
  if (member && member.isHost) head.appendChild(iconNode('crown'));
  if (member && member.isAI) head.appendChild(el('span', 'zl-ai-tag', 'AI'));
  if (p.out) head.appendChild(el('span', 'zl-player-me-tag', '已退出'));
  node.appendChild(head);

  // 主公技是公开信息：对手看得到你选了什么将，才有预判和应对
  const heroesOn = v.heroes === true || (v.gameView && v.gameView.heroesOn === true);
  if (heroesOn && p.hero) {
    const table = (v.gameView && v.gameView.heroTable) || [];
    const def = table.find((x) => x.id === p.hero);
    const tag = el('div', 'zl-hero-tag');
    tag.textContent = def ? `${def.name}·${def.title}` : p.hero;
    tag.title = def ? def.text : '';
    node.appendChild(tag);
  }

  // 首达标记：谁是第一个摸到触发值的人（结算 +3），公开可见
  const gvNow = v.gameView;
  if (gvNow && gvNow.firstToTrigger === p.seat && v.phase === 'playing') {
    const flag = el('div', 'zl-first-tag', '首达 +' + (gvNow.firstBonus || 3));
    flag.title = '最先达到触发值，结算时额外加分';
    node.appendChild(flag);
  }

  // 名将收集：收成几组公开可见（对手据此判断你在攒什么）
  if (p.collectionCount > 0) {
    const tag = el('div', 'zl-collect-tag');
    tag.appendChild(iconNode('collection'));
    tag.appendChild(el('span', '', ' 名将 ×' + p.collectionCount));
    tag.title = (p.collectionNames || []).join('、');
    node.appendChild(tag);
  }

  // 座位卡的数值排成一行六格：字号已经很小，再用「神器/手牌」这种两字标签
  // 就会被挤没。标签统一收成一字，全称放 title 里。
  const stats = el('div', 'zl-player-stats');
  const statDefs = [
    ['grain', '粮', '粮草', p.grain],
    ['city', '城', '已占州郡座数', num(p.zhouCount)],
    ['score', '分', '已占州郡分值', num(p.zhouValue)],
    ['relic', '器', '神器', p.artifacts],
    ['hand', '牌', '手牌张数', p.handCount],
    ['mote', '谋', '计谋张数', p.moCount],
  ];
  statDefs.forEach(([icon, label, full, val]) => {
    const s2 = stat(icon, label, val);
    s2.title = full;
    stats.appendChild(s2);
  });
  node.appendChild(stats);

  const fieldBox = el('div', 'zl-player-field');
  const field = Array.isArray(p.field) ? p.field : [];
  if (field.length) {
    fieldGroups(field).forEach((group, gi) => {
      group.cards.forEach((c, ci) => {
        const chip = miniCard(c);
        // 换势力留一道小口子，颜色之外还能看出分了段
        if (gi > 0 && ci === 0) chip.classList.add('is-group-start');
        fieldBox.appendChild(chip);
      });
    });
  } else fieldBox.appendChild(el('span', 'zl-field-empty', '面前无兵'));
  node.appendChild(fieldBox);

  // 已占州郡：把「谁拿了哪几座城」直接写出来
  const zhous = Array.isArray(p.zhous) ? p.zhous : [];
  if (zhous.length) {
    const box = el('div', 'zl-player-zhous');
    zhous.forEach((z) => {
      const chip = el('span', 'zl-zhou-chip');
      chip.appendChild(el('span', '', z.name || '?'));
      chip.appendChild(el('b', '', ' ' + num(z.value)));
      box.appendChild(chip);
    });
    node.appendChild(box);
  }
  return node;
}

function stat(icon, label, value) {
  const s = el('span', 'zl-stat');
  s.appendChild(iconNode(icon));
  s.appendChild(el('span', 'zl-stat-label', label));
  s.appendChild(el('b', '', typeof value === 'string' ? value : num(value)));
  return s;
}

/** 线描图标：图形定义在 style.css 的 .zl-ico-*（mask），颜色随字色 */
function iconNode(name) {
  const i = el('span', 'zl-ico' + (name ? ' zl-ico-' + name : ''));
  i.setAttribute('aria-hidden', 'true');
  return i;
}

// ------------------------------------------------------------------ 渲染：我的区域

/**
 * 观战视角：观战者没有手牌/面前区，三格布局里那两块永远是空的，
 * 干脆把整块换成「全场局势」——每人一格，公开信息全摊开
 *（粮/城分/神器/手牌数/计谋数/面前区的牌/已占州郡/主公技/名将进度）。
 * 手牌与计谋内容仍然不可见：观战只看得见牌桌上摆着的东西。
 */
function renderSpectator(v) {
  const g = gv(v);
  const panel = $('mePanel');
  const labels = (v.meta && v.meta.seatLabels) || [];
  const members = v.members || [];
  const specCount = members.filter((m) => m.isSpectator).length;
  const players = (g && Array.isArray(g.players) ? g.players.slice() : []).sort((a, b) => a.seat - b.seat);
  // 大厅还没开局：没有局势可看，整块收起来（座位表和操作条已经说明一切），
  // 硬撑一个空面板只会把下面的按钮挤出视野
  if (panel) panel.hidden = players.length === 0;
  if (!players.length) return;
  if (panel) panel.classList.add('is-spectator');
  const heroName = (id) => {
    const t = (g && Array.isArray(g.heroTable) ? g.heroTable : []).find((h) => h.id === id);
    return t ? t.name : null;
  };

  $('meSeat').textContent = '观';
  $('meTitle').textContent = '观战视角';
  $('meMeta').innerHTML = '';
  $('meMeta').appendChild(stat('city', '触发', num(v.trigger) + ' 城'));
  if (g && g.round) $('meMeta').appendChild(stat('score', '大轮', '第 ' + g.round + ' 轮'));
  if (specCount > 1) $('meMeta').appendChild(stat('hand', '同看', specCount + ' 人'));

  const row = $('myFieldRow');
  row.innerHTML = '';
  row.classList.add('zl-spec-grid');
  row.classList.remove('is-many');

  players.forEach((p) => {
    const mem = members.find((m) => m.seat === p.seat && !m.isSpectator);
    const tile = el('div', 'zl-spec-tile' + (p.isTurn ? ' is-turn' : '') + (p.out ? ' is-out' : ''));

    const head = el('div', 'zl-spec-head');
    const dot = el('span', 'zl-seat-dot');
    dot.style.background = (mem && mem.color) || '#8a7663';
    head.appendChild(dot);
    head.appendChild(el('b', 'zl-spec-name', (labels[p.seat] || p.seat + 1) + ' · ' + (p.name || '—')));
    if (mem && mem.isAI) head.appendChild(el('span', 'zl-ai-tag', 'AI'));
    if (p.isTurn) head.appendChild(el('span', 'zl-spec-turn', '行动中'));
    else if (p.out) head.appendChild(el('span', 'zl-spec-out', '出局'));
    tile.appendChild(head);

    const stats = el('div', 'zl-spec-stats');
    stats.appendChild(el('span', '', '粮 ' + num(p.grain)));
    stats.appendChild(el('span', '', `城 ${num(p.zhouCount)} 座 · ${num(p.zhouValue)} 分`));
    stats.appendChild(el('span', '', '神器 ' + num(p.artifacts)));
    stats.appendChild(el('span', '', '手牌 ' + num(p.handCount)));
    stats.appendChild(el('span', '', '计谋 ' + num(p.moCount)));
    if (p.collectionCount) stats.appendChild(el('span', 'is-hl', '名将 ' + num(p.collectionCount) + ' 组'));
    tile.appendChild(stats);

    const hn = p.hero ? heroName(p.hero) : null;
    if (hn) tile.appendChild(el('div', 'zl-spec-hero', '主公技 · ' + hn));

    const fieldBox = el('div', 'zl-spec-field');
    const cards = Array.isArray(p.field) ? p.field : [];
    if (!cards.length) {
      fieldBox.appendChild(el('span', 'zl-spec-none', '面前无兵'));
    } else {
      cards.forEach((c) => {
        const f = FACTION[c.faction] || { name: '?', color: '#8a7663' };
        const chip = el('span', 'zl-spec-card', (TYPE_LABEL[c.type] || '') + '·' + (c.name || '—'));
        chip.style.setProperty('--fc', f.color);
        fieldBox.appendChild(chip);
      });
    }
    tile.appendChild(fieldBox);

    if (Array.isArray(p.zhous) && p.zhous.length) {
      tile.appendChild(el('div', 'zl-spec-zhous',
        '已占 ' + p.zhous.map((z) => z.name + '（+' + num(z.value) + '）').join('、')));
    }
    row.appendChild(tile);
  });
  if (!players.length) row.appendChild(el('p', 'zl-spec-wait', '还没开局 · 房主开战后这里会列出每位诸侯的粮草、州郡、面前区与已占城池'));
  else row.appendChild(el('div', 'zl-spec-note',
    '观战只看牌桌上的公开信息：手牌与计谋内容不可见；战报在右侧实时刷新。'));

  $('fieldHint').textContent = players.length ? `全场 ${players.length} 人 · 手牌与计谋内容不可见` : '';
  $('handHint').textContent = '';
  $('handRow').innerHTML = '';
  $('moRow').innerHTML = '';
  row.classList.toggle('is-many', players.length > 3);
}

function renderMe(v) {
  const panel = $('mePanel');
  if (panel) {
    panel.hidden = false;
    panel.classList.remove('is-spectator');
  }
  $('myFieldRow').classList.remove('zl-spec-grid');
  // 大厅：谁都没有牌，这块「面前区/手牌/计谋」全是空的；
  // 而它 214px 的最小高会把座位表和操作条挤到视野外（规则列表还占着位置），直接收起来
  if (v.phase === 'lobby') {
    if (panel) panel.hidden = true;
    return;
  }
  if (v.me && v.me.isSpectator) {
    renderSpectator(v);
    return;
  }
  const g = gv(v);
  const seatMe = mySeat(v);
  const labels = (v.meta && v.meta.seatLabels) || [];
  const me = g && Array.isArray(g.players) ? g.players.find((p) => p.seat === seatMe) : null;

  // 标题行：座次 + 名号 + 资源
  $('meSeat').textContent = seatMe >= 0 ? labels[seatMe] || String(seatMe + 1) : '观';
  $('meTitle').textContent = me ? me.name || '我的行动' : v.me && v.me.isSpectator ? '观战中' : '我的行动';
  $('meMeta').innerHTML = '';
  if (me) {
    $('meMeta').appendChild(stat('grain', '粮', me.grain));
    $('meMeta').appendChild(stat('city', '城', `${num(me.zhouCount)} 座 · ${num(me.zhouValue)} 分`));
    $('meMeta').appendChild(stat('relic', '神器', me.artifacts));
    $('meMeta').appendChild(stat('hand', '手牌', me.handCount));
  }

  const moteNo = currentMoteNo(v);
  const fieldPickable = S.ui.mode === 'uprising'
    || S.ui.mode === 'discard'
    || S.ui.mode === 'trim'
    || (S.ui.mode === 'mote' && MOTE_NEED_FIELD.has(moteNo));

  // 面前区（起事要拿它凑条件）：按势力分段摆，段内 武 → 文 → 谋，
  // 换势力留一道口子，段里的张数写进标题（竖签太占宽度，牌多排不下）
  const fieldRow = $('myFieldRow');
  fieldRow.innerHTML = '';
  const myField = (g && Array.isArray(g.myField) ? g.myField : me && Array.isArray(me.field) ? me.field : []) || [];
  fieldGroups(myField).forEach((group, gi) => {
    const f = factionOf(group.key);
    group.cards.forEach((c, ci) => {
      const selected = S.ui.fieldPicks.includes(c.id) || S.ui.moteFieldId === c.id;
      const node = cardNode(c, { selectable: fieldPickable, selected });
      // 换势力的地方留一道小口子：不额外占宽度，牌多也排得下
      if (gi > 0 && ci === 0) {
        node.classList.add('is-run-start');
        node.title = `${f.name} · ${group.cards.length} 张 · ${node.title}`;
      }
      if (fieldPickable) node.addEventListener('click', () => onFieldCardClick(c.id));
      fieldRow.appendChild(node);
    });
  });

  // 手牌
  const handRow = $('handRow');
  handRow.innerHTML = '';
  const hand = (g && Array.isArray(g.myHand) ? g.myHand : []) || [];
  const handClickable = canIOperate(v);
  const moteNeedsCards = S.ui.mode === 'mote' && MOTE_NEED_CARDS.has(moteNo);
  hand.forEach((c) => {
    const selected =
      S.ui.selectedCards.includes(c.id) ||
      S.ui.moteCards.includes(c.id) ||
      S.ui.chainCards.some((x) => x.cardId === c.id);
    const node = cardNode(c, { selectable: handClickable, selected });
    if (handClickable) node.addEventListener('click', () => onHandCardClick(c.id));
    handRow.appendChild(node);
  });
  // 手牌拢成扇面：实体桌游的手牌是捏在手里的一叠，平铺一排太像表格
  fanOut(handRow);
  if (!hand.length && v.phase === 'playing') handRow.appendChild(el('p', 'zl-empty', '手上没有武将牌了'));

  const fieldLimit = (g && g.fieldLimit) || 13;
  const fieldOver = Math.max(0, myField.length - fieldLimit);
  $('fieldHint').textContent = myField.length
    ? `${myField.length}/${fieldLimit} 张`
      + (fieldOver > 0 ? `（超出 ${fieldOver} 张，回末前须弃回 ${fieldLimit} 张）` : '')
      + ` · ${fieldSummary(myField)}`
    : '';
  $('fieldHint').title = myField.length
    ? (fieldOver > 0
      ? `面前区超过回末上限 ${fieldOver} 张：可以继续出牌/起事，但结束回合前必须弃回 ${fieldLimit} 张`
      : '面前区已按 势力 → 类型 归类')
    : '';
  const fieldPanel = $('fieldHint').closest('.zl-field-wrap');
  if (fieldPanel) fieldPanel.classList.toggle('is-over', fieldOver > 0);
  fieldRow.classList.toggle('is-many', myField.length >= 9);
  $('handHint').textContent = hand.length
    ? moteNeedsCards
      ? `共 ${hand.length} 张 · 已选 ${S.ui.moteCards.length}`
      : `共 ${hand.length} 张（上限 3）`
    : '';

  // 计谋
  const moRow = $('moRow');
  moRow.innerHTML = '';
  const mos = (g && Array.isArray(g.myMoCards) ? g.myMoCards : []) || [];
  const moSelectable = canIOperate(v);
  mos.forEach((m) => {
    const node = el('button', 'zl-mo zl-mo-art' + (moSelectable ? ' is-selectable' : ''));
    node.type = 'button';
    // 卡面图（有图就用图，没图回退到文字版）
    const img = new Image();
    img.className = 'zl-mo-img';
    img.src = moteArt(m.no);
    img.alt = '第 ' + num(m.no) + ' 计 · ' + (m.name || '');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener('error', () => {
      if (img.parentNode) img.parentNode.removeChild(img);
      node.classList.remove('zl-mo-art');
      node.classList.add('zl-mo-fallback');
    });
    node.appendChild(img);
    const meta = el('span', 'zl-mo-meta');
    meta.appendChild(el('span', 'zl-mo-no', '第 ' + num(m.no) + ' 计'));
    meta.appendChild(el('span', 'zl-mo-name', m.name || '—'));
    node.appendChild(meta);
    const zoom = el('span', 'zl-mo-zoom', '⤢');
    zoom.title = '看大图（也可以直接点卡面）';
    zoom.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      openMotePreview(m, { playable: moSelectable });
    });
    node.appendChild(zoom);
    if (S.ui.selectedMote === m.id) node.classList.add('is-selected');
    node.title = '点开看大图：' + (m.name || '') + '：' + (m.text || '');
    // 点卡面 = 看大图；要出手在大图里点「用这张计谋」
    node.addEventListener('click', () => openMotePreview(m, { playable: moSelectable }));
    moRow.appendChild(node);
  });
  if (!mos.length) moRow.appendChild(el('p', 'zl-empty', '暂无计谋（文臣/谋士连锁可抽计谋卡）'));
}

function cardNode(card, opts) {
  const o = opts || {};
  const f = FACTION[card.faction] || { name: '?', color: '#8a7663', soft: '#eee' };
  const t = TYPE[card.type] || { name: '?', color: '#666' };
  const tag = o.selectable ? 'button' : 'div';
  const node = el(tag, 'zl-card');
  if (tag === 'button') node.type = 'button';
  if (o.selected) node.classList.add('is-selected');

  const bar = el('span', 'zl-card-faction-bar');
  bar.style.background = f.color;
  node.appendChild(bar);
  node.appendChild(el('span', 'zl-card-type', t.name));
  node.appendChild(el('span', 'zl-card-name', card.name || '—'));
  node.appendChild(el('span', 'zl-card-faction', f.name));
  node.title = `${f.name} · ${t.name} · ${card.name}`;
  return node;
}

// ------------------------------------------------------------------ 交互：手牌 / 计谋 / 州郡

/** 当前选中的计谋编号（没选则 0） */
function currentMoteNo(v) {
  const g = gv(v);
  const mos = (g && g.myMoCards) || [];
  const m = mos.find((x) => x.id === S.ui.selectedMote);
  return m ? Number(m.no) : 0;
}

/** 点面前区的牌：起事时选参战人物，弃牌换粮时选要弃的兵，整理超限时选要弃的、部分计谋指定目标牌 */
function onFieldCardClick(cardId) {
  if (S.ui.mode === 'uprising') {
    toggleIn(S.ui.fieldPicks, cardId);
    renderAll();
    refreshUprisingPreview();
    return;
  }
  if (S.ui.mode === 'discard' || S.ui.mode === 'trim') {
    toggleIn(S.ui.fieldPicks, cardId);
    renderAll();
    return;
  }
  if (S.ui.mode === 'mote') {
    S.ui.moteFieldId = S.ui.moteFieldId === cardId ? null : cardId;
    renderAll();
  }
}

function onHandCardClick(cardId) {
  const v = S.view;
  if (!v) return;
  const g = gv(v);

  // 连锁起事阶段手牌已无用
  if (S.ui.mode === 'discard') {
    toggleIn(S.ui.selectedCards, cardId);
    renderAll();
    return;
  }
  if (S.ui.mode === 'chain') {
    const idx = S.ui.chainCards.findIndex((x) => x.cardId === cardId);
    if (idx >= 0) S.ui.chainCards.splice(idx, 1);
    else S.ui.chainCards.push({ cardId, strong: false });
    renderAll();
    return;
  }
  if (S.ui.mode === 'mote') {
    // 走为上计：最多挑 2 张要弃的手牌
    if (!MOTE_NEED_CARDS.has(currentMoteNo(v))) return;
    const i = S.ui.moteCards.indexOf(cardId);
    if (i >= 0) S.ui.moteCards.splice(i, 1);
    else if (S.ui.moteCards.length < 2) S.ui.moteCards.push(cardId);
    renderAll();
    return;
  }

  // 默认：进入出牌连锁模式
  if (!canMainAct(v)) return;
  S.ui.mode = 'chain';
  S.ui.chainCards = [{ cardId, strong: false }];
  S.ui.selectedCards = [];
  renderAll();
}

function toggleIn(arr, id) {
  const i = arr.indexOf(id);
  if (i >= 0) arr.splice(i, 1);
  else arr.push(id);
}

function onMoteClick(m) {
  if (!canIOperate(S.view)) return;
  S.ui.selectedMote = S.ui.selectedMote === m.id ? null : m.id;
  S.ui.mode = S.ui.selectedMote ? 'mote' : null;
  S.ui.moteTargets = [];
  S.ui.moteZhou = null;
  S.ui.moteCards = [];
  S.ui.moteFieldId = null;
  S.ui.motePickField = false;
  S.ui.motePickIndex = null;
  renderAll();
}

// ------------------------------------------------------------------ 渲染：名将收集条

const FACTION_LABEL = { wei: '魏', shu: '蜀', wu: '吴', qun: '群' };
const TYPE_LABEL = { wu: '武', mou: '谋', wen: '文' };

/** 一组名将的明细卡：套装全名 + 势力·类型 + 进度 + 5 个人名（已收录加粗） */
function collectionCard(col) {
  const card = el('div', 'zl-collect-card');
  card.classList.toggle('is-done', !!col.done);
  card.classList.toggle('is-part', !col.done && col.have > 0);

  const head = el('div', 'zl-collect-card-head');
  head.appendChild(el('b', 'zl-collect-card-name', col.name || col.short));
  head.appendChild(el('em', 'zl-collect-card-tag',
    (FACTION_LABEL[col.faction] || '群') + '·' + (TYPE_LABEL[col.type] || '武')));
  head.appendChild(el('span', 'zl-collect-card-num',
    col.done ? '已收 +1 神器' : (col.have + '/' + col.total)));
  card.appendChild(head);

  const got = new Set(col.got || []);
  const names = el('div', 'zl-collect-names');
  (col.need || []).forEach((name) => {
    const isGot = got.has(name);
    const person = el('span', 'zl-collect-person' + (isGot ? ' is-got' : ''), name);
    if (isGot) person.title = '本局已收进名册';
    names.appendChild(person);
  });
  card.appendChild(names);
  return card;
}

/**
 * 8 组名将收集。
 * 收起态只有一行进度签（不占地方，但「五虎上将」这种组合存在感必须在）；
 * 点一下整行展开明细框：每组列出该组 5 人，本局已收录的加粗，
 * 这样玩家才看得见「我还差谁」，而不是只有一个 3/5。
 * 进度按引擎给的口径（收集册：曾在面前区出现过就算收录）。
 */
function renderCollections(v) {
  const strip = $('collectStrip');
  if (!strip) return;
  strip.innerHTML = '';
  const g = gv(v);
  const cols = g && Array.isArray(g.myCollections) ? g.myCollections : [];
  // 观战者没有「自己的收集册」：引擎给的是空进度，显示出来全 0/5 只会误导，
  // 各家的收集组数已经在观战面板里按人列了
  const spectating = !!(v.me && v.me.isSpectator);
  if (!cols.length || v.phase !== 'playing' || spectating) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;

  const open = !!S.ui.collectOpen;
  strip.classList.toggle('is-open', open);

  // ---------- 收起态：一行进度签，整行可点
  const bar = el('button', 'zl-collect-bar');
  bar.type = 'button';
  bar.setAttribute('aria-expanded', open ? 'true' : 'false');
  bar.title = open ? '收起名将收集' : '展开名将收集（看每组还差谁）';
  bar.appendChild(el('span', 'zl-collect-head', '名将收集'));
  bar.appendChild(el('span', 'zl-collect-caret'));
  cols.forEach((col) => {
    const chip = el('span', 'zl-collect-chip');
    chip.classList.toggle('is-done', !!col.done);
    chip.classList.toggle('is-part', !col.done && col.have > 0);
    chip.appendChild(el('span', 'zl-collect-name', col.name || col.short));
    chip.appendChild(el('b', 'zl-collect-num', col.done ? '已收' : (col.have + '/' + col.total)));
    bar.appendChild(chip);
  });
  const doneCount = cols.filter((c) => c.done).length;
  bar.appendChild(el('span', 'zl-collect-tip',
    doneCount ? `已收 ${doneCount}/${cols.length} 组` : '凑齐一组 +1 神器'));
  bar.addEventListener('click', () => {
    S.ui.collectOpen = !S.ui.collectOpen;
    renderCollections(S.view);
    fitCenter();
    // 收集条在滚动区最底部：展开后先把自己滚进视野，否则明细框被挤到视口外
    if (S.ui.collectOpen) {
      requestAnimationFrame(() => {
        const stripNow = $('collectStrip');
        if (stripNow && stripNow.scrollIntoView) {
          stripNow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      });
    }
  });
  strip.appendChild(bar);

  // ---------- 展开态：8 组明细
  if (open) {
    const panel = el('div', 'zl-collect-panel');
    const grid = el('div', 'zl-collect-grid');
    cols.forEach((col) => grid.appendChild(collectionCard(col)));
    panel.appendChild(grid);
    panel.appendChild(el('div', 'zl-collect-note',
      '粗体 = 本局已收进名册（浅色 = 还差）；凑齐一组 5 人得 1 个神器，每组每局一次。'));
    strip.appendChild(panel);
  }
}

// ------------------------------------------------------------------ 渲染：操作区

function renderActions(v) {
  const bar = $('actionBar');
  bar.innerHTML = '';

  if (v.phase === 'lobby') {
    renderLobbyActions(bar, v);
    return;
  }
  if (v.phase === 'over') {
    renderOverActions(bar, v);
    return;
  }

  const g = gv(v);
  const my = canIOperate(v);
  const mainAct = canMainAct(v);

  if (!my) {
    bar.appendChild(el('div', 'zl-wait', v.me && v.me.isSpectator ? '观战中，只看不打' : '还没轮到你，先看看局势'));
    // 技能仍要可见：曹操·截粮 本就是「他人起事时」响应的，不能在别人回合藏起来
    if (g && g.myHero) {
      bar.appendChild(el('div', 'zl-action-hr'));
      bar.appendChild(heroGroup(g));
    }
    if (v.me && !v.me.isSpectator) {
      bar.appendChild(el('div', 'zl-action-hr'));
      bar.appendChild(resignGroup());
    }
    return;
  }

  const chainDone = !!(g && g.turnDone && g.pending && g.pending.kind === 'chainDone');
  const fieldNow = (g && Array.isArray(g.myField) ? g.myField.length : 0);
  const limitNow = (g && g.fieldLimit) || 13;
  const overNow = Math.max(0, fieldNow - limitNow);

  // ---- 连锁起事：出完牌、行动已用完，仍可花 2 粮同回合占城
  // 注意：引擎的 canUprising 只在 canAct 为真时才算，连锁起事阶段它是空的，
  // 所以这里列出中央全部州郡，成不成由引擎校验（选不中会给出中文原因）。
  if (chainDone) {
    bar.appendChild(
      el(
        'div',
        'zl-actions-prompt',
        `出牌已完成。可花 ${num(g.pending.cost)} 粮「连锁起事」当场占城`
          + (overNow > 0 ? `（面前区已超出 ${overNow} 张，起事正好清位置）` : '，或直接结束回合。')
      )
    );
    const upbox = el('div', 'zl-opts zl-opts-zhou');
    const boardList = (g.board || []).filter(Boolean);
    const upMap = new Map(((g.canUprising || []).filter(Boolean)).map((u) => [u.zhouId, u]));
    if (boardList.length) {
      boardList.forEach((z) => {
        const u = upMap.get(z.id);
        const b = el('button', 'zl-opt' + (S.ui.selectedZhou === z.id ? ' is-accent' : ''));
        b.type = 'button';
        b.appendChild(el('span', 'zl-opt-main', `连锁起事 · ${z.name} ${z.value}分`));
        b.appendChild(el('span', 'zl-opt-note', reqTextOf(z) || ''));
        // 四列排一行时条件会省略号，鼠标停留能看全
        b.title = `连锁起事 · ${z.name}（${z.value} 分）\n${reqTextOf(z) || ''}\n（连锁起事另花 2 粮）`;
        b.addEventListener('click', () => {
          enterUprising(v, z.id, { linkUprising: true, useArtifact: true });
        });
        upbox.appendChild(b);
      });
    } else {
      upbox.appendChild(el('span', 'zl-opt-note', '中央没有可攻的州郡了'));
    }
    bar.appendChild(upbox);
    bar.appendChild(el('div', 'zl-action-hr'));
  } else if (g && g.turnDone) {
    bar.appendChild(el(
      'div',
      'zl-actions-prompt' + (overNow > 0 ? ' is-warn' : ''),
      overNow > 0
        ? `本回合行动已用完，但面前区还超出 ${overNow} 张，先整理再结束回合。`
        : '本回合行动已用完，结束回合吧。'
    ));
    bar.appendChild(el('div', 'zl-action-hr'));
  }

  // 自己的选择态提示条
  // 整理面板的一个后置保护：超限已经清完（或被起事用掉）就自动收起，别留个空面板
  if (S.ui.mode === 'trim' && overNow === 0) {
    S.ui.mode = null;
    S.ui.fieldPicks = [];
  }
  if (S.ui.mode === 'discard') {
    const n = S.ui.selectedCards.length + S.ui.fieldPicks.length;
    const info = el('div', 'zl-selection-bar');
    info.appendChild(el('b', '', '弃牌换粮'));
    info.appendChild(el('span', '', `已选 ${n} 张 → 可得 ${n} 粮（手牌或面前区都行）`));
    bar.appendChild(info);
    bar.appendChild(buildDiscardControls(v));
    bar.appendChild(el('div', 'zl-action-hr'));
  } else if (S.ui.mode === 'chain') {
    bar.appendChild(buildChainControls(v));
    bar.appendChild(el('div', 'zl-action-hr'));
  } else if (S.ui.mode === 'uprising') {
    bar.appendChild(buildUprisingControls(v));
    bar.appendChild(el('div', 'zl-action-hr'));
  } else if (S.ui.mode === 'trim') {
    bar.appendChild(buildTrimControls(v));
    bar.appendChild(el('div', 'zl-action-hr'));
  } else if (S.ui.mode === 'mote') {
    bar.appendChild(buildMoteControls(v));
    bar.appendChild(el('div', 'zl-action-hr'));
  }

  // 操作面板展开时，主按钮先收起：面板本身就有确认/取消，少一排按钮就多一分高度
  if (S.ui.mode) return;

  // ---- 面前区超过回末 13 张：必须先清理才能结束回合 ----
  if (overNow > 0) {
    const warn = el('div', 'zl-actions-prompt is-warn');
    warn.appendChild(el('span', '', `面前区 ${fieldNow}/${limitNow} 张，超出 ${overNow} 张 —— 结束回合前要弃回 ${limitNow} 张。`));
    bar.appendChild(warn);
    const fix = el('button', 'zl-btn zl-btn-primary', `整理面前区（弃 ${overNow} 张）`);
    fix.type = 'button';
    fix.addEventListener('click', () => {
      S.ui.mode = 'trim';
      S.ui.fieldPicks = [];
      S.ui.selectedCards = [];
      S.ui.chainCards = [];
      renderAll();
    });
    const fixRow = el('div', 'zl-action-group');
    fixRow.appendChild(fix);
    bar.appendChild(fixRow);
    bar.appendChild(el('div', 'zl-action-hr'));
  }

  // ---- 三个主行动 + 结束回合
  const groups = el('div', 'zl-action-group');

  const bDiscard = el('button', 'zl-btn', '① 弃牌换粮');
  bDiscard.type = 'button';
  bDiscard.disabled = !mainAct;
  bDiscard.addEventListener('click', () => {
    S.ui.mode = S.ui.mode === 'discard' ? null : 'discard';
    S.ui.selectedCards = [];
    S.ui.chainCards = [];
    S.ui.fieldPicks = [];   // 弃牌换粮也能弃面前区的牌（清 13 张上限的位置）
    renderAll();
  });
  groups.appendChild(bDiscard);

  const bChain = el('button', 'zl-btn', '② 出牌连锁');
  bChain.type = 'button';
  bChain.disabled = !mainAct;
  bChain.addEventListener('click', () => {
    S.ui.mode = S.ui.mode === 'chain' ? null : 'chain';
    S.ui.chainCards = [];
    S.ui.selectedCards = [];
    S.ui.fieldPicks = [];
    renderAll();
  });
  groups.appendChild(bChain);

  const bUprise = el('button', 'zl-btn', '③ 起事');
  bUprise.type = 'button';
  bUprise.disabled = !mainAct;
  bUprise.addEventListener('click', () => {
    if (S.ui.mode === 'uprising') {
      S.ui.mode = null;
      S.ui.selectedZhou = null;
      S.ui.fieldPicks = [];
      S.ui.preview = null;
      renderAll();
      return;
    }
    enterUprising(v, firstPlayableZhou(v));
  });
  groups.appendChild(bUprise);

  const bEnd = el('button', 'zl-btn zl-btn-teal', '结束回合');
  bEnd.type = 'button';
  if (overNow > 0) {
    // 引擎会拒绝，但按钮留着也别让人白点一次：直接说明还差什么
    bEnd.disabled = true;
    bEnd.title = `面前区超出 ${overNow} 张，先整理再结束回合`;
  }
  bEnd.addEventListener('click', () => sendAction({ type: 'endTurn' }));
  groups.appendChild(bEnd);

  bar.appendChild(groups);

  bar.appendChild(el('div', 'zl-action-hr'));
  if (g && g.myHero) bar.appendChild(heroGroup(g));
  bar.appendChild(resignGroup(g));
}

// ---------------- 主公技 UI ----------------

function heroGroup(g) {
  const h = g.myHero;
  const box = el('div', 'zl-action-group zl-hero-group');
  const head = el('div', 'zl-actions-prompt',
    `主公技｜${h.name}·${h.title}　剩 ${num(h.left)} 次` + (h.cost ? `　每次 ${h.cost} 粮` : ''));
  box.appendChild(head);
  const row = el('div', 'zl-hero-row');
  const b = el('button', 'zl-btn zl-hero-btn', `发动【${h.title}】`);
  b.type = 'button';
  if (!h.usable) {
    b.disabled = true;
    b.title = h.blocked || '当前不可发动';
  }
  b.addEventListener('click', () => startHero(h, g));
  row.appendChild(b);
  if (h.blocked) row.appendChild(el('span', 'zl-opt-note', h.blocked));
  box.appendChild(row);
  box.appendChild(el('div', 'zl-opt-note', h.text));
  return box;
}

function confirmHero(h, desc, payload) {
  const costText = h.cost ? `（花 ${h.cost} 粮）` : '';
  modal(`发动【${h.title}】`, desc + costText, [
    { label: '再想想' },
    {
      label: '发动',
      primary: true,
      onClick: () => sendAction(Object.assign({ type: 'useHero' }, payload)),
    },
  ]);
}

function startHero(h, g) {
  const sel = (S.ui.selectedCards || []).slice();
  if (h.id === 'sunquan') {
    if (sel.length === 0) return toast('先在下面选 1–2 张要换掉的手牌', 'err');
    if (sel.length > 2) return toast('制衡至多换 2 张', 'err');
    return confirmHero(h, `换掉这 ${sel.length} 张手牌，重摸等量`, { cardIds: sel });
  }
  if (h.id === 'zhangliao') {
    if (sel.length !== 1) return toast('选 1 张手牌送进面前区', 'err');
    return confirmHero(h, '把这张牌直接放进面前区（不占行动）', { cardId: sel[0] });
  }
  if (h.id === 'liubei') {
    if (sel.length !== 1) return toast('先选 1 张要送出去的手牌', 'err');
    return pickHeroTarget(h, sel[0]);
  }
  if (h.id === 'lusu') {
    return pickHeroZhou(h, g);
  }
  return confirmHero(h, h.text, {});
}

function pickHeroTarget(h, cardId) {
  const g = gv(S.view);
  const others = (g.players || []).filter((p) => p.seat !== g.mySeat && !p.out);
  const body = el('div', 'zl-hero-pick');
  body.appendChild(el('p', 'zl-opt-note', '选择给牌的玩家，你会换回他随机 1 张手牌：'));
  others.forEach((p) => {
    if (!p.handCount) {
      body.appendChild(el('div', 'zl-opt-note', `${p.name}（手里没牌，跳过）`));
      return;
    }
    const b = el('button', 'zl-btn zl-btn-mini', `${p.name}（手牌 ${p.handCount}）`);
    b.type = 'button';
    b.addEventListener('click', () => {
      $('modal').hidden = true;
      sendAction({ type: 'useHero', targetSeat: p.seat, cardId });
    });
    body.appendChild(b);
  });
  modal(`【${h.title}】送给谁？`, body, [{ label: '取消' }]);
}

function pickHeroZhou(h, g) {
  const board = g.board || [];
  const body = el('div', 'zl-hero-pick');
  body.appendChild(el('p', 'zl-opt-note', '选择要撤换的中央州郡（会补翻 1 张，并摸 1 张人物牌）：'));
  board.forEach((z) => {
    const b = el('button', 'zl-btn zl-btn-mini', `${z.name}（${z.value} 分｜${z.text}）`);
    b.type = 'button';
    b.addEventListener('click', () => {
      $('modal').hidden = true;
      sendAction({ type: 'useHero', zhouId: z.id });
    });
    body.appendChild(b);
  });
  modal(`【${h.title}】撤换哪座城？`, body, [{ label: '取消' }]);
}

function resignGroup(g) {
  const foot = el('div', 'zl-action-group');
  const bResign = el('button', 'zl-btn zl-btn-mini', '认输');
  bResign.type = 'button';
  bResign.addEventListener('click', () => {
    modal('确定认输？', '这一局就结束了，地盘归别人。', [
      { label: '再想想' },
      { label: '认输', primary: true, onClick: () => sendAction({ type: 'resign' }) },
    ]);
  });
  foot.appendChild(bResign);
  if (g && g.extraActions > 0) {
    foot.appendChild(el('span', 'zl-opt-note', `本回合还有 ${num(g.extraActions)} 个额外行动`));
  }
  return foot;
}

function firstPlayableZhou(v) {
  const g = gv(v);
  const up = (g && Array.isArray(g.canUprising) ? g.canUprising : []) || [];
  if (up.length) return up[0].zhouId;
  const board = (g && Array.isArray(g.board) ? g.board : []) || [];
  return board.length ? board[0].id : null;
}

/**
 * 整理面前区：13 张是回末上限，回合内超过了就得自己选保哪 13 张。
 * 只弃不换粮、不占行动——所以行动已用完时也能用（否则会锁死）。
 */
function buildTrimControls(v) {
  const g = gv(v);
  const limit = (g && g.fieldLimit) || 13;
  const len = (g && Array.isArray(g.myField) ? g.myField.length : 0);
  const over = Math.max(0, len - limit);
  const n = S.ui.fieldPicks.length;

  const box = el('div', 'zl-action-group');
  const info = el('div', 'zl-selection-bar');
  info.appendChild(el('b', '', '整理面前区'));
  info.appendChild(el('span', '', `已选 ${n} 张 · 需要弃 ${over} 张（只弃不换粮、不占行动）`));
  box.appendChild(info);

  const ok = el(
    'button',
    'zl-btn zl-btn-primary',
    n > 0 ? `弃这 ${n} 张，剩 ${len - n} 张` : `点面前区的牌来选（需弃 ${over} 张）`
  );
  ok.type = 'button';
  ok.disabled = n === 0;
  ok.addEventListener('click', async () => {
    if (!n) return;
    const ids = S.ui.fieldPicks.slice();
    // 先收面板再发请求：SSE 回包可能比 resetSelection 更早到，
    // 不然会留下一个「需要弃 0 张」的陈旧面板（还能点，但引擎会拒）
    S.ui.mode = null;
    S.ui.fieldPicks = [];
    await sendAction({ type: 'trimField', fieldIds: ids });
    renderAll();
  });
  box.appendChild(ok);

  const cancel = el('button', 'zl-btn zl-btn-ghost', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    S.ui.mode = null;
    S.ui.fieldPicks = [];
    renderAll();
  });
  box.appendChild(cancel);
  return box;
}

function buildDiscardControls(v) {
  const box = el('div', 'zl-action-group');
  const handN = S.ui.selectedCards.length;
  const fieldN = S.ui.fieldPicks.length;
  const total = handN + fieldN;
  const ok = el('button', 'zl-btn zl-btn-primary', `弃这 ${total} 张，换 ${total} 粮`);
  ok.type = 'button';
  ok.disabled = total === 0;
  ok.addEventListener('click', () => {
    if (!total) return;
    sendAction({
      type: 'discardForGrain',
      cardIds: S.ui.selectedCards.slice(),
      fieldIds: S.ui.fieldPicks.slice(),
    });
  });
  box.appendChild(ok);
  if (fieldN > 0) {
    box.appendChild(el('span', 'zl-opt-note', `其中 ${fieldN} 张来自面前区`));
  }
  const cancel = el('button', 'zl-btn zl-btn-ghost', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    S.ui.mode = null;
    S.ui.selectedCards = [];
    S.ui.fieldPicks = [];
    renderAll();
  });
  box.appendChild(cancel);
  return box;
}

function buildChainControls(v) {
  const box = el('div', 'zl-chain-builder');
  box.style.display = 'flex';
  box.style.flexDirection = 'column';
  box.style.gap = '.45rem';

  const info = el('div', 'zl-selection-bar');
  info.appendChild(el('b', '', '出牌连锁'));
  if (!S.ui.chainCards.length) {
    info.appendChild(el('span', '', '点手牌选第一张（起手牌）'));
  } else {
    info.appendChild(el('span', '', `已排 ${S.ui.chainCards.length} 张，按点击顺序摆放`));
  }
  box.appendChild(info);

  // 顺序列表 + 强连锁开关
  if (S.ui.chainCards.length) {
    const list = el('div', 'zl-opts');
    S.ui.chainCards.forEach((cc, i) => {
      const card = findMyCard(v, cc.cardId);
      const row = el('div', 'zl-opt');
      row.style.cursor = 'default';
      const title = el('span', '', `${i + 1}. ${card ? card.name : cc.cardId}`);
      row.appendChild(title);

      if (i === 0) {
        row.appendChild(el('span', 'zl-opt-note', '起手牌（不能强连锁）'));
      } else {
        const prev = findMyCard(v, S.ui.chainCards[i - 1].cardId);
        const sameFaction = card && prev && card.faction === prev.faction;
        const sameType = card && prev && card.type === prev.type;
        if (sameFaction && sameType) {
          // 同势力 + 同类型：全连锁，有奖励
          row.appendChild(el('span', 'zl-opt-note is-full', '全连锁 ✓ 有奖励'));
        } else if (sameFaction || sameType) {
          // 只有一项相同：能连，但零奖励
          row.appendChild(
            el('span', 'zl-opt-note is-loose', sameFaction ? '半连锁（同势力，无奖励）' : '半连锁（同类型，无奖励）')
          );
        } else {
          const toggle = el('button', 'zl-btn zl-btn-mini' + (cc.strong ? ' zl-btn-primary' : ''));
          toggle.type = 'button';
          toggle.textContent = cc.strong ? '强连锁（-2 粮）' : '不匹配 → 可强连锁';
          toggle.addEventListener('click', () => {
            cc.strong = !cc.strong;
            renderAll();
          });
          row.appendChild(toggle);
        }

        const rm = el('button', 'zl-btn zl-btn-mini', '移除');
        rm.type = 'button';
        rm.addEventListener('click', () => {
          S.ui.chainCards.splice(i, 1);
          renderAll();
        });
        row.appendChild(rm);
      }
      list.appendChild(row);
    });
    box.appendChild(list);
  }

  const acts = el('div', 'zl-action-group');

  // 快速：只出已选的第一张
  const play = el('button', 'zl-btn zl-btn-primary', '打出这串牌');
  play.type = 'button';
  play.disabled = S.ui.chainCards.length === 0;
  play.addEventListener('click', () => {
    if (!S.ui.chainCards.length) return;
    sendAction({
      type: 'playChain',
      cards: S.ui.chainCards.map((c) => ({ cardId: c.cardId, strong: !!c.strong })),
      strongLinks: S.ui.chainCards.map((c) => !!c.strong),
    });
  });
  acts.appendChild(play);

  const cancel = el('button', 'zl-btn zl-btn-ghost', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    S.ui.mode = null;
    S.ui.chainCards = [];
    renderAll();
  });
  acts.appendChild(cancel);
  box.appendChild(acts);

  return box;
}

function findMyCard(v, id) {
  const g = gv(v);
  if (!g) return null;
  const pool = [].concat(g.myHand || [], g.myField || []);
  return pool.find((c) => c.id === id) || null;
}

/** 起事预演：把当前选中的牌发给服务端算，返回「还差几张」 */
let previewSeq = 0;
function refreshUprisingPreview() {
  if (!S.code) return;
  if (S.ui.mode !== 'uprising' || !S.ui.selectedZhou) {
    S.ui.preview = null;
    return;
  }
  const seq = ++previewSeq;
  const body = {
    zhouId: S.ui.selectedZhou,
    fieldIds: S.ui.fieldPicks.slice(),
    useArtifact: !!S.ui.useArtifact,
  };
  api('POST', '/api/rooms/' + S.code + '/preview-uprising', body)
    .then((r) => {
      if (seq !== previewSeq) return;
      S.ui.preview = (r && r.preview) || null;
      renderAll();
    })
    .catch((e) => {
      if (seq !== previewSeq) return;
      S.ui.preview = { error: e.message };
      renderAll();
    });
}

/** 进入起事模式：默认把面前区全选上（和旧行为一致），玩家可逐个取消 */
function enterUprising(v, zhouId, opts) {
  const o = opts || {};
  const g = gv(v);
  const field = (g && Array.isArray(g.myField) ? g.myField : []) || [];
  S.ui.mode = 'uprising';
  S.ui.selectedZhou = zhouId || null;
  S.ui.linkUprising = !!o.linkUprising;
  S.ui.useArtifact = !!o.useArtifact;
  S.ui.fieldPicks = field.map((c) => c.id);
  S.ui.preview = null;
  renderAll();
  refreshUprisingPreview();
}

function buildUprisingControls(v) {
  const box = el('div', 'zl-uprising');
  const g = gv(v);
  const board = (g && Array.isArray(g.board) ? g.board : []) || [];
  const z = board.find((x) => x.id === S.ui.selectedZhou);
  const pv = S.ui.preview;
  const field = (g && Array.isArray(g.myField) ? g.myField : []) || [];

  const info = el('div', 'zl-selection-bar');
  info.appendChild(el('b', '', S.ui.linkUprising ? '连锁起事' : '起事'));
  info.appendChild(
    el('span', '', z ? `目标：${z.name}（${z.value} 分，需 ${totalOfNeed(z)} 张：${reqTextOf(z) || '?'}）` : '先在中央点一座州郡')
  );
  box.appendChild(info);

  // 参战人物：可逐个勾选，旁边的数字实时告诉你能不能成
  const pickRow = el('div', 'zl-pick-row');
  pickRow.appendChild(
    el('span', 'zl-pick-label', `参战人物（已选 ${S.ui.fieldPicks.length}/${field.length}）`)
  );
  if (!field.length) {
    // 面前区空着时，全选/清空没有意义，直接告诉玩家该先做什么
    pickRow.appendChild(
      el('span', 'zl-pick-hint', '面前区还没有牌 —— 先「② 出牌连锁」把兵摆上来，或点「用神器补缺」硬上')
    );
    box.appendChild(pickRow);
  } else {
    const acts = el('div', 'zl-action-group');
    const allBtn = el('button', 'zl-btn zl-btn-mini', '全选');
    allBtn.type = 'button';
    allBtn.addEventListener('click', () => {
      S.ui.fieldPicks = field.map((c) => c.id);
      renderAll();
      refreshUprisingPreview();
    });
    acts.appendChild(allBtn);
    const noneBtn = el('button', 'zl-btn zl-btn-mini', '清空');
    noneBtn.type = 'button';
    noneBtn.addEventListener('click', () => {
      S.ui.fieldPicks = [];
      renderAll();
      refreshUprisingPreview();
    });
    acts.appendChild(noneBtn);
    pickRow.appendChild(acts);
    box.appendChild(pickRow);
  }


  // 预演结果
  const verdict = el('div', 'zl-verdict');
  if (!z) {
    verdict.classList.add('is-idle');
    verdict.textContent = '先选一座州郡';
  } else if (!pv) {
    verdict.classList.add('is-idle');
    verdict.textContent = '正在核对你选的阵容…';
  } else if (pv.error) {
    verdict.classList.add('is-bad');
    verdict.textContent = pv.error;
  } else if (pv.ok) {
    verdict.classList.add('is-ok');
    const parts = [`可以起事：动用 ${pv.consumed.length} 张`];
    if (pv.missing > 0) parts.push(`另用 ${pv.missing} 个神器顶替缺口`);
    if (S.ui.linkUprising) parts.push('再花 2 粮');
    verdict.textContent = parts.join('，');
  } else if (pv.artifactShort) {
    verdict.classList.add('is-bad');
    verdict.textContent = `还差 ${pv.missing} 张，神器不够（你有 ${pv.myArtifacts} 个）`;
  } else {
    verdict.classList.add('is-bad');
    if (!field.length) {
      verdict.textContent = `还差 ${pv.missing} 张：面前区一张牌都没有，先出牌攒兵`;
    } else {
      verdict.textContent = pv.missing > 0
        ? `还差 ${pv.missing} 张：再勾些参战人物，或点「用神器补缺」`
        : '这套阵容不满足条件';
    }
  }
  box.appendChild(verdict);

  const goRow = el('div', 'zl-action-group');
  const canGo = !!z && !!pv && pv.ok && !pv.error;
  const go = el('button', 'zl-btn zl-btn-primary', S.ui.linkUprising ? '连锁起事（-2 粮）' : '起事占城');
  go.type = 'button';
  go.disabled = !canGo;
  go.addEventListener('click', () => {
    if (!S.ui.selectedZhou) return;
    const action = {
      type: 'startUprising',
      zhouId: S.ui.selectedZhou,
      useArtifact: !!S.ui.useArtifact,
      fieldIds: S.ui.fieldPicks.slice(),
    };
    if (S.ui.linkUprising) action.linkUprising = true;
    sendAction(action);
  });
  goRow.appendChild(go);

  // 神器顶替：缺口 > 0 时才出现
  if (z && pv && !pv.error && pv.missing > 0) {
    const art = el('button', 'zl-btn' + (S.ui.useArtifact ? ' zl-btn-primary' : ''), '用神器补缺');
    art.type = 'button';
    art.addEventListener('click', () => {
      S.ui.useArtifact = !S.ui.useArtifact;
      renderAll();
      refreshUprisingPreview();
    });
    goRow.appendChild(art);
  }

  const cancel = el('button', 'zl-btn zl-btn-ghost', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    S.ui.mode = null;
    S.ui.selectedZhou = null;
    S.ui.useArtifact = false;
    S.ui.linkUprising = false;
    S.ui.fieldPicks = [];
    S.ui.preview = null;
    renderAll();
  });
  goRow.appendChild(cancel);
  box.appendChild(goRow);

  return box;
}

// 需要指定 1 名对手的计谋（说明书第 9 节）
const MOTE_NEED_ONE = new Set([2, 3, 6, 10, 11, 12, 13, 15, 18, 19, 22, 24, 26, 27, 28, 30, 31]);
// 需要指定 2 名对手
const MOTE_NEED_TWO = new Set([20, 33]);
// 需要指定中央 1 座州郡
const MOTE_NEED_ZHOU = new Set([9, 32]);
// 需要挑自己的面前区牌（暗度陈仓 / 偷梁换柱）
const MOTE_NEED_FIELD = new Set([8, 25]);
// 需要挑自己的手牌（走为上计）
const MOTE_NEED_CARDS = new Set([36]);

function buildMoteControls(v) {
  const box = el('div', 'zl-mote-ctl');
  const g = gv(v);
  const mos = (g && g.myMoCards) || [];
  const m = mos.find((x) => x.id === S.ui.selectedMote);
  const no = m ? Number(m.no) : -1;
  const needOne = MOTE_NEED_ONE.has(no);
  const needTwo = MOTE_NEED_TWO.has(no);
  const needZhou = MOTE_NEED_ZHOU.has(no);
  const needField = MOTE_NEED_FIELD.has(no);
  const needCards = MOTE_NEED_CARDS.has(no);

  const info = el('div', 'zl-selection-bar');
  info.appendChild(el('b', '', '用计'));
  info.appendChild(el('span', '', m ? `${m.name}：${m.text}` : '先点一张计谋牌'));
  box.appendChild(info);

  // 目标选择
  if (m && (needOne || needTwo)) {
    const others = ((g && g.players) || []).filter((p) => p.seat !== mySeat(v) && !p.out);
    const pickBox = el('div', 'zl-opts');
    pickBox.appendChild(el('span', 'zl-opt-note', needTwo ? '选 2 名对手：' : '选 1 名对手：'));
    others.forEach((p) => {
      const chosen = S.ui.moteTargets.includes(p.seat);
      const b = el('button', 'zl-btn zl-btn-mini' + (chosen ? ' zl-btn-primary' : ''), p.name);
      b.type = 'button';
      b.addEventListener('click', () => {
        if (needTwo) {
          const i = S.ui.moteTargets.indexOf(p.seat);
          if (i >= 0) S.ui.moteTargets.splice(i, 1);
          else if (S.ui.moteTargets.length < 2) S.ui.moteTargets.push(p.seat);
        } else {
          S.ui.moteTargets = [p.seat];
        }
        renderAll();
      });
      pickBox.appendChild(b);
    });
    box.appendChild(pickBox);
  }

  // 州郡选择
  if (m && needZhou) {
    const pickBox = el('div', 'zl-opts');
    pickBox.appendChild(el('span', 'zl-opt-note', '选中央 1 座州郡：'));
    ((g && g.board) || []).forEach((z) => {
      const chosen = S.ui.moteZhou === z.id;
      const b = el('button', 'zl-btn zl-btn-mini' + (chosen ? ' zl-btn-primary' : ''), z.name);
      b.type = 'button';
      b.addEventListener('click', () => {
        S.ui.moteZhou = S.ui.moteZhou === z.id ? null : z.id;
        renderAll();
      });
      pickBox.appendChild(b);
    });
    box.appendChild(pickBox);
  }

  // 面前区选牌：点上面「面前区」里的牌即可
  if (m && needField) {
    const hint = el('div', 'zl-opts');
    const mine = (g && g.myField) || [];
    const picked = mine.find((c) => c.id === S.ui.moteFieldId);
    hint.appendChild(
      el('span', 'zl-opt-note', picked ? `已选：${picked.name}（换刚才点的那张）` : '点「面前区」里的一张牌来指定（不点则默认最后一张）')
    );
    box.appendChild(hint);
  }

  // 走为上计：选要弃的手牌
  if (m && needCards) {
    const hint = el('div', 'zl-opts');
    hint.appendChild(el('span', 'zl-opt-note', `点上方手牌选择要弃的牌，最多 2 张（已选 ${S.ui.moteCards.length} 张，每张换 2 粮）`));
    box.appendChild(hint);
  }

  // 指桑骂槐：对手手牌已公开时可以精确指定
  if (m && no === 26) {
    const t = S.ui.moteTargets[0];
    const target = ((g && g.players) || []).find((p) => p.seat === t);
    const visible = target && Array.isArray(target.hand);
    const pickBox = el('div', 'zl-opts');
    if (visible && target.hand.length) {
      pickBox.appendChild(el('span', 'zl-opt-note', '指定弃哪一张：'));
      target.hand.forEach((c, idx) => {
        const chosen = S.ui.motePickIndex === idx;
        const b = el('button', 'zl-btn zl-btn-mini' + (chosen ? ' zl-btn-primary' : ''), c.name);
        b.type = 'button';
        b.addEventListener('click', () => {
          S.ui.motePickIndex = chosen ? null : idx;
          renderAll();
        });
        pickBox.appendChild(b);
      });
    } else {
      pickBox.appendChild(el('span', 'zl-opt-note', '对手手牌未公开：随机弃其 1 张'));
    }
    box.appendChild(pickBox);
  }

  // 美人计：选弃手牌还是面前区牌
  if (m && no === 31) {
    const b = el('button', 'zl-btn zl-btn-mini' + (S.ui.motePickField ? ' zl-btn-primary' : ''), '改为弃其面前区的牌');
    b.type = 'button';
    b.addEventListener('click', () => {
      S.ui.motePickField = !S.ui.motePickField;
      renderAll();
    });
    const row = el('div', 'zl-opts');
    row.appendChild(b);
    box.appendChild(row);
  }

  const acts = el('div', 'zl-action-group');
  const ready =
    !!m &&
    (!needOne || S.ui.moteTargets.length === 1) &&
    (!needTwo || S.ui.moteTargets.length === 2) &&
    (!needZhou || !!S.ui.moteZhou) &&
    (!needCards || S.ui.moteCards.length >= 1);

  const go = el('button', 'zl-btn zl-btn-primary', '用这张计谋');
  go.type = 'button';
  go.disabled = !ready;
  go.addEventListener('click', () => {
    if (!m) return;
    const action = { type: 'playMote', moteId: m.id, moteNo: Number(m.no) };
    if (S.ui.moteTargets.length === 1) action.targetSeat = S.ui.moteTargets[0];
    if (S.ui.moteTargets.length === 2) action.targetSeats = S.ui.moteTargets.slice();
    if (S.ui.moteZhou) action.zhouId = S.ui.moteZhou;
    if (needCards && S.ui.moteCards.length) action.cardIds = S.ui.moteCards.slice();
    if (needField && S.ui.moteFieldId) action.fieldId = S.ui.moteFieldId;
    if (no === 31) action.pickField = !!S.ui.motePickField;
    if (no === 26 && Number.isInteger(S.ui.motePickIndex)) action.pickIndex = S.ui.motePickIndex;
    sendAction(action);
  });
  acts.appendChild(go);

  const cancel = el('button', 'zl-btn zl-btn-ghost', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', () => {
    S.ui.mode = null;
    S.ui.selectedMote = null;
    S.ui.moteTargets = [];
    S.ui.moteZhou = null;
    S.ui.moteCards = [];
    S.ui.moteFieldId = null;
    S.ui.motePickField = false;
    S.ui.motePickIndex = null;
    renderAll();
  });
  acts.appendChild(cancel);
  box.appendChild(acts);

  return box;
}

// ------------------------------------------------------------------ 渲染：大厅/结束

function renderLobbyActions(bar, v) {
  const isHost = v.me && v.me.id === v.hostId;
  const isSpect = !!(v.me && v.me.isSpectator);
  const prompt = el('div', 'zl-actions-prompt');
  prompt.textContent = isSpect
    ? (v.config.canStart ? '观战中 · 房主随时可能开战' : '观战中 · 等房主开局，空位随时能入座')
    : v.config.canStart
      ? '人齐了，可以开战'
      : v.config.startBlockedReason || '等待诸侯入座';
  bar.appendChild(prompt);

  const g = el('div', 'zl-action-group');
  if (isSpect) {
    if (v.config.canJoin) {
      const sit = el('button', 'zl-btn zl-btn-primary', '🪑 入座参战');
      sit.type = 'button';
      sit.title = '把观战身份换成座位（仅大厅内、有空位时可用）';
      sit.addEventListener('click', async () => {
        sit.disabled = true;
        try {
          await api('POST', '/api/rooms/' + S.code + '/sit', {});
          toast('已入座，等人齐开战', 'ok');
          resetUi();
        } catch (e) {
          toast(e.message, 'err');
        } finally {
          sit.disabled = false;
        }
      });
      g.appendChild(sit);
    } else {
      g.appendChild(el('span', 'zl-wait', '座位已满，只能观战'));
    }
  } else if (isHost) {
    const start = el('button', 'zl-btn zl-btn-primary');
    start.appendChild(iconNode('sword'));
    start.appendChild(el('span', '', ' 开始对局'));
    start.type = 'button';
    start.disabled = !v.config.canStart;
    start.addEventListener('click', async () => {
      start.disabled = true;
      try {
        await api('POST', '/api/rooms/' + S.code + '/start', {});
        toast('开战！', 'ok');
        resetUi();
      } catch (e) {
        toast(e.message, 'err');
      } finally {
        start.disabled = false;
      }
    });
    g.appendChild(start);

    // 加 AI 玩家
    const aiCount = (v.members || []).filter((m) => m.isAI).length;
    const seatFull = (v.members || []).filter((m) => !m.isSpectator).length >= (v.config.maxPlayers || 6);
    const addAi = el('button', 'zl-btn' + (seatFull ? '' : ' zl-btn-soft'), seatFull ? '座位已满' : '🤖 添加 AI 对手');
    addAi.type = 'button';
    addAi.disabled = seatFull;
    addAi.addEventListener('click', async () => {
      addAi.disabled = true;
      try {
        await api('POST', '/api/rooms/' + S.code + '/addai', {});
        toast('AI 已入座', 'ok');
      } catch (e) {
        toast(e.message, 'err');
      } finally {
        addAi.disabled = false;
      }
    });
    g.appendChild(addAi);
  } else {
    g.appendChild(el('span', 'zl-wait', isHost ? '' : '等房主开局'));
  }

  const copy = el('button', 'zl-btn', '复制邀请链接');
  copy.type = 'button';
  copy.addEventListener('click', copyInvite);
  g.appendChild(copy);

  bar.appendChild(g);

  if (v.meta && Array.isArray(v.meta.rules) && v.meta.rules.length) {
    bar.appendChild(el('div', 'zl-action-hr'));
    // 大厅的规则清单：十条要诀全列出来会把操作条顶到半屏高，
    // 给它一个固定高的滚动框，想看的人自己滚
    const ul = el('ul', 'zl-log zl-rule-brief');
    ul.style.maxHeight = '5.4rem';
    ul.style.overflowY = 'auto';
    ul.style.flexDirection = 'column';
    v.meta.rules.forEach((r) => ul.appendChild(el('li', '', r)));
    bar.appendChild(ul);
  }
}

function renderOverActions(bar, v) {
  const isHost = v.me && v.me.id === v.hostId;
  const res = (v.history && v.history[0]) || null;
  const prompt = el('div', 'zl-actions-prompt');
  prompt.textContent = res ? res.result : '本局结束';
  bar.appendChild(prompt);

  const g = el('div', 'zl-action-group');
  if (isHost) {
    const again = el('button', 'zl-btn zl-btn-primary', '🔁 再来一局');
    again.type = 'button';
    again.addEventListener('click', async () => {
      try {
        await api('POST', '/api/rooms/' + S.code + '/rematch', {});
        resetUi();
      } catch (e) {
        toast(e.message, 'err');
      }
    });
    g.appendChild(again);
  } else if (v.me && v.me.isSpectator) {
    g.appendChild(el('span', 'zl-wait', '观战结束 · 等房主再来一局'));
  } else {
    g.appendChild(el('span', 'zl-wait', '等房主再来一局'));
  }

  const board = el('button', 'zl-btn', '回到首页');
  board.type = 'button';
  board.addEventListener('click', leaveRoom);
  g.appendChild(board);
  bar.appendChild(g);
}

let lastOverRound = -1;
function maybeShowResult(v) {
  if (S.lastOverRound === v.round) return;
  S.lastOverRound = v.round;
  lastOverRound = v.round;
  const g = gv(v);
  const body = el('div');
  // 结算优先用引擎给的口径（含首达 +3 奖励分），没有 over.scores 时退回玩家快照
  const over = g && g.over;
  if (over && Array.isArray(over.scores) && over.scores.length) {
    const rows = over.scores.map((s) => s.name + '：' + num(s.points) + ' 分'
      + (s.bonus ? '（州郡 ' + num(s.basePoints) + ' + 首达奖励 ' + num(s.bonus) + '）' : '')
      + ' / ' + num(s.zhouCount) + ' 座州郡');
    body.appendChild(el('p', '', rows.join('\n')));
    body.style.whiteSpace = 'pre-line';
  } else if (g && Array.isArray(g.players)) {
    const rows = g.players
      .slice()
      .sort((a, b) => (b.zhouValue || 0) - (a.zhouValue || 0) || (b.zhouCount || 0) - (a.zhouCount || 0))
      .map((p) => `${p.name}：${num(p.zhouValue)} 分 / ${num(p.zhouCount)} 座州郡`);
    body.appendChild(el('p', '', rows.join('\n')));
    body.style.whiteSpace = 'pre-line';
  }
  const title = (g && g.over && g.over.title) || '战局已定';
  modal(title, body, [{ label: '查看牌桌', primary: true }]);
}

// ------------------------------------------------------------------ 渲染：侧栏

function renderSidebar(v) {
  const list = $('seatList');
  list.innerHTML = '';
  const g = gv(v);
  const turnSeat = g && Number.isInteger(g.turnSeat) ? g.turnSeat : -1;
  const seatMe = mySeat(v);
  const labels = (v.meta && v.meta.seatLabels) || [];

  const players = (v.members || []).filter((m) => !m.isSpectator).sort((a, b) => a.seat - b.seat);
  const isHost = v.me && v.me.id === v.hostId;
  players.forEach((m) => {
    const row = el('div', 'zl-seat-row');
    if (m.seat === turnSeat && v.phase === 'playing') row.classList.add('is-turn');
    if (m.seat === seatMe) row.classList.add('is-seat-me');
    if (m.isAI) row.classList.add('is-ai');
    const dot = el('span', 'zl-seat-dot');
    dot.style.background = m.color;
    row.appendChild(dot);
    const nameWrap = el('span', 'zl-seat-namewrap');
    nameWrap.appendChild(el('span', 'zl-seat-name', (labels[m.seat] || m.seat + 1) + '· ' + m.name));
    if (m.isHost) nameWrap.appendChild(iconNode('crown'));
    row.appendChild(nameWrap);
    if (m.isAI) row.appendChild(el('span', 'zl-ai-tag', 'AI'));

    const gvp = g && g.players ? g.players.find((p) => p.seat === m.seat) : null;
    if (gvp) {
      const vals = el('span', 'zl-seat-vals');
      vals.appendChild(iconNode('grain'));
      vals.appendChild(el('span', '', num(gvp.grain) + ' '));
      vals.appendChild(iconNode('city'));
      vals.appendChild(el('span', '', `${num(gvp.zhouCount)}/${num(v.trigger)}`));
      row.appendChild(vals);
    } else {
      row.appendChild(el('span', 'zl-seat-vals', m.isAI ? '机器人' : (m.connected ? '在线' : '离线')));
    }

    // 房主可在开局前移除 AI
    if (isHost && m.isAI && v.phase === 'lobby') {
      const rm = el('button', 'zl-seat-kick', '✕');
      rm.type = 'button';
      rm.title = '移除这个 AI';
      rm.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        try {
          await api('POST', '/api/rooms/' + S.code + '/removeai', { id: m.id });
          toast('已移除 AI', 'ok');
        } catch (e) {
          toast(e.message, 'err');
        }
      });
      row.appendChild(rm);
    }

    list.appendChild(row);
  });

  const specs = (v.members || []).filter((m) => m.isSpectator);
  if (specs.length) {
    list.appendChild(el('div', 'zl-seat-spect', '👀 观战：' + specs.map((m) => m.name).join('、')));
  }

  $('roundInfo').textContent =
    (v.phase === 'lobby' ? '待开局' : '第 ' + v.round + ' 局') +
    ' ｜ 触发 ' + num(v.trigger) + ' 城' +
    (g && g.round ? ' ｜ 第 ' + g.round + ' 大轮' : '') +
    (g && g.finalRound ? ' ｜ 最后一轮' : '');

  // 座位条只在大厅用：开局后右栏的诸侯卡已经把人、粮、城全写全了
  const seatCard = $('seatCard');
  if (seatCard) seatCard.hidden = v.phase === 'playing';

  // 战报：正序渲染，每次更新都贴住最新一条（不再依赖 column-reverse 的滚动方向）
  const logList = $('logList');
  const logs = (g && Array.isArray(g.log) ? g.log : []) || [];
  logList.innerHTML = '';
  logs.forEach((line, i) => {
    const li = el('li', i === logs.length - 1 ? 'is-new' : '', line);
    logList.appendChild(li);
  });
  // 贴住最新一条：立刻贴一次，再等一帧补一次（字体/换行落定后高度会变）
  const stickLog = () => { logList.scrollTop = logList.scrollHeight; };
  stickLog();
  requestAnimationFrame(stickLog);

  const latest = $('logLatest');
  if (latest) {
    latest.textContent = logs.length ? '最新 ' + logs.length + ' 条' : '';
    latest.classList.toggle('is-on', !!logs.length);
  }
}

function renderChat(v) {
  const box = $('chatList');
  if (!box) return;
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
  box.innerHTML = '';
  (v.chat || []).forEach((c) => {
    const li = el('li');
    if (c.kind === 'system') {
      li.className = 'zl-chat-sys';
      li.textContent = c.text;
    } else {
      const n = el('span', 'zl-chat-name', (c.name || '?') + '：');
      li.appendChild(n);
      li.appendChild(document.createTextNode(c.text));
    }
    box.appendChild(li);
  });
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ------------------------------------------------------------------ 邀请

async function copyInvite() {
  const url = location.origin + '/#/room/' + S.code;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    toast('邀请链接已复制：' + url, 'ok');
  } catch (e) {
    modal('邀请链接', url, [{ label: '好的', primary: true }]);
  }
}

// ------------------------------------------------------------------ 进场取名

let nameGateResolve = null;

/**
 * 弹出「报上名号」弹层。
 * 返回 Promise<string>：取到合法名字后 resolve。
 * opts.reason: 'room' 时在取得名字后自动进入 opts.code 房间。
 */
function askName(opts) {
  const o = opts || {};
  const gate = $('nameGate');
  const input = $('nameGateInput');
  const err = $('nameGateErr');
  const okBtn = $('nameGateOk');

  gate.hidden = false;
  err.hidden = true;
  err.textContent = '';

  // 预填已保存的名字（如果有）
  const saved = (localStorage.getItem(LS_NAME) || '').trim();
  input.value = saved;
  $('nameGateSub').textContent = o.reason === 'room'
    ? '入席之前，先报上你的名号。'
    : '群雄并起，先留个名号，再入席。';

  setTimeout(() => { try { input.focus(); input.select(); } catch (e) { /* ignore */ } }, 50);

  return new Promise((resolve) => {
    nameGateResolve = resolve;
    const submit = async () => {
      const raw = input.value;
      const name = raw.trim();
      if (!name) {
        err.textContent = '名号不能为空';
        err.hidden = false;
        input.focus();
        return;
      }
      if (Array.from(name).length > 16) {
        err.textContent = '名号最多 16 个字';
        err.hidden = false;
        return;
      }
      okBtn.disabled = true;
      try {
        await ensureSession(name);
        localStorage.setItem(LS_NAME, S.player.name);
        syncNameInputs(S.player.name);
        gate.hidden = true;
        const cb = nameGateResolve;
        nameGateResolve = null;
        if (cb) cb(S.player.name);
        if (o.reason === 'room' && o.code) enterRoom(o.code);
      } catch (e) {
        err.textContent = '创建身份失败：' + e.message;
        err.hidden = false;
      } finally {
        okBtn.disabled = false;
      }
    };
    okBtn.onclick = submit;
    input.onkeydown = (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
    };
  });
}

// ------------------------------------------------------------------ 首页交互

function renderRoute() {
  const r = parseRoute();
  // 换页时别让卡牌大图留在屏幕上
  closeCardZoom();
  if (r.screen === 'tutorial') {
    // 教学是纯本地的，进之前把联机那条线收掉，免得后台还在拉房间
    closeStream();
    S.code = '';
    show($('home'), false);
    show($('room'), false);
    openTutorial();
    return;
  }
  closeTutorial();
  if (r.screen === 'room') {
    if (S.code !== r.code) {
      // 确保有身份再进房：没有名号就先让玩家取名（不能悄悄用随机名进房）
      if (!S.token) {
        const nick = (localStorage.getItem(LS_NAME) || '').trim();
        if (!nick) {
          // 强制报上名号，取到名字后再进房
          askName({ reason: 'room', code: r.code });
          return;
        }
        ensureSession(nick)
          .then(() => enterRoom(r.code))
          .catch((e) => {
            toast('无法建立身份：' + e.message, 'err');
            goHome();
          });
      } else {
        enterRoom(r.code);
      }
    }
    return;
  }
  // 首页
  closeStream();
  S.code = '';
  show($('home'), true);
  show($('room'), false);
  if (S.player) syncNameInputs(S.player.name);
  loadRooms();
}

/** 把名字同步到首页两个名号输入框（开一桌 / 入一局） */
function syncNameInputs(name) {
  const n = name || '';
  const a = $('nickInput');
  const b = $('nickInputJoin');
  if (a) a.value = n;
  if (b) b.value = n;
}

/** 从某个输入框取名字（优先用指定的，其次另一个，最后用已保存的） */
function readNameFrom(primaryId) {
  const p = $(primaryId);
  const other = primaryId === 'nickInput' ? 'nickInputJoin' : 'nickInput';
  const o = $(other);
  const fromP = p ? p.value.trim() : '';
  if (fromP) return fromP;
  const fromO = o ? o.value.trim() : '';
  if (fromO) return fromO;
  return (localStorage.getItem(LS_NAME) || '').trim();
}

// ------------------------------------------------------------------ 初始化

function init() {
  restoreSession();

  const savedName = localStorage.getItem(LS_NAME) || '';
  syncNameInputs(savedName);

  // 首页按钮
  $('createBtn').addEventListener('click', doCreateRoom);
  document.querySelectorAll('.zl-trigger-presets [data-trigger]').forEach((b) => {
    b.addEventListener('click', () => {
      const t = $('triggerInput');
      if (t) t.value = b.getAttribute('data-trigger');
    });
  });
  $('joinBtn').addEventListener('click', () => doJoinRoom($('codeInput').value));
  const watchBtn = $('watchBtn');
  if (watchBtn) {
    watchBtn.addEventListener('click', () => doJoinRoom($('codeInput').value, { spectate: true }));
  }
  $('codeInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doJoinRoom($('codeInput').value);
  });
  $('codeInput').addEventListener('input', () => {
    const v = $('codeInput');
    v.value = v.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  $('refreshRoomsBtn').addEventListener('click', loadRooms);

  // 新手教学：入口按钮、退出、重来都在 tutorial.js 里
  initTutorial();

  // 两个名号输入框互相同步，并记住名字
  const onNameChange = (srcId, dstId) => {
    const src = $(srcId);
    const dst = $(dstId);
    if (!src) return;
    src.addEventListener('input', () => {
      const n = src.value;
      if (dst) dst.value = n;
      localStorage.setItem(LS_NAME, n.trim());
    });
    src.addEventListener('change', () => {
      const n = src.value.trim();
      if (S.player && n && n !== S.player.name) clearSession();
      localStorage.setItem(LS_NAME, n);
    });
  };
  onNameChange('nickInput', 'nickInputJoin');
  onNameChange('nickInputJoin', 'nickInput');

  // 房间按钮
  $('backBtn').addEventListener('click', () => {
    modal('离开房间？', '对局进行中的话会留在座位上（可以再回来）。', [
      { label: '留下' },
      { label: '离开', primary: true, onClick: leaveRoom },
    ]);
  });
  $('copyBtn').addEventListener('click', copyInvite);

  $('chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('chatInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    try {
      await api('POST', '/api/rooms/' + S.code + '/chat', { text });
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // 弹层点击背景关闭
  $('modal').addEventListener('click', (e) => {
    if (e.target === $('modal')) closeModal();
  });
  // 卡牌大图：点卡面之外的空白处返回（卡面本身不关）
  const zoomWrap = $('cardZoom');
  if (zoomWrap) {
    zoomWrap.addEventListener('click', (e) => {
      if (e.target === zoomWrap || e.target.classList.contains('zl-zoom-stage')) closeCardZoom();
    });
    // 图挂了就只留文字说明，别给一块黑框
    $('zoomImg').addEventListener('error', () => {
      const art = $('zoomImg').parentNode;
      if (art) art.hidden = true;
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (zoomWrap && !zoomWrap.hidden) {
      closeCardZoom();
      return;
    }
    closeModal();
  });

  window.addEventListener('hashchange', renderRoute);

  // 首页房间列表自动刷新
  S.pollTimer = setInterval(() => {
    if (parseRoute().screen === 'home') loadRooms();
  }, 5000);

  renderRoute();
}

document.addEventListener('DOMContentLoaded', init);
