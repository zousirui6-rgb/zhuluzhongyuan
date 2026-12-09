'use strict';
/**
 * 计谋卡收益方差实测器（离线，零依赖）
 *
 * 做法：先让 AI 真打若干局，在每个「轮到某人」的瞬间拷一份状态快照；
 * 然后把 36 张计谋逐张塞进快照里那位玩家的手牌，**走真引擎**打出去，
 * 对比前后的资源账，算出这张牌在这个局面下的净收益。
 *
 * 为什么不用「看牌面文字估」：牌面写得像，落到引擎里差很远
 * （弃牌堆空时借尸还魂直接报错、反客为主在对手更穷时是负收益……），
 * 只有真跑一遍才知道。
 *
 * 净收益口径（单位：点，1 点 ≈ 1 粮草）
 *   我方 +  : 粮 1.0 / 手牌 1.5 / 面前区牌 2.0 / 神器 3.0 / 州郡分值 5.0 / 额外行动 4.0
 *   对手 -  : 同上 × 0.8（对手少一点资源，对我方的价值打八折，避免高估「纯破坏」）
 *   状态标记: 见 FLAG_W（skipUprising 这类没法用资源直接读，用一次机会的估值折算）
 *
 * 输出：每张牌的均值 / 标准差 / 变异系数 / 可用率 / 最好最坏，
 *       以及全牌库的横向方差（σ/μ、极差比）。
 *
 * 运行：
 *   node _build/mote-variance.js                 # 默认 3 人局取样
 *   node _build/mote-variance.js 320 4           # 320 个快照，4 人局
 *   node _build/mote-variance.js 320 4 --json    # 只出 JSON
 */

const path = require('path');
const enginePath = (process.argv.find((a) => a.startsWith('--engine=')) || '').split('=')[1];
const engine = require(enginePath ? path.resolve(enginePath) : path.join(__dirname, '..', 'web', 'engine.js'));
const ai = require(path.join(__dirname, '..', 'web', 'ai.js'));

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const nums = argv.filter((a) => !a.startsWith('-')).map(Number).filter(Number.isFinite);
const TARGET_STATES = nums[0] || 260;
const SEATS = nums[1] || 4;
const REPS = Number((argv.find((a) => a.startsWith('--reps=')) || '').split('=')[1]) || 3;

/* ---------------------------------------------------------------- 估值口径 */

const W = {
  grain: 1.0,
  hand: 1.5,
  field: 2.0,
  artifact: 3.0,
  point: 5.0,
  action: 4.0,
  opp: 0.8, // 对手资源折价
};

// 手里一张计谋牌值多少 = 一张计谋打出去的平均收益（自洽不动点）
const MOTE_VALUE = Number((argv.find((a) => a.startsWith('--mote=')) || '=' + 2.6).split('=')[1]) || 2.6;

// 这些效果读不出资源差，用「一次机会」的估值折算。
// 注意符号：debuff 是**削弱**对手，所以记负数（他自己的家底变低了）。
const FLAG_W = {
  skipMote: -2.0,
  skipUprising: -3.0,
  skipChain: -2.0,
  handCap2: -1.5,
  fieldLocked: -3.0,
  revealed: -0.8,
  moteShield: 1.5,
  blockSeat: 2.5,
};

const ptsOf = (p) => (p.zhous || []).reduce((s, zid) => {
  const it = (p.zhousInfo || {})[zid];
  return s + (it ? it.value + (it.valueBonus || 0) : 0);
}, 0);

/** 一个座位「此刻的家底」折算成点 */
function wealth(state, seat) {
  const p = state.players[seat];
  if (!p) return 0;
  // 额外行动 = 本回合多打一手，这一条不能漏，否则「欲擒故纵」会被当纯亏
  const extraActs = Math.max(0, (typeof p.actionsLeft === 'number' ? p.actionsLeft : 1) - 1);
  return (
    (p.grain || 0) * W.grain
    + (p.hand || []).length * W.hand
    + (p.field || []).length * W.field
    + (p.artifacts || 0) * W.artifact
    + ptsOf(p) * W.point
    + extraActs * W.action
    // 起事条件 −1 张：等于省一张面前区牌，但还要真能起事才算数，打六折
    + (p.relaxNext || 0) * W.field * 0.6
  );
}

