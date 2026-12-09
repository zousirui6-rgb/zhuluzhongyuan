'use strict';
/**
 * 《逐鹿中原》AI 玩家策略模块
 *
 * 设计原则：
 *  1. **不偷看**：只通过 engine.view({state, seat}) 拿自己座位能看到的信息，
 *     和真人玩家的信息量完全一致（看不到对手手牌）。
 *  2. **不越权**：所有动作都交给 engine.action 校验，非法就换一个；
 *     真能通过校验的才算数——所以 AI 不可能作弊。
 *  3. **有思路**：不是随机乱走，而是按优先级做规划（见 decide 的注释）。
 *
 * 对外只暴露 pickAction(state, seat, engine)，返回一个 action 对象或 { type:'endTurn' }。
 */

const TYPE_CN = { wu: '武', wen: '文', mou: '谋' };
const FACTION_CN = { wei: '魏', shu: '蜀', wu: '吴', qun: '群' };

// ---------------------------------------------------------------- 工具

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function groupBy(arr, keyFn) {
  const m = new Map();
  arr.forEach((x) => {
    const k = keyFn(x);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  });
  return m;
}

/** 把州郡的 need 原子展开成「需要几张什么」（用于评估还差多少） */
function atomsOf(z) {
  const need = (z && z.need) || [];
  const out = [];
  need.forEach((a) => {
    if (a.kind === 'any') out.push({ kind: 'any', type: a.type || null, count: a.count });
    else if (a.kind === 'faction') out.push({ kind: 'faction', faction: a.faction, count: a.count });
    else if (a.kind === 'sameFaction') out.push({ kind: 'sameFaction', count: a.count });
    else if (a.kind === 'distinctFaction') out.push({ kind: 'distinctFaction', count: a.count });
  });
  return out;
}

/**
 * 评估「我面前区的牌」距离满足某个州郡还差多少张。
 * 返回 { missing, canWithArtifact }。
 * 注意：这是 AI 自己的估算（比引擎宽松一点没关系，最终由引擎裁决）。
 */
