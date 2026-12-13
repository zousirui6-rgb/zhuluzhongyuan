// 州郡卡「条件 / 分数」可读性走查：真开一局，截牌桌中央，量字号与溢出。
// 用法：node _build/zhou-legible-shots.mjs [宽] [高] [标签]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9337;
const ROOT = 'D:/桌游设计/逐鹿中原';
const BASE = 'http://127.0.0.1:3100';
const W = Number(process.argv[2] || 1512);
const H = Number(process.argv[3] || 900);
const TAG = process.argv[4] || W + 'x' + H;
const AI_N = Number(process.argv[5] || 3);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const profile = ROOT + '/.tmp-chrome-prof7';
const chrome = spawn(
  CHROME,
  ['--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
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
  } catch (e) { /* 还没起来 */ }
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
  const p = ROOT + '/截图_州郡字号_' + TAG + '_' + name + '.png';
  mkdirSync(ROOT, { recursive: true });
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  log('   📸', p.split('/').pop());
  return p;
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

// 建房 → 加 3 AI → 开局
await evaluate(`(() => {
  const n = document.getElementById('nickInput');
  if (n) { n.value = '字号测试'; n.dispatchEvent(new Event('input', { bubbles: true })); }
})()`);
if (!(await click('#createBtn'))) throw new Error('点不到建房按钮');
await sleep(1200);
for (let i = 0; i < AI_N; i += 1) { await click('#actionBar .zl-btn', '添加 AI 对手'); await sleep(400); }
await click('#actionBar .zl-btn', '开始对局');
await sleep(1800);

// 等到轮到我（此时才会出现「可起事」角标，是最挤的状态）
let waited = 0;
while (waited < 40) {
  const mine = await evaluate("(() => { const b = document.querySelector('#actionBar'); return !!b && b.textContent.includes('结束回合'); })()");
  if (mine) break;
  await sleep(600); waited += 1;
}
await sleep(400);

const metrics = await evaluate(`(() => {
  const cards = [...document.querySelectorAll('.zl-zhou-row .zl-zhou')];
  return cards.map((c) => {
    const r = c.getBoundingClientRect();
    const req = c.querySelector('.zl-zhou-reqline');
    const sc = c.querySelector('.zl-zhou-score');
    const name = c.dataset.zhou;
    const reqCS = req ? getComputedStyle(req) : null;
    const scCS = sc ? getComputedStyle(sc) : null;
    const scR = sc ? sc.getBoundingClientRect() : null;
    return {
      id: name,
      cardW: Math.round(r.width), cardH: Math.round(r.height),
      reqText: req ? req.textContent.trim() : '',
      reqFont: reqCS ? reqCS.fontSize : null,
      reqLines: req ? Math.round(req.getBoundingClientRect().height / parseFloat(reqCS.lineHeight)) : 0,
      reqH: req ? Math.round(req.getBoundingClientRect().height) : 0,
      reqTiny: req ? req.scrollHeight > req.clientHeight + 1 : null,
      scoreFont: scCS ? scCS.fontSize : null,
      scoreBox: scR ? Math.round(scR.width) + 'x' + Math.round(scR.height) : null,
      scoreRight: scR ? Math.round(r.right - scR.right) : null,
      scoreTop: scR ? Math.round(scR.top - r.top) : null,
    };
  });
})()`);
log('▶', TAG, '州郡卡：');
for (const m of metrics) {
  log(`   ${m.id} ${m.cardW}x${m.cardH} 分数字号 ${m.scoreFont} 角标 ${m.scoreBox} 距边 ${m.scoreRight}/${m.scoreTop}`);
  log(`      条件 ${m.reqFont} × ${m.reqLines}行 (${m.reqH}px) 溢出=${m.reqTiny} ｜ ${m.reqText}`);
}
// 合成一次「可起事」标签：量条高 + 截图看清版式，然后还原
await evaluate(`(() => {
  document.querySelectorAll('.zl-zhou-row .zl-zhou').forEach((c) => {
    const req = c.querySelector('.zl-zhou-reqline');
    if (!req || req.querySelector('.zl-req-can')) return;
    const span = document.createElement('span');
    span.className = 'zl-req-can'; span.textContent = '可起事';
    req.insertBefore(span, req.firstChild);
  });
})()`);
const canCheck = await evaluate(`(() => {
  const out = [];
  document.querySelectorAll('.zl-zhou-row .zl-zhou').forEach((c) => {
    const req = c.querySelector('.zl-zhou-reqline');
    if (!req) return;
    const r = req.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const sc = c.querySelector('.zl-zhou-score');
    const scR = sc ? sc.getBoundingClientRect() : null;
    out.push({ id: c.dataset.zhou, stripH: Math.round(r.height), cardH: Math.round(cr.height),
      ratio: +(r.height / cr.height).toFixed(2),
      hitScore: !!(scR && r.top < scR.bottom),
      overflowCard: r.top < cr.top - 0.5 });
  });
  return out;
})()`);
log('▶ 可起事态条件条：');
for (const c of canCheck) log(`   ${c.id} 条高 ${c.stripH}/${c.cardH} (${Math.round(c.ratio*100)}%) 顶到分数=${c.hitScore} 出卡=${c.overflowCard}`);
await shot('p03_可起事态');
await evaluate(`document.querySelectorAll('.zl-req-can').forEach((n) => n.remove())`);

// 起事面板：条件说明有没有被省略号吃掉
const openedUp = await click('#actionBar .zl-btn', '起事');
await sleep(500);
if (openedUp) {
  const notes = await evaluate(`(() => [...document.querySelectorAll('.zl-opts-zhou .zl-opt')].map((n) => {
    const note = n.querySelector('.zl-opt-note');
    if (!note) return null;
    const cs = getComputedStyle(note);
    return { text: note.textContent, font: cs.fontSize, clipped: note.scrollHeight > note.clientHeight + 1 };
  }).filter(Boolean))()`);
  log('▶ 起事面板条件：');
  for (const n of notes) log(`   ${n.font} 截断=${n.clipped} ｜ ${n.text}`);
  await shot('p04_起事面板');
  await click('#actionBar .zl-btn', '取消');
  await sleep(300);
} else {
  log('▶ 起事面板：这局没有可起事的城，跳过');
}

// 版式体检：谁在吃高度，一眼看清（改布局时天天要用）
const dims = await evaluate(`(() => {
  const box = (sel) => {
    const n = document.querySelector(sel);
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return [Math.round(r.width), Math.round(r.height)];
  };
  const scroll = document.querySelector('.zl-center-scroll');
  const center = document.querySelector('.zl-center');
  return {
    tight: center.classList.contains('is-tight'),
    vp: [innerWidth, innerHeight],
    table: box('.zl-table'),
    seat: box('.zl-seat'),
    seatN: document.querySelectorAll('.zl-seat').length,
    zhouPanel: box('.zl-zhou-panel'),
    zhouCard: box('.zl-zhou'),
    mePanel: box('#mePanel'),
    actions: box('#actionBar'),
    scroll: [scroll.clientHeight, scroll.scrollHeight],
    zhouFont: getComputedStyle(document.querySelector('.zl-zhou-reqline') || document.body).fontSize,
    statOne: (() => {
      const n = document.querySelector('.zl-seat .zl-stat');
      if (!n) return null;
      const r = n.getBoundingClientRect();
      const lbl = n.querySelector('.zl-stat-label');
      const num = n.querySelector('b');
      return {
        statW: Math.round(r.width),
        statText: n.textContent,
        lbl: lbl && { t: lbl.textContent, w: Math.round(lbl.getBoundingClientRect().width), fs: getComputedStyle(lbl).fontSize, d: getComputedStyle(lbl).display, c: getComputedStyle(lbl).color },
        num: num && { w: Math.round(num.getBoundingClientRect().width), c: getComputedStyle(num).color },
        ico: (() => { const i = n.querySelector('.zl-ico, svg'); return i ? getComputedStyle(i).display : 'none-el'; })(),
      };
    })(),
  };
})()`);
log('▶ 版式体检：', JSON.stringify(dims));

await shot('p01_牌桌');
// 中央面板特写
const clip = await evaluate(`(() => { const p = document.querySelector('.zl-zhou-panel'); const r = p.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height}; })()`);
const r2 = await send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 2 } });
const p2 = ROOT + '/截图_州郡字号_' + TAG + '_p02_特写.png';
writeFileSync(p2, Buffer.from(r2.data, 'base64'));
log('   📸', p2.split('/').pop());