/** 一次性状态标记（引擎里是字符串数组，如 ['skipUprising']） */
function flagsOf(p) {
  const f = p && p.pendingDebuffs;
  const out = [];
  if (Array.isArray(f)) out.push.apply(out, f);
  else if (f && typeof f === 'object') Object.keys(f).forEach((k) => { if (f[k]) out.push(k); });
  // 手牌被公开（打草惊蛇 / 指桑骂槐）不在 pendingDebuffs 里，单独算
  if (p && p.revealed) out.push('revealed');
  return out;
}

function flagSum(p) {
  return flagsOf(p).reduce((s, k) => s + (FLAG_W[k] || 0), 0);
}

/** 全盘净收益：我方家底 − 对手家底（折价），外加状态标记与中央州郡的增益 */
function score(state, me) {
  let mine = wealth(state, me) + flagSum(state.players[me]);
  let opp = 0;
  state.players.forEach((p, i) => {
    if (i === me || p.out) return;
    opp += wealth(state, i) + flagSum(p);
  });
  // 手中的计谋牌本身也是资产。这里取「一张计谋打出去的平均收益」当常数——
  // 用 1 点会严重低估（会把手牌换计谋的牌算成亏），用平均值则是个自洽的不动点。
  for (const m of state.players[me].moCards || []) mine += MOTE_VALUE;
  // 中央州郡上的标记：隔岸观火的分值 +1（还要占下来，打五折）、空城计的封锁
  (state.board || []).forEach((z) => {
    // 兼容两代字段：v5.12 起是 valueBonusSeat，旧引擎是 bonusGrainSeat
    const mineMark = z.valueBonusSeat === me || z.bonusGrainSeat === me;
    if (z.valueBonus && mineMark) mine += W.point * 0.5 * z.valueBonus;
    if (z.blockSeat === me) mine += FLAG_W.blockSeat * 0.5;
  });
  return mine - opp * W.opp;
}

/* ---------------------------------------------------------------- 取样 */

function clone(s) {
  return JSON.parse(JSON.stringify(s));
}

/** 跑一局 AI 对局，在每个回合开始时回调 */
function playGame(n, trigger, onTurnStart) {
  const players = [];
  for (let i = 0; i < n; i += 1) players.push({ id: 's' + i, name: 'P' + (i + 1) });
  let state = engine.create({ players, trigger });
  let guard = 0;
  while (!state.over && guard < 4000) {
    guard += 1;
    const seat = state.turnSeat;
    if (onTurnStart) onTurnStart(state, seat);

    const ma = ai.pickAction(state, seat, engine, 'mote');
    if (ma) {
      const r = engine.action({ state: state, seat: seat, action: ma });
      if (r && !r.error && r.state) state = r.state;
    }
    let steps = 0;
    while (!state.over && steps < 8) {
      steps += 1;
      const act = ai.pickAction(state, seat, engine, 'turn');
      if (!act) {
        const r = engine.action({ state: state, seat: seat, action: { type: 'endTurn' } });
        if (!r || r.error || !r.state) return state;
        state = r.state;
        break;
      }
      const r = engine.action({ state: state, seat: seat, action: act });
      if (!r || r.error || !r.state) {
        const fb = engine.action({ state: state, seat: seat, action: { type: 'endTurn' } });
        if (fb && !fb.error && fb.state) state = fb.state;
        break;
      }
      state = r.state;
    }
  }
  return state;
}

function sampleStates(want, seats) {
  const out = [];
  let games = 0;
  let tick = 0;
  while (out.length < want && games < 400) {
    games += 1;
    playGame(seats, 7, (state, seat) => {
      if (out.length >= want) return;
      // 已终局 / 该玩家本回合被禁计谋：这种快照里任何计谋都打不出去，
      // 混进来会让每张牌都多出一个 0 分样本
      if (state.over) return;
      const me = state.players[seat];
      if (!me || me.out || me.skipMote) return;
      // 隔一个取一个，别让开局那几个回合扎堆（每局回合数差很多）
      tick += 1;
      if (tick % 2) return;
      out.push({ state: clone(state), seat: seat });
    });
  }
  return out;
}

/* ---------------------------------------------------------------- 逐张评估 */

