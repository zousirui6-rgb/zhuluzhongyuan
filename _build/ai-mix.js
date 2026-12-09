'use strict';
/**
 * 分层对照：把「回合决策」和「计谋决策」拆开，分别用 basic / pro，
 * 判断高级 AI 到底强在哪一环、弱在哪一环。
 *
 * 四种组合各跑 N 局，全是「2 个测试位 vs 2 个基础位」的混编局：
 *   bb = 回合 basic + 计谋 basic（基准，应≈25%）
 *   tb = 回合 pro   + 计谋 basic
 *   bt = 回合 basic + 计谋 pro
 *   tt = 回合 pro   + 计谋 pro（完整高级 AI）
 *
 * 用法：node _build/ai-mix.js --games=30 --seats=4
 */

const engine = require('../web/engine.js');
const basic = require('../web/ai.js');
const pro = require('../web/ai-pro.js');

const argv = process.argv.slice(2);
const num = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? Number(hit.split('=')[1]) : dflt;
};
const GAMES = num('games', 30);
const SEATS = num('seats', 4);
const MAX_STEPS = 4000;

function picker(turnPro, motePro) {
  return {
    pickAction(st, seat, eng, mode) {
      const wantPro = (mode === 'mote') ? motePro : turnPro;
      return (wantPro ? pro : basic).pickAction(st, seat, eng, mode);
    },
  };
}

function runGame(ai, offset) {
  const players = [];
  for (let i = 0; i < SEATS; i += 1) players.push({ id: 's' + i, name: 'P' + (i + 1) });
  let state = engine.create({ players, heroes: true });

  const testSeats = new Set([offset % SEATS, (offset + 2) % SEATS]);
  let steps = 0;

  while (!state.over && steps < MAX_STEPS) {
    const seat = state.turnSeat;
    const impl = testSeats.has(seat) ? ai : basic;

    const ma = impl.pickAction(state, seat, engine, 'mote');
    if (ma) {
      const r = engine.action({ state: state, seat: seat, action: ma });
      if (r && !r.error && r.state) state = r.state;
    }

    let acts = 0;
    while (!state.over && acts < 8) {
      acts += 1;
      const act = impl.pickAction(state, seat, engine, 'turn');
      steps += 1;
      if (!act) break;
      const r = engine.action({ state: state, seat: seat, action: act });
      if (!r || r.error || !r.state) {
        const fb = engine.action({ state: state, seat: seat, action: { type: 'endTurn' } });
        if (fb && !fb.error && fb.state) { state = fb.state; break; }
        return { over: false, pts: 0, games: 0, win: 0 };
      }
      state = r.state;
      if (act.type === 'endTurn') break;
    }
  }

  const scores = (state.over && state.over.scores) || [];
  const winners = new Set((state.over && state.over.winnerSeats) || []);
  const share = winners.size ? 1 / winners.size : 0;
  let pts = 0;
  let win = 0;
  testSeats.forEach((s) => {
    const row = scores.find((x) => x.seat === s);
    if (row) pts += row.points || 0;
    if (winners.has(s)) win += share;
  });
  return { over: !!state.over, pts: pts, win: win, games: testSeats.size };
}

const CASES = [
  { name: '回合 basic + 计谋 basic', k: 'bb', ai: picker(false, false) },
  { name: '回合 pro   + 计谋 basic', k: 'tb', ai: picker(true, false) },
  { name: '回合 basic + 计谋 pro  ', k: 'bt', ai: picker(false, true) },
  { name: '回合 pro   + 计谋 pro  ', k: 'tt', ai: picker(true, true) },
];

console.log(`分层对照：每组 ${GAMES} 局 × ${SEATS} 人（2 个测试位 vs 2 个基础位）\n`);
CASES.forEach((c) => {
  let pts = 0;
  let games = 0;
  let win = 0;
  let over = 0;
  for (let i = 0; i < GAMES; i += 1) {
    const r = runGame(c.ai, i % SEATS);
    pts += r.pts;
    games += r.games;
    win += r.win;
    over += r.over ? 1 : 0;
  }
  const rate = win / games * 100;
  console.log(`  ${c.name}｜胜率 ${rate.toFixed(1)}%｜均分 ${(pts / games).toFixed(2)}｜终局 ${over}/${GAMES}`);
});