function evaluateNeed(fieldCards, z, artifacts) {
  const atoms = atomsOf(z);
  let missing = 0;

  // 用「穷举所有可行分配」求最小缺口，避免贪心顺序导致的误判。
  // 牌最多十几张、原子最多 4 个，规模很小，直接 DFS 完全可行。
  const n = fieldCards.length;
  let bestMissing = Infinity;

  function dfs(atomIdx, usedCount) {
    if (missing >= bestMissing) return; // 剪枝
    if (atomIdx >= atoms.length) {
      bestMissing = Math.min(bestMissing, missing);
      return;
    }
    const atom = atoms[atomIdx];
    const needN = atom.count;

    // 枚举「这个原子用哪些牌」，用组合枚举
    const candidates = [];
    for (let i = 0; i < n; i += 1) {
      if (usedCount & (1 << i)) continue;
      const c = fieldCards[i];
      if (atom.kind === 'any') {
        if (atom.type && c.type !== atom.type) continue;
        candidates.push(i);
      } else if (atom.kind === 'faction') {
        if (c.faction !== atom.faction) continue;
        candidates.push(i);
      } else {
        candidates.push(i); // sameFaction / distinctFaction 内部再筛
      }
    }

    if (atom.kind === 'sameFaction') {
      // 按势力分组，任选一种势力凑 needN 张
      ['wei', 'shu', 'wu', 'qun'].forEach((f) => {
        const pool = candidates.filter((i) => fieldCards[i].faction === f);
        if (pool.length < needN) {
          const add = needN - pool.length;
          const oldMissing = missing;
          missing += add;
          // 用光该势力所有牌
          let mask = usedCount;
          pool.forEach((i) => { mask |= (1 << i); });
          dfs(atomIdx + 1, mask);
          missing = oldMissing;
          return;
        }
        // 够：枚举取哪 needN 张（同势力内部等价，只取前 needN 即可）
        const take = pool.slice(0, needN);
        let mask = usedCount;
        take.forEach((i) => { mask |= (1 << i); });
        dfs(atomIdx + 1, mask);
      });
      return;
    }

    if (atom.kind === 'distinctFaction') {
      // 需要 needN 种不同势力各 1 张
      const oneEach = [];
      const seen = new Set();
      candidates.forEach((i) => {
        const f = fieldCards[i].faction;
        if (seen.has(f)) return;
        seen.add(f);
        oneEach.push(i);
      });
      if (oneEach.length < needN) {
        const oldMissing = missing;
        missing += (needN - oneEach.length);
        let mask = usedCount;
        oneEach.forEach((i) => { mask |= (1 << i); });
        dfs(atomIdx + 1, mask);
        missing = oldMissing;
        return;
      }
      // 枚举选哪 needN 种
      const comb = (start, picked) => {
        if (picked.length === needN) {
          let mask = usedCount;
          picked.forEach((i) => { mask |= (1 << i); });
          dfs(atomIdx + 1, mask);
          return;
        }
        for (let k = start; k < oneEach.length; k += 1) {
          if (oneEach.length - k < needN - picked.length) return;
          comb(k + 1, picked.concat([oneEach[k]]));
        }
      };
      comb(0, []);
      return;
    }

    // any / faction：组合枚举
    const comb = (start, picked) => {
      if (picked.length === needN) {
        let mask = usedCount;
        picked.forEach((i) => { mask |= (1 << i); });
        dfs(atomIdx + 1, mask);
        return;
      }
      for (let k = start; k < candidates.length; k += 1) {
        if (candidates.length - k < needN - picked.length) return;
        comb(k + 1, picked.concat([candidates[k]]));
      }
    };
    comb(0, []);

    // 也可以直接认缺口（少用几张）
    if (candidates.length < needN) {
      const oldMissing = missing;
      missing += (needN - candidates.length);
      let mask = usedCount;
      candidates.forEach((i) => { mask |= (1 << i); });
      dfs(atomIdx + 1, mask);
      missing = oldMissing;
    }
  }

  dfs(0, 0);

  if (bestMissing === Infinity) bestMissing = fieldCards.length === 0 ? 99 : 99;
  return {
    missing: bestMissing,
    canWithArtifact: bestMissing <= (artifacts || 0),
  };
}

/**
 * 整理面前区超限时，挑出 count 张最该丢的牌（v5.11）。
 * 口径：先选「当前最容易打的城」，对它贡献最小的先丢——
 * 留凑得上的、丢凑不上的。全部同分就按牌序丢，行为可预期。
 */
function worstFieldCards(view, myField, count) {
  const board = view.board || [];
  const artifacts = view.myArtifacts || 0;
  const ranked = board
    .map((z) => ({ z: z, missing: evaluateNeed(myField, z, artifacts).missing }))
    .sort((a, b) => a.missing - b.missing);
  const atoms = ranked[0] ? atomsOf(ranked[0].z) : [];
  const score = (c) => {
    let s = 0;
    atoms.forEach((a) => {
      if (a.kind === 'any' && (!a.type || a.type === c.type)) s += 3;
      if (a.kind === 'faction' && a.faction === c.faction) s += 4;
      if (a.kind === 'sameFaction' || a.kind === 'distinctFaction') s += 1;
    });
    return s;
  };
  return myField.slice()
    .sort((a, b) => score(a) - score(b))
    .slice(0, Math.max(0, count))
    .map((c) => c.id);
}

/** AI 眼里这批手牌能凑出的最佳连锁（同势力+同类型） */
/**
 * 找一串能连起来的牌。
 * v5.4 连锁放宽后分两档：
 *   ① 全连锁（同势力 + 同类型）—— 有奖励、可凑完美连锁，优先
 *   ② 半连锁（同势力 或 同类型）—— 能连但零奖励，只用来把牌铺到面前区
 */
