'use strict';
/**
 * 主公技胜率实测（v5.14 用）：每个技能统一「每局 5 次」，粮草成本按强度定。
 *
 * 为什么要单独一把尺子：
 *   sim.js 的 --heroes 是「随机抽座位、各抽各的」，一个技能可能整局都不上场，
 *   8 个技能抽样次数天生不均。这里改成**组合枚举**：4 人局把 C(8,4)=70 种组合
 *   各跑 K 局、每局随机轮转座位，于是每个技能落在 35×K 局里，
 *   人均样本完全对齐，比「随机抽」少一半方差。
 *
 * 用法：
 *   node _build/hero-balance.js                       # 4 人，默认 K=20
 *   node _build/hero-balance.js --seats=4 --games=60  # 每人约 2100 样本
 *   node _build/hero-balance.js --cost=cao:3,liubiao:1   # 临时改某几个技能的粮耗
 *   node _build/hero-balance.js --cap=5 --json           # 出原始数据
 *
 * 口径：
 *   · 胜率基线 = 1 / 人数；并列冠军按人头均分（1/nWinners）。
 *   · 「差距」= 8 个技能里最高胜率 − 最低胜率（pp），目标 ≤ 3。
 *   · 超时/卡死的局不计入胜率，单独报占比。
 */

const path = require('path');
const engine = require(path.join(__dirname, '..', 'web', 'engine.js'));
const ai = require(path.join(__dirname, '..', 'web', 'ai.js'));

const argv = process.argv.slice(2);
const numArg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? Number(hit.split('=')[1]) : dflt;
};
const strArg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.split('=')[1] : dflt;
};

const SEATS = numArg('seats', 4);
const GAMES = numArg('games', 20);
const TRIGGER = numArg('trigger', 9);
const CAP = numArg('cap', 5);
const AS_JSON = argv.includes('--json');
const MAX_TURNS = 4000;

// ---- 配置：统一次数 + 逐个成本（运行时改 engine.HEROES 里的对象，engine 用的是同一批引用）
const COST = {};
strArg('cost', '').split(',').filter(Boolean).forEach((pair) => {
  const [id, v] = pair.split(':');
  if (id && Number.isFinite(Number(v))) COST[id] = Number(v);
});
const HERO_DEFS = engine._internal.HEROES;
const HEROES = HERO_DEFS.map((h) => ({ id: h.id, name: h.name, title: h.title })).sort((a, b) => (a.id < b.id ? -1 : 1));
HEROES.forEach((info) => {
  const def = HERO_DEFS.find((h) => h.id === info.id);
  def.cap = CAP;
  if (COST[info.id] !== undefined) def.cost = COST[info.id];
  info.cap = def.cap;
  info.cost = def.cost;
});

// ---- 组合枚举
function combos(list, k) {
  const out = [];
  const walk = (start, acc) => {
    if (acc.length === k) { out.push(acc.slice()); return; }
    for (let i = start; i < list.length; i += 1) { acc.push(list[i]); walk(i + 1, acc); acc.pop(); }
  };
  walk(0, []);
  return out;
}
const ALL_IDS = HEROES.map((h) => h.id);

// ---- 单局
function playOne(heroIds, trigger) {
  const players = [];
  for (let i = 0; i < heroIds.length; i += 1) players.push({ id: 's' + i, name: 'P' + (i + 1) });
  // 每局随机轮转座位，避免「固定先手位」被某个技能长期占住
  const rot = Math.floor(Math.random() * heroIds.length);
  const rotated = heroIds.map((_, i) => heroIds[(i + rot) % heroIds.length]);
  let state = engine.create({ players, trigger, heroes: rotated });
  const seatHero = state.players.map((p) => p.hero);

  let turns = 0;
  let guard = 0;
  let stuck = false;
  while (!state.over && turns < MAX_TURNS && guard < MAX_TURNS * 12) {
    guard += 1;
    const seat = state.turnSeat;
    turns += 1;

    const moteAct = ai.pickAction(state, seat, engine, 'mote');
    if (moteAct) {
      const r = engine.action({ state, seat, action: moteAct });
      if (r && !r.error && r.state) state = r.state;
    }

    let steps = 0;
    while (!state.over && steps < 8) {
      steps += 1;
      const act = ai.pickAction(state, seat, engine, 'turn');
      if (!act) {
        const r = engine.action({ state, seat, action: { type: 'endTurn' } });
        if (!r || r.error || !r.state) { stuck = true; break; }
        state = r.state;
        break;
      }
      const r = engine.action({ state, seat, action: act });
      if (!r || r.error || !r.state) {
        const fb = engine.action({ state, seat, action: { type: 'endTurn' } });
        if (!fb || fb.error || !fb.state) { stuck = true; break; }
        state = fb.state;
        break;
      }
      state = r.state;
      if (act.type === 'endTurn') break;
    }
    if (stuck) break;
  }

  const uses = {};
  state.players.forEach((p) => {
    const used = Math.max(0, (heroDefCap(p.hero) || 0) - p.heroLeft) + (p.heroRoundUsed ? 0 : 0);
    uses[p.hero] = (uses[p.hero] || 0) + used;
  });

  const winners = state.over && Array.isArray(state.over.winnerSeats) ? state.over.winnerSeats : null;
  // 分数与名次（名次并列取平均），用于低方差的辅助指标
  const pts = state.over && Array.isArray(state.over.scores)
    ? state.over.scores.map((x) => x.points || 0)
    : state.players.map(() => 0);
  const order = pts.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
  const rank = new Array(pts.length).fill(0);
  let k = 0;
  while (k < order.length) {
    let j = k;
    while (j + 1 < order.length && order[j + 1].v === order[k].v) j += 1;
    const avg = (k + j) / 2 + 1;             // 1..n
    for (let t = k; t <= j; t += 1) rank[order[t].i] = avg;
    k = j + 1;
  }
  return { over: !!state.over, winners, seatHero, uses, turns, stuck, pts, rank };
}
function heroDefCap(id) {
  const h = HERO_DEFS.find((x) => x.id === id);
  return h ? h.cap : 0;
}

