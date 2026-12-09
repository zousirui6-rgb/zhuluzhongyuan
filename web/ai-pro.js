'use strict';
/**
 * 《逐鹿中原》高级 AI（ai-pro）
 *
 * 与 ai.js（基础 AI）的根本区别：
 *   · ai.js = 一条条「如果…就…」的局部规则，看到什么打什么，不知道一步之后局面变好还是变坏
 *   · ai-pro = 一个**全局评估函数** + **1-ply 搜索**：每个候选动作都在克隆出来的局面上真执行一次，
 *     用同一个尺子量执行前后的局面价值，取增益最大的那个。规则只用来「生成候选」，不用来拍板。
 *
 * 三条不可越界的底线（与基础 AI 相同）：
 *   1. 不偷看：只读 state 里的公开信息（面前区、粮草、神器、城、手牌**数量**），
 *      自己的手牌才读内容。评估函数里没有任何一处读对手 hand 的牌面。
 *   2. 不越权：所有动作都交给 engine.action 校验，非法就跳过该候选。
 *   3. 不卡死：任何异常都兜住，最后一定能给出一个合法动作（最差是 endTurn）。
 *
 * 对外接口与 ai.js 完全一致：pickAction(state, seat, engine, mode)。
 * 'turn' 选本回合动作，'mote' 选一张现在值得打的计谋（可返回 null）。
 */

const base = require('./ai.js');
const engineMod = require('./engine.js');

const evaluateNeed = base._internal.evaluateNeed;
const HEROES = engineMod._internal.HEROES;

const FIELD_LIMIT = 13;
const LINK_UPRISING_COST = 2;

// ---------------------------------------------------------------- 评估函数
//
// 所有数值都换算成「评估单位」：1 分 = 10 单位，1 神器 ≈ 2.6 分 = 26 单位。
// 这个比例来自 v5.13 的计谋定价（粮 1 / 手牌 1.5 / 面前区 2 / 神器 3 / 州郡分 5）。

/**
 * 距离起事还差 n 张时，这座城的「期望得分」折扣。
 * 差 0 张 = 这回合就能拿；差 1 张 = 下回合大概率能拿；差 3 张以上基本是画饼。
 * 指数衰减而不是线性，是因为每多差一张，凑齐的难度是成倍上升的（牌是抽的，不是选的）。
 */
const MISS_DECAY = [1, 0.55, 0.28, 0.12, 0.04];

/** 已占领州郡的分值（与终局计分同口径：含占领时的 bonus 快照） */
function pointsOf(st, seat) {
  const p = st.players[seat];
  if (!p) return 0;
  const info = p.zhousInfo || {};
  return (p.zhous || []).reduce((s, zid) => {
    const it = info[zid];
    if (it) return s + it.value + (it.valueBonus || 0);
    const z = (st.board || []).find((b) => b.id === zid);
    return s + (z ? z.value + (z.valueBonus || 0) : 0);
  }, 0);
}

/**
 * 粮草的价值是凹的：0 粮会卡死（连锁起事、技能、计谋全打不出），
 * 但第 8 粮和第 9 粮几乎没有区别。所以用 sqrt + 断粮惩罚。
 */
function grainValue(g) {
  const n = Math.max(0, g || 0);
  // 断粮惩罚只在「真的 0 粮」时给。写成 n < 2 会让 g=1→2 的价值反而下降 5.8，
  // AI 于是把所有「+1 粮」的计谋和技能都判成大亏（实测这是计谋使用率只有 1/10 的元凶）。
  return 3.0 * Math.sqrt(n) + (n === 0 ? 8 : 0);
}

/** 名将收集：已进名册的人头 + 已收齐的组（每齐一组 +1 神器，已在 artifacts 里体现，这里只补一点情绪价值） */
function collectValue(p) {
  const seen = Array.isArray(p.collectionSeen) ? p.collectionSeen.length : 0;
  const done = Object.keys(p.collections || {}).length;
  return seen * 1.5 + done * 12;
}

