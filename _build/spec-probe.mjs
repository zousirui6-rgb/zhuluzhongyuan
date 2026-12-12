// 观战视角走查：开一局 → 另开一个「观战者」会话 → 用浏览器以观战身份进入 → 截图 + 量 DOM。
// 用法：node _build/spec-probe.mjs [宽] [高] [标签]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9339;
const ROOT = 'D:/桌游设计/逐鹿中原';
const BASE = 'http://127.0.0.1:3100';
const W = Number(process.argv[2] || 1512);
const H = Number(process.argv[3] || 900);
const TAG = process.argv[4] || W + 'x' + H;
const AI_N = Number(process.argv[5] || 2);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

async function api(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
  return { status: res.status, json, text };
}

const mk = async (name) => (await api('/api/session', { method: 'POST', body: { name } })).json;

const host = await mk('房主甲');
const watch = await mk('观战乙');
const room = await api('/api/rooms', {
  method: 'POST', token: host.token,
  body: { name: '观战走查', trigger: 2, heroes: false, aiLevel: 'pro' },
});
const code = room.json.code;
for (let i = 0; i < AI_N; i += 1) await api('/api/rooms/' + code + '/addai', { method: 'POST', token: host.token, body: {} });
await api('/api/rooms/' + code + '/start', { method: 'POST', token: host.token, body: {} });
const joined = await api('/api/rooms/' + code + '/join', { method: 'POST', token: watch.token, body: { asSpectator: true } });
log('房间', code, '｜观战入场 →', joined.status, 'spectator =', joined.json && joined.json.spectator);
const gvW = joined.json && joined.json.room && joined.json.room.gameView;
log('  观战者 gameView.myHand =', JSON.stringify(gvW && gvW.myHand), '｜hint =', gvW && gvW.hint);

const chrome = spawn(
  CHROME,
  ['--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + ROOT + '/.tmp-chrome-spec-' + Date.now(),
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
  const p = ROOT + '/截图_观战_' + TAG + '_' + name + '.png';
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  log('   📸', p.split('/').pop());
  return p;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W < 600 });
await send('Page.navigate', { url: BASE + '/' });
await sleep(1200);

// 换成观战者的身份，然后直接进房
// 注意：只改 localStorage 再改 hash 是不行的——内存里的 S.token 还是空的，
// renderRoute 会先 ensureSession() 造一个新会话，凭空多出一个同名观战者。
// 所以改完存储必须整页重载（URL 带个一次性参数，确保真的重载）。
await evaluate(`(() => {
  localStorage.setItem('zl_token', ${JSON.stringify(watch.token)});
  localStorage.setItem('zl_name', ${JSON.stringify(watch.player.name)});
  localStorage.setItem('zl_session', JSON.stringify({ token: ${JSON.stringify(watch.token)}, player: { id: ${JSON.stringify(watch.player.id)}, name: ${JSON.stringify(watch.player.name)} } }));
  sessionStorage.setItem('zl_joined_${code}', '1');
  location.href = '/?r=' + Date.now() + '#/room/${code}';
})()`);
await sleep(3000);

const probe = await evaluate(`(() => {
  const txt = (sel) => { const n = document.querySelector(sel); return n ? n.textContent.trim().replace(/\\s+/g, ' ') : null; };
  const actionBar = document.querySelector('#actionBar');
  const actBtns = actionBar ? [...actionBar.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean) : [];
  return {
    hash: location.hash,
    meTitle: txt('#meTitle'),
    hint: txt('#hintText'),
    turn: txt('#turnText'),
    actionBar: actBtns,
    myPanelHidden: (() => { const n = document.getElementById('myHand'); return n ? n.offsetParent === null : null; })(),
    boardCards: document.querySelectorAll('#zhouRow .zl-zhou').length,
    players: [...document.querySelectorAll('.zl-seat, .zl-player')].map((n) => n.textContent.trim().replace(/\\s+/g, ' ').slice(0, 40)),
    seatPanel: txt('#seatList') || txt('.zl-seat-list'),
    visibleSpect: document.body.innerText.includes('观战'),
  };
})()`);
log('▶ 观战页：', JSON.stringify(probe, null, 1));
await shot('p01_观战页');

// 等 AI 走几步，确认观战能实时刷新
let lastLog = -1;
for (let i = 0; i < 8; i += 1) {
  await sleep(1200);
  const n = await evaluate(`(() => { const b = document.querySelector('#logList') || document.querySelector('.zl-log'); return b ? b.children.length : 0; })()`);
  if (n !== lastLog) { log('   战报行数', n); lastLog = n; }
}
await shot('p02_观战中');
const st = await api('/api/rooms/' + code + '/state', { token: host.token });
log('▶ 房间成员：', JSON.stringify(st.json.room.members.map((m) => ({ id: m.id.slice(0, 6), name: m.name, seat: m.seat, spec: m.isSpectator }))));

log('▶ 控制台错误：', errors.length ? errors.slice(0, 3) : '无');
chrome.kill();