function bestChain(hand, opts) {
  const o = opts || {};
  // room：面前区还能放几张（13 张是回末上限；AI 保守按 13 收手，免得回末还要清）
  const room = (typeof o.room === 'number') ? o.room : 3;
  if (room <= 0) return null;
  const maxLen = Math.min(o.maxLen || 3, room);

  // ① 全连锁
  const groups = groupBy(hand, (c) => c.faction + '|' + c.type);
  let best = null;
  groups.forEach((cards, key) => {
    if (cards.length < 2) return; // 单张连锁没有奖励，不值得专门打
    const pick = cards.slice(0, maxLen);
    const score = chainScore(pick);
    if (!best || score > best.score) best = { cards: pick, key: key, score: score, natural: true };
  });
  if (best) return best;

  // ② 半连锁：从每张牌出发贪心接龙（同势力或同类型都能接），取最长的一串。
  // v5.8：整条链只能锁定一种维度——第一段接了「同势力」，后面就只按势力接，
  // 反过来接了「同类型」也只按类型接；中途换维度引擎会直接拒牌。
  let loose = null;
  hand.forEach((start) => {
    const used = [start];
    let dim = null; // null | 'faction' | 'type'
    while (used.length < maxLen) {
      const last = used[used.length - 1];
      const rest = hand.filter((c) => used.indexOf(c) < 0);
      const full = rest.filter((c) => c.faction === last.faction && c.type === last.type);
      let next = full[0] || null;
      if (!next) {
        const sameFaction = rest.filter((c) => c.faction === last.faction);
        const sameType = rest.filter((c) => c.type === last.type);
        if (dim === 'faction') next = sameFaction[0] || null;
        else if (dim === 'type') next = sameType[0] || null;
        else if (sameFaction.length >= sameType.length) {
          next = sameFaction[0] || sameType[0] || null;
          if (next) dim = sameFaction.length ? 'faction' : 'type';
        } else {
          next = sameType[0];
          dim = 'type';
        }
      }
      if (!next) break;
      used.push(next);
    }
    if (!loose || used.length > loose.cards.length) {
      loose = { cards: used, key: 'loose', score: used.length * 0.35, natural: false };
    }
  });
  if (loose && loose.cards.length >= 2) return loose;
  return null;
}

/** 连锁的价值：武给粮、文/谋各给计谋卡；3 张全连锁还送神器 */
function chainScore(cards) {
  if (!cards || cards.length < 2) return 0;
  const type = cards[0].type;
  let s = 0;
  const links = cards.length - 1; // 全连锁次数
  if (type === 'wu') s += links * 1.0;          // 每连 1 张 +1 粮
  else s += links * 1.4;                        // 文 / 谋 各 +1 张计谋卡
  if (cards.length >= 3) s += 2.2;              // 完美连锁 → 神器
  return s;
}

// ---------------------------------------------------------------- 主决策

/**
 * 主公技决策（可选规则）。返回 action 或 null。
 * 原则：技能只在「确实改善了本回合处境」时用，宁可留着次数也不乱花粮。
 */