/** 这张牌在这份快照里的所有「合理打法」 */
function variants(state, seat, no) {
  const me = state.players[seat];
  const others = state.players.map((p, i) => i).filter((i) => i !== seat && !state.players[i].out);
  const board = state.board || [];
  const out = [];

  const seatOne = () => others.forEach((t) => out.push({ targetSeat: t }));
  const seatTwo = () => {
    for (let i = 0; i < others.length; i += 1) {
      for (let j = i + 1; j < others.length; j += 1) out.push({ targetSeats: [others[i], others[j]] });
    }
  };
  const zhou = () => board.forEach((z) => out.push({ zhouId: z.id }));
  const handPairs = (limit) => {
    const h = (me.hand || []).slice(0, limit);
    for (let k = 1; k <= Math.min(limit, h.length); k += 1) out.push({ cardIds: h.slice(0, k).map((c) => c.id) });
  };

  switch (no) {
    case 2: case 3: case 10: case 11: case 12: case 13: case 18:
    case 19: case 22: case 24: case 26: case 27: case 30: case 31:
      seatOne();
      break;
    case 6: case 15: case 28:
      seatOne();
      break;
    case 20: case 33:
      seatTwo();
      break;
    case 9: case 32:
      zhou();
      break;
    case 8:
      if (me.field && me.field.length) out.push({ fieldId: me.field[me.field.length - 1].id });
      out.push({}); // 面前区空时的保底分支
      break;
    case 25: {
      if (me.field && me.field.length && me.hand && me.hand.length) {
        const f = me.field[me.field.length - 1].id;
        me.hand.forEach((c) => out.push({ fieldId: f, cardId: c.id }));
      }
      out.push({}); // 凑不出两张牌时的保底分支
      break;
    }
    case 31:
      seatOne();
      break;
    case 36:
      handPairs(2);
      break;
    case 16: case 21: case 34:
      out.push({});
      break;
    case 17:
      out.push({});
      break;
    default:
      out.push({});
  }
  // 去重（case 31 之类重复 push 了不影响，但清一下更干净）
  const seen = new Set();
  return out.filter((v) => {
    const k = JSON.stringify(v);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** 在一份快照上打一张牌，返回净收益（不可用返回 null）
 *  before 在把牌塞进手牌**之前**取：量的是「手里有这张牌、现在打出去值多少」，
 *  而不是「打掉一张牌亏多少钱」。 */
function payoff(snapshot, seat, no, extra) {
  const s = clone(snapshot);
  const before = score(s, seat);
  const p = s.players[seat];
  const mote = { id: 'mx' + no, no: no, name: '试' + no, text: '' };
  p.moCards = (p.moCards || []).concat([mote]);
  const action = Object.assign({ type: 'playMote', moteId: mote.id, moteNo: no }, extra || {});
  const r = engine.action({ state: s, seat: seat, action: action });
  if (!r || r.error || !r.state) return null;
  return score(r.state, seat) - before;
}

/** 一张牌在一份快照里的期望收益：所有打法里取最大，随机性取平均 */
function evOf(snapshot, seat, no) {
  const vs = variants(snapshot, seat, no);
  if (!vs.length) return { ev: 0, playable: false, best: 0 };
  let best = -Infinity;
  let playable = false;
  for (const v of vs) {
    let sum = 0;
    let ok = 0;
    for (let k = 0; k < REPS; k += 1) {
      const g = payoff(snapshot, seat, no, v);
      if (g === null) continue;
      ok += 1;
      sum += g;
    }
    if (!ok) continue;
    playable = true;
    const ev = sum / ok;
    if (ev > best) best = ev;
  }
  if (!playable) return { ev: 0, playable: false, best: 0 };
  return { ev: best, playable: true, best: best };
}

/* ---------------------------------------------------------------- 统计 */

function stats(list) {
  const n = list.length;
  if (!n) return { n: 0, mean: 0, sd: 0, cv: 0, min: 0, max: 0 };
  const mean = list.reduce((a, b) => a + b, 0) / n;
  const varr = list.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n;
  const sd = Math.sqrt(varr);
  return {
    n,
    mean,
    sd,
    cv: mean > 0 ? sd / Math.abs(mean) : 0,
    min: Math.min.apply(null, list),
    max: Math.max.apply(null, list),
  };
}

/* ---------------------------------------------------------------- 主流程 */

const t0 = Date.now();
const snapshots = sampleStates(TARGET_STATES, SEATS);
if (!asJson) {
  console.log('取样：' + snapshots.length + ' 个回合起点快照（' + SEATS + ' 人局），耗时 ' +
    ((Date.now() - t0) / 1000).toFixed(1) + 's');
  console.log('估值口径：粮 1 / 手牌 1.5 / 面前区 2 / 神器 3 / 分值 5 / 行动 4，对手 ×0.8');
  console.log('');
}

const MOTES = engine._internal.MOTES;
const rows = MOTES.map((m) => {
  const evs = [];
  let live = 0;
  snapshots.forEach((sn) => {
    const r = evOf(sn.state, sn.seat, m.no);
    evs.push(r.ev);
    if (r.playable) live += 1;
  });
  const st = stats(evs);
  return {
    no: m.no,
    name: m.name,
    text: m.text,
    mean: st.mean,
    sd: st.sd,
    cv: st.cv,
    min: st.min,
    max: st.max,
    liveRate: live / snapshots.length,
    evs: evs,
  };
});

const means = rows.map((r) => r.mean);
const lib = stats(means);
const worst = rows.slice().sort((a, b) => a.mean - b.mean)[0];
const bestC = rows.slice().sort((a, b) => b.mean - a.mean)[0];

if (asJson) {
  console.log(JSON.stringify({
    states: snapshots.length,
    seats: SEATS,
    weights: W,
    flagWeights: FLAG_W,
    library: lib,
    spread: { min: worst.mean, minName: worst.name, max: bestC.mean, maxName: bestC.name, ratio: bestC.mean / (worst.mean || 1e-9) },
    cards: rows.map((r) => ({
      no: r.no, name: r.name, mean: +r.mean.toFixed(3), sd: +r.sd.toFixed(3),
      cv: +r.cv.toFixed(3), min: +r.min.toFixed(2), max: +r.max.toFixed(2),
      liveRate: +r.liveRate.toFixed(2),
    })),
  }, null, 2));
  process.exit(0);
}

/* ---- 报表 ---- */
const pad = (s, n) => {
  const str = String(s);
  let w = 0;
  for (const ch of str) w += ch.charCodeAt(0) > 255 ? 2 : 1;
  return str + ' '.repeat(Math.max(0, n - w));
};
const num = (v, digits, width) => pad(v.toFixed(digits), width);

console.log(pad('№', 4) + pad('计谋', 12) + pad('均值', 9) + pad('标准差', 9) +
  pad('CV', 7) + pad('最差', 8) + pad('最好', 8) + pad('可用率', 8));
console.log('-'.repeat(64));
rows.forEach((r) => {
  const flag = r.liveRate < 0.5 ? ' ←常不可用' : r.cv > 1.2 ? ' ←看局面' : '';
  console.log(
    pad(r.no, 4) + pad(r.name, 12) + num(r.mean, 2, 9) + num(r.sd, 2, 9) +
    num(r.cv, 2, 7) + num(r.min, 2, 8) + num(r.max, 2, 8) +
    num(r.liveRate * 100, 0, 6) + '%' + flag
  );
});
console.log('-'.repeat(64));
console.log('牌库均值 ' + lib.mean.toFixed(2) + ' 点，牌间标准差 ' + lib.sd.toFixed(2) +
  '，CV ' + lib.cv.toFixed(3) + '，极差比 ' + (bestC.mean / (worst.mean || 1e-9)).toFixed(2) + '×');
console.log('最弱：' + worst.name + ' ' + worst.mean.toFixed(2) + ' / 最强：' + bestC.name + ' ' + bestC.mean.toFixed(2));
const dead = rows.filter((r) => r.liveRate < 0.5);
if (dead.length) console.log('可用率不足 50% 的牌：' + dead.map((d) => d.name + '(' + Math.round(d.liveRate * 100) + '%)').join('、'));
const swing = rows.filter((r) => r.cv > 1.2).sort((a, b) => b.cv - a.cv);
if (swing.length) console.log('看局面（CV>1.2）的牌：' + swing.slice(0, 10).map((d) => d.name + '(' + d.cv.toFixed(1) + ')').join('、'));
