// 环绕牌桌几何体检：席位是否真的绕着桌、有没有被视口裁掉、桌面占到多少高度。
// 用法：node _build/ring-probe.mjs [宽] [高] [AI数]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9338;
const ROOT = 'D:/桌游设计/逐鹿中原';
const BASE = 'http://127.0.0.1:3100';
const W = Number(process.argv[2] || 1512);
const H = Number(process.argv[3] || 900);
const AI_N = Number(process.argv[4] || 3);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + ROOT + '/.tmp-chrome-probe', '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
  '--window-size=' + W + ',' + H, 'about:blank'], { stdio: 'ignore' });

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
async function click(sel, text) {
  const ok = await evaluate(`(() => {
    const list = [...document.querySelectorAll(${JSON.stringify(sel)})];
    const n = ${text ? `list.find((x) => x.textContent.includes(${JSON.stringify(text)}))` : 'list[0]'};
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

await evaluate(`(() => { const n = document.getElementById('nickInput'); if (n) { n.value = '环形测试'; n.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
await click('#createBtn');
await sleep(1200);
for (let i = 0; i < AI_N; i += 1) { await click('#actionBar .zl-btn', '添加 AI 对手'); await sleep(400); }
await click('#actionBar .zl-btn', '开始对局');
await sleep(1800);
let waited = 0;
while (waited < 40) {
  const mine = await evaluate("(() => { const b = document.querySelector('#actionBar'); return !!b && b.textContent.includes('结束回合'); })()");
  if (mine) break;
  await sleep(600); waited += 1;
}
await sleep(400);

const geo = await evaluate(`(() => {
  const R = (n) => { const r = n.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),right:Math.round(r.right),bottom:Math.round(r.bottom)}; };
  const box = (sel) => { const n = document.querySelector(sel); return n ? R(n) : null; };
  const seats = [...document.querySelectorAll('.zl-seat')].map((n) => {
    const r = R(n);
    return {
      name: (n.querySelector('.zl-player-name')||{}).textContent,
      slot: n.dataset.slot,
      turn: n.classList.contains('is-turn'),
      side: n.classList.contains('is-side'),
      ...r,
      outL: r.x < 0, outR: r.right > innerWidth, outT: r.y < 0, outB: r.bottom > innerHeight,
    };
  });
  const panel = document.querySelector('.zl-zhou-panel');
  const pr = panel ? panel.getBoundingClientRect() : null;
  const topWrap = document.querySelector('.zl-seat-top');
  return {
    vp: [innerWidth, innerHeight],
    layoutPad: getComputedStyle(document.querySelector('.zl-layout')).paddingLeft,
    table: box('.zl-table'),
    zhouPanel: box('.zl-zhou-panel'),
    mePanel: box('#mePanel'),
    actions: box('#actionBar'),
    logCol: box('.zl-log-col'),
    chatBar: box('.zl-chat-bar'),
    topWrap: box('.zl-seat-top'),
    seatTopChild: topWrap && topWrap.firstElementChild ? R(topWrap.firstElementChild) : null,
    panelCenter: pr ? Math.round(pr.x + pr.width / 2) : null,
    topAlignGap: (() => {
      const c = topWrap && topWrap.firstElementChild;
      if (!c || !pr) return null;
      const cr = c.getBoundingClientRect();
      return Math.round((cr.x + cr.width / 2) - (pr.x + pr.width / 2));
    })(),
    seats,
    ringCols: [...document.querySelectorAll('.zl-seat-ring > div')].map((n) => n.className + ':' + Math.round(n.getBoundingClientRect().width)),
  };
})()`);
log('▶ 几何：', JSON.stringify(geo, null, 1));
log('▶ 控制台错误：', errors.length ? JSON.stringify(errors.slice(0, 4)) : '无');

const r = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(ROOT + '/截图_环绕_' + W + 'x' + H + '.png', Buffer.from(r.data, 'base64'));
log('   📸 截图_环绕_' + W + 'x' + H + '.png');
chrome.kill();