function decideHero(view, seat) {
  const h = view.myHero;
  if (!h || !h.usable) return null;
  const myGrain = view.myGrain || 0;
  const myHand = view.myHand || [];
  const myField = view.myField || [];
  const board = view.board || [];
  const myArtifacts = view.myArtifacts || 0;

  // 该牌与其他手牌的关联度（同势力或同类型即可连锁）
  const related = (c) => myHand.filter((x) => x.id !== c.id
    && (x.faction === c.faction || x.type === c.type)).length;

  if (h.id === 'cao') {
    // 白捡一张牌，但要留够后续连锁/起事的粮
    return myGrain >= h.cost + 1 ? { type: 'useHero' } : null;
  }

  if (h.id === 'liubiao') {
    // 粮换牌：粮草明显富余时才换
    return myGrain >= h.cost + 2 ? { type: 'useHero' } : null;
  }

  if (h.id === 'sunquan') {
    // 只在手牌完全凑不出连锁时，把孤牌换掉
    const chain = bestChain(myHand, { maxLen: 3 });
    if (chain && chain.cards.length >= 2) return null;
    if (myHand.length === 0) return null;
    const junk = myHand.filter((c) => related(c) === 0);
    if (junk.length === 0) return null;
    return { type: 'useHero', cardIds: junk.slice(0, 2).map((c) => c.id) };
  }

  if (h.id === 'liubei') {
    // 把最孤立的牌送出去，换一张随机的
    if (myHand.length === 0) return null;
    const others = (view.players || []).filter((p) => p.seat !== seat && !p.out && p.handCount > 0);
    if (others.length === 0) return null;
    const junk = myHand.slice().sort((a, b) => related(a) - related(b))[0];
    if (!junk || related(junk) > 0) return null;   // 手牌都有用就别换
    // 优先换给手牌最少的人，减少对手的补牌收益
    others.sort((a, b) => a.handCount - b.handCount);
    return { type: 'useHero', targetSeat: others[0].seat, cardId: junk.id };
  }

  if (h.id === 'zhangliao') {
    // 手上有能推进目标的牌、但这一手打不完 → 直接把它送进面前区加速攒兵
    if (myHand.length === 0) return null;
    if (myGrain < h.cost + 1) return null;   // 花完还得留 1 粮，别把后续强连锁的粮抽干
    if (myField.length >= (view.fieldLimit || 13)) return null; // 面前区已满，先起事
    const best = board
      .map((z) => ({ z: z, missing: evaluateNeed(myField, z, myArtifacts).missing }))
      .sort((a, b) => a.missing - b.missing)[0];
    if (!best || best.missing > 2) return null;   // 离得太远就别浪费粮
    // 挑一张最能补上目标城缺口的牌
    const atoms = atomsOf(best.z);
    const score = (c) => {
      let s = 0;
      atoms.forEach((a) => {
        if (a.kind === 'any' && (!a.type || a.type === c.type)) s += 3;
        if (a.kind === 'faction' && a.faction === c.faction) s += 4;
        if (a.kind === 'sameFaction' || a.kind === 'distinctFaction') s += 1;
      });
      return s;
    };
    const pick = myHand.slice().sort((a, b) => score(b) - score(a))[0];
    return pick ? { type: 'useHero', cardId: pick.id } : null;
  }

  if (h.id === 'jiaxu') {
    // 只在手里有粮、且自己分数靠前（容易被针对）时布防
    const mine = (view.players || []).find((p) => p.seat === seat);
    const myScore = mine ? (mine.zhouValue || 0) : 0;
    const topScore = Math.max(0, ...(view.players || []).map((p) => p.zhouValue || 0));
    if (myScore < topScore) return null;
    return myGrain >= h.cost + 2 ? { type: 'useHero' } : null;
  }

  if (h.id === 'lusu') {
    // 中央的城全都差 3 张以上 → 撤掉**最打不动**的那座（缺得最多的），赌一手更近的目标。
    // 缺得一样多时优先撤低分城：高分城留在桌上，自己后面变强了还能打。
    // （旧版按分值从高往低撤，等于拿确定的 4 分城换一张随机城，期望是负的。）
    if (board.length === 0) return null;
    if (myGrain < h.cost) return null;
    const gaps = board.map((z) => ({ z: z, missing: evaluateNeed(myField, z, myArtifacts).missing }));
    const best = gaps.slice().sort((a, b) => a.missing - b.missing)[0];
    if (best && best.missing <= 2) return null;
    const worst = gaps.slice().sort((a, b) => b.missing - a.missing || a.z.value - b.z.value)[0];
    return worst ? { type: 'useHero', zhouId: worst.z.id } : null;
  }

  return null;
}

/**
 * 决定这个回合做什么。返回一个 action 对象。
 *
 * 决策优先级：
 *   1. 能直接起事（或用神器顶替就能起事）→ 挑**分值最高**的城起事
 *   2. 手里有能连的组合 → 打连锁（攒兵 + 拿资源/神器）
 *   3. 面前区差得不多（缺 1）→ 打连锁补兵，指望下回合起事
 *   4. 手牌太杂凑不出连锁 → 弃掉最没用的牌换粮（为强连锁/连锁起事攒粮）
 */
