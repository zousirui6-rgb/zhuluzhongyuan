'use strict';
/**
 * 《逐鹿中原》平衡 / 牌库压力模拟器（离线跑 AI 对局，零依赖）。
 *
 * 用途：改了州郡需求、牌库配比、行动规则之后，用同一把尺子量一量——
 *   · 一局要打多少大轮、能不能正常终局
 *   · 起事成功率、每座城平均要攒几回合
 *   · 「摸不到牌」的空转有多严重（手牌补不满、面前区攒不起来）
 *
 * 运行：
 *   node tests/sim.js                 # 默认 3~6 人各 40 局
 *   node tests/sim.js 3 60            # 3 人 60 局
 *   node tests/sim.js --copies=2      # 武将牌堆翻倍，用来判断「是不是牌不够」
 *   node tests/sim.js --json          # 只输出原始 JSON，便于二次处理
 *
 * 口径说明：AI 与真人共用 engine.action 校验（偷不了牌），但 AI 不是最优解，
 * 所以**绝对轮数只能横向比**，不要拿它当「真人要打多久」的结论。
 */

const engine = require('../engine.js');
const ai = require('../ai.js');

const TYPE_LABEL = { wu: '武', wen: '文', mou: '谋' };
const FACTION_LABEL = { wei: '魏', shu: '蜀', wu: '吴', qun: '群' };

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const copiesArg = argv.find((a) => a.startsWith('--copies='));
const COPIES = copiesArg ? Math.max(1, Number(copiesArg.split('=')[1]) || 1) : 1;
const trigArg = argv.find((a) => a.startsWith('--trigger='));
const FORCE_TRIGGER = trigArg ? Number(trigArg.split('=')[1]) : null;
// --heroes：开启主公技（每人随机分配一个不重复的技能）
const HEROES_ON = argv.includes('--heroes');
const nums = argv.filter((a) => !a.startsWith('-')).map(Number).filter((x) => Number.isFinite(x));

const MAX_TURNS = 4000;

/* ---------------------------------------------------------------- 工具 */

function shuffleInPlace(list) {
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = list[i];
    list[i] = list[j];
    list[j] = t;
  }
  return list;
}

/** 把武将牌堆按 copies 倍复制（id 加后缀保证唯一），用于对照「牌够不够」 */
function multiplyDeck(state, copies) {
  if (copies <= 1) return;
  const base = engine._internal.buildGeneralDeck();
  const extra = [];
  for (let k = 1; k < copies; k += 1) {
    base.forEach((c) => extra.push({ id: c.id + '#' + k, name: c.name, type: c.type, faction: c.faction }));
  }
  state.wuDeck = shuffleInPlace(state.wuDeck.concat(extra));
}

const cardsOf = (state, seat) => (state.players[seat] && state.players[seat].field) || [];

/** 某座位当前分值（与终局计分同口径：占领快照 value + valueBonus） */
function pointsOf(state, seat) {
  const p = state.players[seat];
  if (!p) return 0;
  const info = p.zhousInfo || {};
  return (p.zhous || []).reduce((s, zid) => {
    const it = info[zid];
    return s + (it ? it.value + (it.valueBonus || 0) : 0);
  }, 0);
}

/** 当前分数最高的座位（平分时城多者优先，再平按座位号） */
function leadingSeat(state) {
  let best = -1;
  let bestScore = -1;
  let bestCities = -1;
  state.players.forEach((p, i) => {
    const pts = pointsOf(state, i);
    const cities = (p.zhous || []).length;
    if (pts > bestScore || (pts === bestScore && cities > bestCities)) {
      best = i;
      bestScore = pts;
      bestCities = cities;
    }
  });
  return best;
}

/* ---------------------------------------------------------------- 单局 */

