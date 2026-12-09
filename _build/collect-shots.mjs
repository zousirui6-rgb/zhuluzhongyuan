// 名将收集「折叠 → 展开明细框」走查：真的开一局、真打几轮、真的点开（无头 Chrome / CDP）
// 用法：node _build/collect-shots.mjs [宽] [高] [回合数]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9336;
const ROOT = 'D:/桌游设计/逐鹿中原';
const BASE = 'http://127.0.0.1:3100';
const W = Number(process.argv[2] || 1512);
const H = Number(process.argv[3] || 900);
const MAX_TURNS = Number(process.argv[4] || 10);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const profile = ROOT + '/.tmp-chrome-prof4';
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--remote-debugging-port=' + PORT,
    '--user-data-dir=' + profile,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--window-size=' + W + ',' + H,
    'about:blank',
  ],
  { stdio: 'ignore' }
);

let wsUrl = null;
for (let i = 0; i < 60; i += 1) {
  try {
    const r = await fetch('http://127.0.0.1:' + PORT + '/json/list');
    const list = await r.json();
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
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  }
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.rej(new Error(m.error.message));
    else p.res(m.result);
  }
});
const send = (method, params) =>
  new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });

const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
};

const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const p = ROOT + '/截图_名将收集_' + name + '.png';
  mkdirSync(ROOT, { recursive: true });
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  log('   📸', p.split('/').pop());
};

async function click(sel, text) {
  const ok = await evaluate(
    `(() => {
      const list = [...document.querySelectorAll(${JSON.stringify(sel)})];
      const n = ${text ? `list.find((x) => x.textContent.includes(${JSON.stringify(text)}))` : 'list[0]'};
      if (!n) return false;
      n.click();
      return true;
    })()`
  );
  await sleep(320);
  return ok;
}

const myTurn = () => evaluate("!!document.querySelector('#actionBar') && document.querySelector('#actionBar').textContent.includes('结束回合')");
const chainPlan = () => evaluate(`(() => {
  const cards = [...document.querySelectorAll('#handRow .zl-card')].map((n) => {
    const p = (n.title || '').split(' · ');
    return { name: (n.querySelector('.zl-card-name')||{}).textContent || '', f: p[0], t: p[1] };
  });
  if (!cards.length) return [];
  const pick = (key) => {
    const by = {};
    cards.forEach((c) => { (by[c[key]] = by[c[key]] || []).push(c); });
    return Object.keys(by).map((k) => by[k]).sort((a, b) => b.length - a.length)[0];
  };
  const byFaction = pick('f');
  const byType = pick('t');
  const best = byFaction.length >= 2 ? byFaction : (byType.length >= 2 ? byType : [cards[0]]);
  return best.slice(0, 3).map((c) => c.name);
})()`);

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W < 600 });
await send('Page.navigate', { url: BASE + '/' });
await sleep(1600);

await evaluate(`(() => {
  const n = document.getElementById('nickInput');
  if (n) { n.value = '测试诸侯'; n.dispatchEvent(new Event('input', { bubbles: true })); }
  const rn = document.getElementById('roomNameInput');
  if (rn) rn.value = '名将收集走查';
  const tr = document.getElementById('triggerInput');
  if (tr) { tr.value = '24'; tr.dispatchEvent(new Event('input', { bubbles: true })); }
})()`);
if (!(await click('#createBtn'))) throw new Error('点不到建房按钮');
await sleep(1000);
for (let i = 0; i < 3; i += 1) {
  if (!(await click('#actionBar .zl-btn', '添加 AI 对手'))) throw new Error('点不到添加 AI');
  await sleep(400);
}
if (!(await click('#actionBar .zl-btn', '开始对局'))) throw new Error('点不到开始对局');
await sleep(1500);

// 收起态
log('▶ 收起态：', JSON.stringify(await evaluate(`(() => {
  const strip = document.getElementById('collectStrip');
  if (!strip || strip.hidden) return { visible: false };
  const bar = strip.querySelector('.zl-collect-bar');
  return {
    visible: true,
    barH: bar ? Math.round(bar.getBoundingClientRect().height) : null,
    chips: [...strip.querySelectorAll('.zl-collect-chip')].map((c) => c.textContent.trim()),
    panel: !!strip.querySelector('.zl-collect-panel'),
    stripH: Math.round(strip.getBoundingClientRect().height),
  };
})()`), null, 1));
await shot('p01_收起态');

// 打几轮，让收集册里进几个人
for (let t = 0; t < MAX_TURNS; t += 1) {
  let waited = 0;
  while (!(await myTurn()) && waited < 40) { await sleep(600); waited += 1; }
  if (waited >= 40) break;
  const plan = await chainPlan();
  if (plan.length) {
    for (const name of plan) await click('#handRow .zl-card', name);
    const played = await click('#actionBar .zl-btn', '打出这串牌');
    await sleep(700);
    if (await evaluate("!!([...document.querySelectorAll('#actionBar .zl-btn')].find((b) => b.textContent === '取消'))")) {
      await click('#actionBar .zl-btn', '取消');
      await sleep(250);
    }
    if (!played) log('   ! 没找到「打出这串牌」');
  }
  await click('#actionBar .zl-btn', '结束回合');
  await sleep(900);
  const over = await evaluate("!!(document.getElementById('resultModal') && !document.getElementById('resultModal').hidden)");
  if (over) { log('   · 对局已结束，停止推进'); break; }
}

// 展开
const before = await evaluate(`(() => {
  const strip = document.getElementById('collectStrip');
  return {
    stripH: Math.round(strip.getBoundingClientRect().height),
    got: strip.querySelectorAll('.zl-collect-person.is-got').length,
    people: strip.querySelectorAll('.zl-collect-person').length,
  };
})()`);
if (!(await click('#collectStrip .zl-collect-bar'))) throw new Error('点不到收集条');
await sleep(500);
await shot('p02_展开态');