function decideTurn(view, seat) {
  const myHand = view.myHand || [];
  const myField = view.myField || [];
  const myGrain = view.myGrain || 0;
  const myArtifacts = view.myArtifacts || 0;
  const board = view.board || [];

  // ---- 0. 面前区超过回末上限 → 先清理，否则结束回合会被引擎拒绝 ----
  // （v5.11：13 张是回末上限，回合内可以打过；AI 平时按剩余位置收手，这里兜底）
  const fieldLimit = view.fieldLimit || 13;
  if (myField.length > fieldLimit) {
    const ids = worstFieldCards(view, myField, myField.length - fieldLimit);
    if (ids.length) return { type: 'trimField', fieldIds: ids };
  }

  // ---- 0.5 本回合的行动已经用掉了 → 只能结束回合 ----
  if (view.turnDone) return { type: 'endTurn' };
  if (!view.canAct && !view.turnDone) return { type: 'endTurn' };

  // ---- 1. 看能不能现在就起事 ----
  // 注意：view.canUprising 只在「本回合还没行动」时才有值；
  // 所以这里自己算一遍（拿面前区直接评估），保证任何时候都能判断。
  const selfUp = [];
  board.forEach((z) => {
    const ev = evaluateNeed(myField, z, myArtifacts);
    if (ev.missing === 0) selfUp.push({ zhouId: z.id, value: z.value, missing: 0 });
    else if (ev.canWithArtifact) selfUp.push({ zhouId: z.id, value: z.value, missing: ev.missing });
  });
  // 合并引擎给的（更权威），去重
  (view.canUprising || []).forEach((u) => {
    if (!selfUp.some((x) => x.zhouId === u.zhouId)) selfUp.push(u);
  });

  if (selfUp.length > 0) {
    selfUp.sort((a, b) => {
      if (b.value !== a.value) return b.value - a.value;
      return (a.missing || 0) - (b.missing || 0);
    });
    // 逐个试：交给引擎裁决（自己估的 missing 可能比引擎乐观 1 张）
    return {
      type: 'startUprising',
      zhouId: selfUp[0].zhouId,
      useArtifact: true, // 有神器就用，避免「差 1 张」被拒
    };
  }

  // ---- 1.5 主公技：能改善本回合处境就发动（不占行动） ----
  const heroAct = decideHero(view, seat);
  if (heroAct) return heroAct;

  // ---- 2. 出牌连锁 ----
  const fieldRoom = Math.max(0, (view.fieldLimit || 13) - myField.length);
  const chain = bestChain(myHand, { maxLen: 3, room: fieldRoom });
  const fieldEval = board.map((z) => {
    const ev = evaluateNeed(myField, z, myArtifacts);
    return { z: z, missing: ev.missing };
  });
  // 面前区最接近完成的城，差几张
  const closest = fieldEval.slice().sort((a, b) => a.missing - b.missing)[0];
  const closestMissing = closest ? closest.missing : 99;

  // 庞统·连环：本手有自然连锁且粮草够，就顺手多拿 1 张计谋
  const wantHeroChain = (cards) => {
    const h = view.myHero;
    if (!h || h.id !== 'pangtong' || !h.usable) return false;
    // 注意：不能写 h.cost || 2 —— 0 粮（v5.14 的庞统）会被 falsy 判成 2 粮，
    // 白白多留 2 粮的余量，等于把这个技能的价值量低了
    const heroCost = h.cost == null ? 2 : h.cost;
    if (myGrain < heroCost + 1) return false;
    if (!cards || cards.length < 2) return false;
    return cards[1].faction === cards[0].faction && cards[1].type === cards[0].type;
  };

  // 若连锁能立刻让我起事（打完牌后差 1 张以内），价值更高
  if (chain && chain.cards.length >= 2) {
    const act = { type: 'playChain', cards: chain.cards.map((c) => ({ cardId: c.id })) };
    if (wantHeroChain(chain.cards)) act.useHero = true;
    return act;
  }

  // ---- 3. 面向「目标城」补牌 ----
  // 核心思路：先选定一个要打的城（分值高、又最容易凑），
  // 再看自己手牌里哪张最能推进这个目标，优先打它。
  // 面前区满了就不再往上铺牌，宁可弃牌换粮或结束回合（等下次起事腾位置）
  if (myHand.length > 0 && fieldRoom > 0) {
    // 选目标：优先能凑的（缺口小）、分值高
    const candidates = board.map((z) => {
      const ev = evaluateNeed(myField, z, myArtifacts);
      return { z: z, missing: ev.missing };
    }).filter((x) => x.missing > 0);
    candidates.sort((a, b) => {
      const sa = a.missing * 3 - (a.z.value || 0);
      const sb = b.missing * 3 - (b.z.value || 0);
      return sa - sb;
    });
    const goal = candidates[0];
    const goalAtoms = goal ? atomsOf(goal.z) : [];

    // 给每张手牌打分：能推进目标的最优
    const scoreCard = (c) => {
      let s = 0;
      // ① 直接匹配目标要求
      goalAtoms.forEach((a) => {
        if (a.kind === 'any' && (!a.type || a.type === c.type)) s += 5;
        if (a.kind === 'faction' && a.faction === c.faction) s += 6;
        if (a.kind === 'sameFaction') s += 1.5;
        if (a.kind === 'distinctFaction') s += 1.5;
      });
      // ② 与面前区同势力同类型（方便后续连锁）
      const sameField = myField.filter((x) => x.faction === c.faction && x.type === c.type).length;
      s += sameField * 1.2;
      // ③ 手牌内同组越多越好（可连锁）
      const sameHand = myHand.filter((x) => x.faction === c.faction && x.type === c.type).length;
      s += sameHand * 0.8;
      return s;
    };

    // 若手牌里有 ≥2 张同势力同类型，直接打整串连锁（收益最高）
    const chainNow = bestChain(myHand, { maxLen: 3, room: fieldRoom });
    if (chainNow && chainNow.cards.length >= 2) {
      const act = { type: 'playChain', cards: chainNow.cards.map((c) => ({ cardId: c.id })) };
      if (wantHeroChain(chainNow.cards)) act.useHero = true;
      return act;
    }

    const bestCard = myHand.slice().sort((a, b) => scoreCard(b) - scoreCard(a))[0];
    if (bestCard) {
      return { type: 'playChain', cards: [{ cardId: bestCard.id }] };
    }
  }

  // ---- 3.5 面前区满 13：先弃掉最没用的面前区牌换粮，腾出位置 ----
  // （不腾位置会彻底卡死：手里有牌也没地方打，见 sim 的「全桌 13/13」卡死局）
  if (fieldRoom === 0 && myField.length > 0) {
    const useful = (c) => {
      let s = 0;
      board.forEach((z) => {
        atomsOf(z).forEach((a) => {
          if (a.kind === 'any' && (!a.type || a.type === c.type)) s += 1;
          if (a.kind === 'faction' && a.faction === c.faction) s += 1.4;
          if (a.kind === 'sameFaction') s += 0.6;
          if (a.kind === 'distinctFaction') s += 0.5;
        });
      });
      return s;
    };
    const worst = myField.slice().sort((a, b) => useful(a) - useful(b)).slice(0, 2);
    return { type: 'discardForGrain', cardIds: [], fieldIds: worst.map((c) => c.id) };
  }

  // ---- 4. 弃牌换粮：只在粮草真的不够且手牌有富余时 ----
  if (myHand.length >= 2 && myGrain < 4) {
    const typeCount = { wu: 0, wen: 0, mou: 0 };
    myHand.forEach((c) => { typeCount[c.type] = (typeCount[c.type] || 0) + 1; });
    const sorted = myHand.slice().sort((a, b) => (typeCount[a.type] || 0) - (typeCount[b.type] || 0));
    return {
      type: 'discardForGrain',
      cardIds: [sorted[0].id],
    };
  }

  return { type: 'endTurn' };
}

