// 牌桌多档截图：开局（多半是 AI 在行动，能看回合指示）→ 等到我行动。
// 用法：node _build/table-shots.mjs [宽] [高] [AI数] [标签]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ROOT = 'D:/桌游设计/逐鹿中原';
const BASE = 'http://127.0.0.1:3100';
const W = Number(process.argv[2] || 1512);
const H = Number(process.argv[3] || 900);
const AI_N = Number(process.argv[4] || 3);
const TAG = process.argv[5] || W + 'x' + H + '_ai' + AI_N;
const PORT = 9341 + (AI_N % 7);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + ROOT + '/.tmp-chrome-t' + AI_N, '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
  '--window-size=' + W + ',' + H, 'about:blank'], { stdio: 'ignore' });

let wsUrl = null;
for (let i = 0; i < 60; i += 1) {
  try {
    const l = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
    const p = l.find((x) => x.type === 'page');
    if (p) { wsUrl = p.webSocketDebuggerUrl; break; }
  } catch (e) { /* 等 */ }
  await sleep(200);
}
if (!wsUrl) { console.error('连不上调试端口'); chrome.kill(); process.exit(1); }

let seq = 0;
const pending = new Map();
const errors = [];
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r));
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
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = ROOT + '/截图_' + TAG + '_' + name + '.png';
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  console.log('   📸', p.split('/').pop());
}
async function click(sel, text) {
  const ok = await evaluate(`(() => {
    const l = [...document.querySelectorAll(${JSON.stringify(sel)})];
    const n = ${text ? `l.find((x) => x.textContent.includes(${JSON.stringify(text)}))` : 'l[0]'};
    if (!n) return false; n.click(); return true;
  })()`);
  await sleep(320);
  return ok;
}

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W < 600 });
await send('Page.navigate', { url: BASE + '/' });
await sleep(1700);

await evaluate(`(() => { const n = document.getElementById('nickInput'); if (n) { n.value = '截图'; n.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
await click('#createBtn');
await sleep(1200);
await shot('lobby');
for (let i = 0; i < AI_N; i += 1) { await click('#actionBar .zl-btn', '添加 AI 对手'); await sleep(400); }
await click('#actionBar .zl-btn', '开始对局');
await sleep(1400);
// 刚开局：回合多半在 AI 手上，正好看「轮到谁」的指示
await shot('aiTurn');
const turnInfo = await evaluate(`(() => {
  const s = [...document.querySelectorAll('.zl-seat')].map((n) => ({
    slot: n.dataset.slot, turn: n.classList.contains('is-turn'),
    name: (n.querySelector('.zl-player-name') || {}).textContent,
  }));
  const on = document.querySelector('.zl-seat.is-turn');
  const cs = on ? getComputedStyle(on, '::before') : null;
  return { seats: s, hasTurn: !!on, arrow: cs ? cs.borderTopColor + '|' + cs.borderLeftColor : null };
})()`);
console.log('▶ 回合指示：', JSON.stringify(turnInfo));

let waited = 0;
while (waited < 45) {
  const mine = await evaluate("(() => { const b = document.querySelector('#actionBar'); return !!b && b.textContent.includes('结束回合'); })()");
  if (mine) break;
  await sleep(600); waited += 1;
}
await sleep(500);
await shot('myTurn');

// 交出回合，看「轮到谁」的金箭头指向哪位诸侯
await click('#actionBar .zl-btn', '结束回合');
await sleep(900);
await shot('aiTurn');

const dims = await evaluate(`(() => {
  const B = (s) => { const n = document.querySelector(s); if (!n) return null; const r = n.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
  const scroll = document.querySelector('.zl-center-scroll');
  const panel = document.querySelector('.zl-zhou-panel');
  const cards = [...document.querySelectorAll('#zhouRow .zl-zhou')];
  const piles = [...document.querySelectorAll('.zl-deck-pile')].filter((n) => !n.hidden).map((n) => {
    const r = n.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.right)];
  });
  const cardRects = cards.map((n) => { const r = n.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.right)]; });
  return {
    tight: document.querySelector('.zl-center').classList.contains('is-tight'),
    table: B('.zl-table'), panel: B('.zl-zhou-panel'), card: B('#zhouRow .zl-zhou'),
    me: B('#mePanel'), actions: B('#actionBar'),
    scroll: [scroll.clientHeight, scroll.scrollHeight],
    seatN: document.querySelectorAll('.zl-seat').length,
    piles, cardFirst: cardRects[0], cardLast: cardRects[cardRects.length - 1],
    pileHitL: piles[0] && cardRects[0] ? piles[0][1] > cardRects[0][0] : null,
    pileHitR: piles[1] && cardRects.length ? piles[1][0] < cardRects[cardRects.length - 1][1] : null,
  };
})()`);
console.log('▶', TAG, JSON.stringify(dims));
console.log('▶ 控制台错误：', errors.length ? JSON.stringify(errors.slice(0, 3)) : '无');
chrome.kill();
