/**
 * 州郡卡渲染：用 headless Chrome 逐张截取 card.html，直接输出 webp。
 * 用法：node render.js 15        → 只渲 z15（测试）
 *       node render.js all       → 渲全部 36 张
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = 'D:/桌游设计/逐鹿中原';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9455;
const PROFILE = path.join(require('os').tmpdir(), 'zl_card_prof');
const OUT = path.join(ROOT, 'web/public/zhous');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function main() {
  const arg = process.argv[2] || 'all';
  const dataSrc = fs.readFileSync(path.join(ROOT, '_build/data.js'), 'utf8');
  const ZD = JSON.parse(dataSrc.replace(/^window\.ZDATA=/, '').replace(/;$/, ''));
  const targets = arg === 'all' ? ZD : ZD.filter((z) => z.id === 'z' + String(arg).padStart(2, '0'));
  if (!targets.length) { console.error('没有匹配的卡'); process.exit(1); }

  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) {}

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars',
    '--remote-debugging-port=' + PORT,
    '--user-data-dir=' + PROFILE,
    '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--allow-file-access-from-files',
    'about:blank',
  ], { stdio: 'ignore' });

  let list = null;
  for (let i = 0; i < 60; i += 1) {
    try { list = await getJson('/json/list'); if (list && list.length) break; } catch (e) {}
    await sleep(250);
  }
  if (!list) { console.error('Chrome 未就绪'); chrome.kill(); process.exit(1); }

  const ws = new WebSocket(list[0].webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(JSON.stringify(msg.error))); else res(msg.result);
    }
  });
  await new Promise((r) => ws.addEventListener('open', r));

  const send = (method, params) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });

  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setDeviceMetricsOverride', {
    width: 900, height: 1350, deviceScaleFactor: 1, mobile: false,
  });

  let ok = 0;
  for (const z of targets) {
    const idx = ZD.findIndex((x) => x.id === z.id);
    const url = 'file:///' + path.join(ROOT, '_build/card.html').replace(/\\/g, '/') + '?i=' + idx;
    await send('Page.navigate', { url });
    await sleep(650);
    const shot = await send('Page.captureScreenshot', {
      format: 'webp', quality: 92, captureBeyondViewport: false,
    });
    const file = path.join(OUT, z.id + '.webp');
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    const kb = (fs.statSync(file).size / 1024).toFixed(0);
    console.log(z.id, z.name, z.value + '分', kb + 'KB');
    ok += 1;
  }

  ws.close();
  chrome.kill();
  await sleep(400);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) {}
  console.log('done', ok, '张');
}

main().catch((e) => { console.error(e); process.exit(1); });