/**
 * 局面价值（从 seat 的视角）。只读公开信息。
 *
 * 结构：
 *   硬资产（分、神器、粮、手牌、计谋） + 潜力（面前区离哪座城最近） + 名将
 *   − 最强对手的硬资产 × 威胁系数
 */
function evalState(st, seat) {
  const p = st.players[seat];
  if (!p) return -1e9;

  const arts = p.artifacts || 0;
  const pts = pointsOf(st, seat);

  // 1 分 = 12 单位：比「牌面价值」高，因为城是唯一能变成终局分数的东西，
  // 牌只是通往城的路上消耗掉的原料。城里还藏着触发值进度，所以另有每城 +3。
  let s = pts * 12;
  s += arts * 26;
  s += grainValue(p.grain);
  // 牌价 = 1.5（约 0.12 分）。定这个数的依据是「行为要都能解释得通」：
  //   · 打一张牌进面前区：-1.5 +1.5 + 潜力提升 → 小幅正收益（会做）
  //   · 起事 5 张换 1 分城：-7.5 +12 +3(城数) → 正（会做）
  //   · 摸 3 弃 1 的计谋：+4.5 -1.5 -1.5 → 正（会打）
  //   · 弃 1 张换 1 粮：-1.5 + 0.8 → 负（不乱弃）
  // 计谋牌与手牌同价：它终究只是「一张待兑现的牌」，效果价值由局面变化体现，
  // 不能把 v5.13 的 2.6 点效果价直接加在牌面上（那样所有计谋都会判成亏）。
  s += (p.hand || []).length * 1.5;
  // 计谋牌几乎是「免费」的：不打就永远是废纸，手牌也没有上限。
  // 所以只给 0.5 的持仓成本——足够阻止「为了打而打」，又不会把
  // 「摸 2 张 / 抢 1 牌」这种正收益的牌算成亏。
  s += (p.moCards || []).length * 0.5;
  s += (p.zhous || []).length * 3;   // 城数本身（触发值进度、防守纵深）
  s += collectValue(p);

  // ---- 潜力：面前区能兑现成哪座城 ----
  const board = st.board || [];
  const field = p.field || [];
  const vals = [];
  for (let i = 0; i < board.length; i += 1) {
    const z = board[i];
    if (z.blockSeat !== undefined && z.blockSeat !== null && z.blockSeat !== seat) continue;
    if ((z.lockedBy || []).indexOf(seat) >= 0) continue;
    const ev = evaluateNeed(field, z, arts);
    // 有一枚神器就能顶一张：缺口 1 张时实际等于「现在可打」
    const miss = arts > 0 ? Math.max(0, ev.missing - 1) : ev.missing;
    vals.push((z.value + (z.valueBonus || 0)) * MISS_DECAY[Math.min(miss, MISS_DECAY.length - 1)]);
  }
  vals.sort((a, b) => b - a);
  // 聚焦主攻城：第二、第三座只作参考。权重太平均会让 AI 每回合换目标，
  // 牌被打散到三座城上，最后一城也凑不齐（实测这是输给基础 AI 的主因）。
  const potential = (vals[0] || 0) + (vals[1] || 0) * 0.28 + (vals[2] || 0) * 0.1;

  // 终局阶段：潜力要打折——只剩最后一轮，凑不齐就是凑不齐
  let potScale = 0.85;
  if (st.finishedRound !== null && st.finishedRound !== undefined) {
    potScale = (st.graceLeft === 0) ? 0.05 : 0.28;
  }
  s += potential * potScale;
  // 面前区的边际价值随张数衰减：位置快满时，再攒一张牌根本没有出手机会，
  // 它就是死资产。这条是打破「全桌 13 张对峙」僵局的关键——
  // 满场时牌价≈0，AI 才会愿意「用 4 张死牌换 1 分城」（顺手腾出位置）。
  const fill = Math.min(1, field.length / FIELD_LIMIT);
  s += field.length * 1.5 * (1 - 0.9 * fill * fill);

  // ---- 首达奖励：再拿 1 城就到触发值，且还没人触发过 ----
  if (st.firstToTrigger === null || st.firstToTrigger === undefined) {
    // 再拿 1 城就触发：+3 分首达奖励，还决定「谁来定终局节奏」，值 3.5 分以上
    if ((p.zhous || []).length === (st.trigger || 99) - 1) s += 38;
  }

  // ---- 对手：只压最强者，不求和（6 人局求和会让 AI 过度保守） ----
  const lateGame = (st.finishedRound !== null && st.finishedRound !== undefined && st.graceLeft === 0);
  let threat = 0;
  st.players.forEach((q, i) => {
    if (i === seat || q.out) return;
    let v = pointsOf(st, i) * 12 + (q.artifacts || 0) * 26 + (q.zhous || []).length * 3;
    v += (q.hand || []).length * 1.5 + (q.field || []).length * 1.5;
    if (v > threat) threat = v;
  });
  // 胜负是按排名算的，不是按绝对分。所以对手资产要按接近零和的系数扣：
  // 0.42 时 AI 稳拿第二三名（均分只差 1.9，胜率却差 3 倍），
  // 提高到 0.78 才会真正去「压住领先者、抢第一」。
  s -= threat * (lateGame ? 0.95 : 0.78);

  return s;
}