const open = await evaluate(`(() => {
  const strip = document.getElementById('collectStrip');
  const panel = strip.querySelector('.zl-collect-panel');
  const cards = [...strip.querySelectorAll('.zl-collect-card')];
  const gotEls = [...strip.querySelectorAll('.zl-collect-person.is-got')];
  const plainEls = [...strip.querySelectorAll('.zl-collect-person:not(.is-got)')];
  const cs = (n) => n ? getComputedStyle(n) : null;
  const stripBox = strip.getBoundingClientRect();
  return {
    isOpen: strip.classList.contains('is-open'),
    ariaExpanded: strip.querySelector('.zl-collect-bar').getAttribute('aria-expanded'),
    panelH: panel ? Math.round(panel.getBoundingClientRect().height) : null,
    stripH: Math.round(stripBox.height),
    cards: cards.length,
    cardTitles: cards.map((c) => (c.querySelector('.zl-collect-card-name')||{}).textContent),
    cardNums: cards.map((c) => (c.querySelector('.zl-collect-card-num')||{}).textContent),
    peoplePerCard: cards.map((c) => c.querySelectorAll('.zl-collect-person').length),
    got: gotEls.map((n) => n.textContent),
    gotWeight: cs(gotEls[0]) ? cs(gotEls[0]).fontWeight : null,
    plainWeight: cs(plainEls[0]) ? cs(plainEls[0]).fontWeight : null,
    gotColor: cs(gotEls[0]) ? cs(gotEls[0]).color : null,
    plainColor: cs(plainEls[0]) ? cs(plainEls[0]).color : null,
    overflowX: strip.scrollWidth > strip.clientWidth + 1,
    docOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
})()`);
log('▶ 展开态：', JSON.stringify(open, null, 1));

// 版面几何：操作条有没有被顶出视口 / 收集条是否真的在视野里
const geo = await evaluate(`(() => {
  const r = (id) => { const n = document.getElementById(id); return n ? n.getBoundingClientRect() : null; };
  const act = r('actionBar'), strip = r('collectStrip'), scroll = document.querySelector('.zl-center-scroll');
  const sb = scroll.getBoundingClientRect();
  return {
    vh: window.innerHeight,
    docH: document.documentElement.scrollHeight,
    bodyOverflow: document.documentElement.scrollHeight > window.innerHeight + 1,
    actionBar: act ? [Math.round(act.top), Math.round(act.bottom)] : null,
    actionInView: act ? act.bottom <= window.innerHeight + 1 && act.top >= 0 : null,
    strip: strip ? [Math.round(strip.top), Math.round(strip.bottom)] : null,
    stripInView: strip ? strip.top >= sb.top - 1 && strip.bottom <= sb.bottom + 1 : null,
    scrollBox: [Math.round(sb.top), Math.round(sb.bottom)],
    scrollAtEnd: Math.abs(scroll.scrollTop + scroll.clientHeight - scroll.scrollHeight) < 2,
  };
})()`);
log('▶ 版面几何：', JSON.stringify(geo));
log('▶ 展开前后高度：', before.stripH, '→', open.stripH, '（已收粗体人数', before.got, '→', open.got.length, '）');

// 粗体断言：如果本局一个人都没收到，就人工挂一个 is-got 量字体（验证样式，不留在最终态）
if (!open.got.length) {
  const probe = await evaluate(`(() => {
    const n = document.querySelector('#collectStrip .zl-collect-person');
    if (!n) return null;
    n.classList.add('is-got');
    const w = getComputedStyle(n).fontWeight;
    n.classList.remove('is-got');
    return w;
  })()`);
  log('▶ 无已收人物，临时挂 is-got 量得 font-weight =', probe, '（700 即生效）');
}

// 「整组已收」样式：本局很难自然凑齐，这里临时模拟一张已收卡看配色，看完还原
const doneProbe = await evaluate(`(() => {
  const card = document.querySelector('#collectStrip .zl-collect-card:not(.is-done)');
  if (!card) return null;
  card.classList.add('is-done');
  const num = card.querySelector('.zl-collect-card-num');
  const old = num ? num.textContent : '';
  if (num) num.textContent = '已收 +1 神器';
  [...card.querySelectorAll('.zl-collect-person')].forEach((n) => n.classList.add('is-got'));
  return { name: (card.querySelector('.zl-collect-card-name')||{}).textContent, old: old };
})()`);
if (doneProbe) {
  await sleep(120);
  await shot('p02b_整组已收');
  await evaluate(`(() => {
    const card = document.querySelector('#collectStrip .zl-collect-card.is-done');
    if (!card) return;
    card.classList.remove('is-done');
    const num = card.querySelector('.zl-collect-card-num');
    if (num) num.textContent = '0/5';
    [...card.querySelectorAll('.zl-collect-person')].forEach((n) => n.classList.remove('is-got'));
  })()`);
  log('▶ 模拟整组已收：', doneProbe.name, '（截图 p02b，已还原）');
}

// 再点一次收起
await click('#collectStrip .zl-collect-bar');
await sleep(400);
const closed = await evaluate(`(() => {
  const strip = document.getElementById('collectStrip');
  return {
    isOpen: strip.classList.contains('is-open'),
    panel: !!strip.querySelector('.zl-collect-panel'),
    stripH: Math.round(strip.getBoundingClientRect().height),
  };
})()`);
log('▶ 再收起：', JSON.stringify(closed));
await shot('p03_再收起');

log('--- 控制台错误 ---');
log(errors.length ? errors.slice(0, 6).join('\n') : '（无）');
chrome.kill();
process.exit(0);