// 悬停第一张，看角标是否压字
await evaluate(`(() => { const c = document.querySelector('.zl-zhou-row .zl-zhou'); const r = c.getBoundingClientRect(); window.scrollTo(0,0); })()`);
const bad = await evaluate(`(() => {
  const out = [];
  document.querySelectorAll('.zl-zhou-row .zl-zhou').forEach((c) => {
    const cr = c.getBoundingClientRect();
    const req = c.querySelector('.zl-zhou-reqline').getBoundingClientRect();
    const sc = c.querySelector('.zl-zhou-score');
    const zoom = c.querySelector('.zl-zhou-zoom');
    if (sc) {
      const sr = sc.getBoundingClientRect();
      // 分数角标不该出卡外
      if (sr.right > cr.right + 1 || sr.top < cr.top - 1) out.push('分数角标越界');
    }
    if (zoom && req) {
      const zr = zoom.getBoundingClientRect();
      if (zr.bottom > cr.bottom + 1 || zr.right > cr.right + 1) out.push('放大镜越界');
      if (zr.left < req.left - 1) out.push('放大镜压条件条');
    }
  });
  return [...new Set(out)];
})()`);
log('▶ 版式问题：', bad.length ? JSON.stringify(bad) : '无');
log('▶ 控制台错误：', errors.length ? JSON.stringify(errors.slice(0, 3)) : '无');

chrome.kill();