function runGame(n, trigger, copies) {
  const players = [];
  for (let i = 0; i < n; i += 1) players.push({ id: 's' + i, name: 'P' + (i + 1) });
  let state = engine.create({ players, trigger, heroes: HEROES_ON });
  multiplyDeck(state, copies);

  const g = {
    n,
    trigger,
    copies,
    turns: 0,
    round: 0,
    ended: false,
    over: null,
    cities: 0,
    value: 0,
    byAction: { discard: 0, chain: 0, uprising: 0, endTurn: 0, mote: 0, hero: 0, rejection: 0 },
    heroUses: {},            // 每个技能被发动了多少次
    heroSeats: state.players.map((p) => p.hero),  // 座位 → 技能，用于统计技能胜率
    heroRejects: 0,          // 技能被引擎拒绝的次数
    cardsPlayed: 0,
    strongLinks: 0,
    refillShortfall: 0,
    emptyTurns: 0, // 轮到自己时面前区是空的（攒不起兵）
    handShortTurns: 0, // 轮到自己时手牌不足 3 张
    deckDryTurns: 0, // 轮到自己时武将牌堆是空的
    firstUprisingTurn: null,
    fieldSamples: [],
    stuck: false,
    perSeat: players.map(() => ({ cities: 0, points: 0, turns: 0 })),
    stalls: 0, // 连续 6 回合无人拿城的次数
    lastCaptureTurn: 0,
    triggerSeat: null,       // 首个达触发值的座位
    leaderSeatAtTrigger: null, // 触发那一刻的分数领先者
    leaderPointsAtTrigger: 0,
    winnerSeat: null,        // 最终获胜座位（并列时取第一个）
  };

  let guard = 0;
  let triggeredAt = null;
  // 首次达成触发值的瞬间，记录触发者 + 当时的分数领先者（用于统计「追分反转」）
  const noteTrigger = (st, actorSeat) => {
    if (triggeredAt === null && st.finishedRound !== null && st.finishedRound !== undefined) {
      triggeredAt = st.finishedRound;
      g.triggerSeat = actorSeat;
      g.leaderSeatAtTrigger = leadingSeat(st);
      g.leaderPointsAtTrigger = pointsOf(st, g.leaderSeatAtTrigger);
    }
  };

  // 一「回合」= 一位玩家从轮到自己到交出回合。中途的计谋、额外行动都算同一回合。
  while (!state.over && g.turns < MAX_TURNS && guard < MAX_TURNS * 12) {
    guard += 1;
    const seat = state.turnSeat;
    const me = state.players[seat];

    g.turns += 1;
    g.perSeat[seat].turns += 1;
    g.round = state.round || 1;

    // 轮到自己时的体检（动作之前取样）
    if (me.field.length === 0) g.emptyTurns += 1;
    if (me.hand.length < 3) g.handShortTurns += 1;
    if (state.wuDeck.length === 0) g.deckDryTurns += 1;

    // 计谋：每回合最多打 1 张（与服务器 aiStep 同口径）
    const moteAct = ai.pickAction(state, seat, engine, 'mote');
    if (moteAct) {
      const r = engine.action({ state: state, seat: seat, action: moteAct });
      if (r && !r.error && r.state) {
        state = r.state;
        g.byAction.mote += 1;
      } else g.byAction.rejection += 1;
    }

    // 主行动：可以连着做（欲擒故纵会给额外行动），没有可做的就结束回合
    let steps = 0;
    while (!state.over && steps < 8) {
      steps += 1;
      const act = ai.pickAction(state, seat, engine, 'turn');
      if (!act) {
        const r = engine.action({ state: state, seat: seat, action: { type: 'endTurn' } });
        if (!r || r.error || !r.state) {
          g.stuck = true; // 连结束回合都不让 → 引擎卡住
          break;
        }
        state = r.state;
        g.byAction.endTurn += 1;
        const p = state.players[seat];
        g.refillShortfall += Math.max(0, 3 - p.hand.length);
        break;
      }

      const beforeCities = state.players.reduce((s, p) => s + p.zhous.length, 0);
      const fieldBefore = cardsOf(state, seat).length;

      const r = engine.action({ state: state, seat: seat, action: act });
      if (!r || r.error || !r.state) {
        g.byAction.rejection += 1;
        // 计划被拒 → 退化为结束回合，避免死循环
        const fb = engine.action({ state: state, seat: seat, action: { type: 'endTurn' } });
        if (!fb || fb.error || !fb.state) {
          g.stuck = true;
          break;
        }
        state = fb.state;
        g.byAction.endTurn += 1;
        break;
      }

      const hid = state.players[seat] && state.players[seat].hero;
      if (act.type === 'discard') g.byAction.discard += 1;
      else if (act.type === 'useHero') {
        g.byAction.hero += 1;
        if (hid) g.heroUses[hid] = (g.heroUses[hid] || 0) + 1;
      } else if (act.type === 'playChain') {
        // 庞统·连环 挂在连锁上发动，不算独立 action，要单独计一次
        if (act.useHero) {
          g.byAction.hero += 1;
          if (hid) g.heroUses[hid] = (g.heroUses[hid] || 0) + 1;
        }
        g.byAction.chain += 1;
        const list = Array.isArray(act.cards) ? act.cards : act.cardId ? [act] : [];
        g.cardsPlayed += list.length;
        g.strongLinks += list.filter((c) => c && c.strong).length;
      } else if (act.type === 'startUprising') {
        g.byAction.uprising += 1;
        if (g.firstUprisingTurn === null) g.firstUprisingTurn = g.turns;
        g.fieldSamples.push(fieldBefore);
      }

      state = r.state;
      noteTrigger(state, seat);
      const nowCities = state.players.reduce((s, p) => s + p.zhous.length, 0);
      if (nowCities > beforeCities) {
        if (g.turns - g.lastCaptureTurn > 6 * n) g.stalls += 1;
        g.lastCaptureTurn = g.turns;
      }
      if (act.type === 'endTurn') {
        g.byAction.endTurn += 1;
        break;
      }
    }

    if (g.stuck) break;
  }

  g.ended = !!state.over;
  g.over = state.over || null;
  g.round = state.round || 1;
  // 终局原因：靠触发值结束 / 靠牌打完结束 / 卡死
  if (g.ended) {
    if (state.finishedRound !== null && state.finishedRound !== undefined) g.endReason = 'trigger';
    else g.endReason = 'other';
  } else g.endReason = g.stuck ? 'stuck' : 'timeout';
  g.winners = g.over && Array.isArray(g.over.winnerSeats) ? g.over.winnerSeats.length : 0;
  g.winnerSeat = g.over && Array.isArray(g.over.winnerSeats) && g.over.winnerSeats.length
    ? g.over.winnerSeats[0]
    : null;
  // 首达奖励（+3）是否改变了胜负：按「不含 bonus」的口径重排一次，与真实结果比对
  g.bonusDecided = false;
  if (g.over && Array.isArray(g.over.scores) && g.over.scores.length) {
    const pre = g.over.scores.slice().sort((a, b) => (b.basePoints || 0) - (a.basePoints || 0)
      || (b.zhouCount || 0) - (a.zhouCount || 0));
    const top = pre[0];
    const preWinners = pre
      .filter((s) => (s.basePoints || 0) === (top.basePoints || 0) && (s.zhouCount || 0) === (top.zhouCount || 0))
      .map((s) => s.seat)
      .sort((x, y) => x - y);
    const realWinners = (g.over.winnerSeats || []).slice().sort((x, y) => x - y);
    g.bonusDecided = preWinners.join(',') !== realWinners.join(',');
  }
  state.players.forEach((p, i) => {
    g.perSeat[i].cities = p.zhous.length;
    const info = p.zhousInfo || {};
    g.perSeat[i].points = p.zhous.reduce((s, zid) => {
      const it = info[zid];
      return s + (it ? it.value + (it.valueBonus || 0) : 0);
    }, 0);
  });
  // 名将收集：本局每人收到了哪几组（同一组被两个人收算 2 次）
  g.collect = {};
  state.players.forEach((p) => {
    Object.keys(p.collections || {}).forEach((id) => {
      g.collect[id] = (g.collect[id] || 0) + 1;
    });
  });
  g.cities = g.perSeat.reduce((s, p) => s + p.cities, 0);
  g.value = g.perSeat.reduce((s, p) => s + p.points, 0);
  g.avgFieldAtUprising = g.fieldSamples.length
    ? g.fieldSamples.reduce((a, b) => a + b, 0) / g.fieldSamples.length
    : 0;
  delete g.fieldSamples;
  return g;
}