// ---------------------------------------------------------------- 克隆

/**
 * 克隆一份局面用于试算。
 * 状态里的 log 可能有几百条，是最大的序列化负担，而 AI 决策完全不需要它——
 * 临时摘掉再克隆，单次能从 ~1.2ms 降到 ~0.2ms（候选几十个时差一个数量级）。
 */
function cloneState(st) {
  const saved = st.log;
  st.log = [];
  let copy;
  try {
    copy = structuredClone(st);
  } finally {
    st.log = saved;
  }
  copy.log = [];
  return copy;
}

// ---------------------------------------------------------------- 候选生成

/** 面前区还剩几个位置（回末上限 13；回合内可以超，但 AI 不主动超） */
function fieldRoom(p) {
  return Math.max(0, FIELD_LIMIT - (p.field || []).length);
}

/**
 * 当前最该打的那座城：城分 × 缺口折扣 最高的一个。
 * 只服务一座城，而不是把所有城加权——早期版本对每座城都计分，结果牌被打散到
 * 3–4 座城上，每座都差 1–2 张，反而是「专打一座、拿完再换」的基础 AI 更快。
 */
function targetZhou(st, seat) {
  const p = st.players[seat];
  const arts = p.artifacts || 0;
  let best = null;
  let bestScore = -1;
  (st.board || []).forEach((z) => {
    if (z.blockSeat !== undefined && z.blockSeat !== null && z.blockSeat !== seat) return;
    if ((z.lockedBy || []).indexOf(seat) >= 0) return;
    const ev = evaluateNeed(p.field, z, arts);
    const miss = arts > 0 ? Math.max(0, ev.missing - 1) : ev.missing;
    const score = (z.value + (z.valueBonus || 0)) * MISS_DECAY[Math.min(miss, 4)];
    if (score > bestScore) {
      bestScore = score;
      best = { z: z, missing: miss };
    }
  });
  return best;
}

/** 这张牌对「当前目标城」有多有用（也用于挑最该弃的牌） */
function cardUsefulness(st, seat, c) {
  const p = st.players[seat];
  const target = targetZhou(st, seat);
  let s = 0;
  if (target) {
    const atoms = Array.isArray(target.z.need) ? target.z.need : [];
    atoms.forEach((a) => {
      if (a.kind === 'any' && (!a.type || a.type === c.type)) s += 2.6;
      if (a.kind === 'faction' && a.faction === c.faction) s += 3.2;
      if (a.kind === 'sameFaction' || a.kind === 'distinctFaction') s += 1.0;
    });
    s += (target.z.value || 0) * MISS_DECAY[Math.min(target.missing, 4)] * 0.3;
  }
  // 手牌里同组越多，越可能是连锁原料
  const same = (p.hand || []).filter((x) => x.id !== c.id && x.faction === c.faction && x.type === c.type).length;
  s += same * 1.6;
  return s;
}

