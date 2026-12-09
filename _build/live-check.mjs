// 线上自检：真实 HTTP API 建「高级 AI」房间并跑几轮，验证部署后的服务端认识 aiLevel=pro。
// 用法：node _build/live-check.mjs [baseUrl]
const BASE = (process.argv[2] || 'https://zhulu-zhongyuan.app.workbuddy.host').replace(/\/$/, '');
const SHARE = process.argv[3] || 'S4OASCGQUO';

// 公网网关用 __wb_rsc 这个 cookie 放行，先访问一次带 sharecode 的首页把它拿下来。
let GATE = '';
try {
  const first = await fetch(BASE + '/?sharecode=' + SHARE);
  const raw = first.headers.getSetCookie?.() || [];
  GATE = raw.map((c) => c.split(';')[0]).join('; ');
} catch (err) {
  console.error('❌ 网关握手失败：' + err.message);
  process.exit(1);
}
if (!GATE) { console.error('❌ 没拿到 __wb_rsc 通行 cookie'); process.exit(1); }

async function api(path, { method = 'GET', body, token } = {}) {
  const url = BASE + path + (token ? (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) : '');
  const headers = {};
  if (GATE) headers.cookie = GATE;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    // 注意：服务端 readBody 把整个 JSON 当 body.data，不剥 {data:…} 外壳，必须发裸 JSON。
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, json, text };
}

const fail = (msg) => { console.error('❌ ' + msg); process.exit(1); };

const ses = await api('/api/session', { method: 'POST', body: { name: '自检机器人' } });
if (ses.status !== 200 || !ses.json?.token) fail('建会话失败 ' + ses.status + ' ' + ses.text.slice(0, 120));
const token = ses.json.token;
console.log('✓ 会话', ses.json.player.name);

const room = await api('/api/rooms', {
  method: 'POST',
  token,
  body: { name: '自检-高级AI', trigger: 2, heroes: false, aiLevel: 'pro' },
});
if (room.status !== 200) fail('建房失败 ' + room.status + ' ' + room.text.slice(0, 200));
const code = room.json.code;
const echoed = room.json.room?.aiLevel;
console.log('✓ 房间', code, '→ 显式要 pro，回显 =', JSON.stringify(echoed));
if (echoed !== 'pro') fail('线上服务端没识别 aiLevel=pro（回显 ' + JSON.stringify(echoed) + '）');

// 对照：显式要 basic 必须回 basic，否则说明 aiLevel 根本没被读进去，pro 只是默认值。
const ctrl = await api('/api/rooms', {
  method: 'POST',
  token,
  body: { name: '自检-对照', trigger: 2, heroes: false, aiLevel: 'basic' },
});
const ctrlEcho = ctrl.json?.room?.aiLevel;
console.log('✓ 对照房间 → 显式要 basic，回显 =', JSON.stringify(ctrlEcho));
if (ctrl.status === 200 && ctrl.json?.code) await api('/api/rooms/' + ctrl.json.code + '/leave', { method: 'POST', token, body: {} });
if (ctrlEcho !== 'basic') fail('aiLevel 没被真正读取（basic 回显 ' + JSON.stringify(ctrlEcho) + '），pro 可能只是默认值');

for (let i = 0; i < 2; i += 1) {
  const r = await api('/api/rooms/' + code + '/addai', { method: 'POST', token, body: {} });
  if (r.status !== 200) fail('加 AI 失败 ' + r.status + ' ' + r.text.slice(0, 160));
}

const start = await api('/api/rooms/' + code + '/start', { method: 'POST', token, body: {} });
if (start.status !== 200) fail('开局失败 ' + start.status + ' ' + start.text.slice(0, 160));
console.log('✓ 开局');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 房主占一席，但 AI 只在轮到自己时才动 → 脚本不停替房主「结束回合」，把回合交出去。
let rounds = 0;
let moves = 0;
let logCount = 0;
let lastSig = '';
for (let i = 0; i < 26; i += 1) {
  const act = await api('/api/rooms/' + code + '/action', {
    method: 'POST',
    token,
    body: { action: { type: 'endTurn' } },
  });
  if (act.status === 200 && act.json?.ok) moves += 1;
  await sleep(700);
  const st = await api('/api/rooms/' + code + '/state', { token });
  const v = st.json?.room;
  if (!v) continue;
  const gv = v.gameView || {};
  const sig = `轮次=${gv.round ?? v.round} 我的回合=${gv.myTurn ? '是' : '否'} 我手牌=${gv.myHand?.length ?? '-'} 战报=${gv.log?.length ?? 0}`;
  if (sig !== lastSig) { console.log('  ' + sig); lastSig = sig; }
  rounds = Math.max(rounds, Number(gv.round ?? v.round) || 0);
  logCount = gv.log?.length ?? logCount;
  if (v.phase !== 'playing') { console.log('✓ 对局结束，phase=' + v.phase); break; }
}

const fin = await api('/api/rooms/' + code + '/state', { token });
const gv = fin.json?.room?.gameView || {};
const log = gv.log || [];
const bad = log.filter((l) => /非法|错误|异常/i.test(String(l && (l.text || l))));
console.log(`房主动作 ${moves} 次｜推进到第 ${rounds} 轮｜战报 ${Math.max(log.length, logCount)} 条｜异常 ${bad.length} 条`);
await api('/api/rooms/' + code + '/leave', { method: 'POST', token, body: {} });
if (moves === 0 || Math.max(log.length, logCount) < 20) fail('AI 没有接管推进（动作 ' + moves + ' 次，战报 ' + Math.max(log.length, logCount) + ' 条）');
console.log(bad.length ? '⚠️ 有异常战报：' + JSON.stringify(bad.slice(0, 3)) : '✅ 线上高级 AI 已接管并正常推进');
