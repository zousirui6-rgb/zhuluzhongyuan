'use strict';
/**
 * ai-pro 冒烟：全桌跑高级 AI，检查
 *   · 能不能正常终局（不卡死、不超时）
 *   · 非法动作有多少（应该接近 0，全部由候选试算过滤）
 *   · 每步决策耗时（server 每步间隔 900ms，单步 < 100ms 都不影响观感）
 *
 * 用法：node _build/pro-smoke.js [局数=1] [人数=4]
 */

const engine = require('../web/engine.js');
const basic = require('../web/ai.js');
const pro = require('../web/ai-pro.js');

const ARGS = process.argv.slice(2).map(Number);
const GAMES = ARGS[0] || 1;
const SEATS = ARGS[1] || 4;
const MAX_STEPS = 4000;

function runOne(aiMode) {
  const ai = aiMode === 'basic' ? basic : pro;
  const players = [];
  for (let i = 0; i < SEATS; i += 1) players.push({ id: 's' + i, name: 'P' + (i + 1) });
  let state = engine.create({ players, heroes: true });

  let steps = 0;
  let illegal = 0;
  let decisions = 0;
  let decideMs = 0;
  const t0 = Date.now();

  while (!state.over && steps < MAX_STEPS) {
    const seat = state.turnSeat;
    // 计谋：每回合最多 1 张
    let moteDone = false;
    // 主行动：可以连续（额外行动）
    let acts = 0;
    while (!state.over && acts < 8) {
      acts += 1;
      const t = process.hrtime.bigint();
      const act = ai.pickAction(state, seat, engine, 'turn');
      decideMs += Number(process.hrtime.bigint() - t) / 1e6;
      decisions += 1;
      steps += 1;
      if (!act) break;
      const r = engine.action({ state: state, seat: seat, action: act });
      if (!r || r.error || !r.state) { illegal += 1; break; }
      state = r.state;
      if (act.type === 'endTurn') break;
    }

    if (!state.over && !moteDone) {
      const t = process.hrtime.bigint();
      const ma = ai.pickAction(state, seat, engine, 'mote');
      decideMs += Number(process.hrtime.bigint() - t) / 1e6;
      decisions += 1;
      if (ma) {
        const r = engine.action({ state: state, seat: seat, action: ma });
        if (r && !r.error && r.state) state = r.state;
        else illegal += 1;
      }
    }
  }

  return {
    over: !!state.over,
    steps,
    illegal,
    decisions,
    avgMs: decisions ? decideMs / decisions : 0,
    wallMs: Date.now() - t0,
    round: state.round,
    scores: state.over && state.over.scores ? state.over.scores.map((s) => s.points) : null,
  };
}

console.log('ai-pro 冒烟：' + GAMES + ' 局 × ' + SEATS + ' 人（全桌高级 AI）\n');
let overCount = 0;
let totalMs = 0;
let totalIllegal = 0;
let worstMs = 0;
for (let i = 0; i < GAMES; i += 1) {
  const r = runOne('pro');
  overCount += r.over ? 1 : 0;
  totalMs += r.avgMs;
  totalIllegal += r.illegal;
  if (r.avgMs > worstMs) worstMs = r.avgMs;
  console.log('  第 ' + (i + 1) + ' 局：' + (r.over ? '终局' : '未终局')
    + '｜步数 ' + r.steps + '｜大轮 ' + r.round
    + '｜非法 ' + r.illegal + '｜均决策 ' + r.avgMs.toFixed(1) + 'ms'
    + '｜比分 ' + (r.scores ? r.scores.join('/') : '-'));
}
console.log('\n终局率 ' + (overCount / GAMES * 100).toFixed(0) + '%'
  + '｜非法动作 ' + totalIllegal
  + '｜均决策 ' + (totalMs / GAMES).toFixed(1) + 'ms（最慢局 ' + worstMs.toFixed(1) + 'ms）');
