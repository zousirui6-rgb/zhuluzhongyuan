'use strict';
/**
 * 高级 AI vs 基础 AI 对打。
 *
 * 公平性设计：
 *   · 同局混编（4 人局 2 高级 + 2 基础），不是「高级全桌 vs 基础全桌」——
 *     后者测的是两套 AI 的互相配合，不是单兵强弱。
 *   · 每局轮换座位（pro 的位置在 0/1 之间交替），抵消先手优势。
 *   · 并列胜者按 1/n 计（4 人局 2 人并列 → 各 0.5 胜），避免「平局算输」的偏差。
 *
 * 用法：
 *   node _build/ai-duel.js --games=100 --seats=4
 *   node _build/ai-duel.js --games=100 --seats=4 --pro=1   # 4 人局只放 1 个高级
 */

const engine = require('../web/engine.js');
const basic = require('../web/ai.js');
const pro = require('../web/ai-pro.js');

const argv = process.argv.slice(2);
const num = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? Number(hit.split('=')[1]) : dflt;
};
const GAMES = num('games', 100);
const SEATS = num('seats', 4);
// 每局放几个高级 AI（默认一半）
const PRO_COUNT = num('pro', Math.max(1, Math.floor(SEATS / 2)));
const MAX_STEPS = 4000;

function runGame(offset) {
  const players = [];
  for (let i = 0; i < SEATS; i += 1) players.push({ id: 's' + i, name: 'P' + (i + 1) });
  let state = engine.create({ players, heroes: true });

  // pro 座位：从 offset 开始，每隔一个放一个（交错，避免连续座位结盟）
  const proSeats = new Set();
  for (let k = 0; k < PRO_COUNT; k += 1) proSeats.add((offset + k * 2) % SEATS);

  let steps = 0;
  let illegal = 0;
  let timeouts = 0;
  let deadlock = false;

  while (!state.over && steps < MAX_STEPS) {
    const seat = state.turnSeat;
    const ai = proSeats.has(seat) ? pro : basic;

    // 计谋（每回合最多 1 张）
    const ma = ai.pickAction(state, seat, engine, 'mote');
    if (ma) {
      const r = engine.action({ state: state, seat: seat, action: ma });
      if (r && !r.error && r.state) state = r.state;
      else illegal += 1;   // 计谋非法可以忽略，不占行动
    }

    let acts = 0;
    while (!state.over && acts < 8) {
      acts += 1;
      const act = ai.pickAction(state, seat, engine, 'turn');
      steps += 1;
      if (!act) break;
      const r = engine.action({ state: state, seat: seat, action: act });
      if (!r || r.error || !r.state) {
        illegal += 1;
        // 基础 AI 遇到「本回合不能起事 / 不能出牌」这类 debuff 时，会一直给出同一个
        // 非法动作。必须强制结束回合推进局面，否则脚本会在原地空转几千次，
        // 把一次非法放大成几千次，对比结果完全失真。
        const fb = engine.action({ state: state, seat: seat, action: { type: 'endTurn' } });
        if (fb && !fb.error && fb.state) { state = fb.state; break; }
        deadlock = true;
        break;
      }
      state = r.state;
      if (act.type === 'endTurn') break;
    }
    if (steps >= MAX_STEPS) timeouts += 1;
    if (deadlock) break;
  }

  const scores = (state.over && state.over.scores) || [];
  const winners = new Set((state.over && state.over.winnerSeats) || []);
  const share = winners.size ? 1 / winners.size : 0;

  let proWins = 0;
  let proGames = 0;
  let proPoints = 0;
  let basicPoints = 0;
  proSeats.forEach((s) => {
    proGames += 1;
    if (winners.has(s)) proWins += share;
    const row = scores.find((x) => x.seat === s);
    if (row) proPoints += row.points || 0;
  });
  for (let s = 0; s < SEATS; s += 1) {
    if (proSeats.has(s)) continue;
    const row = scores.find((x) => x.seat === s);
    if (row) basicPoints += row.points || 0;
  }

  return {
    over: !!state.over,
    deadlock: deadlock,
    steps,
    illegal,
    proWins,
    proGames,
    proPoints,
    basicPoints,
    basicGames: SEATS - proGames,
    round: state.round || 0,
  };
}

console.log(`高级 AI vs 基础 AI：${GAMES} 局 × ${SEATS} 人（每局 ${PRO_COUNT} 个高级）\n`);

let overCount = 0;
let proWin = 0;
let proGames = 0;
let proPts = 0;
let basicPts = 0;
let illegal = 0;
let totalSteps = 0;
const t0 = Date.now();

for (let i = 0; i < GAMES; i += 1) {
  const r = runGame(i % SEATS);
  overCount += r.over ? 1 : 0;
  proWin += r.proWins;
  proGames += r.proGames;
  proPts += r.proPoints;
  basicPts += r.basicPoints;
  illegal += r.illegal;
  totalSteps += r.steps;
  if ((i + 1) % 20 === 0 || i === GAMES - 1) {
    const wr = (proWin / proGames * 100).toFixed(1);
    console.log(`  已跑 ${i + 1} 局｜高级胜率 ${wr}%｜高级均分 ${(proPts / proGames).toFixed(2)}｜基础均分 ${(basicPts / (proGames / PRO_COUNT * (SEATS - PRO_COUNT))).toFixed(2)}`);
  }
}

const baseline = 1 / SEATS;
const proRate = proWin / proGames;
const se = Math.sqrt(proRate * (1 - proRate) / proGames);
const elapsed = ((Date.now() - t0) / 1000).toFixed(0);

console.log('\n———————— 结果 ————————');
console.log(`  终局率 ${(overCount / GAMES * 100).toFixed(1)}%｜非法动作 ${illegal}｜均步数 ${(totalSteps / GAMES).toFixed(0)}｜耗时 ${elapsed}s`);
console.log(`  高级 AI 胜率 ${(proRate * 100).toFixed(1)}%（理论基线 ${(baseline * 100).toFixed(0)}%，标准误 ±${(se * 100).toFixed(2)}pp）`);
console.log(`  提升 ${((proRate - baseline) * 100).toFixed(1)}pp，约为基线的 ${(proRate / baseline).toFixed(2)} 倍`);
const basicRate = 1 - proRate;   // 混编局里其余都是基础 AI
console.log(`  基础 AI 胜率 ${(basicRate * 100).toFixed(1)}%`);
console.log(`  平均分：高级 ${(proPts / proGames).toFixed(2)} vs 基础 ${(basicPts / (proGames / PRO_COUNT * (SEATS - PRO_COUNT))).toFixed(2)}`);