/** 按有用性从低到高排手牌 */
function worstHand(st, seat, n) {
  const p = st.players[seat];
  return (p.hand || []).slice()
    .sort((a, b) => cardUsefulness(st, seat, a) - cardUsefulness(st, seat, b))
    .slice(0, n);
}

/** 庞统·连环：这一手是不是自然连锁、粮够不够 */
function pangtongReady(p, cards) {
  if (p.hero !== 'pangtong' || (p.heroLeft || 0) <= 0) return false;
  const def = HEROES.find((h) => h.id === 'pangtong');
  if (!def || (p.grain || 0) < def.cost) return false;
  return cards.length >= 2 && cards[0].faction === cards[1].faction && cards[0].type === cards[1].type;
}

/**
 * 生成连锁候选。
 * 只生成「有意义的」组合，不做全枚举（10 张手牌的 2^10 子集跑不完也没必要）：
 *   · 同势力同类型的组，取 3 / 2 张（有奖励、可完美连锁）
 *   · 同势力的 3 张（半连锁，铺场面）
 *   · 同类型的 3 张（同理）
 *   · 单张：只取对目标城最有用的 3 张
 */
function chainCandidates(st, seat) {
  const p = st.players[seat];
  const hand = p.hand || [];
  const room = fieldRoom(p);
  const out = [];
  const seen = new Set();

  const push = (cards) => {
    if (!cards || cards.length < 2 || cards.length > room) return;
    const key = cards.map((c) => c.id).sort().join('|');
    if (seen.has(key)) return;
    seen.add(key);
    const act = { type: 'playChain', cards: cards.map((c) => ({ cardId: c.id })) };
    if (pangtongReady(p, cards)) act.useHero = true;
    out.push(act);
  };

  // 同势力 + 同类型
  const byFull = new Map();
  hand.forEach((c) => {
    const k = c.faction + '|' + c.type;
    if (!byFull.has(k)) byFull.set(k, []);
    byFull.get(k).push(c);
  });
  byFull.forEach((list) => {
    if (list.length >= 3) push(list.slice(0, 3));
    if (list.length >= 2) push(list.slice(0, 2));
  });

  // 半连锁（同势力不同类型 / 同类型不同势力）：零奖励，但**一次行动铺 2–3 张**。
  // 这一点是高级 AI 早期输给基础 AI 的主因——只打 1 张的话，攒满 7 张要 7 个回合，
  // 而基础 AI 两回合铺 4 张，节奏差一倍，城数直接差 2–3 座。
  // 只取每组最长的一串，不做组合枚举（否则候选爆炸，收益也重复）。
  const byFaction = new Map();
  hand.forEach((c) => {
    if (!byFaction.has(c.faction)) byFaction.set(c.faction, []);
    byFaction.get(c.faction).push(c);
  });
  byFaction.forEach((list) => {
    const sameTypePairs = list.filter((c, i) => list.findIndex((x) => x.type === c.type) !== i);
    if (list.length >= 3) push(list.slice(0, 3));
    else if (list.length === 2 && !sameTypePairs.length) push(list.slice(0, 2));
  });

  const byType = new Map();
  hand.forEach((c) => {
    if (!byType.has(c.type)) byType.set(c.type, []);
    byType.get(c.type).push(c);
  });
  byType.forEach((list) => {
    const sameFactionPairs = list.filter((c, i) => list.findIndex((x) => x.faction === c.faction) !== i);
    if (list.length >= 3) push(list.slice(0, 3));
    else if (list.length === 2 && !sameFactionPairs.length) push(list.slice(0, 2));
  });

  // 单张：只留最有用的 3 张（单张连锁没有奖励，纯粹是往面前区铺料）
  if (room > 0) {
    hand.slice()
      .sort((a, b) => cardUsefulness(st, seat, b) - cardUsefulness(st, seat, a))
      .slice(0, 3)
      .forEach((c) => out.push({ type: 'playChain', cards: [{ cardId: c.id }] }));
  }

  return out;
}

