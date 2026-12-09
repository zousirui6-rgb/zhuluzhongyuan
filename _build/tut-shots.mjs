// 教学流程自动走查 + 截图（无头 Chrome / CDP，零依赖）
// 用法：node _build/tut-shots.mjs [宽] [高] [输出前缀]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9333;
const ROOT = 'D:/桌游设计/逐鹿中原';
const BASE = 'http://127.0.0.1:3100';
const W = Number(process.argv[2] || 1512);
const H = Number(process.argv[3] || 900);
const TAG = process.argv[4] || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = [];
const log = (...a) => {
  const line = a.join(' ');
  out.push(line);
  console.log(line);
};

const profile = ROOT + '/.tmp-chrome-prof';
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
    if (page) {
      wsUrl = page.webSocketDebuggerUrl;
      break;
    }
  } catch (e) {
    /* 还没起来 */
  }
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
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
    errors.push(m.params.entry.text);
  }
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
  const p = ROOT + '/' + (TAG ? '截图_教学_' + TAG + '_' : '截图_教学_') + name + '.png';
  mkdirSync(ROOT, { recursive: true });
  writeFileSync(p, Buffer.from(r.data, 'base64'));
  log('   📸', p.split('/').pop());
};

const title = () => evaluate("(document.getElementById('tutTitle')||{}).textContent || ''");
const stepNo = () => evaluate("(document.getElementById('tutStepNo')||{}).textContent || ''");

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
  if (!ok) throw new Error('点不到: ' + sel + (text ? ' / ' + text : ''));
  await sleep(260);
}

const clickCard = (sel, name) =>
  click(sel + ' .zl-card', name);

async function step(label, fn, shotName) {
  await fn();
  const t = await title();
  log('▶', label, '→', await stepNo(), '｜', t);
  if (shotName) await shot(shotName);
  return t;
}

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: W,
  height: H,
  deviceScaleFactor: 1,
  mobile: W < 600,
});
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: "try{localStorage.setItem('zl_tutorial_done','1')}catch(e){}",
});
await send('Page.navigate', { url: BASE + '/#/tutorial' });
await sleep(1500);

log('=== 视口 ' + W + '×' + H + ' ===');

await step('开场', async () => {}, 'p01_开场');

await step('入席', () => click('#tutCoachActs .zl-btn', '入席'), 'p02_牌桌导览');

// 导览步：先点一张州郡卡看大图，再关掉
await click('#tutBoard .zl-tut-zhou', '');
await sleep(300);
await shot('p03_州郡大图');
await evaluate("document.getElementById('cardZoom').hidden = true");
await sleep(150);

await step('看完了', () => click('#tutCoachActs .zl-btn', '看完了'), 'p04_三选一');
await step('张飞起手', () => clickCard('#tutHand', '张飞'), 'p05_起手');
await step('关羽全连锁', () => clickCard('#tutHand', '关羽'), 'p06_全连锁');
await step('黄忠完美连锁', () => clickCard('#tutHand', '黄忠'), 'p07_完美连锁');
await step('然后呢', () => click('#tutCoachActs .zl-btn', '然后呢'), 'p08_不能起事');

await step('连锁起事·徐州', () => click('#tutActions .zl-opt', '徐州'), 'p09_起事选牌');
await step('确认起事', () => click('#tutActions [data-act="confirm-uprise"]'), 'p10_徐州到手');
await step('继续', () => click('#tutCoachActs .zl-btn', '继续'), 'p11_补牌');
await step('第二回合', () => click('#tutCoachActs .zl-btn', '第二回合'), 'p12_新回合计划');
await step('开始这回合', () => click('#tutCoachActs .zl-btn', '开始这回合'), 'p13_弃牌按钮');
await step('弃牌换粮', () => click('#tutActions [data-act="discard"]'), 'p14_选牌');
await step('选中陈宫', () => clickCard('#tutHand', '陈宫'), 'p15_选好');
await step('确认弃牌', () => click('#tutActions [data-act="confirm-discard"]'), 'p16_计谋');
await step(
  '用计谋',
  async () => {
    await click('#tutMotes .zl-tut-mo');
    await sleep(260);
    await shot('p16b_计谋大图');
    await click('#zoomActs .zl-btn', '用这张计谋');
  },
  'p17_摸到许褚'
);
await step('许褚', () => clickCard('#tutHand', '许褚'), 'p18_许褚');
await step('曹仁', () => clickCard('#tutHand', '曹仁'), 'p19_曹仁');
await step('荀彧', () => clickCard('#tutHand', '荀彧'), 'p20_半连锁');
await step('连锁起事·平原', () => click('#tutActions .zl-opt', '平原'), 'p21_平原选牌');
await step('确认占平原', () => click('#tutActions [data-act="confirm-uprise"]'), 'p22_两城终局');

const finalTxt = await evaluate("(document.getElementById('tutFinal')||{}).innerText || ''");
log('--- 结算面板 ---');
log(finalTxt);
const boardTxt = await evaluate(
  "[...document.querySelectorAll('#tutBoard .zl-tut-zhou')].map((n) => n.querySelector('.zl-zhou-reqline').textContent + (n.querySelector('.zl-tut-taken') ? ' [已占]' : '')).join(' ｜ ')"
);
log('--- 中央州郡 ---');
log(boardTxt);

await step('那我赢了', () => click('#tutCoachActs .zl-btn', '那我赢了'), 'p22_真对局规则');
await step('我明白了', () => click('#tutCoachActs .zl-btn', '我明白了'), 'p23_完成');

// 亮/暗类的实测：回到某步检查 class 分布
const spotCheck = await evaluate(`(() => {
  const q = (s) => document.querySelector(s);
  const cls = (s) => (q(s) ? q(s).className : 'MISSING');
  return {
    root: cls('#tutorial'),
    board: cls('#tutBoard'),
    me: cls('#tutMe'),
    hand: cls('#tutHandCell'),
    actions: cls('#tutActions'),
  };
})()`);
log('--- 末步 class ---');
log(JSON.stringify(spotCheck, null, 1));

await send('Page.navigate', { url: BASE + '/#/' });
await sleep(1200);
await shot('p24_首页回归');

if (errors.length) {
  log('!!! 控制台错误');
  errors.forEach((e) => log('  ', e));
} else {
  log('✅ 无控制台错误');
}

writeFileSync(ROOT + '/.tmp-tut-run.log', out.join('\n'), 'utf8');
ws.close();
chrome.kill();
process.exit(0);
