// 线上对照测速：同样 1 人 + 3 AI，分别用 basic / pro 打若干轮，比较「每轮耗时」。
// 基础 AI 是纯启发式（毫秒级），高级 AI 每步要克隆局面 + 全局评估；两者差一个量级就说明线路真的切了引擎。
const BASE = (process.argv[2] || 'https://zhulu-zhongyuan.app.workbuddy.host').replace(/\/$/, '');
const SHARE = process.argv[3] || 'S4OASCGQUO';
const TARGET_ROUNDS = 5;

const first = await fetch(BASE + '/?sharecode=' + SHARE);
const GATE = (first.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, { method = 'GET', body, token } = {}) {
  const url = BASE + path + (token ? (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) : '');
  const headers = { cookie: GATE };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: res.status, json };
}

async function run(level) {
  const ses = await api('/api/session', { method: 'POST', body: { name: '测速-' + level } });
  const token = ses.json.token;
  const room = await api('/api/rooms', { method: 'POST', token, body: { name: '测速-' + level, trigger: 2, heroes: false, aiLevel: level } });
  const code = room.json.code;
  for (let i = 0; i < 3; i += 1) await api('/api/rooms/' + code + '/addai', { method: 'POST', token, body: {} });
  await api('/api/rooms/' + code + '/start', { method: 'POST', token, body: {} });

  const t0 = Date.now();
  let rounds = 1;
  let acts = 0;
  for (let i = 0; i < 400; i += 1) {
    const st = await api('/api/rooms/' + code + '/state', { token });
    const v = st.json?.room;
    if (!v) break;
    const gv = v.gameView || {};
    rounds = Number(gv.round || 1);
    if (v.phase !== 'playing' || rounds >= TARGET_ROUNDS) break;
    if (gv.myTurn) {
      const a = await api('/api/rooms/' + code + '/action', { method: 'POST', token, body: { action: { type: 'endTurn' } } });
      if (a.status === 200) acts += 1;
    }
    await sleep(60);
  }
  const ms = Date.now() - t0;
  await api('/api/rooms/' + code + '/leave', { method: 'POST', token, body: {} });
  return { level, ms, rounds, acts, perRound: Math.round(ms / Math.max(1, rounds - 1)) };
}

const basic = await run('basic');
const pro = await run('pro');
for (const r of [basic, pro]) {
  console.log(`${r.level.padEnd(5)} 到第 ${r.rounds} 轮用了 ${r.ms}ms｜房主动作 ${r.acts}｜平均每轮 ${r.perRound}ms`);
}
const ratio = pro.perRound / Math.max(1, basic.perRound);
console.log('高级 / 基础 每轮耗时比 =', ratio.toFixed(2) + 'x');
console.log(ratio > 1.6 ? '✅ 两档速度明显不同，线上确实在跑两套不同引擎' : '⚠️ 两档速度接近，可能高级模块没加载（回退成基础了）');