/** 起事候选：能打的城，按分值排序（评估会再比「消耗哪些牌」值不值） */
function uprisingCandidates(st, seat) {
  const p = st.players[seat];
  const board = st.board || [];
  const arts = p.artifacts || 0;
  const out = [];

  const usable = [];
  board.forEach((z) => {
    if (z.blockSeat !== undefined && z.blockSeat !== null && z.blockSeat !== seat) return;
    if ((z.lockedBy || []).indexOf(seat) >= 0) return;
    const ev = evaluateNeed(p.field, z, arts);
    if (ev.missing > arts) return;          // 神器不够顶，打了也是非法
    if ((p.field || []).length === 0) return;
    usable.push({ z: z, miss: ev.missing, value: z.value + (z.valueBonus || 0) });
  });
  usable.sort((a, b) => b.value - a.value);

  usable.slice(0, 5).forEach((u) => {
    out.push({
      type: 'startUprising',
      zhouId: u.z.id,
      useArtifact: u.miss > 0,
    });
  });

  // 连锁起事：本回合已经出过牌、粮够 2、还没用过 —— 这是旧 AI 完全没利用的一手
  if (p.playedChainThisTurn && (p.grain || 0) >= LINK_UPRISING_COST && !p.linkUprisingUsed) {
    usable.slice(0, 3).forEach((u) => {
      out.push({
        type: 'startUprising',
        zhouId: u.z.id,
        useArtifact: u.miss > 0,
        linkUprising: true,
      });
    });
  }

  return out;
}

/** 主公技候选（不占行动，评估决定值不值） */
function heroCandidates(st, seat) {
  const p = st.players[seat];
  const out = [];
  if (!st.heroesOn || !p.hero || (p.heroLeft || 0) <= 0) return out;
  const def = HEROES.find((h) => h.id === p.hero);
  if (!def) return out;
  if ((p.grain || 0) < def.cost) return out;
  if (def.when === 'own' && st.turnSeat !== seat) return out;
  if (def.when === 'chain') return out;            // 挂在连锁候选上
  if (def.perRound && p.heroRoundUsed) return out;

  const board = st.board || [];
  const arts = p.artifacts || 0;

  switch (p.hero) {
    case 'cao':
    case 'liubiao':
    case 'jiaxu':
      out.push({ type: 'useHero' });
      break;

    case 'sunquan': {
      const junk = worstHand(st, seat, 2);
      if (junk.length >= 1) out.push({ type: 'useHero', cardIds: [junk[0].id] });
      if (junk.length >= 2) out.push({ type: 'useHero', cardIds: junk.map((c) => c.id) });
      break;
    }

    case 'liubei': {
      const junk = worstHand(st, seat, 1)[0];
      if (!junk) break;
      const targets = st.players
        .filter((q) => q.seat !== seat && !q.out && (q.hand || []).length > 0)
        .sort((a, b) => (a.hand || []).length - (b.hand || []).length);
      if (targets[0]) out.push({ type: 'useHero', targetSeat: targets[0].seat, cardId: junk.id });
      break;
    }

    case 'zhangliao': {
      if ((p.field || []).length >= FIELD_LIMIT) break;
      // 只送「最接近的那座城」真正需要、且手里最有用的牌
      const hand = (p.hand || []).slice()
        .sort((a, b) => cardUsefulness(st, seat, b) - cardUsefulness(st, seat, a));
      hand.slice(0, 2).forEach((c) => out.push({ type: 'useHero', cardId: c.id }));
      break;
    }

    case 'lusu': {
      // 撤「最打不动」的城：缺口最大、分值最低的那座
      const gaps = board.map((z) => ({
        z: z,
        miss: evaluateNeed(p.field, z, arts).missing,
      }));
      const closest = gaps.slice().sort((a, b) => a.miss - b.miss)[0];
      if (closest && closest.miss <= 2) break;     // 有近的城可打，别撤
      const worst = gaps.slice().sort((a, b) => b.miss - a.miss || a.z.value - b.z.value)[0];
      if (worst) out.push({ type: 'useHero', zhouId: worst.z.id });
      break;
    }

    default:
      break;
  }

  return out;
}

