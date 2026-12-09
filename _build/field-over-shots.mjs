// 面前区「13 张回末上限」走查：真的开一局、真的打到超限、真的整理（无头 Chrome / CDP）
// 用法：node _build/field-over-shots.mjs [宽] [高]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9334;
const ROOT = 'D:/桌游设计/逐鹿中原';
const BASE = 'http://127.0.0.1:3100';
const W = Number(process.argv[2] || 1512);
const H = Number(process.argv[3] || 900);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const profile = ROOT + '/.tmp-chrome-prof2';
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
if (!wsUrl) {
  console.error('连不上调试端口');
  chrome.kill();
  process.exit(1);
}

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
  const p = ROOT + '/截图_面前区_' + name + '.png';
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

/** 面前区张数（从 #fieldHint 的 "14/13 张…" 读） */
const fieldCount = async () => {
  const t = await evaluate("(document.getElementById('fieldHint')||{}).textContent || ''");
  const m = t.match(/^(\d+)\//);
  return m ? Number(m[1]) : 0;
};
const myTurn = () => evaluate("!!document.querySelector('#actionBar') && document.querySelector('#actionBar').textContent.includes('结束回合')");

/** 手牌能连的最长一串：优先「全同势力」，退而「全同类型」，最多 3 张 */
const chainPlan = () => evaluate(`(() => {
  const cards = [...document.querySelectorAll('#handRow .zl-card')].map((n) => {
    const p = (n.title || '').split(' · ');   // 势力 · 类型 · 名字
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

// ---- 建房：名号 / 房名 / 触发值拉到 24（保证这局够久，能攒到 14 张）----
await evaluate(`(() => {
  const n = document.getElementById('nickInput');
  if (n) { n.value = '测试诸侯'; n.dispatchEvent(new Event('input', { bubbles: true })); }
  const rn = document.getElementById('roomNameInput');
  if (rn) rn.value = '面前区上限测试';
  const tr = document.getElementById('triggerInput');
  if (tr) { tr.value = '24'; tr.dispatchEvent(new Event('input', { bubbles: true })); }
})()`);
if (!(await click('#createBtn'))) throw new Error('点不到建房按钮');
await sleep(1200);
log('▶ 房间：', await evaluate('location.hash'));

// ---- 加 3 个 AI，开局 ----
for (let i = 0; i < 3; i += 1) {
  if (!(await click('#actionBar .zl-btn', '添加 AI 对手'))) throw new Error('点不到添加 AI');
  await sleep(500);
}
if (!(await click('#actionBar .zl-btn', '开始对局'))) throw new Error('点不到开始对局');
await sleep(1500);
await shot('p01_开局');

// ---- 每回合只出牌、绝不起事，把面前区堆到 14 张 ----
let turns = 0;
while ((await fieldCount()) < 14 && turns < 24) {
  // 等轮到我（AI 走子有节奏，最多等 30 秒）
  let waited = 0;
  while (!(await myTurn()) && waited < 50) { await sleep(600); waited += 1; }
  if (waited >= 50) break;

  turns += 1;
  const plan = await chainPlan();
  log(`   · 第 ${turns} 个我的回合，面前区`, await fieldCount(), '｜计划出', plan.join(' → '));
  if (!plan.length) { await click('#actionBar .zl-btn', '结束回合'); await sleep(900); continue; }

  for (const name of plan) await click('#handRow .zl-card', name);
  const played = await click('#actionBar .zl-btn', '打出这串牌');
  await sleep(800);
  // 连锁被拒（维度混用之类）会停在组建面板，先退出，别卡住回合
  if (await evaluate("!!([...document.querySelectorAll('#actionBar .zl-btn')].find((b) => b.textContent === '取消'))")) {
    await click('#actionBar .zl-btn', '取消');
    await sleep(300);
  }
  if (!played) log('   ! 没找到「打出这串牌」');
  await click('#actionBar .zl-btn', '结束回合');
  await sleep(1000);
}

const count = await fieldCount();
log('▶ 面前区张数：', count);
await shot('p02_超出13张');

const ui = await evaluate(`(() => {
  const hint = (document.getElementById('fieldHint')||{}).textContent || '';
  const endBtn = [...document.querySelectorAll('#actionBar .zl-btn')].find((b) => b.textContent.includes('结束回合'));
  const fixBtn = [...document.querySelectorAll('#actionBar .zl-btn')].find((b) => b.textContent.includes('整理面前区'));
  const warn = document.querySelector('#actionBar .zl-actions-prompt.is-warn');
  return {
    hint: hint,
    endDisabled: endBtn ? endBtn.disabled : null,
    fixText: fixBtn ? fixBtn.textContent : null,
    warn: warn ? warn.textContent : null,
    fieldOverClass: !!(document.querySelector('.zl-field-wrap')||{}).classList?.contains('is-over'),
  };
})()`);
log('▶ 界面状态：', JSON.stringify(ui, null, 1));

// ---- 点「整理面前区」→ 一张一张选 → 确认（一次只弃够超出数，多弃会被引擎拒）----
const overNow = async () => {
  const t = await evaluate("(document.getElementById('fieldHint')||{}).textContent || ''");
  const m = t.match(/超出 (\d+) 张/);
  return m ? Number(m[1]) : 0;
};
const pickUnselected = () => evaluate(`(() => {
  const n = [...document.querySelectorAll('#myFieldRow .zl-card')].find((x) => !x.classList.contains('is-selected'));
  if (!n) return null;
  n.click();
  return (n.querySelector('.zl-card-name')||{}).textContent || '?';
})()`);

let round = 0;
await click('#actionBar .zl-btn', '整理面前区');
await sleep(400);
await shot('p03_整理面板');
while ((await overNow()) > 0 && round < 5) {
  round += 1;
  const need = await overNow();
  const names = [];
  for (let i = 0; i < need; i += 1) {
    const nm = await pickUnselected();
    if (!nm) break;
    names.push(nm);
    await sleep(120);
  }
  log(`   · 整理第 ${round} 轮：选 ${names.join('、')}（需弃 ${need} 张）`);
  if (round === 1) await shot('p04_已选若干');
  await click('#actionBar .zl-btn', '弃这');
  await sleep(900);
}
log('▶ 整理后面前区：', await evaluate("(document.getElementById('fieldHint')||{}).textContent || ''"));
await shot('p05_整理到13张');

// ---- 结束回合应当放行：真的点下去，看是否轮到别人 ----
const before = await evaluate("(document.getElementById('hintText')||{}).textContent || ''");
const endState = await evaluate(`(() => {
  const b = [...document.querySelectorAll('#actionBar .zl-btn')].find((x) => x.textContent.includes('结束回合'));
  return b ? { found: true, disabled: b.disabled } : { found: false };
})()`);
log('▶ 结束回合按钮：', JSON.stringify(endState), '｜顶栏：', before);
await click('#actionBar .zl-btn', '结束回合');
await sleep(1800);
const afterTurn = await evaluate("(document.getElementById('hintText')||{}).textContent || ''");
log('▶ 点完结束回合后的顶栏提示：', afterTurn, '｜回合已换手：', afterTurn !== before);
await shot('p06_结束回合放行');

log('--- 控制台错误 ---');
log(errors.length ? errors.slice(0, 6).join('\n') : '（无）');
chrome.kill();
process.exit(0);