// ---- 跑
const combosList = combos(ALL_IDS, SEATS);
const stat = {};
ALL_IDS.forEach((id) => { stat[id] = { id, assigned: 0, wins: 0, uses: 0, games: 0, contrast: 0, points: 0, rank: 0 }; });
let games = 0;
let overCount = 0;
let stuckCount = 0;
let turnSum = 0;
const t0 = Date.now();

combosList.forEach((combo) => {
  for (let k = 0; k < GAMES; k += 1) {
    const g = playOne(combo, TRIGGER);
    games += 1;
    turnSum += g.turns;
    if (!g.over) { stuckCount += 1; continue; }
    overCount += 1;
    const won = g.seatHero.map((_, seat) => (g.winners && g.winners.indexOf(seat) >= 0
      ? 1 / g.winners.length : 0));
    const total = won.reduce((a, b) => a + b, 0);
    g.seatHero.forEach((hid, seat) => {
      const s = stat[hid];
      if (!s) return;
      s.assigned += 1;
      s.games += 1;
      s.uses += (g.uses[hid] || 0) / Math.max(1, combo.filter((x) => x === hid).length);
      s.wins += won[seat];
      s.points += g.pts[seat] || 0;
      s.rank += g.rank[seat] || 0;
      // 同桌对比：我赢没赢 − 其余三人平均赢没赢。同一局的牌运/场地共同噪声被减掉，
      // 这样量的是「这个技能相对同座对手的强弱」，不会被整局环境一起带偏。
      s.contrast += won[seat] - (total - won[seat]) / (g.seatHero.length - 1);
    });
  }
});

const baseline = 1 / SEATS;
const rows = ALL_IDS.map((id) => {
  const s = stat[id];
  const info = HEROES.find((h) => h.id === id);
  const rate = s.games ? s.wins / s.games : 0;
  const se = s.games ? Math.sqrt(rate * (1 - rate) / s.games) : 0;
  const adj = baseline + (s.games ? s.contrast / s.games : 0);
  return {
    id,
    name: info.name + '·' + info.title,
    cost: info.cost,
    cap: info.cap,
    games: s.games,
    wins: Math.round(s.wins * 10) / 10,
    rate,
    points: s.games ? s.points / s.games : 0,
    rank: s.games ? s.rank / s.games : 0,
    adj,
    adjDev: (adj - baseline) * 100,
    dev: (rate - baseline) * 100,
    se: se * 100,
    usesPerGame: s.games ? s.uses / s.games : 0,
  };
}).sort((a, b) => b.adj - a.adj);

const spread = (rows[0].rate - rows[rows.length - 1].rate) * 100;

if (AS_JSON) {
  console.log(JSON.stringify({
    seats: SEATS, games, trigger: TRIGGER, cap: CAP,
    overRate: overCount / Math.max(1, games), avgTurns: turnSum / Math.max(1, games),
    baseline: baseline * 100, spread,
    adjSpread: (rows.slice().sort((a, b) => b.adj - a.adj)[0].adj
      - rows.slice().sort((a, b) => b.adj - a.adj)[rows.length - 1].adj) * 100,
    rows,
  }, null, 1));
} else {
  console.log(`\n【主公技胜率】${SEATS} 人局 · 每局 ${CAP} 次 · 触发值 ${TRIGGER} · ${games} 局（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
  console.log(`终局率 ${(overCount / Math.max(1, games) * 100).toFixed(1)}%｜均 ${(turnSum / Math.max(1, games)).toFixed(0)} 回合/局｜基线胜率 ${(baseline * 100).toFixed(1)}%\n`);
  console.log('  技能            粮耗  样本  实测胜率  偏离     均名次  均分  发动/局');
  rows.forEach((r) => {
    console.log('  ' + pad(r.name, 16) + pad(String(r.cost), 5)
      + pad(String(r.games), 6) + pad((r.rate * 100).toFixed(1) + '%', 9)
      + pad((r.dev >= 0 ? '+' : '') + r.dev.toFixed(1) + 'pp', 9)
      + pad(r.rank.toFixed(2), 8) + pad(r.points.toFixed(1), 7)
      + r.usesPerGame.toFixed(1));
  });
  const adjSorted = rows.slice().sort((a, b) => b.adj - a.adj);
  const adjSpread = (adjSorted[0].adj - adjSorted[adjSorted.length - 1].adj) * 100;
  console.log(`\n  实测：最高 ${(rows[0].rate * 100).toFixed(1)}%（${rows[0].name}） 最低 ${(rows[rows.length - 1].rate * 100).toFixed(1)}%（${rows[rows.length - 1].name}） 差距 ${spread.toFixed(1)}pp`);
  console.log(`  对比：最高 ${(adjSorted[0].adj * 100).toFixed(1)}%（${adjSorted[0].name}） 最低 ${(adjSorted[adjSorted.length - 1].adj * 100).toFixed(1)}%（${adjSorted[adjSorted.length - 1].name}） 差距 ${adjSpread.toFixed(1)}pp（目标 ≤ 3.0）`);
}

function pad(s, n) {
  // 中文按 2 列宽对齐
  const w = [...String(s)].reduce((a, ch) => a + (/[\u4e00-\u9fa5]/.test(ch) ? 2 : 1), 0);
  let out = String(s);
  for (let i = w; i < n; i += 1) out += ' ';
  return out;
}
