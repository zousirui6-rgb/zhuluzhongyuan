// 观战两件事走查：①首页房间列表的「观战」入口 ②大厅里观战者点「入座」能不能真坐上。
// 用法：node _build/spec-lobby.mjs [宽] [高]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9341;
const ROOT = 'D:/桌游设计/逐鹿中原';
const BASE = 'http://127.0.0.1:3100';
const W = Number(process.argv[2] || 1512);
const H = Number(process.argv[3] || 900);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

async function api(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(BASE + path, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
  return { status: res.status, json, text };
}

const host = (await api('/api/session', { method: 'POST', body: { name: '房主丙' } })).json;
const watch = (await api('/api/session', { method: 'POST', body: { name: '看客丁' } })).json;
const room = (await api('/api/rooms', { method: 'POST', token: host.token, body: { name: '观战入座', trigger: 7 } })).json;
const code = room.code;
await api('/api/rooms/' + code + '/addai', { method: 'POST', token: host.token, body: {} });
const cfg = await api('/api/rooms/' + code + '/state', { token: host.token });
log('房间', code, '｜大厅 canJoin =', cfg.json.room.config.canJoin);

const chrome = spawn(
  CHROME,
  ['--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + ROOT + '/.tmp-chrome-sit-' + Date.now(),
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--force-device-scale-factor=1', '--window-size=' + W + ',' + H, 'about:blank'],
  { stdio: 'ignore' }
);

let wsUrl = null;
for (let i = 0; i < 60; i += 1) {
  try {
    const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
    const page = list.find((x) => x.type === 'page');
    if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
  } catch (e) { /* 等 */ }
  await sleep(200);
}
if (!wsUrl) { console.error('连不上调试端口'); chrome.kill(); process.exit(1); }

let seq = 0;
const pending = new Map();
const errors = [];
const ws = new WebSocket(wsUrl);
await new Promise((res) => ws.addEventListener('open', res));
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
  }
});
const send = (method, params) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params: params || {} }));
});
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = ROOT + '/截图_观战大厅_' + W + 'x' + H + '_' + name + '.png';
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  log('   📸', p.split('/').pop());
};

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W < 600 });
await send('Page.navigate', { url: BASE + '/' });
await sleep(1400);

// 首页：房间列表里应能直接点「观战」
const homeUi = await evaluate(`(() => {
  const cards = [...document.querySelectorAll('.zl-room-item')];
  const c = cards.find((x) => x.textContent.includes(${JSON.stringify(code)}));
  return {
    cards: cards.length,
    hasWatch: !!c && !!c.querySelector('.zl-room-watch'),
    watchLabel: c && c.querySelector('.zl-room-watch') ? c.querySelector('.zl-room-watch').textContent.trim() : null,
    homeWatchBtn: !!document.getElementById('watchBtn'),
    watchBtnText: document.getElementById('watchBtn') ? document.getElementById('watchBtn').textContent.trim() : null,
  };
})()`);
log('▶ 首页观战入口：', JSON.stringify(homeUi));
await evaluate(`(() => { const n = document.getElementById('watchBtn'); if (n) n.scrollIntoView({ block: 'center' }); })()`);
await sleep(350);
await shot('p00_首页顶部');
await evaluate(`(() => { const n = document.getElementById('roomList'); if (n) n.scrollIntoView({ block: 'center' }); })()`);
await sleep(400);
await shot('p01_首页');

// 走真实路径：填名号 → 点房间卡右侧的「👀 观战」
await evaluate(`(() => {
  const n = document.getElementById('nickInputJoin');
  if (n) { n.value = '看客丁'; n.dispatchEvent(new Event('input', { bubbles: true })); }
})()`);
const tapped = await evaluate(`(() => {
  const cards = [...document.querySelectorAll('.zl-room-item')];
  const c = cards.find((x) => x.textContent.includes(${JSON.stringify(code)}));
  if (!c) return 'no-card';
  const b = c.querySelector('.zl-room-watch');
  if (!b) return 'no-btn';
  b.click(); return 'clicked';
})()`);
log('   点房间卡「观战」 →', tapped);
await sleep(3000);

const lobby = await evaluate(`(() => {
  const bar = document.querySelector('#actionBar');
  const btns = bar ? [...bar.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean) : [];
  return {
    meTitle: document.querySelector('#meTitle').textContent.trim(),
    prompt: bar ? (bar.querySelector('.zl-actions-prompt') || {}).textContent : null,
    btns,
    spectClass: document.getElementById('mePanel').classList.contains('is-spectator'),
    bodyH: Math.round(document.querySelector('.zl-me-body').getBoundingClientRect().height),
    rowH: Math.round(document.getElementById('myFieldRow').getBoundingClientRect().height),
    rowText: document.getElementById('myFieldRow').textContent.trim().slice(0, 40),
    rowKids: document.getElementById('myFieldRow').children.length,
    seatPanel: document.querySelector('#seatList') ? document.querySelector('#seatList').textContent.replace(/\\s+/g, ' ').trim() : null,
  };
})()`);
log('▶ 大厅观战态：', JSON.stringify(lobby, null, 1));
await shot('p02_大厅观战');

// 点「入座参战」
const clicked = await evaluate(`(() => {
  const b = [...document.querySelectorAll('#actionBar button')].find((x) => x.textContent.includes('入座'));
  if (!b) return false;
  b.click(); return true;
})()`);
log('   点入座 →', clicked);
await sleep(2200);

const after = await evaluate(`(() => {
  const bar = document.querySelector('#actionBar');
  return {
    meTitle: document.querySelector('#meTitle').textContent.trim(),
    meSeat: document.querySelector('#meSeat').textContent.trim(),
    spectClass: document.getElementById('mePanel').classList.contains('is-spectator'),
    roleChip: document.getElementById('tbRole').hidden ? null : document.getElementById('tbRole').textContent.trim(),
    btns: bar ? [...bar.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean) : [],
    seatPanel: document.querySelector('#seatList') ? document.querySelector('#seatList').textContent.replace(/\\s+/g, ' ').trim() : null,
  };
})()`);
log('▶ 入座后：', JSON.stringify(after, null, 1));
await shot('p03_入座后');

const st = await api('/api/rooms/' + code + '/state', { token: host.token });
log('▶ 服务端成员：', JSON.stringify(st.json.room.members.map((m) => ({ name: m.name, seat: m.seat, spec: m.isSpectator }))));
log('▶ 控制台错误：', errors.length ? errors.slice(0, 3) : '无');
chrome.kill();