/* ---------------------------------------------------------------- 汇总 */

function pct(x) {
  return (x * 100).toFixed(1) + '%';
}
function avg(list) {
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
}
function f1(x) {
  return (Math.round(x * 10) / 10).toFixed(1);
}
function median(list) {
  if (!list.length) return 0;
  const s = list.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function summarize(games, n) {
  const ended = games.filter((g) => g.ended);
  const rounds = games.map((g) => g.round);
  const turns = games.map((g) => g.turns);
  const upr = games.reduce((s, g) => s + g.byAction.uprising, 0);
  const rounds4Upr = games.reduce((s, g) => s + g.byAction.uprising, 0) / Math.max(1, games.length);
  const reason = { trigger: 0, other: 0, stuck: 0, timeout: 0 };
  games.forEach((g) => {
    reason[g.endReason] = (reason[g.endReason] || 0) + 1;
  });
  const seatMax = games.map((g) => Math.max(...g.perSeat.map((p) => p.cities)));
  const seatMin = games.map((g) => Math.min(...g.perSeat.map((p) => p.cities)));
  // 追分反转：触发那一刻的分数领先者，最终是否被人反超
  const triggered = games.filter((g) => g.leaderSeatAtTrigger !== null && g.ended);
  const reversed = triggered.filter((g) => g.winnerSeat !== null && g.winnerSeat !== g.leaderSeatAtTrigger);
  const triggerSeatWon = triggered.filter((g) => g.winnerSeat !== null && g.winnerSeat === g.triggerSeat);

  // 技能统计：分配到的人次 / 赢的局数 / 发动次数
  // 基线胜率 = 1/n（拿到任何技能都该接近这个数），明显偏离说明强度失衡
  const heroStat = {};
  const touch = (hid) => {
    if (!heroStat[hid]) heroStat[hid] = { assigned: 0, wins: 0, uses: 0 };
    return heroStat[hid];
  };
  games.forEach((g) => {
    (g.heroSeats || []).forEach((hid, seat) => {
      if (!hid) return;
      const s = touch(hid);
      s.assigned += 1;
      if (g.winnerSeat === seat) s.wins += 1;
    });
    Object.entries(g.heroUses || {}).forEach(([hid, k]) => { touch(hid).uses += k; });
  });
  Object.keys(heroStat).forEach((hid) => {
    const s = heroStat[hid];
    s.winRate = s.assigned ? s.wins / s.assigned : 0;
    s.usesPerGame = s.assigned ? s.uses / s.assigned : 0;
  });

  // 名将收集：有收集的局占比 + 每组出现次数
  const collectById = {};
  let gamesWithCollect = 0;
  let collectTotal = 0;
  games.forEach((g) => {
    const ids = Object.keys(g.collect || {});
    if (ids.length) gamesWithCollect += 1;
    ids.forEach((id) => {
      collectById[id] = (collectById[id] || 0) + 1;
      collectTotal += 1;
    });
  });

  return {
    n,
    games: games.length,
    endRate: ended.length / games.length,
    reason,
    roundsAvg: avg(rounds),
    roundsMed: median(rounds),
    roundsMax: Math.max(...rounds),
    turnsAvg: avg(turns),
    citiesAvg: avg(games.map((g) => g.cities)),
    valueAvg: avg(games.map((g) => g.value)),
    uprisingPerGame: rounds4Upr,
    turnsPerUprising: upr ? avg(turns) / (upr / games.length) : 0,
    fieldAtUprising: avg(games.filter((g) => g.avgFieldAtUprising).map((g) => g.avgFieldAtUprising)),
    emptyTurnRate: avg(games.map((g) => g.emptyTurns / g.turns)),
    handShortRate: avg(games.map((g) => g.handShortTurns / g.turns)),
    deckDryRate: avg(games.map((g) => g.deckDryTurns / g.turns)),
    refillShortPerGame: avg(games.map((g) => g.refillShortfall)),
    discardPerGame: avg(games.map((g) => g.byAction.discard)),
    chainPerGame: avg(games.map((g) => g.byAction.chain)),
    motePerGame: avg(games.map((g) => g.byAction.mote)),
    rejectionPerGame: avg(games.map((g) => g.byAction.rejection)),
    cardsPerChain: avg(games.map((g) => (g.byAction.chain ? g.cardsPlayed / g.byAction.chain : 0))),
    strongPerGame: avg(games.map((g) => g.strongLinks)),
    firstUprisingRound: avg(
      games.filter((g) => g.firstUprisingTurn !== null).map((g) => Math.ceil(g.firstUprisingTurn / g.n))
    ),
    leaderCities: avg(seatMax),
    lastCities: avg(seatMin),
    triggerCount: triggered.length,
    reversedRate: triggered.length ? reversed.length / triggered.length : 0,
    triggerSeatWinRate: triggered.length ? triggerSeatWon.length / triggered.length : 0,
    bonusDecidedRate: games.length ? games.filter((g) => g.bonusDecided).length / games.length : 0,
    heroStat: heroStat,
    heroPerGame: avg(games.map((g) => g.byAction.hero || 0)),
    collect: {
      gamesWithAny: games.length ? gamesWithCollect / games.length : 0,
      perGame: games.length ? collectTotal / games.length : 0,
      byId: collectById,
    },
  };
}

/* ---------------------------------------------------------------- 手牌连锁率（静态） */

/**
 * 从给定配比的牌堆里随机摸 3 张（不放回），统计能自然连锁的概率。
 * 自然连锁 = 两张牌 势力相同 且 类型相同（同一格）。
 * 用来回答「加牌能不能救连锁」——加牌只改变格子密度，改判定才是量级变化。
 */
const CIVIL_COMPS = [
  { label: '现状 108 张（武13/文7/谋7 每势力）', wu: 13, wen: 7, mou: 7 },
  { label: '旧版 80 张（武10/文5/谋5）', wu: 10, wen: 5, mou: 5 },
  { label: '牌堆翻倍（216 张）', wu: 26, wen: 14, mou: 14 },
];

function chainStats(comp, samples) {
  const cells = [];
  ['wu', 'wen', 'mou'].forEach((type) => {
    ['wei', 'shu', 'wu', 'qun'].forEach((faction) => {
      cells.push({ type, faction, n: comp[type] });
    });
  });
  const deck = [];
  cells.forEach((c) => {
    for (let i = 0; i < c.n; i += 1) deck.push(c);
  });
  let pairSameCell = 0;
  let pairSameType = 0;
  let pairSameFaction = 0;
  let pairEither = 0;
  let maxCellSum = 0;
  for (let t = 0; t < samples; t += 1) {
    const a = Math.floor(Math.random() * deck.length);
    let b = Math.floor(Math.random() * deck.length);
    let c = Math.floor(Math.random() * deck.length);
    while (b === a) b = Math.floor(Math.random() * deck.length);
    while (c === a || c === b) c = Math.floor(Math.random() * deck.length);
    const hand = [deck[a], deck[b], deck[c]];
    const key = (x) => x.faction + '|' + x.type;
    let best = 1;
    hand.forEach((x) => {
      const same = hand.filter((y) => key(y) === key(x)).length;
      if (same > best) best = same;
    });
    if (best >= 2) pairSameCell += 1;
    maxCellSum += best;
    // 只要求同类型 / 只要求同势力
    const typeSame =
      hand[0].type === hand[1].type || hand[1].type === hand[2].type || hand[0].type === hand[2].type;
    const facSame =
      hand[0].faction === hand[1].faction ||
      hand[1].faction === hand[2].faction ||
      hand[0].faction === hand[2].faction;
    if (typeSame) pairSameType += 1;
    if (facSame) pairSameFaction += 1;
    if (typeSame || facSame) pairEither += 1;
  }
  return {
    size: deck.length,
    chainRate: pairSameCell / samples,
    avgMax: maxCellSum / samples,
    typeRate: pairSameType / samples,
    factionRate: pairSameFaction / samples,
    eitherRate: pairEither / samples, // 同势力 或 同类型（v5.4 半连锁）
  };
}

/* ---------------------------------------------------------------- 需求侧核算 */

function demandTable() {
  const zs = engine._internal.ZHOUS;
  const byType = { wu: 0, wen: 0, mou: 0 };
  const byFaction = { wei: 0, shu: 0, wu: 0, qun: 0 };
  const byValue = {};
  zs.forEach((z) => {
    (z.need || []).forEach((a) => {
      if (a.kind === 'any' && a.type) byType[a.type] = (byType[a.type] || 0) + a.count;
      if (a.kind === 'faction') byFaction[a.faction] = (byFaction[a.faction] || 0) + a.count;
    });
    byValue[z.value] = byValue[z.value] || { cities: 0, cards: 0 };
    byValue[z.value].cities += 1;
    byValue[z.value].cards += (z.need || []).reduce((s, a) => s + a.count, 0);
  });
  return { byType, byFaction, byValue, cities: zs.length };
}

/* ---------------------------------------------------------------- 主流程 */

function main() {
  const sizes = nums.length ? [nums[0]] : [3, 4, 5, 6];
  const rounds = nums.length > 1 ? nums[1] : 40;

  const report = {
    copies: COPIES,
    demand: demandTable(),
    arms: [],
  };
  report.hands = CIVIL_COMPS.map((c) => ({ label: c.label, ...chainStats(c, 60000) }));

  // --hands：只跑静态手牌分析，不打对局（秒出）
  if (argv.includes('--hands')) {
    if (asJson) {
      console.log(JSON.stringify(report.hands, null, 2));
      return;
    }
    console.log('\n【手牌能不能连起来】随机摸 3 张：');
    report.hands.forEach((h) => {
      console.log(
        '  ' + h.label + '（' + h.size + ' 张）：全连锁（同势力+同类型）' + pct(h.chainRate) +
          '｜半连锁（同势力或同类型）' + pct(h.eitherRate) +
          '｜只同类型 ' + pct(h.typeRate) + '｜只同势力 ' + pct(h.factionRate)
      );
    });
    console.log('');
    return;
  }

  sizes.forEach((n) => {
    const trigger = FORCE_TRIGGER || 7; // v5.4：触发值与人数解耦，模拟默认 7
    const games = [];
    for (let i = 0; i < rounds; i += 1) {
      games.push(runGame(n, trigger, COPIES));
    }
    const s = summarize(games, n);
    s.trigger = trigger;
    report.arms.push(s);
  });

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const d = report.demand;
  console.log('\n===== 牌库压力模拟（武将牌堆 ×' + COPIES + '，每组 ' + rounds + ' 局）=====');
  console.log('\n【州郡需求总量】共 ' + d.cities + ' 座城');
  console.log('  按类型：' + Object.keys(d.byType).map((k) => TYPE_LABEL[k] + ' ' + d.byType[k]).join('　'));
  console.log('  按势力：' + Object.keys(d.byFaction).map((k) => FACTION_LABEL[k] + ' ' + d.byFaction[k]).join('　'));
  console.log(
    '  按分值：' +
      Object.keys(d.byValue)
        .sort()
        .map((v) => v + '分城 ' + d.byValue[v].cities + ' 座/共 ' + d.byValue[v].cards + ' 张')
        .join('　')
  );

  console.log('\n【手牌能不能连起来】随机摸 3 张：');
  report.hands.forEach((h) => {
    console.log(
      '  ' +
        h.label +
        '（' +
        h.size +
        ' 张）：全连锁（同势力+同类型）' +
        pct(h.chainRate) +
        '｜半连锁（同势力或同类型）' +
        pct(h.eitherRate) +
        '｜只同类型 ' +
        pct(h.typeRate) +
        '｜只同势力 ' +
        pct(h.factionRate)
    );
  });

  console.log('\n【对局】');
  const head = ['人数', '触发值', '终局率', '大轮均值', '大轮中位', '回合均值', '占城/局', '得分/局', '首位城数', '末位城数'];  console.log('  ' + head.join(' | '));
  report.arms.forEach((a) => {
    console.log(
      '  ' +
        [
          a.n + ' 人',
          a.trigger,
          pct(a.endRate),
          f1(a.roundsAvg),
          f1(a.roundsMed),
          f1(a.turnsAvg),
          f1(a.citiesAvg),
          f1(a.valueAvg),
          f1(a.leaderCities),
          f1(a.lastCities),
        ].join(' | ')
    );
  });
  const anyReason = report.arms.some((a) => a.reason.trigger + a.reason.other + a.reason.stuck + a.reason.timeout > 0);
  if (anyReason) {
    console.log(
      '  终局原因：' +
        report.arms
          .map(
            (a) =>
              a.n +
              '人 ' +
              ['trigger', 'other', 'stuck', 'timeout']
                .filter((k) => a.reason[k])
                .map((k) => ({ trigger: '触发值', other: '其他', stuck: '卡死', timeout: '超时' })[k] + ' ' + a.reason[k])
                .join('/')
          )
          .join('　')
    );
  }

  console.log('\n【名将收集】每组每局最多发一次，次数按「人次」累计：');
  const COLL = engine._internal.COLLECTIONS || [];
  report.arms.forEach((a) => {
    console.log(
      '  ' + a.n + ' 人：有收集的局 ' + pct(a.collect.gamesWithAny)
        + '｜均摊 ' + f1(a.collect.perGame) + ' 组/局'
    );
    console.log(
      '    ' + COLL.map((c) => c.short + ' ' + (a.collect.byId[c.id] || 0)).join('｜')
    );
  });

  console.log('\n【饥饿度：牌够不够】');
  const head2 = ['人数', '空面前区', '手牌不足3', '牌堆见底', '补牌欠张/局', '弃牌换粮/局', '连锁/局', '计谋/局'];
  console.log('  ' + head2.join(' | '));
  report.arms.forEach((a) => {
    console.log(
      '  ' +
        [
          a.n + ' 人',
          pct(a.emptyTurnRate),
          pct(a.handShortRate),
          pct(a.deckDryRate),
          f1(a.refillShortPerGame),
          f1(a.discardPerGame),
          f1(a.chainPerGame),
          f1(a.motePerGame),
        ].join(' | ')
    );
  });

  console.log('\n【效率】攒牌与出牌节奏：');  report.arms.forEach((a) => {
    console.log(
      '  ' +
        a.n +
        ' 人：每 ' +
        f1(a.turnsPerUprising) +
        ' 回合起事一次｜起事时面前区约 ' +
        f1(a.fieldAtUprising) +
        ' 张｜每次连锁平均出 ' +
        f1(a.cardsPerChain) +
        ' 张｜强连锁 ' +
        f1(a.strongPerGame) +
        ' 次/局｜起事 ' +
        f1(a.uprisingPerGame) +
        ' 次/局'
    );
  });

  console.log('\n【追分轮效果】触发那一刻的分数领先者，最终被反超的比例：');
  report.arms.forEach((a) => {
    console.log(
      '  ' +
        a.n +
        ' 人：触发局 ' +
        a.triggerCount +
        ' ｜触发者最终夺冠 ' +
        pct(a.triggerSeatWinRate) +
        ' ｜领先者被反超 ' +
        pct(a.reversedRate) +
        ' ｜首达奖励改写胜负 ' +
        pct(a.bonusDecidedRate)
    );
  });

  // 技能统计：只在该臂开启技能时才有数据
  const withHero = report.arms.filter((a) => a.heroStat && Object.keys(a.heroStat).length > 0);
  if (withHero.length > 0) {
    console.log('\n【主公技】胜率基线 = 1/人数；明显高于基线的技能偏强');
    withHero.forEach((a) => {
      const base = 1 / a.n;
      console.log('  —— ' + a.n + ' 人局（基线胜率 ' + pct(base) + '，技能发动 ' + f1(a.heroPerGame) + ' 次/局）');
      const rows = Object.entries(a.heroStat)
        .map(([hid, s]) => ({ hid, ...s }))
        .sort((x, y) => y.winRate - x.winRate);
      rows.forEach((s) => {
        const def = (engine._internal.HEROES || []).find((h) => h.id === s.hid) || { name: s.hid, title: '' };
        const delta = s.winRate - base;
        const flag = delta > 0.08 ? ' ←偏强' : (delta < -0.08 ? ' ←偏弱' : '');
        console.log(
          '    ' + (def.name + '·' + def.title).padEnd(12, ' ') +
          ' 分配 ' + String(s.assigned).padStart(4) +
          ' ｜胜率 ' + pct(s.winRate) +
          ' ｜发动 ' + f1(s.usesPerGame) + ' 次/局' + flag
        );
      });
    });
  }
  console.log('');
}

main();