/** 弃牌 / 腾位候选 */
function discardCandidates(st, seat) {
  const p = st.players[seat];
  const out = [];
  const room = fieldRoom(p);

  // 手牌最没用的两张，各试弃 1 张（弃 2 张很少划算，只在粮荒时才可能被评估选中）
  const worst = worstHand(st, seat, 2);
  worst.forEach((c) => out.push({ type: 'discardForGrain', cardIds: [c.id] }));
  if (worst.length === 2 && (p.grain || 0) < 2) {
    out.push({ type: 'discardForGrain', cardIds: worst.map((c) => c.id) });
  }

  // 面前区满了：弃最没用的 1 张面前区牌腾位置（不占行动？占——它是行动）
  if (room === 0 && (p.field || []).length > 0) {
    const useless = (p.field || []).slice()
      .sort((a, b) => cardUsefulness(st, seat, a) - cardUsefulness(st, seat, b))
      .slice(0, 1);
    if (useless.length) {
      out.push({ type: 'discardForGrain', cardIds: [], fieldIds: useless.map((c) => c.id) });
    }
  }

  return out;
}

/** 全部本回合候选 */
function turnCandidates(st, seat) {
  const cands = [];
  cands.push(...uprisingCandidates(st, seat));
  cands.push(...chainCandidates(st, seat));
  cands.push(...heroCandidates(st, seat));
  cands.push(...discardCandidates(st, seat));
  cands.push({ type: 'endTurn' });
  return cands;
}

// ---------------------------------------------------------------- 试算

/**
 * 在克隆局面上执行一个动作，返回执行后的局面价值；非法返回 null。
 * 这是 1-ply 的核心：不猜、不算期望，直接让引擎跑一遍。
 */
function valueOf(st, seat, action, engine) {
  let clone;
  try {
    clone = cloneState(st);
  } catch (e) {
    return null;
  }
  let r;
  try {
    r = engine.action({ state: clone, seat: seat, action: action });
  } catch (e) {
    return null;
  }
  if (!r || r.error || !r.state) return null;
  return evalState(r.state, seat);
}

/** 同分时给动作一点倾向性，避免「评估打平就结束回合」的保守病 */
function tieBreak(action) {
  if (action.type === 'startUprising') return 0.8;
  // 打牌按张数给一点倾向：同样评估下，一次铺 2 张比铺 1 张省一个行动。
  // 评估函数对「铺不匹配的牌」几乎无感（潜力不变），没有这个倾向就会一直只打 1 张。
  if (action.type === 'playChain') return 0.5 * ((action.cards || []).length);
  if (action.type === 'discardForGrain') return -0.4;
  return 0;
}

/**
 * 本回合决策。
 * 流程：超限先整理 → 生成候选 → 逐个真执行 → 取评估最高 → 若还不如结束回合就结束。
 */
/** 高级 AI 相比基础 AI 的「自信阈值」：评估要高出这么多才走自己的选择 */
const ADVICE_MARGIN = 24;