// ---------------------------------------------------------------- 计谋使用

/**
 * 判断这张计谋现在值不值得打。返回 { action } 或 null。
 * 保守策略：只在「目标明确且现在收益最大」时用，避免浪费。
 */
function decideMote(view, seat, mote) {
  if (!mote) return null;
  const others = (view.players || []).filter((p) => p.seat !== seat && !p.out);
  if (!others.length) return null;
  const no = Number(mote.no);
  const board = view.board || [];

  // 按分值从高到低挑「最值得干扰」的对手（分高的打）
  const byScore = others.slice().sort((a, b) => (b.zhouValue || 0) - (a.zhouValue || 0));
  const strongest = byScore[0];

  switch (no) {
    // 1 瞒天过海：摸3弃1 —— 白赚手牌，随时可打
    case 1:
      return { type: 'playMote', moteId: mote.id, moteNo: no };

    // 7 无中生有：1粮+摸1 —— 无成本，随时可打
    case 7:
      return { type: 'playMote', moteId: mote.id, moteNo: no };

    // 12 顺手牵羊：抽 2 张手牌 —— 抢牌很实在
    case 12:
      return { type: 'playMote', moteId: mote.id, moteNo: no, targetSeat: strongest.seat };

    // 19 釜底抽薪：对手失 3 粮 —— 专打粮多的（富的被打更疼）
    case 19: {
      const rich = others.slice().sort((a, b) => (b.grain || 0) - (a.grain || 0))[0];
      if ((rich.grain || 0) >= 2) return { type: 'playMote', moteId: mote.id, moteNo: no, targetSeat: rich.seat };
      return null;
    }

    // 15 调虎离山：对手下回合不能起事 —— 打领先的
    case 15:
      if ((strongest.zhouCount || 0) >= 1) return { type: 'playMote', moteId: mote.id, moteNo: no, targetSeat: strongest.seat };
      return null;

    // 34 苦肉计：弃1得神器+1粮 —— 手上牌多时值得
    case 34:
      if ((view.myHand || []).length >= 2) return { type: 'playMote', moteId: mote.id, moteNo: no };
      return null;

    // 9 隔岸观火：给一座城 +1 分 —— 打自己最想占的那座
    case 9: {
      if (!board.length) return null;
      const best = board.slice().sort((a, b) => (b.value || 0) - (a.value || 0))[0];
      return { type: 'playMote', moteId: mote.id, moteNo: no, zhouId: best.id };
    }

    // 5 趁火打劫：至多 3 名各抢 1 粮 —— 无目标，直接打
    case 5:
      return { type: 'playMote', moteId: mote.id, moteNo: no };

    // 20/33 需要两名对手
    case 20:
    case 33:
      if (others.length >= 2) {
        return {
          type: 'playMote', moteId: mote.id, moteNo: no,
          targetSeats: byScore.slice(0, 2).map((p) => p.seat),
        };
      }
      return null;

    // 4 以逸待劳：补到 4 张 +1 粮 —— 手牌满时先不打
    case 4:
      if ((view.myHand || []).length <= 2) return { type: 'playMote', moteId: mote.id, moteNo: no };
      return null;

    // 2 围魏救赵：抢对手面前区 1 张
    case 2: {
      const withField = others.filter((p) => (p.fieldCount || 0) > 0);
      if (!withField.length) return null;
      const t = withField.sort((a, b) => (b.fieldCount || 0) - (a.fieldCount || 0))[0];
      return { type: 'playMote', moteId: mote.id, moteNo: no, targetSeat: t.seat };
    }

    // ---- 通用兜底：v5.12 把 36 张的收益拉平之后，其余牌「打出去就不亏」，
    //      按「需要什么目标」自动挑最合适的，合法性交给引擎校验。
    default: {
      const ONE_TARGET = [3, 6, 10, 11, 12, 13, 15, 18, 19, 22, 24, 26, 27, 28, 30, 31];
      const TWO_TARGET = [20, 33];
      const pickBy = (key) => others.slice().sort((a, b) => (b[key] || 0) - (a[key] || 0))[0];

      if (TWO_TARGET.indexOf(no) >= 0) {
        if (others.length < 2) return null;
        return { type: 'playMote', moteId: mote.id, moteNo: no, targetSeats: byScore.slice(0, 2).map((p) => p.seat) };
      }
      if (ONE_TARGET.indexOf(no) >= 0) {
        // 要「其面前区有牌」的，挑面前区最厚的；要「其有手牌」的，挑手牌最多的；其余打领先者
        let t = strongest;
        if ([2, 10, 11, 18, 24].indexOf(no) >= 0) t = pickBy('fieldCount') || strongest;
        else if ([3, 12, 13, 26, 31].indexOf(no) >= 0) t = pickBy('handCount') || strongest;
        else if (no === 19) t = pickBy('grain') || strongest;
        if (!t) return null;
        return { type: 'playMote', moteId: mote.id, moteNo: no, targetSeat: t.seat };
      }
      if (no === 9 || no === 32) {
        if (!board.length) return null;
        // 9 给最值钱的城加分；32 封锁别人最想抢的城
        const best = board.slice().sort((a, b) => (b.value || 0) - (a.value || 0))[0];
        return { type: 'playMote', moteId: mote.id, moteNo: no, zhouId: best.id };
      }
      if (no === 36) {
        const hand = view.myHand || [];
        if (!hand.length) return null;
        return {
          type: 'playMote', moteId: mote.id, moteNo: no,
          cardIds: hand.slice(0, 2).map((c) => c.id),
        };
      }
      // 不需要目标（含 8/25 由引擎自选牌）：直接打
      return { type: 'playMote', moteId: mote.id, moteNo: no };
    }
  }
}

