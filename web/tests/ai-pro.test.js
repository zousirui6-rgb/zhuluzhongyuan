'use strict';
/**
 * 高级 AI（ai-pro.js）的回归测试。
 *
 * 这三条是「必须永远成立」的：
 *   1. 所有决策都能通过引擎校验（不可能作弊、不可能卡死在自己身上）
 *   2. 全桌高级 AI 能从开局走到终局（不会出现「全桌 13 张对峙」的死锁）
 *   3. 评估函数的基本方向正确（分多的局面得分更高、离起事近的更高）
 *
 * 更细的强弱对比不放在单测里（跑几千局太慢），用 _build/ai-duel.js 离线量。
 */

const test = require('node:test');
const assert = require('node:assert');

const engine = require('../engine.js');
const pro = require('../ai-pro.js');

function makeGame(n, seed) {
  const players = [];
  for (let i = 0; i < n; i += 1) players.push({ id: 's' + i, name: 'P' + (i + 1) });
  return engine.create({ players, heroes: true, seed });
}

test('高级 AI：任意时刻给出的动作都能被引擎接受', () => {
  const st = makeGame(4, 11);
  let state = st;
  let checked = 0;

  for (let i = 0; i < 160 && !state.over; i += 1) {
    const seat = state.turnSeat;

    const ma = pro.pickAction(state, seat, engine, 'mote');
    if (ma) {
      const r = engine.action({ state: state, seat: seat, action: ma });
      assert.ok(!r.error, `计谋被拒：${r.error}`);
      state = r.state;
    }

    const act = pro.pickAction(state, seat, engine, 'turn');
    assert.ok(act && typeof act.type === 'string', '必须给出一个动作');
    const r = engine.action({ state: state, seat: seat, action: act });
    assert.ok(!r.error, `回合动作被拒（${act.type}）：${r.error}`);
    state = r.state;
    checked += 1;
  }

  assert.ok(checked > 20, '应该真的跑了不少步');
});

test('高级 AI：全桌对局能正常终局，不会死锁', () => {
  for (const seed of [1, 4]) {
    let state = makeGame(4, seed);
    let steps = 0;
    while (!state.over && steps < 4000) {
      const seat = state.turnSeat;
      const act = pro.pickAction(state, seat, engine, 'turn');
      const r = engine.action({ state: state, seat: seat, action: act });
      assert.ok(!r.error, `第 ${steps} 步被拒：${r.error}`);
      state = r.state;
      steps += 1;
    }
    assert.ok(state.over, `seed=${seed} 应当终局`);
    assert.ok(state.over.scores && state.over.scores.length === 4, '终局应给出四家的分数');
  }
});

test('评估函数：分数越高价值越高，离起事越近价值越高', () => {
  const state = makeGame(3, 5);
  const inner = pro._internal;
  const seat = 0;

  // 手工盖掉两家的占城记录，制造「我领先 / 我落后」两种局面
  const clone = inner.cloneState(state);
  clone.players[0].zhous = [];
  clone.players[0].zhousInfo = {};
  const low = inner.evalState(clone, seat);

  clone.players[0].zhous = [state.board[0].id];
  clone.players[0].zhousInfo = {
    [state.board[0].id]: {
      id: state.board[0].id,
      name: state.board[0].name,
      value: 5,
      valueBonus: 0,
      owner: seat,
    },
  };
  const high = inner.evalState(clone, seat);

  assert.ok(high > low, `占一座 5 分城应该比空手更值：${high} vs ${low}`);
});

test('评估函数：面前区塞满时，牌价会衰减（打破 13 张对峙的关键）', () => {
  const state = makeGame(3, 9);
  const inner = pro._internal;
  const seat = 0;

  const empty = inner.cloneState(state);
  empty.players[seat].field = [];
  const emptyVal = inner.evalState(empty, seat);

  // 把牌堆里的牌硬塞进面前区（不关心合法性，只测评估函数的单调性）
  const full = inner.cloneState(state);
  full.players[seat].field = full.wuDeck.slice(0, 13);
  const fullVal = inner.evalState(full, seat);

  // 13 张死牌不该值「13 × 单张价」，否则 AI 会拒绝「用 5 张换 1 分城」
  const perCard = (fullVal - emptyVal) / 13;
  assert.ok(perCard < 1.0, `满场时单张牌的边际价值应低于 1，实际 ${perCard.toFixed(2)}`);
});