function pickTurn(st, seat, engine) {
  const p = st.players[seat];
  if (!p || st.phase === 'over') return null;
  if (st.turnSeat !== seat) return null;

  // 0. 面前区超限：必须先整理（这是硬约束，不是可选项）
  if ((p.field || []).length > FIELD_LIMIT) {
    const excess = p.field.length - FIELD_LIMIT;
    const ids = (p.field || []).slice()
      .sort((a, b) => cardUsefulness(st, seat, a) - cardUsefulness(st, seat, b))
      .slice(0, excess)
      .map((c) => c.id);
    if (ids.length) return { type: 'trimField', fieldIds: ids };
  }

  const baseVal = evalState(st, seat);
  const cands = turnCandidates(st, seat);

  // 基础 AI 的建议也放进候选。它短视，但几万局验证过不会犯大错；
  // 高级 AI 只有在自己的评估明显更优（超过 ADVICE_MARGIN）时才偏离它。
  // 这是「先不输，再求赢」：早期版本全靠自己的评估，胜率只有基础 AI 的三分之一。
  let advice = null;
  try {
    advice = base.pickAction(st, seat, engine, 'turn');
  } catch (e) {
    advice = null;
  }

  let best = null;
  let bestVal = -Infinity;

  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
    const v = valueOf(st, seat, c, engine);
    if (v === null) continue;          // 非法 / 引擎拒绝
    const score = v + tieBreak(c);
    // 同分随机：避免每局走成一模一样的棋谱
    if (score > bestVal + 1e-6 || (Math.abs(score - bestVal) <= 1e-6 && Math.random() < 0.5)) {
      bestVal = score;
      best = c;
    }
  }

  if (!best) return { type: 'endTurn' };

  // 偏离基础 AI 需要足够理由；否则听它的（保守但不会犯大错）
  if (advice && advice.type !== 'endTurn' && advice.type !== 'trimField') {
    const adviceVal = valueOf(st, seat, advice, engine);
    if (adviceVal !== null && bestVal < adviceVal + ADVICE_MARGIN) {
      return advice;
    }
  }

  // 结束回合本身也在候选里；如果它已经是最高分，说明这回合没什么值得做的
  if (best.type === 'endTurn') return best;

  // 增益不足一个「小动作」的零头时，也不硬做（防止为 0.01 分把好牌浪费掉）
  // 「弃牌换粮」在 1-ply 里看着是亏的（-1.5 牌价 +0.8 粮），但它真正的价值在回合外：
  // 手牌低于 3 张时回合结束会补牌，等于「用一张废牌换一张新牌 + 1 粮」。
  // 旧 AI 靠这一手换牌，高级 AI 如果只会算眼前，就会在没牌可打时干等到天亮。
  if (best.type === 'discardForGrain' && (p.hand || []).length <= 3) {
    bestVal += 2.2;
  }

  if (bestVal - baseVal < 0.2) return { type: 'endTurn' };

  return best;
}

// ---------------------------------------------------------------- 计谋

/**
 * 打不打这张计谋、打给谁。
 * 沿用基础 AI 的目标启发式（它已经覆盖 36 张的目标结构），
 * 但「打不打」改由评估决定，而不是固定阈值。
 */
function moteCandidates(view, seat, engine) {
  const out = [];
  const mos = view.myMoCards || [];
  mos.forEach((m) => {
    const act = base.decideMote(view, seat, m);
    if (act) out.push(act);
  });
  return out;
}

function pickMote(st, seat, engine) {
  const p = st.players[seat];
  if (!p || !Array.isArray(p.moCards) || p.moCards.length === 0) return null;
  if (st.turnSeat !== seat) return null;

  let view;
  try {
    view = engine.view({ state: st, seat: seat });
  } catch (e) {
    return null;
  }
  if (!view || view.over) return null;

  const baseVal = evalState(st, seat);
  const cands = moteCandidates(view, seat, engine);

  // 计谋这里用「基础 AI 挑目标 + 评估做否决」的组合，而不是自己重新排序。
  // 理由是实测：基础 AI「能打就打」在 36 张收益已拉平（v5.13）的前提下几乎不会错，
  // 而高级 AI 的评估对「干扰对手」类效果始终估不准（对手资产只按系数扣），
  // 自己排序反而把计谋使用率压到十分之一。
  // 但评估仍保留一票否决权：明显亏（> 2 单位）的就不打。
  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
    const v = valueOf(st, seat, c, engine);
    if (v === null) continue;
    if (v >= baseVal - 2) return c;
  }
  return null;
}

// ---------------------------------------------------------------- 入口

function pickAction(state, seat, engine, mode) {
  if (!state || state.phase === 'over') return null;
  try {
    if (mode === 'mote') return pickMote(state, seat, engine);
    return pickTurn(state, seat, engine);
  } catch (e) {
    // 任何意外都不让服务端崩：退化成一个一定能过的动作
    return mode === 'mote' ? null : { type: 'endTurn' };
  }
}

module.exports = {
  pickAction: pickAction,
  // 供对比测试 / 调参
  _internal: {
    evalState: evalState,
    cloneState: cloneState,
    turnCandidates: turnCandidates,
    cardUsefulness: cardUsefulness,
    pointsOf: pointsOf,
  },
};