/**
 * 入口：给一次「机会」，返回 AI 想做的动作。
 * mode: 'turn'（轮到自己整个回合）| 'mote'（只是想试试打不计谋）
 */
function pickAction(state, seat, engine, mode) {
  const view = engine.view({ state: state, seat: seat });
  if (!view || view.over) return null;

  if (mode === 'mote') {
    const mos = view.myMoCards || [];
    if (!mos.length) return null;
    // 试每一张，能打出且合法就用
    for (const m of shuffle(mos)) {
      const act = decideMote(view, seat, m);
      if (!act) continue;
      const r = engine.action({ state: JSON.parse(JSON.stringify(state)), seat: seat, action: act });
      if (r && !r.error) return act;
    }
    return null;
  }

  // ---- 回合主行动 ----
  // 起事这类动作，自己估的可能比引擎乐观 1 张，
  // 所以**逐个候选去引擎里试探**，第一个真能过校验的才采用。
  const myField = view.myField || [];
  const board = view.board || [];
  const artifacts = view.myArtifacts || 0;
  if (!view.turnDone) {
    const tries = [];
    board.forEach((z) => {
      const ev = evaluateNeed(myField, z, artifacts);
      if (ev.missing === 0) tries.push({ zhouId: z.id, value: z.value, missing: 0 });
      else if (ev.canWithArtifact) tries.push({ zhouId: z.id, value: z.value, missing: ev.missing });
    });
    tries.sort((a, b) => {
      if (b.value !== a.value) return b.value - a.value;
      return a.missing - b.missing;
    });
    for (const t of tries) {
      // 只采用「引擎试探通过」的候选，避免 AI 自己估错导致非法动作
      const useArtVariants = t.missing > 0 ? [true, false] : [false, true];
      for (const useArt of useArtVariants) {
        const candidate = { type: 'startUprising', zhouId: t.zhouId, useArtifact: useArt };
        const r = engine.action({ state: JSON.parse(JSON.stringify(state)), seat: seat, action: candidate });
        if (r && !r.error) return candidate;
      }
    }
  }

  return decideTurn(view, seat);
}

module.exports = {
  pickAction: pickAction,
  decideTurn: decideTurn,
  decideMote: decideMote,
  // 供测试
  _internal: { bestChain: bestChain, chainScore: chainScore, evaluateNeed: evaluateNeed, atomsOf: atomsOf },
};
