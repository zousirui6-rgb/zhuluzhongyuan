'use strict';
/**
 * 《逐鹿中原》规则引擎测试（node:test + node:assert/strict，零依赖）。
 *
 * 运行：node --test D:/桌游设计/逐鹿中原/web/tests/
 *
 * ============================ 设计说明 ============================
 * 断言尽量落在**可观察结果**上（手牌数、粮草数、州郡归属、面前区张数、
 * over、log），少断言内部字段名；取值/动作都走一层适配器，
 * 引擎内部重命名或换 payload 形状时测试不至于全红。
 *
 * 三个适配层：
 *   1) 取值：handOf / fieldOf / grainOf / artifactCount / zhouRawOf ...
 *      先取引擎规范字段，缺失时回退到按座位数组。
 *   2) 动作：attempt() 按候选顺序尝试多种 payload，第一个被接受的就是实际协议。
 *   3) 州郡：引擎把已占领州郡存成 **id 字符串** 列表，用 ZHOU_META 注册表
 *      把 id 还原成名字/分值再断言（不依赖 id 编号规则）。
 * =================================================================
 */

const test = require('node:test');
const assert = require('node:assert/strict');

/* ============================================================
 * 0. 加载引擎
 * ============================================================ */

let engine = null;
let loadError = null;
try {
  // eslint-disable-next-line global-require
  engine = require('../engine.js');
} catch (err) {
  loadError = err;
}

function need() {
  assert.ok(
    engine,
    'engine.js 无法加载：' +
      (loadError && loadError.message) +
      '\n（引擎未就绪时本文件全部用例都会失败，这是预期行为）'
  );
  return engine;
}

/* ============================================================
 * 1. 说明书 v5.1 名录（与实现无关的权威数据）
 * ============================================================ */

const FACTION_LABEL = { wei: '魏', shu: '蜀', wu: '吴', qun: '群' };

const WU_CARDS = {
  wei: ['张辽', '许褚', '典韦', '夏侯惇', '夏侯渊', '张郃', '徐晃', '曹仁', '曹洪', '庞德', '乐进', '于禁', '李典'],
  shu: ['关羽', '张飞', '赵云', '马超', '黄忠', '魏延', '姜维', '关平', '廖化', '张苞', '严颜', '王平', '马岱'],
  wu: ['孙策', '甘宁', '太史慈', '吕蒙', '周泰', '凌统', '程普', '黄盖', '韩当', '丁奉', '蒋钦', '陈武', '潘璋'],
  qun: ['吕布', '颜良', '文丑', '华雄', '董卓', '高顺', '张绣', '臧霸', '公孙瓒', '纪灵', '马腾', '韩遂', '胡车儿'],
};
const WEN_CARDS = {
  wei: ['荀彧', '程昱', '钟繇', '陈群', '华歆', '王朗', '崔琰'],
  shu: ['糜竺', '孙乾', '蒋琬', '费祎', '董允', '许靖', '秦宓'],
  wu: ['张昭', '张纮', '诸葛瑾', '顾雍', '阚泽', '严畯', '薛综'],
  qun: ['田丰', '沮授', '审配', '逢纪', '陈登', '孔融', '王允'],
};
const MOU_CARDS = {
  wei: ['郭嘉', '贾诩', '荀攸', '司马懿', '刘晔', '钟会', '董昭'],
  shu: ['诸葛亮', '庞统', '法正', '徐庶', '马谡', '黄权', '李严'],
  wu: ['周瑜', '鲁肃', '陆逊', '步骘', '诸葛恪', '吕范', '张温'],
  qun: ['陈宫', '许攸', '李儒', '郭图', '荀谌', '蒯越', '蒯良'],
};

const ZHOU_CARDS = [
  { name: '徐州', value: 1 }, { name: '小沛', value: 1 }, { name: '下邳', value: 1 },
  { name: '汝南', value: 1 }, { name: '平原', value: 1 }, { name: '宛城', value: 1 },
  { name: '北海', value: 1 }, { name: '上党', value: 1 }, { name: '江夏', value: 1 },
  { name: '荆襄', value: 2 }, { name: '并州', value: 2 }, { name: '兖州', value: 2 },
  { name: '豫州', value: 2 }, { name: '幽州', value: 2 }, { name: '寿春', value: 2 },
  { name: '陈留', value: 2 }, { name: '长沙', value: 2 }, { name: '武都', value: 2 },
  { name: '江东', value: 3 }, { name: '汉中', value: 3 }, { name: '官渡', value: 3 },
  { name: '赤壁', value: 3 }, { name: '许昌', value: 3 }, { name: '成都', value: 3 },
  { name: '淮南', value: 3 }, { name: '梓潼', value: 3 }, { name: '京口', value: 3 },
  { name: '益州', value: 4 }, { name: '邺城', value: 4 }, { name: '长安', value: 4 },
  { name: '建业', value: 4 }, { name: '洛阳', value: 4 }, { name: '襄阳', value: 4 },
  { name: '晋阳', value: 4 }, { name: '江陵', value: 4 }, { name: '天水', value: 4 },
];

const MOTE_CARDS = [
  '瞒天过海', '围魏救赵', '借刀杀人', '以逸待劳', '趁火打劫', '声东击西',
  '无中生有', '暗度陈仓', '隔岸观火', '笑里藏刀', '李代桃僵', '顺手牵羊',
  '打草惊蛇', '借尸还魂', '调虎离山', '欲擒故纵', '抛砖引玉', '擒贼擒王',
  '釜底抽薪', '浑水摸鱼', '金蝉脱壳', '关门捉贼', '远交近攻', '假道伐虢',
  '偷梁换柱', '指桑骂槐', '假痴不癫', '上屋抽梯', '树上开花', '反客为主',
  '美人计', '空城计', '反间计', '苦肉计', '连环计', '走为上计',
];

const CARD_INDEX = new Map();
for (const [faction, names] of Object.entries(WU_CARDS)) {
  for (const name of names) CARD_INDEX.set(name, { type: 'wu', faction });
}
for (const [faction, names] of Object.entries(WEN_CARDS)) {
  for (const name of names) CARD_INDEX.set(name, { type: 'wen', faction });
}
for (const [faction, names] of Object.entries(MOU_CARDS)) {
  for (const name of names) CARD_INDEX.set(name, { type: 'mou', faction });
}
const ZHOU_INDEX = new Map(ZHOU_CARDS.map((c) => [c.name, c.value]));

/** 某势力某类型的若干张真牌名字（确定性场景搭建） */
function namesOf(type, faction, count) {
  const table = type === 'wu' ? WU_CARDS : type === 'wen' ? WEN_CARDS : MOU_CARDS;
  const pool = table[faction];
  const out = [];
  for (let i = 0; i < count; i += 1) out.push(pool[i % pool.length]);
  return out;
}

/* ============================================================
 * 2. 通用工具
 * ============================================================ */

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makePlayers(n) {
  const list = [];
  for (let i = 0; i < n; i += 1) list.push({ id: `p${i}`, name: `玩家${i + 1}` });
  return list;
}

function isCardLike(node) {
  return Boolean(
    node &&
      typeof node === 'object' &&
      typeof node.id === 'string' &&
      typeof node.name === 'string' &&
      (node.type !== undefined ||
        node.requirement !== undefined ||
        node.need !== undefined ||
        node.no !== undefined ||
        node.value !== undefined ||
        node.points !== undefined ||
        node.score !== undefined)
  );
}

/** 深度遍历找所有牌对象（按 id 去重） */
function scanCards(node, depth = 0, found = new Map()) {
  if (!node || typeof node !== 'object' || depth > 8) return found;
  if (Array.isArray(node)) {
    for (const item of node) scanCards(item, depth + 1, found);
    return found;
  }
  if (isCardLike(node)) {
    if (!found.has(node.id)) found.set(node.id, node);
    return found;
  }
  for (const value of Object.values(node)) scanCards(value, depth + 1, found);
  return found;
}

/** 归类：'wu' | 'wen' | 'mou' | 'zhou' | 'mote' | 'unknown' */
function classifyCard(card) {
  if (!card || typeof card !== 'object') return 'unknown';
  if (typeof card.type === 'string') {
    const t = card.type.toLowerCase();
    if (t === 'wu' || t === 'wen' || t === 'mou') return t;
  }
  // 计谋：no 是计谋专有字段
  if (typeof card.no === 'number') return 'mote';
  // 州郡：结构化 need/requirement 或分值字段
  if (
    card.requirement !== undefined ||
    card.need !== undefined ||
    card.value !== undefined ||
    card.points !== undefined ||
    card.score !== undefined
  ) {
    return 'zhou';
  }
  if (typeof card.text === 'string' && card.type === undefined) return 'mote';
  return 'unknown';
}

/* ---------- 2.1 州郡注册表：id -> { name, value } ---------- */

const ZHOU_META = new Map();
const ZHOU_NAME_TO_ID = new Map();

/** 每局开始时登记：中央 4 张 + 牌堆 32 张 = 全部 36 张 */
function registerZhou(state) {
  const pools = [];
  for (const key of ['board', 'zhouDeck']) {
    if (Array.isArray(state[key])) pools.push(...state[key]);
  }
  for (const card of pools) {
    if (!card || !card.id || typeof card.name !== 'string') continue;
    const value =
      card.value !== undefined ? card.value : card.points !== undefined ? card.points : card.score;
    if (value === undefined) continue;
    ZHOU_META.set(card.id, { name: card.name, value: Number(value) });
    ZHOU_NAME_TO_ID.set(card.name, card.id);
  }
}

function zhouMetaOf(entry) {
  if (entry && typeof entry === 'object') {
    const value =
      entry.value !== undefined ? entry.value : entry.points !== undefined ? entry.points : entry.score;
    return { name: entry.name, value: Number(value) || 0 };
  }
  const id = entry;
  if (ZHOU_META.has(id)) return ZHOU_META.get(id);
  // 兜底：按说明书名录反查（覆盖「测试手写的非引擎牌」）
  return { name: String(id), value: 0 };
}

/* ---------- 2.2 state 取值适配 ---------- */

function playersOf(state) {
  if (!state || typeof state !== 'object') return [];
  if (Array.isArray(state.players)) return state.players;
  if (Array.isArray(state.playerStates)) return state.playerStates;
  if (Array.isArray(state.seats) && state.seats.length > 0 && typeof state.seats[0] === 'object') {
    return state.seats;
  }
  return [];
}

function pl(state, seat) {
  const p = playersOf(state)[seat];
  return p && typeof p === 'object' ? p : null;
}

function readSeatField(state, seat, keys, arrayKeys) {
  const p = pl(state, seat);
  if (p) {
    for (const key of keys) if (p[key] !== undefined) return p[key];
  }
  for (const key of arrayKeys || []) {
    if (Array.isArray(state[key]) && state[key][seat] !== undefined) return state[key][seat];
  }
  return undefined;
}

function handOf(state, seat) {
  const v = readSeatField(state, seat, ['hand', 'cards', 'handCards'], ['hands', 'cardsBySeat']);
  return Array.isArray(v) ? v : [];
}

function fieldOf(state, seat) {
  const v = readSeatField(state, seat, ['field', 'front', 'frontArea', 'played'], ['fields', 'fronts']);
  return Array.isArray(v) ? v : [];
}

function moOf(state, seat) {
  const v = readSeatField(state, seat, ['moCards', 'motes', 'moHand', 'tricks'], ['moHands']);
  return Array.isArray(v) ? v : [];
}

/** 已占领州郡的原始数组（引擎存 id 字符串） */
function zhouRawOf(state, seat) {
  const v = readSeatField(
    state,
    seat,
    ['zhous', 'zhou', 'zhouCards', 'cities', 'territories', 'conquered', 'owned', 'occupied'],
    ['zhousBySeat', 'citiesBySeat']
  );
  if (Array.isArray(v)) return v;
  if (typeof v === 'number') return new Array(v).fill(null);
  return [];
}

function zhouCountOf(state, seat) {
  return zhouRawOf(state, seat).length;
}

function zhouNamesOf(state, seat) {
  return zhouRawOf(state, seat).map((entry) => zhouMetaOf(entry).name);
}

function zhouPointsOf(state, seat) {
  let sum = 0;
  for (const entry of zhouRawOf(state, seat)) sum += zhouMetaOf(entry).value;
  return sum;
}

function zhouIdByName(state, name) {
  if (Array.isArray(state.board)) {
    const hit = state.board.find((c) => c && c.name === name);
    if (hit) return hit.id;
  }
  if (Array.isArray(state.zhouDeck)) {
    const hit = state.zhouDeck.find((c) => c && c.name === name);
    if (hit) return hit.id;
  }
  return ZHOU_NAME_TO_ID.get(name) || name;
}

function grainOf(state, seat) {
  const v = readSeatField(state, seat, ['grain', 'food', 'grainCount', 'liang'], ['grains']);
  return typeof v === 'number' ? v : Number(v) || 0;
}

function artifactCount(state, seat) {
  const v = readSeatField(
    state,
    seat,
    ['artifacts', 'artifact', 'artifactCount', 'treasures', 'shenqi'],
    ['artifactsBySeat']
  );
  if (Array.isArray(v)) return v.length;
  if (typeof v === 'number') return v;
  return 0;
}

function boardOf(state) {
  if (Array.isArray(state.board)) return state.board;
  if (Array.isArray(state.zhongyang)) return state.zhongyang;
  if (Array.isArray(state.center)) return state.center;
  return [];
}

function boardNamesOf(state) {
  return boardOf(state).map((c) => c && c.name);
}

function triggerOf(state) {
  for (const key of ['trigger', 'triggerCount', 'goal']) {
    if (typeof state[key] === 'number') return state[key];
  }
  if (state.config && typeof state.config.trigger === 'number') return state.config.trigger;
  return null;
}

/* ---------- 2.3 state 写入适配（场景搭建） ---------- */

function writeSeatField(state, seat, keys, arrayKeys, value, label) {
  const p = pl(state, seat);
  if (p) {
    for (const key of keys) {
      if (p[key] !== undefined) {
        p[key] = value;
        return;
      }
    }
    p[keys[0]] = value;
    return;
  }
  for (const key of arrayKeys || []) {
    if (Array.isArray(state[key])) {
      state[key][seat] = value;
      return;
    }
  }
  throw new Error(
    `无法写入座位 ${seat} 的「${label}」：玩家对象上没有 ${keys.join('/')}，` +
      `state 上也没有 ${(arrayKeys || []).join('/')}。引擎状态字段命名变了？`
  );
}

function setHand(state, seat, cards) {
  writeSeatField(state, seat, ['hand', 'cards', 'handCards'], ['hands', 'cardsBySeat'], cards, '手牌');
}

function setField(state, seat, cards) {
  writeSeatField(state, seat, ['field', 'front', 'frontArea', 'played'], ['fields', 'fronts'], cards, '面前区');
}

function setGrain(state, seat, n) {
  writeSeatField(state, seat, ['grain', 'food', 'grainCount', 'liang'], ['grains'], n, '粮草');
}

function setMo(state, seat, cards) {
  writeSeatField(state, seat, ['moCards', 'motes', 'moHand', 'tricks'], ['moHands'], cards, '计谋手牌');
}

function setArtifacts(state, seat, n) {
  const p = pl(state, seat);
  const key = ['artifacts', 'artifact', 'artifactCount', 'treasures', 'shenqi'];
  if (p) {
    const hit = key.find((k) => p[k] !== undefined) || 'artifacts';
    p[hit] = Array.isArray(p[hit]) ? new Array(n).fill({ id: `qa_art_${seat}_${n}` }) : n;
    return;
  }
  for (const k of ['artifactsBySeat', 'artifacts']) {
    if (Array.isArray(state[k])) {
      state[k][seat] = Array.isArray(state[k][seat])
        ? new Array(n).fill({ id: `qa_art_${seat}_${n}` })
        : n;
      return;
    }
  }
  throw new Error('无法写入神器数量：找不到 artifacts 字段');
}

/** 写入已占领州郡（按 id 或牌对象），并把它们从中央移走（已占领的城不该还在桌上） */
function setZhou(state, seat, entries) {
  const ids = (entries || []).map((entry) =>
    entry && typeof entry === 'object' ? entry.id : entry
  );

  // 语义正确性：已占领的城必须从中央移除，否则终局计分查得到分，
  // 会掩盖「征服后移出 board → finishGame 查不到 → 算 0 分」这个 bug。
  if (Array.isArray(state.board)) {
    for (let i = state.board.length - 1; i >= 0; i -= 1) {
      const card = state.board[i];
      if (card && ids.includes(card.id)) state.board.splice(i, 1);
    }
    // 桌上常摆 4 张：移走后从牌堆补满，保持对局状态自洽
    while (
      state.board.length < 4 &&
      Array.isArray(state.zhouDeck) &&
      state.zhouDeck.length > 0
    ) {
      state.board.push(state.zhouDeck.pop());
    }
  }

  const p = pl(state, seat);
  const keys = ['zhous', 'zhou', 'zhouCards', 'cities', 'territories', 'conquered', 'owned', 'occupied'];
  if (p) {
    for (const key of keys) {
      if (Array.isArray(p[key])) {
        p[key] = ids;
        return;
      }
      if (typeof p[key] === 'number') {
        p[key] = ids.length;
        return;
      }
    }
    p.zhous = ids;
    return;
  }
  for (const key of ['zhousBySeat', 'citiesBySeat']) {
    if (Array.isArray(state[key])) {
      state[key][seat] = ids;
      return;
    }
  }
  throw new Error('无法写入州郡：找不到 zhous 字段');
}

/* ---------- 2.4 从牌堆取真牌 ---------- */

const DECK_KEYS = ['wuDeck', 'zhouDeck', 'moDeck', 'board', 'discard'];

/** 从牌堆/手牌中摘出一张指定名字的牌（找不到返回 null） */
function pullCard(state, name) {
  for (const key of DECK_KEYS) {
    const arr = state[key];
    if (!Array.isArray(arr)) continue;
    const index = arr.findIndex((c) => c && typeof c === 'object' && c.name === name);
    if (index >= 0) return arr.splice(index, 1)[0];
  }
  for (const p of playersOf(state)) {
    for (const key of ['hand', 'field', 'moCards', 'zhous']) {
      const arr = p[key];
      if (!Array.isArray(arr)) continue;
      const index = arr.findIndex((c) => c && typeof c === 'object' && c.name === name);
      if (index >= 0) return arr.splice(index, 1)[0];
    }
  }
  return null;
}

/** 取真牌，取不到就按说明书名录合成一张 */
function takeCard(state, name) {
  const real = pullCard(state, name);
  if (real) return real;
  const info = CARD_INDEX.get(name);
  if (info) return { id: `qa_${info.type}_${name}`, name, type: info.type, faction: info.faction };
  if (ZHOU_INDEX.has(name)) {
    return {
      id: `qa_zhou_${name}`,
      name,
      value: ZHOU_INDEX.get(name),
      text: '（测试合成）',
      need: [{ kind: 'any', count: 3 }],
    };
  }
  if (MOTE_CARDS.includes(name)) {
    return { id: `qa_mote_${name}`, no: MOTE_CARDS.indexOf(name) + 1, name, text: '（测试合成）' };
  }
  throw new Error(`名录里没有这张牌：${name}`);
}

function takeCards(state, names) {
  return names.map((name) => takeCard(state, name));
}

function cardIds(cards) {
  return cards.map((c) => c && c.id);
}

/** 在 state 任意位置找一张指定名字的牌（不摘出） */
function findCardByName(state, name) {
  for (const card of scanCards(state).values()) {
    if (card.name === name) return card;
  }
  return null;
}

/* ============================================================
 * 3. 视图适配
 * ============================================================ */

function vOf(view, seat) {
  const list = Array.isArray(view && view.players) ? view.players : [];
  const hit = list.find((p) => p && (p.seat === seat || p.index === seat));
  return hit || list[seat] || null;
}

function vCount(view, seat, keys) {
  const p = vOf(view, seat);
  if (!p) return null;
  for (const key of keys) {
    const v = p[key];
    if (typeof v === 'number') return v;
    if (Array.isArray(v)) return v.length;
    if (v && typeof v === 'object' && typeof v.count === 'number') return v.count;
  }
  return null;
}

const vHandCount = (view, seat) => vCount(view, seat, ['handCount', 'hand', 'cardsCount', 'cardCount']);
const vMoCount = (view, seat) => vCount(view, seat, ['moCount', 'moCards', 'moteCount', 'motes']);
const vGrain = (view, seat) => vCount(view, seat, ['grain', 'food', 'grainCount', 'liang']);
const vArtifacts = (view, seat) => vCount(view, seat, ['artifacts', 'artifact', 'artifactCount', 'treasures']);
const vZhouCount = (view, seat) => vCount(view, seat, ['zhouCount', 'zhou', 'zhous', 'cities', 'territories']);

function vZhouPoints(view, seat) {
  const p = vOf(view, seat);
  if (!p) return null;
  for (const key of ['zhouValue', 'zhouPoints', 'score', 'points']) {
    if (typeof p[key] === 'number') return p[key];
  }
  const list = p.zhou || p.zhous || p.cities;
  if (Array.isArray(list)) return list.reduce((sum, c) => sum + zhouMetaOf(c).value, 0);
  return null;
}

function myHandOfView(view) {
  return Array.isArray(view.myHand) ? view.myHand : Array.isArray(view.hand) ? view.hand : [];
}
function myFieldOfView(view) {
  return Array.isArray(view.myField) ? view.myField : Array.isArray(view.field) ? view.field : [];
}

/* ============================================================
 * 4. 动作适配层
 * ============================================================ */

/**
 * 依次尝试候选 action，第一个被接受（返回 state 且无 error）的即为实际协议。
 * 每次尝试都在独立克隆上进行，失败不污染原 state。
 */
function attempt(e, state, seat, candidates) {
  let lastError = null;
  for (const action of candidates) {
    let copy;
    try {
      copy = clone(state);
    } catch (err) {
      return { error: `state 无法 JSON 克隆：${err.message}` };
    }
    let res;
    try {
      res = e.action({ state: copy, seat, action });
    } catch (err) {
      lastError = `引擎 throw 了：${err.message}`;
      continue;
    }
    if (res && res.error) {
      lastError = res.error;
      continue;
    }
    if (res && res.state) return { state: res.state, action };
    if (res && !res.error) return { state: copy, action };
    lastError = '引擎返回了空结果';
  }
  return { error: lastError || '所有候选 action 均被拒绝' };
}

/** 弃牌换粮 */
function actDiscardForGrain(e, state, seat, ids) {
  return attempt(e, state, seat, [
    { type: 'discardForGrain', cardIds: ids },
    { type: 'discardForGrain', cards: ids },
    { type: 'discardGrain', cardIds: ids },
  ]);
}

/** 出牌连锁（兼容一步式 playChain 与多步式 playCard/chainNext） */
function actPlayChain(e, state, seat, ids, strong) {
  const flags = ids.map((_, i) => Boolean(strong && strong[i]));
  const oneShot = attempt(e, state, seat, [
    {
      type: 'playChain',
      cards: ids.map((id, i) => ({ cardId: id, strong: flags[i] })),
      strongLinks: flags,
    },
    { type: 'playChain', cards: ids.map((id, i) => ({ cardId: id, strongLink: flags[i] })) },
    { type: 'playChain', cardIds: ids, strongLinks: flags },
    { type: 'playChain', cards: ids, strongLinks: flags },
  ]);
  if (oneShot.state) return oneShot;

  // 多步式回退
  let current = clone(state);
  const first = attempt(e, current, seat, [
    { type: 'playCard', cardId: ids[0] },
    { type: 'chainStart', cardId: ids[0] },
  ]);
  if (!first.state) {
    return { error: `出牌第 1 张被拒绝（一步式：${oneShot.error}；多步式：${first.error}）` };
  }
  current = first.state;
  for (let i = 1; i < ids.length; i += 1) {
    const step = attempt(e, current, seat, [
      { type: 'chainNext', cardId: ids[i], strong: flags[i] },
      { type: 'chainNext', cardId: ids[i] },
      { type: 'playCard', cardId: ids[i], strong: flags[i] },
      { type: 'playCard', cardId: ids[i] },
    ]);
    if (!step.state) return { error: `多步出牌第 ${i + 1} 张被拒绝：${step.error}` };
    current = step.state;
  }
  return { state: current, action: { type: 'playChain(多步)' } };
}

/**
 * 起事。zhou 可为州郡对象或名字。
 * options.linkUprising=true 时优先尝试「连锁起事」payload；
 * 默认先试不带该字段的普通起事。
 */
function actStartUprising(e, state, seat, zhou, options = {}) {
  const board = boardOf(state);
  const target = typeof zhou === 'string' ? board.find((c) => c && c.name === zhou) : zhou;
  const zhouId = target ? target.id : typeof zhou === 'string' ? zhouIdByName(state, zhou) : undefined;
  const boardIndex = target ? board.indexOf(target) : -1;
  const useArtifact = Boolean(options.useArtifact);
  const link = Boolean(options.linkUprising);
  const extra = options.fieldIds !== undefined ? { fieldIds: options.fieldIds.slice() } : {};

  const plain = [
    { type: 'startUprising', zhouId, useArtifact, ...extra },
    { type: 'startUprising', zhouId, useArtifact, zhouIndex: boardIndex, ...extra },
    { type: 'startUprising', zhouId, ...extra },
    { type: 'uprising', zhouId, useArtifact, ...extra },
    { type: 'occupy', zhouId, useArtifact, ...extra },
  ];
  const chained = link
    ? [
        { type: 'startUprising', zhouId, useArtifact, linkUprising: true, ...extra },
        { type: 'startUprising', zhouId, useArtifact, linkUprising: true, zhouIndex: boardIndex, ...extra },
        { type: 'startUprising', zhouId, linkUprising: true, ...extra },
      ]
    : [];
  return attempt(e, state, seat, chained.concat(plain));
}

/** 打计谋 */
function actPlayMote(e, state, seat, mote, options = {}) {
  const moteId = mote && mote.id ? mote.id : mote;
  const base = { type: 'playMote', moteId };
  if (options.targetSeat !== undefined) base.targetSeat = options.targetSeat;
  if (options.targetSeats !== undefined) base.targetSeats = options.targetSeats;
  if (options.pickIndex !== undefined) base.pickIndex = options.pickIndex;
  if (options.zhouName) {
    const target = boardOf(state).find((c) => c && c.name === options.zhouName);
    if (target) {
      base.zhouId = target.id;
      base.boardIndex = boardOf(state).indexOf(target);
    }
  }
  const candidates = [];
  if (options.cardIds !== undefined) {
    candidates.push(
      { ...base, cardIds: options.cardIds.slice() },
      { ...base, choices: { cardIds: options.cardIds.slice() } }
    );
  }
  if (options.cardId !== undefined) {
    candidates.push(
      { ...base, cardIds: [options.cardId] },
      { ...base, choices: { cardIds: [options.cardId] } },
      { ...base, choices: { discard: [options.cardId] } },
      { ...base, cardId: options.cardId }
    );
  }
  if (options.fieldId !== undefined) {
    candidates.push({ ...base, fieldId: options.fieldId });
  }
  candidates.push(base, { ...base, choices: {} });
  return attempt(e, state, seat, candidates);
}

function actEndTurn(e, state, seat) {
  return attempt(e, state, seat, [
    { type: 'endTurn' },
    { type: 'end' },
    { type: 'finishTurn' },
  ]);
}

function actResign(e, state, seat) {
  return attempt(e, state, seat, [{ type: 'resign' }]);
}

/* ============================================================
 * 5. 断言辅助
 * ============================================================ */

function digest(state) {
  try {
    const rows = [];
    const count = playersOf(state).length;
    for (let i = 0; i < count; i += 1) {
      const p = pl(state, i);
      rows.push({
        seat: i,
        name: p ? p.name : undefined,
        grain: grainOf(state, i),
        artifacts: artifactCount(state, i),
        hand: handOf(state, i).map((c) => c && c.name),
        field: fieldOf(state, i).map((c) => c && c.name),
        mo: moOf(state, i).map((c) => c && c.name),
        zhou: zhouNamesOf(state, i),
      });
    }
    return JSON.stringify(
      {
        turnSeat: state.turnSeat,
        round: state.round,
        trigger: triggerOf(state),
        over: state.over || null,
        board: boardNamesOf(state),
        players: rows,
        log: Array.isArray(state.log) ? state.log.slice(-6) : state.log,
      },
      null,
      1
    );
  } catch (err) {
    return `[state 摘要生成失败] ${err.message}`;
  }
}

function must(result, label, state) {
  assert.ok(
    result && result.state,
    `${label} 失败：${result && result.error}\n--- 动作前 state 摘要 ---\n${digest(state || {})}`
  );
  return result.state;
}

function assertSameTurn(before, after, label) {
  assert.equal(
    after.turnSeat,
    before.turnSeat,
    `${label} 不该换手：回合只应在 endTurn 时推进（turnSeat ${before.turnSeat} → ${after.turnSeat}）`
  );
}

function assertJsonSerializable(value, label) {
  let text;
  assert.doesNotThrow(() => {
    text = JSON.stringify(value);
  }, `${label} 必须 JSON.stringify 不报错`);
  assert.equal(typeof text, 'string', `${label} 必须能被序列化`);
  assert.doesNotThrow(() => JSON.parse(text), `${label} 必须能 JSON 往返`);
}

function assertErrorResult(result, label) {
  assert.ok(result && typeof result === 'object', `${label}：应返回对象`);
  assert.equal(
    typeof result.error,
    'string',
    `${label}：应返回 { error:'中文' }，实际 ${JSON.stringify(result)}`
  );
  assert.ok(result.error.length > 0, `${label}：error 不能是空字符串`);
}

function winnerSeatsOf(over) {
  if (!over || typeof over !== 'object') return null;
  const raw =
    over.winnerSeats !== undefined
      ? over.winnerSeats
      : over.winners !== undefined
        ? over.winners
        : over.winner !== undefined
          ? over.winner
          : over.seats;
  if (raw === undefined || raw === null) return null;
  if (Array.isArray(raw)) return raw.map((item) => (item && typeof item === 'object' ? item.seat : item));
  if (typeof raw === 'number') return [raw];
  if (typeof raw === 'object') return [raw.seat];
  return null;
}

/* ============================================================
 * 6. 新开一局
 * ============================================================ */

function newGame(n, options = {}) {
  RIG_KEEP.clear(); // 每个新对局都重置「已被 rig 放进中央的城」，避免跨用例泄漏
  const e = need();
  const players = makePlayers(n);
  const args = [
    { players, ...options },
    { players, names: players.map((p) => p.name), ...options },
    { playerCount: n, ...options },
    { count: n, ...options },
  ];
  let fallback = null;
  let lastError = null;
  for (const arg of args) {
    let state = null;
    try {
      state = e.create(arg);
    } catch (err) {
      lastError = err;
      continue;
    }
    if (!state || typeof state !== 'object') continue;
    if (!fallback) fallback = state;
    if (playersOf(state).length === n) {
      registerZhou(state);
      return state;
    }
  }
  if (fallback) {
    registerZhou(fallback);
    assert.fail(
      `create(${n} 人) 没有创建出 ${n} 个座位（实际 ${playersOf(fallback).length}）。` +
        `\nstate 顶层字段：${Object.keys(fallback).join(', ')}` +
        (lastError ? `\n最后错误：${lastError.message}` : '')
    );
  }
  assert.fail(`create() 无法创建 ${n} 人局${lastError ? '：' + lastError.message : ''}`);
}

function seatSummary(state, seat) {
  return {
    hand: handOf(state, seat).length,
    grain: grainOf(state, seat),
    mo: moOf(state, seat).length,
    artifacts: artifactCount(state, seat),
    field: fieldOf(state, seat).length,
    zhou: zhouCountOf(state, seat),
  };
}

/* ============================================================
 * 7. meta 与导出
 * ============================================================ */

test('engine.js 可加载，导出 meta / create / action / view', () => {
  const e = need();
  assert.equal(typeof e.create, 'function', 'create 必须是函数');
  assert.equal(typeof e.action, 'function', 'action 必须是函数');
  assert.equal(typeof e.view, 'function', 'view 必须是函数');

  const meta = e.meta && typeof e.meta === 'object' ? e.meta : e;
  assert.equal(meta.id, 'zhulu', `meta.id 应为 'zhulu'，实际 ${JSON.stringify(meta.id)}`);
  assert.equal(meta.name, '逐鹿中原', `meta.name 应为 '逐鹿中原'，实际 ${JSON.stringify(meta.name)}`);
  assert.equal(typeof meta.tagline, 'string', 'meta.tagline 应是字符串');
  assert.equal(typeof meta.emoji, 'string', 'meta.emoji 应是字符串');
  assert.equal(meta.minPlayers, 3, 'minPlayers 应为 3');
  assert.equal(meta.maxPlayers, 6, 'maxPlayers 应为 6');
  assert.ok(Array.isArray(meta.seatLabels), 'seatLabels 应为数组');
  assert.ok(meta.seatLabels.length >= 6, `seatLabels 至少 6 个，实际 ${meta.seatLabels.length}`);
  assert.ok(Array.isArray(meta.rules) && meta.rules.length > 0, 'rules 必须是非空数组');
  assertJsonSerializable(meta, 'meta');
});

/* ============================================================
 * 8. create() 初始状态与牌库
 * ============================================================ */

for (const n of [3, 4, 6]) {
  test(`create(${n} 人)：每人 3 手牌 + 2 粮 + 1 计谋，中央 4 州郡`, () => {
    const state = newGame(n);
    assert.equal(playersOf(state).length, n, `${n} 人局应有 ${n} 个座位`);
    assert.equal(boardOf(state).length, 4, `中央应摆 4 张州郡，实际 ${boardOf(state).length}`);
    assert.equal(typeof state.turnSeat, 'number', 'turnSeat 必须是数字');
    assert.equal(state.over, null, '开局 over 应为 null');
    assert.ok(Array.isArray(state.log) && state.log.length > 0, '开局应有日志');

    for (let seat = 0; seat < n; seat += 1) {
      const s = seatSummary(state, seat);
      assert.equal(s.hand, 3, `座位 ${seat} 起始手牌应 3 张，实际 ${s.hand}\n${digest(state)}`);
      assert.equal(s.grain, 2, `座位 ${seat} 起始粮草应 2，实际 ${s.grain}\n${digest(state)}`);
      assert.equal(s.mo, 1, `座位 ${seat} 起始计谋应 1 张，实际 ${s.mo}\n${digest(state)}`);
      assert.equal(s.artifacts, 0, `座位 ${seat} 起始神器应 0`);
      assert.equal(s.field, 0, `座位 ${seat} 起始面前区应为空`);
      assert.equal(s.zhou, 0, `座位 ${seat} 起始不应有州郡`);
    }

    const boardNames = boardNamesOf(state);
    assert.equal(new Set(boardNames).size, boardNames.length, `中央州郡不应重复：${boardNames.join('、')}`);

    assertJsonSerializable(state, 'create() 的 state');
    assertJsonSerializable(engine.view({ state, seat: 0 }), 'create() 后的 view');
  });
}

test('牌库构成：武 52 / 文 28 / 谋 28 / 州郡 36 / 计谋 36，与说明书名录逐张一致', () => {
  const state = newGame(4);
  const cards = [...scanCards(state).values()];

  const byKind = { wu: [], wen: [], mou: [], zhou: [], mote: [], unknown: [] };
  for (const card of cards) byKind[classifyCard(card)].push(card);

  assert.equal(
    byKind.unknown.length,
    0,
    `有 ${byKind.unknown.length} 张牌无法归类：${JSON.stringify(byKind.unknown.slice(0, 5).map((c) => c.name))}`
  );
  assert.equal(byKind.wu.length, 52, `武将牌应 52 张，实际 ${byKind.wu.length}`);
  assert.equal(byKind.wen.length, 28, `文臣牌应 28 张，实际 ${byKind.wen.length}`);
  assert.equal(byKind.mou.length, 28, `谋士牌应 28 张，实际 ${byKind.mou.length}`);
  assert.equal(byKind.zhou.length, 36, `州郡牌应 36 张，实际 ${byKind.zhou.length}`);
  assert.equal(byKind.mote.length, 36, `计谋牌应 36 张，实际 ${byKind.mote.length}`);

  const nameSet = new Set(cards.map((c) => c.name));
  const missing = [];
  for (const table of [WU_CARDS, WEN_CARDS, MOU_CARDS]) {
    for (const names of Object.values(table)) {
      for (const name of names) if (!nameSet.has(name)) missing.push(name);
    }
  }
  for (const card of ZHOU_CARDS) if (!nameSet.has(card.name)) missing.push(card.name);
  for (const name of MOTE_CARDS) if (!nameSet.has(name)) missing.push(name);
  assert.deepEqual(missing, [], `牌库缺少这些牌：${missing.join('、')}`);

  for (const faction of Object.keys(FACTION_LABEL)) {
    const own = (type) => byKind[type].filter((c) => (c.faction || '').toLowerCase() === faction).length;
    assert.equal(own('wu'), 13, `${FACTION_LABEL[faction]} 应有 13 张武将，实际 ${own('wu')}`);
    assert.equal(own('wen'), 7, `${FACTION_LABEL[faction]} 应有 7 张文臣，实际 ${own('wen')}`);
    assert.equal(own('mou'), 7, `${FACTION_LABEL[faction]} 应有 7 张谋士，实际 ${own('mou')}`);
  }

  const valueCount = {};
  for (const card of byKind.zhou) {
    const value = card.value !== undefined ? card.value : card.points !== undefined ? card.points : card.score;
    valueCount[value] = (valueCount[value] || 0) + 1;
  }
  for (const value of [1, 2, 3, 4]) {
    assert.equal(
      valueCount[value],
      9,
      `分值 ${value} 的州郡应 9 张，实际 ${valueCount[value] || 0}\n分布：${JSON.stringify(valueCount)}`
    );
  }
  assert.equal(new Set(byKind.mote.map((c) => c.name)).size, 36, '36 张计谋牌应互不相同');
});

test('牌堆剩余张数：发牌与翻中央后各牌堆数量正确', () => {
  const state = newGame(4);
  assert.ok(Array.isArray(state.wuDeck), `state.wuDeck 应是数组，实际 ${typeof state.wuDeck}（顶层字段：${Object.keys(state).join(', ')}）`);
  assert.ok(Array.isArray(state.zhouDeck), 'state.zhouDeck 应是数组');
  assert.ok(Array.isArray(state.moDeck), 'state.moDeck 应是数组');

  assert.equal(state.wuDeck.length, 108 - 3 * 4, `4 人局 wuDeck 应 ${108 - 12} 张，实际 ${state.wuDeck.length}`);
  assert.equal(state.zhouDeck.length, 36 - 4, `4 人局 zhouDeck 应 32 张，实际 ${state.zhouDeck.length}`);
  assert.equal(state.moDeck.length, 36 - 4, `4 人局 moDeck 应 32 张，实际 ${state.moDeck.length}`);

  for (const n of [3, 6]) {
    const other = newGame(n);
    assert.equal(other.wuDeck.length, 108 - 3 * n, `${n} 人局 wuDeck 张数不对`);
    assert.equal(other.moDeck.length, 36 - n, `${n} 人局 moDeck 张数不对`);
    assert.equal(other.zhouDeck.length, 32, `${n} 人局 zhouDeck 应恒为 32 张`);
  }
});

test('触发值：默认固定为 7，显式传入时生效', () => {
  const state = newGame(4, { trigger: 6 });
  assert.equal(triggerOf(state), 6, `trigger 应为 6，实际 ${triggerOf(state)}`);
  const view = engine.view({ state, seat: 0 });
  if (view.trigger !== undefined) {
    assert.equal(view.trigger, 6, `view.trigger 应与 state 一致，实际 ${view.trigger}`);
  }
  const autoTrigger = triggerOf(newGame(4));
  assert.equal(autoTrigger, 7, `不传触发值时应固定为 7，实际 ${autoTrigger}`);
});

/* ============================================================
 * 9. view 契约
 * ============================================================ */

test('view 契约：必需字段齐全、隐藏对手手牌、观战者无手牌、JSON 可序列化', () => {
  const state = newGame(4);
  const seat = state.turnSeat;
  const view = engine.view({ state, seat });

  const required = [
    'turnSeat', 'over', 'log', 'hint', 'myTurn', 'mySeat', 'players', 'board',
    'myHand', 'myField', 'myMoCards', 'canAct', 'pending', 'trigger', 'round',
  ];
  for (const key of required) {
    assert.ok(key in view, `view 缺少必需字段 ${key}（实际字段：${Object.keys(view).join(', ')}）`);
  }
  assert.equal(typeof view.hint, 'string', 'view.hint 应是字符串');
  assert.equal(view.mySeat, seat, `view.mySeat 应为 ${seat}，实际 ${view.mySeat}`);
  assert.equal(view.myTurn, true, '轮到自己时 myTurn 应为 true');
  assert.equal(view.players.length, 4, `view.players 应有 4 项，实际 ${view.players.length}`);
  assert.equal(view.board.length, 4, 'view.board 应有 4 张州郡');
  assert.equal(myHandOfView(view).length, 3, 'view.myHand 应有 3 张');
  assertJsonSerializable(view, 'view');

  for (let i = 0; i < 4; i += 1) {
    const p = vOf(view, i);
    assert.ok(p, `view.players 缺少座位 ${i}`);
    assert.equal(typeof p.name, 'string', `座位 ${i} 应有 name`);
    assert.notEqual(vHandCount(view, i), null, `座位 ${i} 应有手牌数（handCount）`);
    assert.notEqual(vGrain(view, i), null, `座位 ${i} 应有粮草数（grain）`);
    assert.notEqual(vZhouCount(view, i), null, `座位 ${i} 应有州郡数（zhouCount）`);
  }

  // 隐藏对手手牌：塞哨兵牌，view 的 JSON 里绝不能出现哨兵 id
  const opponents = [];
  for (let i = 0; i < 4; i += 1) if (i !== seat) opponents.push(i);
  for (const opp of opponents) {
    setHand(state, opp, [
      { id: `__SECRET_${opp}_0`, name: `密${opp}A`, type: 'wu', faction: 'wei' },
      { id: `__SECRET_${opp}_1`, name: `密${opp}B`, type: 'wen', faction: 'shu' },
      { id: `__SECRET_${opp}_2`, name: `密${opp}C`, type: 'mou', faction: 'wu' },
    ]);
  }
  const masked = engine.view({ state, seat });
  const text = JSON.stringify(masked);
  const leaked = text.match(/__SECRET_\d+_\d/g);
  assert.equal(leaked, null, `view 泄漏了对手手牌内容：${JSON.stringify(leaked)}`);
  for (const opp of opponents) {
    assert.equal(vHandCount(masked, opp), 3, `座位 ${opp} 的手牌数应仍可数（3）`);
  }

  const spectator = engine.view({ state, seat: -1 });
  assert.equal(spectator.myTurn, false, '观战者 myTurn 应为 false');
  assert.deepEqual(myHandOfView(spectator), [], '观战者不应看到任何手牌');
  assertJsonSerializable(spectator, '观战者 view');
});

/* ============================================================
 * 10. 行动一 · 弃牌换粮
 * ============================================================ */

test('行动一 · 弃牌换粮：弃 N 张得 N 粮，手牌减 N，弃牌进弃牌堆', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const hand = handOf(state, seat);
  assert.equal(hand.length, 3, '起始手牌应 3');
  const grain0 = grainOf(state, seat);
  const targets = [hand[0], hand[1]];
  const targetIds = cardIds(targets);
  const targetNames = targets.map((c) => c.name);

  const after = must(actDiscardForGrain(e, state, seat, targetIds), '弃 2 张手牌换粮', state);
  assert.equal(grainOf(after, seat), grain0 + 2, `应得 2 粮（${grain0} → ${grainOf(after, seat)}）\n${digest(after)}`);
  assert.equal(handOf(after, seat).length, 1, `手牌应从 3 减到 1，实际 ${handOf(after, seat).length}\n${digest(after)}`);
  assertSameTurn(state, after, '弃牌换粮');

  const remain = handOf(after, seat).map((c) => c && c.name);
  for (const name of targetNames) {
    assert.ok(!remain.includes(name), `弃掉的「${name}」仍留在手牌里`);
  }
  if (Array.isArray(after.discard)) {
    const pile = after.discard.map((c) => c && c.name);
    for (const name of targetNames) {
      assert.ok(pile.includes(name), `弃掉的「${name}」没进弃牌堆：${pile.join('、')}`);
    }
  }
});

test('行动一 · 弃牌换粮：非法入参返回 { error } 且不改变状态', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const hand = handOf(state, seat);
  const otherSeat = (seat + 1) % 4;

  assertErrorResult(e.action({ state: clone(state), seat, action: { type: 'discardForGrain' } }), '空弃牌');
  assertErrorResult(
    e.action({ state: clone(state), seat, action: { type: 'discardForGrain', cardIds: ['no-such-card'] } }),
    '不存在的牌'
  );
  assertErrorResult(
    e.action({
      state: clone(state),
      seat,
      action: { type: 'discardForGrain', cardIds: [handOf(state, otherSeat)[0].id] },
    }),
    '抢别人手牌'
  );
  // 失败不得扣牌/加粮
  assert.equal(handOf(state, seat).length, 3, '失败的弃牌不得消耗手牌');
  assert.equal(grainOf(state, seat), 2, '失败的弃牌不得加粮');
});

test('行动一 · 弃牌换粮：同一张牌 id 重复出现应被拒绝（不得凭空多产粮）', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const hand = handOf(state, seat);
  const grain0 = grainOf(state, seat);
  // 3 张手牌却提交 4 个 id（第 1 张重复一次）
  const duplicateIds = [hand[0].id, hand[1].id, hand[2].id, hand[0].id];

  const res = e.action({ state: clone(state), seat, action: { type: 'discardForGrain', cardIds: duplicateIds } });
  if (res && res.state) {
    // 若引擎接受，至少不能凭空多产粮（最多 3 张 = 3 粮）
    assert.ok(
      grainOf(res.state, seat) <= grain0 + 3,
      `重复的牌 id 让「弃 3 张」产出了 ${grainOf(res.state, seat) - grain0} 粮草（上限 3）。` +
        `同一张牌被结算了多次，粮草被无限放大。\n${digest(res.state)}`
    );
    assert.equal(
      handOf(res.state, seat).length,
      0,
      `3 张手牌应全部弃完，实际剩 ${handOf(res.state, seat).length}`
    );
  } else {
    assertErrorResult(res, '重复牌 id');
  }
});

/* ============================================================
 * 11. 行动二 · 出牌连锁
 * ============================================================ */

test('出牌连锁 · 自然连锁：同势力同类型连成，武将每接 1 张 +1 粮', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const cards = takeCards(state, ['张辽', '许褚']); // 魏·武
  setHand(state, seat, cards);
  const grain0 = grainOf(state, seat);

  const after = must(actPlayChain(e, state, seat, cardIds(cards)), '魏武自然连锁 2 张', state);
  assert.equal(fieldOf(after, seat).length, 2, `面前区应 2 张，实际 ${fieldOf(after, seat).length}\n${digest(after)}`);
  assert.equal(handOf(after, seat).length, 0, '手牌应清空');
  assert.equal(
    grainOf(after, seat),
    grain0 + 1,
    `武自然连锁 1 次应 +1 粮（${grain0} → ${grainOf(after, seat)}）\n${digest(after)}`
  );
  assert.equal(artifactCount(after, seat), 0, '2 张不成完美连锁，不应有神器');
  assertSameTurn(state, after, '出牌连锁');

  // 3 张：第 2、3 张各触发一次 → +2 粮
  const state2 = newGame(4, { trigger: 9 });
  const seat2 = state2.turnSeat;
  const cards3 = takeCards(state2, ['张辽', '许褚', '典韦']);
  setHand(state2, seat2, cards3);
  const grain3 = grainOf(state2, seat2);
  const after3 = must(actPlayChain(e, state2, seat2, cardIds(cards3)), '魏武自然连锁 3 张', state2);
  assert.equal(fieldOf(after3, seat2).length, 3, '面前区应 3 张');
  assert.equal(
    grainOf(after3, seat2),
    grain3 + 2,
    `3 张魏武应 +2 粮（${grain3} → ${grainOf(after3, seat2)}）`
  );
});

test('完美连锁：3 张自然连锁获得 1 个神器', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const cards = takeCards(state, namesOf('wu', 'shu', 3)); // 关羽/张飞/赵云
  setHand(state, seat, cards);
  const artifact0 = artifactCount(state, seat);

  const after = must(actPlayChain(e, state, seat, cardIds(cards)), '蜀武 3 张完美连锁', state);
  assert.equal(fieldOf(after, seat).length, 3, '面前区应 3 张');
  assert.equal(
    artifactCount(after, seat),
    artifact0 + 1,
    `完美连锁应得 1 神器（${artifact0} → ${artifactCount(after, seat)}）\n${digest(after)}`
  );
  assert.ok(
    Array.isArray(after.log) && after.log.some((line) => String(line).includes('完美')),
    `日志应提到「完美连锁」，实际：${JSON.stringify((after.log || []).slice(-6))}`
  );
});

test('强连锁：既不同势力也不同类型时花 2 粮可接上，但无奖励、不计完美', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const cards = takeCards(state, ['张辽', '诸葛亮']); // 魏武 → 蜀谋：势力、类型都不同
  setHand(state, seat, cards);
  setGrain(state, seat, 5);
  const artifact0 = artifactCount(state, seat);

  const after = must(
    actPlayChain(e, state, seat, cardIds(cards), [false, true]),
    '花 2 粮强连锁（魏武 → 蜀谋）',
    state
  );
  assert.equal(fieldOf(after, seat).length, 2, '强连锁后面前区应 2 张');
  assert.equal(grainOf(after, seat), 3, `强连锁应花 2 粮（5 → 3），实际 ${grainOf(after, seat)}\n${digest(after)}`);
  assert.equal(artifactCount(after, seat), artifact0, '强连锁不得给神器（不算完美连锁）');
  assert.ok(
    grainOf(after, seat) <= 3,
    `强连锁那张不该有武 +1 粮奖励，实际粮草 ${grainOf(after, seat)}（应 3）`
  );
});

test('半连锁：同势力或同类型即可连（零奖励、零粮草），全连锁才有奖励', () => {
  const e = need();
  // ① 同类型不同势力：魏武 → 蜀武，可自然半连锁，不花粮、无 +1 粮奖励
  const s1 = newGame(4, { trigger: 9 });
  const seat1 = s1.turnSeat;
  const cards1 = takeCards(s1, ['张辽', '关羽']);
  setHand(s1, seat1, cards1);
  setGrain(s1, seat1, 5);
  const after1 = must(actPlayChain(e, s1, seat1, cardIds(cards1), [false, false]), '同类型半连锁', s1);
  assert.equal(fieldOf(after1, seat1).length, 2, '同类型半连锁后面前区应 2 张');
  assert.equal(grainOf(after1, seat1), 5, `半连锁不应花粮也不应 +1 粮（应仍 5），实际 ${grainOf(after1, seat1)}`);

  // ② 同势力不同类型：魏武 → 魏文，可自然半连锁，不花粮、无奖励
  const s2 = newGame(4, { trigger: 9 });
  const seat2 = s2.turnSeat;
  const cards2 = takeCards(s2, ['张辽', '荀彧']);
  setHand(s2, seat2, cards2);
  setGrain(s2, seat2, 5);
  const mo0 = moOf(s2, seat2).length;
  const after2 = must(actPlayChain(e, s2, seat2, cardIds(cards2), [false, false]), '同势力半连锁', s2);
  assert.equal(fieldOf(after2, seat2).length, 2, '同势力半连锁后面前区应 2 张');
  assert.equal(grainOf(after2, seat2), 5, `半连锁不应花粮（应仍 5），实际 ${grainOf(after2, seat2)}`);
  assert.equal(moOf(after2, seat2).length, mo0, '文半连锁不应抽计谋卡（只有全连锁给奖励）');

  // ③ 既不同势力也不同类型：不声明强连锁就被拒
  const s3 = newGame(4, { trigger: 9 });
  const seat3 = s3.turnSeat;
  const cards3 = takeCards(s3, ['张辽', '诸葛亮']);
  setHand(s3, seat3, cards3);
  const natural = attempt(e, s3, seat3, [
    { type: 'playChain', cards: cards3.map((c) => ({ cardId: c.id })), strongLinks: [false, false] },
    { type: 'playChain', cardIds: cardIds(cards3), strongLinks: [false, false] },
  ]);
  assert.ok(!natural.state, `「魏武 → 蜀谋」不应能自然连锁，但引擎接受了：${digest(natural.state || {})}`);
});

test('完美连锁：必须是 3 张「同势力 + 同类型」全连锁，半连锁不算', () => {
  const e = need();
  // 魏武 → 魏文 → 魏武：每段都只是「同势力」半连锁，不得给神器
  const s1 = newGame(4, { trigger: 9 });
  const seat1 = s1.turnSeat;
  const cards1 = takeCards(s1, ['张辽', '荀彧', '许褚']);
  setHand(s1, seat1, cards1);
  const art0 = artifactCount(s1, seat1);
  const after1 = must(actPlayChain(e, s1, seat1, cardIds(cards1), [false, false, false]), '半连锁 3 张', s1);
  assert.equal(fieldOf(after1, seat1).length, 3, '面前区应 3 张');
  assert.equal(artifactCount(after1, seat1), art0, '半连锁凑满 3 张不得给神器');

  // 同势力 + 同类型 3 张 → 得神器
  const s2 = newGame(4, { trigger: 9 });
  const seat2 = s2.turnSeat;
  const cards2 = takeCards(s2, ['张辽', '许褚', '典韦']);
  setHand(s2, seat2, cards2);
  const art2 = artifactCount(s2, seat2);
  const after2 = must(actPlayChain(e, s2, seat2, cardIds(cards2)), '魏武全连锁 3 张', s2);
  assert.equal(artifactCount(after2, seat2), art2 + 1, '全连锁 3 张应得 1 神器');
});

test('强连锁粮草不足 / 非法目标 → 返回 { error } 且不抛异常、不扣资源', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const cards = takeCards(state, ['张辽', '诸葛亮']); // 魏武 → 蜀谋：势力类型都不同
  setHand(state, seat, cards);
  setGrain(state, seat, 1);

  const res = actPlayChain(e, state, seat, cardIds(cards), [false, true]);
  assert.ok(!res.state, `粮草只有 1 时强连锁应被拒绝，实际成功：${digest(res.state || {})}`);
  assert.equal(typeof res.error, 'string', '应返回中文 error');
  assert.equal(handOf(state, seat).length, 2, '失败的强连锁不得消耗手牌');
  assert.equal(grainOf(state, seat), 1, '失败的强连锁不得扣粮');

  assertErrorResult(
    e.action({ state: clone(state), seat, action: { type: 'playChain', cards: [{ cardId: 'ghost-card' }] } }),
    '出牌：不存在的牌'
  );
  const otherSeat = (seat + 1) % 4;
  assertErrorResult(
    e.action({
      state: clone(state),
      seat,
      action: { type: 'playChain', cards: [{ cardId: handOf(state, otherSeat)[0].id }] },
    }),
    '出牌：别人的牌'
  );
});

test('出牌连锁 · 文连锁抽 1 张计谋卡（v5.4 与谋士一致）', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const cards = takeCards(state, namesOf('wen', 'wei', 2)); // 荀彧、程昱
  setHand(state, seat, cards);
  setMo(state, seat, []);
  const moDeckBefore = Array.isArray(state.moDeck) ? state.moDeck.length : null;

  const after = must(actPlayChain(e, state, seat, cardIds(cards)), '魏文自然连锁 2 张', state);
  assert.equal(fieldOf(after, seat).length, 2, '文臣连锁后面前区应 2 张（打出的牌不弃置）');
  assert.equal(
    moOf(after, seat).length,
    1,
    `文臣自然连锁应抽 1 张计谋（0 → 1），实际 ${moOf(after, seat).length}\n${digest(after)}`
  );
  if (moDeckBefore !== null) {
    assert.equal(after.moDeck.length, moDeckBefore - 1, `计谋牌堆应少 1 张（${moDeckBefore} → ${after.moDeck.length}）`);
  }
  assertJsonSerializable(engine.view({ state: after, seat }).pending, '文连锁后的 pending');
});

test('出牌连锁 · 谋连锁抽 1 张计谋卡', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const cards = takeCards(state, namesOf('mou', 'wei', 2)); // 郭嘉、贾诩
  setHand(state, seat, cards);
  setMo(state, seat, []);
  const moDeckBefore = Array.isArray(state.moDeck) ? state.moDeck.length : null;

  const after = must(actPlayChain(e, state, seat, cardIds(cards)), '魏谋自然连锁 2 张', state);
  assert.equal(fieldOf(after, seat).length, 2, '谋士连锁后面前区应 2 张');
  assert.equal(
    moOf(after, seat).length,
    1,
    `谋士自然连锁应抽 1 张计谋（0 → 1），实际 ${moOf(after, seat).length}\n${digest(after)}`
  );
  if (moDeckBefore !== null) {
    assert.equal(after.moDeck.length, moDeckBefore - 1, `计谋牌堆应少 1 张（${moDeckBefore} → ${after.moDeck.length}）`);
  }
});

/* ============================================================
 * 12. 行动三 · 起事
 * ============================================================ */

/**
 * 确保某州郡在中央，并把面前区/粮草摆好。
 *
 * 注意：补牌时**不能**无条件 `board.pop()` —— 若同一用例内多次调用本函数，
 * pop 可能把上一次刚放好的目标城弹掉，导致「城突然不在中央」的假故障
 * （这个坑真实踩过：曾伪装成引擎偶发 bug，实际是测试替身污染场面）。
 * 这里改为：优先挤掉一张「非目标城」，并且绝不挤掉已通过本函数放入的城。
 */
const RIG_KEEP = new Set();
function rigUprisingScene(state, seat, zhouName, fieldCards, grain) {
  const board = boardOf(state);
  let target = board.find((c) => c && c.name === zhouName);
  if (!target) {
    target = pullCard(state, zhouName);
    assert.ok(target, `牌堆里找不到州郡「${zhouName}」`);
    if (board.length >= 4) {
      // 找一张可以安全挤掉的：不是目标城、也不是之前 rig 进来的城
      const evictIdx = board.findIndex((c) => c && c.name !== zhouName && !RIG_KEEP.has(c.name));
      assert.ok(evictIdx >= 0, `中央没有可安全挤掉的州郡，无法放入「${zhouName}」`);
      // 挤掉的城要回牌堆，否则同一次测试里再 rig 它就会「牌堆里找不到」
      const evicted = board.splice(evictIdx, 1)[0];
      if (evicted && Array.isArray(state.zhouDeck)) state.zhouDeck.push(evicted);
    }
    board.push(target);
  }
  RIG_KEEP.add(zhouName);
  setField(state, seat, fieldCards);
  if (grain !== undefined) setGrain(state, seat, grain);
  return target;
}

test('起事：满足 requirement 占城得分、中央补 1 张、面前区牌被消耗', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const fieldCards = takeCards(state, ['张辽', '关羽', '孙策']); // 三个不同势力的武
  const target = rigUprisingScene(state, seat, '徐州', fieldCards); // 徐州 1 分，任意武×3
  const boardBefore = boardNamesOf(state);
  const deckBefore = state.zhouDeck.length;

  const after = must(actStartUprising(e, state, seat, target), '起事占徐州（任意武将×3）', state);

  assert.equal(zhouCountOf(after, seat), 1, `应占下 1 座州郡，实际 ${zhouCountOf(after, seat)}\n${digest(after)}`);
  assert.deepEqual(zhouNamesOf(after, seat), ['徐州'], `占下的应是徐州，实际 ${zhouNamesOf(after, seat).join('、')}`);
  assert.equal(fieldOf(after, seat).length, 0, `面前区 3 张应被弃置，实际还剩 ${fieldOf(after, seat).length}`);
  assert.equal(boardOf(after).length, 4, `中央应补满 4 张，实际 ${boardOf(after).length}`);
  assert.ok(!boardNamesOf(after).includes('徐州'), '已占领的徐州不该仍留在中央');
  assert.equal(after.zhouDeck.length, deckBefore - 1, `中央补牌应从 zhouDeck 取（${deckBefore} → ${after.zhouDeck.length}）`);
  assert.ok(boardBefore.includes('徐州'), '场景搭建失败：徐州本应在中央');
  assert.equal(zhouPointsOf(after, seat), 1, `徐州 1 分，实际 ${zhouPointsOf(after, seat)}`);

  const view = engine.view({ state: after, seat });
  const points = vZhouPoints(view, seat);
  if (points !== null) assert.equal(points, 1, `view 里座位 ${seat} 分值应为 1，实际 ${points}`);
  assertSameTurn(state, after, '起事');
});

test('起事：条件不满足时被拒绝，且不消耗任何资源', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const fieldCards = takeCards(state, ['张辽', '许褚', '关羽']); // 官渡要 魏×3，这里只有 2 魏
  const target = rigUprisingScene(state, seat, '官渡', fieldCards, 5);

  const res = actStartUprising(e, state, seat, target, { useArtifact: false });
  assert.ok(!res.state, `不满足「魏×3」时不应起事成功，实际成功：${digest(res.state || {})}`);
  assert.equal(typeof res.error, 'string', '应返回中文 error');
  assert.equal(zhouCountOf(state, seat), 0, '失败的起事不得占城');
  assert.equal(fieldOf(state, seat).length, 3, '失败的起事不得消耗面前区');
});

test('起事：先到先得——同一张州郡不能被占两次', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const first = state.turnSeat;
  const fieldCards = takeCards(state, ['张辽', '关羽', '孙策']);
  const target = rigUprisingScene(state, first, '徐州', fieldCards, 5);
  const after = must(actStartUprising(e, state, first, target), '座位 0 占徐州', state);

  const second = (first + 1) % 4;
  const res = actStartUprising(e, after, second, '徐州');
  assert.ok(!res.state, `徐州已被占，第二个玩家不该还能占：${digest(res.state || {})}`);
  assert.equal(zhouCountOf(after, second), 0, '第二个玩家不应拿到徐州');
  assert.equal(zhouCountOf(after, first), 1, '徐州仍应属于第一个玩家');
});

test('神器顶替：缺 1 个条件时弃 1 个神器可起事成功', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const fieldCards = takeCards(state, ['张辽', '许褚']); // 徐州要 武×3，少 1
  const target = rigUprisingScene(state, seat, '徐州', fieldCards, 5);
  setArtifacts(state, seat, 1);

  const noArtifact = actStartUprising(e, state, seat, target, { useArtifact: false });
  assert.ok(!noArtifact.state, '缺 1 个条件且不弃神器时不该成功');

  const after = must(
    actStartUprising(e, state, seat, target, { useArtifact: true }),
    '弃 1 神器顶替缺的 1 个条件',
    state
  );
  assert.equal(zhouCountOf(after, seat), 1, `应占下徐州，实际 ${zhouCountOf(after, seat)}\n${digest(after)}`);
  assert.equal(
    artifactCount(after, seat),
    0,
    `神器应被消耗（1 → ${artifactCount(after, seat)}）\n${digest(after)}`
  );
  assert.equal(fieldOf(after, seat).length, 0, '面前区 2 张应被弃置');
  assert.equal(zhouPointsOf(after, seat), 1, `徐州 1 分，实际 ${zhouPointsOf(after, seat)}`);
});

test('神器顶替：没有神器时缺条件的起事必须失败', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const fieldCards = takeCards(state, ['张辽', '许褚']);
  const target = rigUprisingScene(state, seat, '徐州', fieldCards, 5);
  setArtifacts(state, seat, 0);

  const res = actStartUprising(e, state, seat, target, { useArtifact: true });
  assert.ok(!res.state, `没有神器却要用神器顶替，不应成功：${digest(res.state || {})}`);
  assert.equal(typeof res.error, 'string');
  assert.equal(fieldOf(state, seat).length, 2, '失败的起事不得消耗面前区');
});

/* ============================================================
 * 13. 连锁起事
 * ============================================================ */

test('连锁起事：本回合出过牌 → 花 2 粮可同回合起事', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const hand = takeCards(state, ['张辽', '许褚', '典韦']);
  setHand(state, seat, hand);
  setGrain(state, seat, 2);

  const board = boardOf(state);
  let target = board.find((c) => c && c.name === '徐州');
  if (!target) {
    target = pullCard(state, '徐州');
    assert.ok(target, '牌堆里找不到徐州');
    board.pop();
    board.push(target);
  }

  const chained = must(actPlayChain(e, state, seat, cardIds(hand)), '魏武 3 张连锁', state);
  assert.equal(fieldOf(chained, seat).length, 3, '面前区应 3 张魏武');
  const grainAfterChain = grainOf(chained, seat);
  assert.equal(grainAfterChain, 4, `3 张魏武应 +2 粮（2 → 4），实际 ${grainAfterChain}\n${digest(chained)}`);

  const after = must(
    actStartUprising(e, chained, seat, target, { linkUprising: true }),
    '出牌后连锁起事占徐州',
    chained
  );
  assert.equal(zhouCountOf(after, seat), 1, `连锁起事应占下徐州，实际 ${zhouCountOf(after, seat)}\n${digest(after)}`);
  assert.equal(
    grainOf(after, seat),
    grainAfterChain - 2,
    `连锁起事应花 2 粮（${grainAfterChain} → ${grainAfterChain - 2}），实际 ${grainOf(after, seat)}`
  );
  assert.equal(fieldOf(after, seat).length, 0, '面前区牌应被起事消耗');
});

test('连锁起事：未出牌时（本回合已弃牌换粮）不能起事', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;

  const hand = handOf(state, seat);
  const afterDiscard = must(actDiscardForGrain(e, state, seat, cardIds([hand[0]])), '弃 1 张手牌换粮', state);

  // 面前区摆 3 张武（模拟之前回合攒的兵），再试图起事
  const fieldCards = takeCards(afterDiscard, ['张辽', '关羽', '孙策']);
  setField(afterDiscard, seat, fieldCards);
  setGrain(afterDiscard, seat, 6);
  const board = boardOf(afterDiscard);
  let target = board.find((c) => c && c.name === '徐州');
  if (!target) {
    target = pullCard(afterDiscard, '徐州');
    board.pop();
    board.push(target);
  }

  const res = actStartUprising(e, afterDiscard, seat, target);
  assert.ok(
    !res.state,
    `本回合已执行「弃牌换粮」，不能再起事（每回合只 1 个行动），但引擎接受了：${digest(res.state || {})}`
  );
  assert.equal(typeof res.error, 'string');
  assert.equal(zhouCountOf(afterDiscard, seat), 0, '被拒绝的起事不得占城');
});

test('连锁起事：每回合最多 1 次', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;

  // 完全自建场景，不依赖 pullCard/takeCards（它们会跨位置摘牌，偶发破坏中央）
  const mkCard = (id, name, type, faction) => ({ id, name, type, faction });
  const gd = { id: 'zT15', name: '官渡', value: 3, baseValue: 3, text: '魏势力 ×3', need: [{ kind: 'faction', faction: 'wei', count: 3 }], valueBonus: 0, lockedBy: [], owner: null };
  const xz = { id: 'zT01', name: '徐州', value: 1, baseValue: 1, text: '任意武将 ×3', need: [{ kind: 'any', type: 'wu', count: 3 }], valueBonus: 0, lockedBy: [], owner: null };
  state.board = [gd, xz];

  const weiHand = [
    mkCard('cT1', '张辽', 'wu', 'wei'),
    mkCard('cT2', '许褚', 'wu', 'wei'),
    mkCard('cT3', '典韦', 'wu', 'wei'),
  ];
  state.players[seat].hand = weiHand.slice();
  state.players[seat].grain = 10;
  state.players[seat].field = [];

  const chained = must(actPlayChain(e, state, seat, cardIds(weiHand)), '魏武 3 张连锁', state);
  const gdNow = chained.board.find((z) => z && z.name === '官渡');
  assert.ok(gdNow, `连锁后中央应有官渡，实际：${chained.board.map((z) => z && z.name).join(',')}`);

  const u1 = e.action({
    state: chained,
    seat,
    action: { type: 'startUprising', zhouId: gdNow.id, linkUprising: true, useArtifact: false },
  });
  assert.ok(!u1.error, `第 1 次连锁起事失败：${u1.error}`);
  const first = u1.state;
  assert.equal(zhouCountOf(first, seat), 1, `第 1 次应占 1 城，实际 ${zhouCountOf(first, seat)}`);
  assert.equal(first.players[seat].linkUprisingUsed, true, '应标记连锁起事已用');

  // 补 3 张武，满足徐州「任意武×3」
  first.players[seat].field = [
    mkCard('cT4', '张郃', 'wu', 'wei'),
    mkCard('cT5', '徐晃', 'wu', 'wei'),
    mkCard('cT6', '曹仁', 'wu', 'wei'),
  ];
  first.players[seat].grain = 10;

  const xzNow = first.board.find((z) => z && z.name === '徐州');
  assert.ok(xzNow, `第 1 次后中央应有徐州，实际：${first.board.map((z) => z && z.name).join(',')}`);

  const u2 = e.action({
    state: JSON.parse(JSON.stringify(first)),
    seat,
    action: { type: 'startUprising', zhouId: xzNow.id, linkUprising: true },
  });
  assert.ok(!!u2.error, `规则「连锁起事每回合最多 1 次」，第 2 次必须被拒，实际：${JSON.stringify(u2.state && u2.state.players[seat].zhous)}`);
  assert.equal(typeof u2.error, 'string', '应返回中文 error');
  assert.equal(zhouCountOf(first, seat), 1, '被拒绝的第 2 次不得占城');
  assert.equal(fieldOf(first, seat).length, 3, '被拒绝的第 2 次不得消耗面前区');
});

/* ============================================================
 * 14. 回合结束
 * ============================================================ */

test('回合结束：手牌补到 3 张，面前区与州郡不动，换下一位', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const hand = handOf(state, seat);
  setHand(state, seat, [hand[0]]);
  const fieldCards = takeCards(state, ['张辽', '关羽']);
  setField(state, seat, fieldCards);
  const fieldIdsBefore = cardIds(fieldOf(state, seat));

  const after = must(actEndTurn(e, state, seat), '结束回合（手牌 1 → 3）', state);
  assert.equal(
    handOf(after, seat).length,
    3,
    `回合结束应补到 3 张，实际 ${handOf(after, seat).length}\n${digest(after)}`
  );
  assert.deepEqual(
    cardIds(fieldOf(after, seat)),
    fieldIdsBefore,
    `面前区不应受回合结束影响（期望 ${fieldIdsBefore.join(',')}，实际 ${cardIds(fieldOf(after, seat)).join(',')}）`
  );
  assert.equal(zhouCountOf(after, seat), 0, '回合结束不应改变已占领州郡');
  assert.notEqual(after.turnSeat, seat, '结束后应换到下一位玩家');
});

test('回合结束：手牌多于 3 张时弃到 3 张', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  setHand(state, seat, takeCards(state, ['张辽', '关羽', '孙策', '荀彧', '郭嘉']));

  const after = must(actEndTurn(e, state, seat), '结束回合（手牌 5 → 3）', state);
  assert.equal(
    handOf(after, seat).length,
    3,
    `回合结束手牌应弃到 3 张，实际 ${handOf(after, seat).length}\n${digest(after)}`
  );
});

/* ============================================================
 * 15. 计谋卡（三张代表性）
 * ============================================================ */

/** 把某张计谋「独占」进自己的计谋手牌（替换原有计谋，便于精确断言数量） */
function giveMote(state, seat, name) {
  const existing = moOf(state, seat).find((m) => m && m.name === name);
  if (existing) {
    setMo(state, seat, [existing]);
    return existing;
  }
  // takeCard 会先从牌堆里摘真牌，摘不到才按说明书名录合成
  const mote = takeCard(state, name);
  setMo(state, seat, [mote]);
  return mote;
}

test('计谋 34 苦肉计：弃 1 张手牌 → 得 1 神器 + 1 粮', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const mote = giveMote(state, seat, '苦肉计');
  setArtifacts(state, seat, 0);
  const grain0 = grainOf(state, seat);
  const handSize0 = handOf(state, seat).length;
  assert.equal(handSize0, 3, '起始手牌应 3 张');

  const after = must(actPlayMote(e, state, seat, mote, { cardId: handOf(state, seat)[0].id }), '打苦肉计', state);

  assert.equal(
    artifactCount(after, seat),
    1,
    `苦肉计应得 1 神器（0 → ${artifactCount(after, seat)}）\n${digest(after)}`
  );
  assert.equal(
    grainOf(after, seat),
    grain0 + 1,
    `苦肉计应得 1 粮（${grain0} → ${grainOf(after, seat)}）\n${digest(after)}`
  );
  assert.equal(
    handOf(after, seat).length,
    handSize0 - 1,
    `苦肉计应弃 1 张手牌（${handSize0} → ${handSize0 - 1}），实际 ${handOf(after, seat).length}`
  );
  assert.equal(moOf(after, seat).length, 0, '打出的计谋应离开计谋手牌');
  assertSameTurn(state, after, '打计谋（不占行动）');
});

test('计谋 19 釜底抽薪：目标对手失去 3 粮草（不足则全失）', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const target = (seat + 1) % 4;
  const mote = giveMote(state, seat, '釜底抽薪');
  setGrain(state, target, 5);
  const myGrain0 = grainOf(state, seat);

  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打釜底抽薪（目标 -3 粮）', state);
  assert.equal(
    grainOf(after, target),
    2,
    `目标应从 5 粮变 2 粮，实际 ${grainOf(after, target)}\n${digest(after)}`
  );
  assert.equal(grainOf(after, seat), myGrain0, '釜底抽薪不改变自己粮草');
  assert.equal(moOf(after, seat).length, 0, '打出的计谋应离开计谋手牌');

  // 目标不足 3 粮时全失，不出现负数
  const state2 = newGame(4, { trigger: 9 });
  const seat2 = state2.turnSeat;
  const target2 = (seat2 + 1) % 4;
  const mote2 = giveMote(state2, seat2, '釜底抽薪');
  setGrain(state2, target2, 2);
  const after2 = must(actPlayMote(e, state2, seat2, mote2, { targetSeat: target2 }), '釜底抽薪（目标只有 2 粮）', state2);
  assert.equal(grainOf(after2, target2), 0, `2 粮时全失应为 0，实际 ${grainOf(after2, target2)}`);
});

test('计谋 29 树上开花：本回合起事条件 −1 张（最少 1 张）', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const seat = state.turnSeat;
  const fieldCards = takeCards(state, ['张辽', '许褚']); // 徐州要 武×3，少 1
  const target = rigUprisingScene(state, seat, '徐州', fieldCards, 6);
  setArtifacts(state, seat, 0); // 明确没有神器，只能靠树上开花

  const before = actStartUprising(e, state, seat, target, { useArtifact: false });
  assert.ok(!before.state, '只有 2 张武时本不该能起事');

  const mote = giveMote(state, seat, '树上开花');
  const afterMote = must(actPlayMote(e, state, seat, mote), '打树上开花', state);
  assert.equal(moOf(afterMote, seat).length, 0, '计谋应已打出');
  assert.equal(fieldOf(afterMote, seat).length, 2, '打计谋不应动面前区');

  const after = must(actStartUprising(e, afterMote, seat, target), '树上开花后以 2 张武起事', afterMote);
  assert.equal(
    zhouCountOf(after, seat),
    1,
    `树上开花后应能占下徐州，实际 ${zhouCountOf(after, seat)}\n${digest(after)}`
  );
  assert.deepEqual(zhouNamesOf(after, seat), ['徐州'], '占下的应是徐州');
});

/* ============================================================
 * 16. 终局与计分
 * ============================================================ */

/** 反复 endTurn 直到 over */
function playOutRound(e, state, maxSteps = 30) {
  let current = state;
  let guard = 0;
  while (!current.over && guard < maxSteps) {
    const step = actEndTurn(e, current, current.turnSeat);
    assert.ok(step.state, `推进大轮时 endTurn 失败：${step.error}\n${digest(current)}`);
    current = step.state;
    guard += 1;
  }
  return current;
}

test('终局：占城数达 trigger → 本大轮打完 → over，比分值总和', () => {
  const e = need();
  const TRIGGER = 5;
  const state = newGame(3, { trigger: TRIGGER });
  assert.equal(triggerOf(state), TRIGGER, `trigger 应为 ${TRIGGER}`);

  const seat = state.turnSeat;
  // 先握 4 座 4 分城（16 分），本次再占 1 座 1 分城 → 5 座 17 分
  const fourPoint = ZHOU_CARDS.filter((c) => c.value === 4).map((c) => zhouIdByName(state, c.name));
  setZhou(state, seat, fourPoint.slice(0, 4));
  assert.equal(zhouCountOf(state, seat), 4, '场景搭建：座位 0 应已有 4 座城');

  const fieldCards = takeCards(state, ['张辽', '关羽', '孙策']);
  const target = rigUprisingScene(state, seat, '徐州', fieldCards, 5); // 徐州 1 分，任意武×3

  const afterUprising = must(actStartUprising(e, state, seat, target), '第 5 座城起事（触发终局）', state);
  assert.equal(
    zhouCountOf(afterUprising, seat),
    TRIGGER,
    `座位 0 应达 ${TRIGGER} 座城，实际 ${zhouCountOf(afterUprising, seat)}\n${digest(afterUprising)}`
  );
  assert.equal(zhouPointsOf(afterUprising, seat), 17, `座位 0 应 17 分（4×4+1），实际 ${zhouPointsOf(afterUprising, seat)}`);
  assert.equal(
    afterUprising.over,
    null,
    '刚触发终局时本大轮还没打完，over 应仍为 null（必须打完整轮才结算）'
  );

  const final = playOutRound(e, afterUprising);
  assert.ok(final.over, `本大轮打完后应结束\n${digest(final)}`);

  const winners = winnerSeatsOf(final.over);
  assert.ok(Array.isArray(winners), `over 应含 winnerSeats，实际 ${JSON.stringify(final.over)}`);
  assert.deepEqual(
    winners,
    [seat],
    `座位 ${seat} 17 分、其他人 0 分，应独胜。实际获胜：${JSON.stringify(winners)}\n`
      + `各座位分值：${playersOf(final).map((p, i) => `座位${i}=${zhouPointsOf(final, i)}分/${zhouCountOf(final, i)}张`).join('，')}`
  );

  const view = engine.view({ state: final, seat });
  assert.equal(view.myTurn, false, '结束后 myTurn 应为 false');
  assert.ok(view.over, '结束后 view.over 不应为 null');
  assert.equal(typeof view.hint, 'string');
  assertJsonSerializable(final, '终局 state');
  assertJsonSerializable(view, '终局 view');

  // 结束后任何操作都应被拒绝
  assertErrorResult(e.action({ state: clone(final), seat, action: { type: 'endTurn' } }), '终局后 endTurn');
});

test('计分：分值相同时比州郡张数（张数多者胜）', () => {
  const e = need();
  const TRIGGER = 5;
  const state = newGame(4, { trigger: TRIGGER });
  const seat = state.turnSeat;
  const other = (seat + 1) % 4;

  // 座位 seat：4 座 1 分城（小沛/下邳/汝南/平原），本次再占徐州 → 5 分 / 5 张
  setZhou(state, seat, ['小沛', '下邳', '汝南', '平原'].map((n) => zhouIdByName(state, n)));
  // 座位 other：长安(4 分) + 宛城(1 分) → 5 分 / 2 张
  setZhou(state, other, ['长安', '宛城'].map((n) => zhouIdByName(state, n)));

  const fieldCards = takeCards(state, ['张辽', '关羽', '孙策']);
  const target = rigUprisingScene(state, seat, '徐州', fieldCards, 5);
  const afterUprising = must(actStartUprising(e, state, seat, target), '座位 0 占徐州（第 5 座城）', state);

  assert.equal(zhouCountOf(afterUprising, seat), 5, `座位 0 应有 5 座城，实际 ${zhouCountOf(afterUprising, seat)}`);
  assert.equal(zhouCountOf(afterUprising, other), 2, `座位 1 应有 2 座城，实际 ${zhouCountOf(afterUprising, other)}`);
  assert.equal(zhouPointsOf(afterUprising, seat), 5, `座位 0 应 5 分，实际 ${zhouPointsOf(afterUprising, seat)}`);
  assert.equal(zhouPointsOf(afterUprising, other), 5, `座位 1 应 5 分，实际 ${zhouPointsOf(afterUprising, other)}`);

  const final = playOutRound(e, afterUprising, 40);
  assert.ok(final.over, `本大轮应打完\n${digest(final)}`);

  const winners = winnerSeatsOf(final.over);
  assert.ok(Array.isArray(winners), `over 应含 winnerSeats，实际 ${JSON.stringify(final.over)}`);
  assert.deepEqual(
    winners,
    [seat],
    `同为 5 分时张数多者（座位 ${seat} 5 张 vs 座位 ${other} 2 张）应胜，实际 ${JSON.stringify(winners)}\n${digest(final)}`
  );
});

test('计分：分值高者胜，即使州郡张数更少（分值优先于张数）', () => {
  const e = need();
  const TRIGGER = 5;
  const state = newGame(4, { trigger: TRIGGER });
  const poor = state.turnSeat;      // 城少但分高
  const rich = (state.turnSeat + 1) % 4; // 城多但分低 → 触发终局

  // poor：3 座 4 分城 = 12 分 / 3 张（长安、益州、邺城）
  setZhou(state, poor, ['长安', '益州', '邺城'].map((n) => zhouIdByName(state, n)));
  // rich：4 座 1 分城 = 4 分 / 4 张，本次再占徐州（1 分）→ 5 分 / 5 张，达到触发值
  setZhou(state, rich, ['小沛', '下邳', '汝南', '平原'].map((n) => zhouIdByName(state, n)));

  assert.equal(zhouPointsOf(state, poor), 12, `场景搭建：poor 应 12 分，实际 ${zhouPointsOf(state, poor)}`);
  assert.equal(zhouCountOf(state, poor), 3, '场景搭建：poor 应 3 座城');
  assert.equal(zhouPointsOf(state, rich), 4, `场景搭建：rich 应 4 分，实际 ${zhouPointsOf(state, rich)}`);

  // 让 rich 出手占徐州，凑到 5 座城触发终局
  const fieldCards = takeCards(state, ['张辽', '关羽', '孙策']);
  const target = rigUprisingScene(state, rich, '徐州', fieldCards, 5);
  state.turnSeat = rich; // 场景搭建：轮到 rich 行动
  const afterUprising = must(actStartUprising(e, state, rich, target), 'rich 占徐州（第 5 座城，触发终局）', state);
  assert.equal(zhouCountOf(afterUprising, rich), 5, `rich 应 5 座城，实际 ${zhouCountOf(afterUprising, rich)}`);
  assert.equal(zhouPointsOf(afterUprising, rich), 5, `rich 应 5 分，实际 ${zhouPointsOf(afterUprising, rich)}`);
  assert.equal(afterUprising.over, null, '触发终局时应先打完整轮');

  const final = playOutRound(e, afterUprising, 40);
  assert.ok(final.over, `本大轮应打完\n${digest(final)}`);

  const winners = winnerSeatsOf(final.over);
  const scoreLine = playersOf(final)
    .map((p, i) => `座位${i}=${zhouPointsOf(final, i)}分/${zhouCountOf(final, i)}张`)
    .join('，');
  assert.deepEqual(
    winners,
    [poor],
    `说明书第 4 节：比分值总和，分值最高者胜。座位 ${poor} 12 分 / 3 张 应胜座位 ${rich} 5 分 / 5 张。` +
      `实际获胜：${JSON.stringify(winners)}\n各座位：${scoreLine}\n`
      + `（若这里判给了座位 ${rich}，说明终局计分退化成「比张数」了，分值没算进去）`
  );
});

test('终局计分：over.scores 的分值必须与 view 里同座位的分值一致（分值被算成 0 的回归）', () => {
  const e = need();
  const TRIGGER = 4;
  const state = newGame(4, { trigger: TRIGGER });
  const seat = state.turnSeat;

  // 座位 seat 握 3 座 4 分城（12 分），本次再占徐州 → 4 座 13 分，达到 trigger
  setZhou(state, seat, ['长安', '益州', '邺城'].map((n) => zhouIdByName(state, n)));
  const fieldCards = takeCards(state, ['张辽', '关羽', '孙策']);
  const target = rigUprisingScene(state, seat, '徐州', fieldCards, 5);

  const afterUprising = must(actStartUprising(e, state, seat, target), '座位 0 占徐州（第 4 座城）', state);
  assert.equal(zhouCountOf(afterUprising, seat), TRIGGER, '场景搭建：应达触发值');

  const final = playOutRound(e, afterUprising, 40);
  assert.ok(final.over, `本大轮应打完\n${digest(final)}`);

  // view 里算出的分值（view 有 ZHOUS 兜底，通常是正确的）
  const view = engine.view({ state: final, seat });
  const viewPoints = vZhouPoints(view, seat);
  const expectPoints = zhouPointsOf(final, seat);

  assert.equal(expectPoints, 13, `场景搭建：座位 ${seat} 应 13 分（4+4+4+1），实际 ${expectPoints}`);

  // over.scores 必须对得上
  const scores = final.over && final.over.scores;
  if (!Array.isArray(scores)) {
    // 引擎没暴露 scores 也不强求，但至少 winnerSeats 必须正确
    const winners = winnerSeatsOf(final.over);
    assert.deepEqual(
      winners,
      [seat],
      `座位 ${seat} 13 分 / 4 张，其余 0 分 0 张，应独胜。实际 ${JSON.stringify(winners)}\n${digest(final)}`
    );
    return;
  }

  const mine = scores.find((s) => s && s.seat === seat);
  assert.ok(mine, `over.scores 应含座位 ${seat}，实际 ${JSON.stringify(scores)}`);

  assert.equal(
    typeof mine.points,
    'number',
    `over.scores[座位 ${seat}] 应有数字型 points 字段，实际 ${JSON.stringify(mine)}`
  );
  // 基础分必须与 view 的州郡分值一致（首达奖励另计，不能混进州郡分里）
  assert.equal(
    typeof mine.basePoints,
    'number',
    `over.scores[座位 ${seat}] 应有 basePoints（州郡分），实际 ${JSON.stringify(mine)}`
  );
  assert.equal(
    mine.basePoints,
    expectPoints,
    `终局计分错误：over.scores 给座位 ${seat} 算的州郡分是 ${mine.basePoints} 分，` +
      `但该座位实际占的是 长安(4)+益州(4)+邺城(4)+徐州(1) = ${expectPoints} 分。` +
      `\n很可能是因为已占领的州郡被从 state.board 里移除了，而 finishGame 用 ` +
      `state.board.find(id) 去查分值，查不到就当 0 分 —— 所有玩家的分值都会算成 0，` +
      `最终胜负退化成「比张数」。` +
      `\nview 里同座位算出 ${viewPoints} 分（它有 ZHOUS 兜底），可见分值本身是能算对的。` +
      `\nover.scores 全量：${JSON.stringify(scores)}\n${digest(final)}`
  );
  // 该座位最先达到触发值 → 额外 +3
  assert.equal(mine.bonus, 3, `座位 ${seat} 首达，应得 3 分奖励，实际 ${mine.bonus}`);
  assert.equal(
    mine.points,
    expectPoints + 3,
    `座位 ${seat} 总分应为州郡 ${expectPoints} + 首达奖励 3 = ${expectPoints + 3}，实际 ${mine.points}`
  );
  assert.equal(
    mine.zhouCount,
    TRIGGER,
    `over.scores 里座位 ${seat} 的 zhouCount 应为 ${TRIGGER}，实际 ${mine.zhouCount}`
  );

  // 其余三个座位都该是 0 分 0 张
  for (let i = 0; i < 4; i += 1) {
    if (i === seat) continue;
    const other = scores.find((s) => s && s.seat === i);
    if (!other) continue;
    assert.equal(other.points, 0, `座位 ${i} 没占城，分值应为 0，实际 ${other.points}`);
    assert.equal(other.zhouCount, 0, `座位 ${i} 没占城，张数应为 0，实际 ${other.zhouCount}`);
  }
});

/* ============================================================
 * 16.4 加赛轮（追分轮）：达触发值后，本大轮打完再战一整轮才结算
 * ============================================================ */

/** 连续「结束回合」推进 n 个回合，不动用任何动作（纯让时间流过去） */
function endTurns(e, state, n) {
  let cur = state;
  for (let i = 0; i < n; i += 1) {
    if (cur.over) break;
    cur = must(actEndTurn(e, cur, cur.turnSeat), '推进回合（第 ' + (i + 1) + ' 步）', cur);
  }
  return cur;
}

test('加赛轮：达触发值后不立即结束，本大轮打完再战一整轮，追分轮打完才结算', () => {
  const e = need();
  const TRIGGER = 4;
  const state = newGame(3, { trigger: TRIGGER });
  const seat = state.order[0];
  const roundAtTrigger = state.round;
  const seats = state.order.length;

  // 领先者已握 3 座 4 分城（12 分），本次占徐州（1 分）→ 13 分 / 4 城，达触发值
  setZhou(state, seat, ['长安', '益州', '邺城'].map((n) => zhouIdByName(state, n)));
  const fieldCards = takeCards(state, ['张辽', '关羽', '孙策']);
  const target = rigUprisingScene(state, seat, '徐州', fieldCards, 5);

  const afterTrigger = must(actStartUprising(e, state, seat, target), '第 4 座城起事（触发）', state);
  assert.equal(afterTrigger.finishedRound, roundAtTrigger, `finishedRound 应记触发大轮 ${roundAtTrigger}，实际 ${afterTrigger.finishedRound}`);
  assert.equal(afterTrigger.graceLeft, 1, '触发后应预留 1 轮加赛');
  assert.equal(afterTrigger.over, null, '触发瞬间对局不应结束');
  assert.equal(zhouCountOf(afterTrigger, seat), TRIGGER, `领先者应达 ${TRIGGER} 城`);

  // 打完触发所在大轮：对局仍未结束，进入加赛轮
  const afterTriggerRound = endTurns(e, afterTrigger, seats);
  assert.equal(afterTriggerRound.over, null, '触发所在大轮打完后对局不应结束（还有加赛轮）');
  assert.equal(afterTriggerRound.graceLeft, 0, '进入加赛轮时 graceLeft 应归 0');
  assert.equal(afterTriggerRound.round, roundAtTrigger + 1, '加赛轮应是大轮 +1');
  assert.equal(afterTriggerRound.finishedRound, roundAtTrigger, 'finishedRound 仍应记录触发大轮');

  // 加赛轮里 view 应标出「最后一轮」
  const graceView = engine.view({ state: afterTriggerRound, seat: (seat + 1) % 3 });
  assert.equal(graceView.finalRound, true, '加赛轮 view.finalRound 应为 true');

  // 打完加赛轮 → 结算
  const final = endTurns(e, afterTriggerRound, seats);
  assert.ok(final.over, '加赛轮打完应结算');
  assert.deepEqual(
    winnerSeatsOf(final.over),
    [seat],
    `领先者 13 分应独胜，实际 ${JSON.stringify(winnerSeatsOf(final.over))}\n${digest(final)}`
  );
});

test('首达奖励：先达标者被加赛轮反超 1 分，仍靠 +3 奖励分夺冠', () => {
  const e = need();
  const TRIGGER = 4;
  const state = newGame(3, { trigger: TRIGGER });
  const seat = state.order[0];     // 领先者（先达标）
  const chaser = state.order[1];   // 追赶者

  // 领先者 12 分（3×4），追赶者 12 分（3×4），分数咬得很近
  setZhou(state, seat, ['长安', '益州', '邺城'].map((n) => zhouIdByName(state, n)));
  setZhou(state, chaser, ['建业', '洛阳', '襄阳'].map((n) => zhouIdByName(state, n)));

  // 领先者起事占徐州（1 分）→ 13 分 / 4 城，触发加赛
  const leadField = takeCards(state, ['张辽', '关羽', '孙策']);
  rigUprisingScene(state, seat, '徐州', leadField, 5);

  // 追赶者备好「荆襄 = 文×3＋谋×2」的兵，并把荆襄放到中央
  const chaseField = takeCards(state, ['荀彧', '程昱', '钟繇', '郭嘉', '贾诩']);
  rigUprisingScene(state, chaser, '荆襄', chaseField);

  const afterTrigger = must(actStartUprising(e, state, seat, '徐州'), '领先者占徐州（触发）', state);
  assert.equal(zhouPointsOf(afterTrigger, seat), 13, `领先者应 13 分，实际 ${zhouPointsOf(afterTrigger, seat)}`);
  assert.equal(zhouPointsOf(afterTrigger, chaser), 12, `追赶者应 12 分，实际 ${zhouPointsOf(afterTrigger, chaser)}`);
  assert.equal(afterTrigger.firstToTrigger, seat, '应先记录首达座位');
  assert.deepEqual(afterTrigger.over, null, '触发瞬间不应结算');

  // 推进：其余玩家打完触发大轮 → 进入加赛轮；加赛轮轮到追赶者时，占下荆襄反超
  let cur = afterTrigger;
  let chaserActed = false;
  let guard = 0;
  while (!cur.over && guard < 40) {
    guard += 1;
    const ts = cur.turnSeat;
    if (!chaserActed && cur.finishedRound !== null && cur.graceLeft === 0 && ts === chaser) {
      cur = must(actStartUprising(e, cur, chaser, '荆襄'), '追赶者最后一轮占荆襄', cur);
      chaserActed = true;
      // 追赶者此时也凑到 4 城（≥ 触发值），但 finishedRound 已锁，不得再次延长加赛
      assert.equal(cur.finishedRound, state.round, '第二人达触发值时 finishedRound 不应被改写');
      assert.equal(cur.graceLeft, 0, '第二人达触发值时 graceLeft 不得被加回');
      assert.equal(cur.firstToTrigger, seat, '首达标记不得被第二人覆盖');
    } else {
      cur = must(actEndTurn(e, cur, ts), '推进回合', cur);
    }
  }
  assert.ok(chaserActed, '追赶者应在最后一轮行动过');
  assert.ok(cur.over, '加赛轮打完应结算');

  assert.equal(zhouPointsOf(cur, chaser), 14, `追赶者占荆襄后应 14 分，实际 ${zhouPointsOf(cur, chaser)}`);
  // 州郡分：追赶者 14 > 领先者 13；加上首达 +3 后：16 > 14，领先者守住
  const scores = cur.over.scores;
  const leadRow = scores.find((s) => s.seat === seat);
  const chaseRow = scores.find((s) => s.seat === chaser);
  assert.equal(leadRow.basePoints, 13, `领先者州郡分应 13，实际 ${leadRow.basePoints}`);
  assert.equal(leadRow.bonus, 3, `领先者应得 3 分首达奖励，实际 ${leadRow.bonus}`);
  assert.equal(leadRow.points, 16, `领先者总分应 16，实际 ${leadRow.points}`);
  assert.equal(chaseRow.basePoints, 14, `追赶者州郡分应 14，实际 ${chaseRow.basePoints}`);
  assert.equal(chaseRow.bonus, 0, `追赶者不是首达，不应有奖励，实际 ${chaseRow.bonus}`);
  assert.deepEqual(
    winnerSeatsOf(cur.over),
    [seat],
    `首达 +3：领先者 13+3=16 应压过追赶者 14 分，实际 ${JSON.stringify(winnerSeatsOf(cur.over))}\n${digest(cur)}`
  );
});

test('加赛轮：追赶者州郡分做到 18（对首达者 13+3=16）才能真正翻盘', () => {
  const e = need();
  const TRIGGER = 4;
  const state = newGame(3, { trigger: TRIGGER });
  const seat = state.order[0];     // 领先者（先达标）
  const chaser = state.order[1];   // 追赶者

  // 领先者 12 分（3×4），本次占徐州 1 分 → 13 分 / 4 城，触发加赛
  setZhou(state, seat, ['长安', '益州', '邺城'].map((n) => zhouIdByName(state, n)));
  // 追赶者已有 4 座 4 分城（16 分，第 4 城是触发轮内抢下的，首达仍归领先者）
  setZhou(state, chaser, ['建业', '洛阳', '襄阳', '江陵'].map((n) => zhouIdByName(state, n)));

  const leadField = takeCards(state, ['张辽', '关羽', '孙策']);
  rigUprisingScene(state, seat, '徐州', leadField, 5);
  const chaseField = takeCards(state, ['荀彧', '程昱', '钟繇', '郭嘉', '贾诩']);
  rigUprisingScene(state, chaser, '荆襄', chaseField);

  const afterTrigger = must(actStartUprising(e, state, seat, '徐州'), '领先者占徐州（触发）', state);
  assert.equal(afterTrigger.firstToTrigger, seat, '首达应记领先者');

  let cur = afterTrigger;
  let chaserActed = false;
  let guard = 0;
  while (!cur.over && guard < 40) {
    guard += 1;
    const ts = cur.turnSeat;
    if (!chaserActed && cur.finishedRound !== null && cur.graceLeft === 0 && ts === chaser) {
      cur = must(actStartUprising(e, cur, chaser, '荆襄'), '追赶者最后一轮占荆襄', cur);
      chaserActed = true;
    } else {
      cur = must(actEndTurn(e, cur, ts), '推进回合', cur);
    }
  }
  assert.ok(chaserActed, '追赶者应在最后一轮行动过');
  assert.ok(cur.over, '加赛轮打完应结算');

  const scores = cur.over.scores;
  const leadRow = scores.find((s) => s.seat === seat);
  const chaseRow = scores.find((s) => s.seat === chaser);
  assert.equal(chaseRow.basePoints, 18, `追赶者占荆襄后州郡分应 16+2=18，实际 ${chaseRow.basePoints}`);
  assert.equal(leadRow.points, 16, `领先者总分应 13+3=16，实际 ${leadRow.points}`);
  assert.deepEqual(
    winnerSeatsOf(cur.over),
    [chaser],
    `追赶者 18 分应净超 16 分反超成功，实际 ${JSON.stringify(winnerSeatsOf(cur.over))}\n${digest(cur)}`
  );
});

/* ============================================================
 * 16.5 牌张守恒（洗回牌堆 / 取回弃牌堆时不能凭空多出或吞掉牌）
 * ============================================================ */

/**
 * 统计某类牌在 state 里出现的**总次数**（不去重）。
 *
 * 注意：不能用 scanCards —— 它按 id 去重，而「同一张牌同时出现在牌堆和弃牌堆」
 * 正是要检测的 bug，去重后会把它藏起来。所以这里必须按**出现次数**统计，
 * 并且逐张报告重复的 id。
 */
function countCardOccurrences(state) {
  const counts = { wu: 0, wen: 0, mou: 0, zhou: 0, mote: 0 };
  const seen = new Map(); // id -> 出现次数
  const walk = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (isCardLike(node)) {
      const kind = classifyCard(node);
      if (counts[kind] !== undefined) counts[kind] += 1;
      seen.set(node.id, (seen.get(node.id) || 0) + 1);
      return;
    }
    for (const value of Object.values(node)) walk(value, depth + 1);
  };
  walk(state);
  const duplicated = [];
  for (const [id, times] of seen) {
    if (times > 1) duplicated.push(`${id} 出现 ${times} 次`);
  }
  return { counts, duplicated };
}

test('牌张守恒：贯穿整局，武将牌总数（在手/面前区/牌堆/弃牌堆/已出）恒为 108', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });

  const WU_TOTAL = 108; // 武 52 + 文 28 + 谋 28
  const MO_TOTAL = 36;

  const baseline = countCardOccurrences(state);
  const baselineWu = baseline.counts.wu + baseline.counts.wen + baseline.counts.mou;
  assert.equal(baselineWu, WU_TOTAL, `开局武将牌总数应 ${WU_TOTAL}，实际 ${baselineWu}`);
  assert.equal(baseline.counts.mote, MO_TOTAL, `开局计谋牌总数应 ${MO_TOTAL}，实际 ${baseline.counts.mote}`);
  assert.deepEqual(baseline.duplicated, [], `开局就有重复牌 id：${baseline.duplicated.join('；')}`);

  let current = state;
  let steps = 0;
  const violations = [];

  while (!current.over && steps < 120) {
    const seat = current.turnSeat;
    let acted = false;

    // 轮换尝试各类动作，制造牌堆/弃牌堆流动
    const hand = handOf(current, seat);
    if (hand.length > 0 && steps % 3 === 0) {
      const r = actDiscardForGrain(e, current, seat, cardIds([hand[0]]));
      if (r.state) { current = r.state; acted = true; }
    } else if (hand.length >= 2 && steps % 3 === 1) {
      const r = actPlayChain(e, current, seat, cardIds(hand.slice(0, 2)));
      if (r.state) { current = r.state; acted = true; }
    } else {
      const mos = moOf(current, seat);
      if (mos.length > 0) {
        const others = playersOf(current).map((_, i) => i).filter((i) => i !== seat);
        const r = actPlayMote(e, current, seat, mos[0], {
          targetSeat: others[0],
          cardIds: hand.slice(0, 2).map((c) => c.id),
        });
        if (r.state) { current = r.state; acted = true; }
      }
    }
    if (!acted) {
      const r = actEndTurn(e, current, seat);
      if (r.state) current = r.state;
    }

    steps += 1;
    const now = countCardOccurrences(current);
    const wuNow = now.counts.wu + now.counts.wen + now.counts.mou;
    if (wuNow !== WU_TOTAL) {
      violations.push(`第 ${steps} 步后武将牌总数变成 ${wuNow}（应恒为 ${WU_TOTAL}）`);
    }
    if (now.counts.mote !== MO_TOTAL) {
      violations.push(`第 ${steps} 步后计谋牌总数变成 ${now.counts.mote}（应恒为 ${MO_TOTAL}）`);
    }
    if (now.duplicated.length > 0) {
      violations.push(
        `第 ${steps} 步后出现重复牌：${now.duplicated.slice(0, 5).join('；')}` +
          `（同一张牌同时存在于多个区域，总数会虚增）`
      );
    }
    if (violations.length >= 3) break;
  }

  assert.deepEqual(
    violations,
    [],
    `牌张总数在整局中必须守恒（说明书第 3 节：武将 108 张、计谋 36 张，且同一张牌不能同时出现在两处）。` +
      `\n发现：\n  - ` +
      violations.join('\n  - ') +
      `\n\n常见原因：` +
      `\n  1) 计谋牌堆耗尽时用 state.discard 重建 moDeck，但没从 state.discard 移除 → 同一张牌同时存在于牌堆和弃牌堆（总数翻倍）；` +
      `\n  2) 「借尸还魂」从弃牌堆 pop 出计谋牌后，因为计谋牌没有 type 字段而不进任何区域 → 凭空消失（总数变少）；` +
      `\n  3) drawWu 从不洗回，武将牌堆耗尽后静默摸空。` +
      `\n\n第 ${steps} 步时 state 摘要：\n${digest(current)}`
  );
});

/* ============================================================
 * 17. resign 与健壮性
 * ============================================================ */

test('resign：认输者出局；只剩一人时对局结束、该人获胜', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const keeper = state.turnSeat;
  const resigners = [0, 1, 2, 3].filter((s) => s !== keeper);

  // 第 1 位认输：4 人局不该立刻结束（与根目录「开桌」其它引擎一致）
  const afterFirst = must(actResign(e, state, resigners[0]), `座位 ${resigners[0]} 认输`, state);
  assert.equal(afterFirst.over, null, '4 人局只走一人时对局应继续');
  assertJsonSerializable(afterFirst, '认输后的 state');

  // 其余两位也认输 → 只剩 keeper
  let current = afterFirst;
  for (const s of resigners.slice(1)) {
    current = must(actResign(e, current, s), `座位 ${s} 认输`, current);
  }
  assert.ok(current.over, `只剩 1 人时应结束对局\n${digest(current)}`);
  const winners = winnerSeatsOf(current.over);
  assert.deepEqual(winners, [keeper], `应判定剩余的座位 ${keeper} 获胜，实际 ${JSON.stringify(winners)}`);

  const view = engine.view({ state: current, seat: keeper });
  assert.equal(view.myTurn, false, '结束后 myTurn 应为 false');
  assert.equal(typeof view.hint, 'string', '结束后 hint 仍应是字符串');
  assertJsonSerializable(view, '认输后的 view');

  assertErrorResult(e.action({ state: clone(current), seat: keeper, action: { type: 'resign' } }), '结束后再认输');
});

test('resign：当前回合玩家认输后必须推进回合（否则整局卡死在已认输者身上）', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });
  const quitter = state.turnSeat; // 认输者正好是当前回合玩家 —— 最致命的场景

  const after = must(actResign(e, state, quitter), `当前回合玩家（座位 ${quitter}）认输`, state);
  assert.equal(after.over, null, '4 人局走一个人，对局仍应继续');

  const currentSeat = after.turnSeat;
  const players = playersOf(after);
  assert.equal(
    players[quitter] && players[quitter].out,
    true,
    `座位 ${quitter} 认输后应标记 out`
  );
  assert.notEqual(
    currentSeat,
    quitter,
    `座位 ${quitter} 是当前回合玩家并已认输，turnSeat 却仍指向他（${currentSeat}）。` +
      `\n这会让整局卡死：后续所有人都等一个已退出的玩家，而 action() 也不拦 out 玩家，` +
      `他还能继续出牌。doResign 里应在 turnSeat === seat 时调用 nextTurn(state)。\n${digest(after)}`
  );

  // 新回合方必须是在局玩家
  const nextPlayer = players[currentSeat];
  assert.ok(nextPlayer, `新的 turnSeat（${currentSeat}）应指向一个存在的座位`);
  assert.equal(
    Boolean(nextPlayer.out),
    false,
    `新的 turnSeat（${currentSeat}）指向了已认输的玩家，回合不该落到 out 玩家身上\n${digest(after)}`
  );

  // 已认输者不能再操作
  assertErrorResult(
    e.action({ state: clone(after), seat: quitter, action: { type: 'endTurn' } }),
    '已认输者继续操作'
  );

  // 对局能正常继续：新回合方能走完这一大轮
  let current = after;
  let steps = 0;
  while (!current.over && steps < 20) {
    const step = actEndTurn(e, current, current.turnSeat);
    assert.ok(step.state, `认输后推进回合失败：${step.error}\n${digest(current)}`);
    current = step.state;
    steps += 1;
    assert.notEqual(
      current.turnSeat,
      undefined,
      `第 ${steps} 次 endTurn 后 turnSeat 未定义\n${digest(current)}`
    );
  }
});

test('非法 seat / 非法入参：返回 { error } 而不是抛异常', () => {
  const e = need();
  const state = newGame(4, { trigger: 9 });

  const cases = [
    ['无参数', undefined],
    ['空对象', {}],
    ['state 为 null', { state: null, seat: 0, action: { type: 'endTurn' } }],
    ['state 为字符串', { state: 'oops', seat: 0, action: { type: 'endTurn' } }],
    ['state 为空对象', { state: {}, seat: 0, action: { type: 'endTurn' } }],
    ['state 缺 players', { state: { phase: 'turn' }, seat: 0, action: { type: 'endTurn' } }],
    ['seat 为字符串', { state, seat: 'x', action: { type: 'endTurn' } }],
    ['seat 为 -1', { state, seat: -1, action: { type: 'endTurn' } }],
    ['seat 为 99', { state, seat: 99, action: { type: 'endTurn' } }],
    ['seat 为小数', { state, seat: 1.5, action: { type: 'endTurn' } }],
    ['action 为 null', { state, seat: 0, action: null }],
    ['action 为字符串', { state, seat: 0, action: 'nonsense' }],
    ['action 为数字', { state, seat: 0, action: 42 }],
    ['未知 action 类型', { state, seat: 0, action: { type: '不存在的操作' } }],
    ['缺少 type', { state, seat: 0, action: {} }],
  ];

  // 收集全部失败再一起报，避免第一条挂了看不到后面
  const failures = [];
  for (const [label, args] of cases) {
    let res;
    try {
      res = e.action(args);
    } catch (err) {
      failures.push(`「${label}」：引擎 throw 了 → ${err.constructor.name}: ${err.message}`);
      continue;
    }
    if (!res || typeof res !== 'object' || typeof res.error !== 'string' || !res.error) {
      failures.push(`「${label}」：应返回 { error:'中文' }，实际 ${JSON.stringify(res)}`);
    }
  }
  assert.deepEqual(
    failures,
    [],
    `契约要求「不抛异常，错误一律返回 { error:'中文' }」，以下入参违反：\n  - ` + failures.join('\n  - ')
  );

  // 非当前回合的座位做主动行动 → error
  const other = (state.turnSeat + 1) % 4;
  assertErrorResult(
    e.action({
      state: clone(state),
      seat: other,
      action: { type: 'discardForGrain', cardIds: [handOf(state, other)[0].id] },
    }),
    '非当前回合弃牌换粮'
  );

  // view 同样不能 throw（同样收集全部失败）
  const viewCases = [
    ['view()', undefined],
    ['view({})', {}],
    ['view({state:null})', { state: null }],
    ['view({state:{},seat:0})', { state: {}, seat: 0 }],
    ['view({state,seat:"x"})', { state, seat: 'x' }],
    ['view({state,seat:99})', { state, seat: 99 }],
  ];
  const viewFailures = [];
  for (const [label, args] of viewCases) {
    try {
      e.view(args);
    } catch (err) {
      viewFailures.push(`「${label}」→ ${err.constructor.name}: ${err.message}`);
    }
  }
  assert.deepEqual(
    viewFailures,
    [],
    `view 不应 throw，以下入参违反：\n  - ` + viewFailures.join('\n  - ')
  );
});

test('随机对局烟雾测试：4 人随机动作 60 步不崩、state 始终可序列化、粮草不为负', () => {
  const e = need();
  let state = newGame(4, { trigger: 9 });
  let acted = 0;
  let rejected = 0;

  const intents = [
    (current, seat) => {
      const hand = handOf(current, seat);
      if (hand.length === 0) return null;
      const take = hand.slice(0, 1 + Math.floor(Math.random() * Math.min(2, hand.length)));
      return actDiscardForGrain(e, current, seat, cardIds(take));
    },
    (current, seat) => {
      const hand = handOf(current, seat);
      if (hand.length === 0) return null;
      const first = hand[0];
      const chain = [first];
      for (let i = 1; i < hand.length; i += 1) {
        const cand = hand[i];
        const natural = cand.type === first.type && cand.faction === first.faction;
        if (natural || Math.random() < 0.3) chain.push(cand);
        if (chain.length >= 3) break;
      }
      const strong = chain.map((c, i) => i > 0 && (c.type !== first.type || c.faction !== first.faction));
      return actPlayChain(e, current, seat, cardIds(chain), strong);
    },
    (current, seat) => {
      const board = boardOf(current);
      if (board.length === 0) return null;
      const target = board[Math.floor(Math.random() * board.length)];
      return actStartUprising(e, current, seat, target, {
        useArtifact: Math.random() < 0.5,
        linkUprising: Math.random() < 0.5,
      });
    },
    (current, seat) => {
      const mos = moOf(current, seat);
      if (mos.length === 0) return null;
      const mote = mos[Math.floor(Math.random() * mos.length)];
      const others = playersOf(current).map((_, i) => i).filter((i) => i !== seat);
      const hand = handOf(current, seat);
      return actPlayMote(e, current, seat, mote, {
        targetSeat: others[0],
        targetSeats: others.slice(0, 2),
        cardId: hand.length > 0 ? hand[0].id : undefined,
      });
    },
    (current, seat) => actEndTurn(e, current, seat),
  ];

  for (let step = 0; step < 60; step += 1) {
    if (state.over) break;
    const seat = state.turnSeat;
    assert.ok(Number.isInteger(seat) && seat >= 0, `第 ${step} 步 turnSeat 非法：${seat}`);
    const pick = intents[Math.floor(Math.random() * intents.length)];
    let res = null;
    assert.doesNotThrow(() => {
      res = pick(state, seat);
    }, `第 ${step} 步随机动作 throw 了\n${digest(state)}`);
    if (!res) continue;
    if (res.state) {
      state = res.state;
      acted += 1;
    } else {
      rejected += 1; // 随机动作被规则拒绝是正常的
    }
    assertJsonSerializable(state, `第 ${step} 步后的 state`);
    for (let i = 0; i < playersOf(state).length; i += 1) {
      assert.ok(
        grainOf(state, i) >= 0,
        `第 ${step} 步后座位 ${i} 粮草为负：${grainOf(state, i)}\n${digest(state)}`
      );
      // 手牌上限 3；「以逸待劳」抬到 4、文臣连锁/瞒天过海期间可短暂更高。
      // 这里只挡失控增长，精确的上限规则由专项用例断言。
      assert.ok(
        handOf(state, i).length <= 10,
        `第 ${step} 步后座位 ${i} 手牌失控增长到 ${handOf(state, i).length} 张（上限 3，计谋最多抬到 4）\n${digest(state)}`
      );
      assert.ok(
        moOf(state, i).length <= 16,
        `第 ${step} 步后座位 ${i} 计谋牌失控增长到 ${moOf(state, i).length} 张\n${digest(state)}`
      );
    }
    assertJsonSerializable(engine.view({ state, seat: 0 }), `第 ${step} 步后的 view`);
  }

  assert.ok(acted > 0, `随机对局一步都没成功（被拒绝 ${rejected} 次），动作协议可能与测试假设不符\n${digest(state)}`);
});

/* ============================================================
 * 9. 计谋卡逐张验证（36 张，一张不漏）
 *
 * 每张牌不只是「打出去不报错」，而是断言它宣称的效果真的发生了：
 * 粮草、手牌、面前区、计谋牌、州郡归属、下回合的减益……
 * 这套用例就是计谋卡的验收清单，改规则时必须全绿。
 * ============================================================ */

const HAND_POOL = {
  me: ['张辽', '许褚', '典韦'],
  op0: ['关羽', '张飞', '赵云'],
  op1: ['马超', '黄忠', '魏延'],
  op2: ['姜维', '关平', '廖化'],
};

/** 统一场景：我坐当前回合位，手牌 3、面前区空、粮 3；对手各 3 张手牌、2 粮 */
function moteScene(moteName, opts = {}) {
  const e = need();
  const state = newGame(opts.players || 3, { trigger: opts.trigger || 9 });
  const seat = state.turnSeat;
  const others = state.players.filter((p) => p.seat !== seat).map((p) => p.seat);
  const idx = state.order.indexOf(seat);
  const nextSeat = state.order[(idx + 1) % state.order.length];

  setHand(state, seat, takeCards(state, HAND_POOL.me));
  setField(state, seat, []);
  setGrain(state, seat, opts.grain === undefined ? 3 : opts.grain);
  setArtifacts(state, seat, opts.artifacts === undefined ? 0 : opts.artifacts);
  others.forEach((s, i) => {
    setHand(state, s, takeCards(state, HAND_POOL['op' + i] || HAND_POOL.op2));
    setField(state, s, []);
    setGrain(state, s, opts.opGrain === undefined ? 2 : opts.opGrain);
    setArtifacts(state, s, 0);
  });
  const mote = giveMote(state, seat, moteName);
  return { e, state, seat, others, nextSeat, mote };
}

test('计谋 01 瞒天过海：摸 2 张再弃 1 张（净 +1 手牌）＋ 1 粮', () => {
  const { e, state, seat, mote } = moteScene('瞒天过海');
  const before = handOf(state, seat).length;
  const beforeGrain = grainOf(state, seat);
  const after = must(actPlayMote(e, state, seat, mote), '打瞒天过海', state);
  assert.equal(handOf(after, seat).length, before + 1, `应净 +1 手牌\n${digest(after)}`);
  assert.equal(grainOf(after, seat), beforeGrain + 1, '应得 1 粮');
  assert.equal(moOf(after, seat).length, 0, '计谋应已打出');
});

test('计谋 02 围魏救赵：对手面前区 1 张转到我的面前区', () => {
  const { e, state, seat, others, mote, nextSeat } = moteScene('围魏救赵');
  const target = others[0];
  setField(state, target, takeCards(state, ['关羽']));
  const beforeGrain = grainOf(state, seat);
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打围魏救赵', state);
  assert.equal(fieldOf(after, target).length, 0, `对手面前区应被搬空\n${digest(after)}`);
  assert.deepEqual(fieldOf(after, seat).map((c) => c.name), ['关羽'], '抢来的牌应在我的面前区');
  assert.equal(grainOf(after, seat), beforeGrain - 1, '夺牌应消耗 1 粮');
  void nextSeat;
});

test('计谋 03 借刀杀人：对手弃 1 张手牌，我摸 1 张', () => {
  const { e, state, seat, others, mote } = moteScene('借刀杀人');
  const target = others[0];
  const beforeTarget = handOf(state, target).length;
  const beforeMine = handOf(state, seat).length;
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打借刀杀人', state);
  assert.equal(handOf(after, target).length, beforeTarget - 1, `对手应弃 1 张\n${digest(after)}`);
  assert.equal(handOf(after, seat).length, beforeMine + 1, '我应摸 1 张');
});

test('计谋 04 以逸待劳：得 1 粮 + 摸 1 张，且回合末手牌补到 4 张（只当回合有效）', () => {
  const { e, state, seat, mote } = moteScene('以逸待劳');
  const afterMote = must(actPlayMote(e, state, seat, mote), '打以逸待劳', state);
  assert.equal(grainOf(afterMote, seat), 4, `应 +1 粮\n${digest(afterMote)}`);
  assert.equal(handOf(afterMote, seat).length, 4, '应立即摸 1 张');
  const afterEnd = must(actEndTurn(e, afterMote, seat), '结束回合', afterMote);
  assert.equal(handOf(afterEnd, seat).length, 4, `回合末应补到 4 张\n${digest(afterEnd)}`);
  // 下一回合必须回到默认上限 3，不能永久变成 4
  const turnSeat = afterEnd.turnSeat;
  const afterNext = must(actEndTurn(e, afterEnd, turnSeat), '下一位结束回合', afterEnd);
  assert.ok(handOf(afterNext, turnSeat).length <= 4, '其他玩家手牌不应受影响');
});

test('计谋 05 趁火打劫：从粮最多的对手处抢 1 粮并摸 1 张（只抢一家）', () => {
  const { e, state, seat, others, mote } = moteScene('趁火打劫', { players: 4 });
  const before = grainOf(state, seat);
  const handBefore = handOf(state, seat).length;
  const after = must(actPlayMote(e, state, seat, mote), '打趁火打劫', state);
  assert.equal(grainOf(after, seat), before + 1, `只抢一家，应 +1 粮\n${digest(after)}`);
  assert.equal(handOf(after, seat).length, handBefore + 1, '应摸 1 张武将牌');
  const stolen = others.filter((s) => grainOf(after, s) === 1).length;
  assert.equal(stolen, 1, `应恰好 1 家被抢（实际 ${stolen} 家）\n${digest(after)}`);
  const untouched = others.filter((s) => grainOf(after, s) === 2).length;
  assert.equal(untouched, 2, '另外两家的粮草不应被动');
});

test('计谋 05 趁火打劫：专挑粮最多的那位，不碰穷的', () => {
  const { e, state, seat, others, mote } = moteScene('趁火打劫', { players: 4 });
  setGrain(state, others[0], 1);
  setGrain(state, others[1], 5);
  setGrain(state, others[2], 3);
  const after = must(actPlayMote(e, state, seat, mote), '打趁火打劫', state);
  assert.equal(grainOf(after, others[1]), 4, `应从 5 粮那位抢（实际 ${grainOf(after, others[1])}）\n${digest(after)}`);
  assert.equal(grainOf(after, others[0]), 1, '粮少的不该被抢');
  assert.equal(grainOf(after, others[2]), 3, '次富的也不该被抢');
});

test('计谋 05 趁火打劫：全场都没粮时仍可打出，不报错也没收益', () => {
  const { e, state, seat, others, mote } = moteScene('趁火打劫', { players: 4 });
  others.forEach((s) => setGrain(state, s, 0));
  const before = grainOf(state, seat);
  const after = must(actPlayMote(e, state, seat, mote), '打趁火打劫', state);
  assert.equal(grainOf(after, seat), before, '无人有粮时收益为 0');
  assert.equal(moOf(after, seat).length, 0, '计谋仍应打出');
});

test('计谋 06 声东击西：对手下回合不能使用计谋卡，我 +1 粮', () => {
  const { e, state, seat, nextSeat, mote } = moteScene('声东击西');
  const targetMote = giveMote(state, nextSeat, '无中生有');
  const beforeGrain = grainOf(state, seat);
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: nextSeat }), '打声东击西', state);
  assert.equal(grainOf(after, seat), beforeGrain + 1, '应得 1 粮');
  const next = must(actEndTurn(e, after, seat), '结束回合', after);
  assert.equal(next.turnSeat, nextSeat, '应轮到被指定的对手');
  const blocked = actPlayMote(e, next, nextSeat, targetMote);
  assert.ok(!blocked.state, `下回合不该能用计谋，却成功了\n${digest(next)}`);
});

test('计谋 07 无中生有：1 粮 + 摸 1 张', () => {
  const { e, state, seat, mote } = moteScene('无中生有');
  const after = must(actPlayMote(e, state, seat, mote), '打无中生有', state);
  assert.equal(grainOf(after, seat), 4, '应 +1 粮');
  assert.equal(handOf(after, seat).length, 4, '应摸 1 张');
});

test('计谋 08 暗度陈仓：面前区 1 张回手 + 3 粮', () => {
  const { e, state, seat, mote } = moteScene('暗度陈仓');
  setField(state, seat, takeCards(state, ['孙策', '甘宁']));
  const after = must(actPlayMote(e, state, seat, mote), '打暗度陈仓', state);
  assert.equal(fieldOf(after, seat).length, 1, '面前区应少 1 张');
  assert.equal(handOf(after, seat).length, 4, '手牌 +1');
  assert.equal(grainOf(after, seat), 6, '粮 +3');
});

test('计谋 09 隔岸观火：州郡分值 +1（不再额外给粮）', () => {
  const { e, state, seat, mote } = moteScene('隔岸观火');
  const z = rigUprisingScene(state, seat, '徐州', takeCards(state, ['张辽', '许褚', '典韦']), 3);
  const baseValue = z.value;
  const afterMote = must(actPlayMote(e, state, seat, mote, { zhouName: '徐州' }), '打隔岸观火', state);
  const view = e.view({ state: afterMote, seat });
  const shown = view.board.find((c) => c.id === z.id);
  assert.equal(shown.value, baseValue + 1, `分值应 +1（view 显示 ${shown.value}）`);
  const afterUp = must(actStartUprising(e, afterMote, seat, '徐州'), '占下被加分的城', afterMote);
  // v5.12：取消了「占下额外 +1 粮」，只保留分值 +1，避免这张牌的收益随局面翻倍
  assert.equal(grainOf(afterUp, seat), 3, `占下不应再额外加粮（3 → ${grainOf(afterUp, seat)}）\n${digest(afterUp)}`);
  const myView = e.view({ state: afterUp, seat }).players.find((p) => p.seat === seat);
  assert.equal(myView.zhouValue, baseValue + 1, `计分应按加分后的分值（实际 ${myView.zhouValue}）`);
});

test('计谋 10 笑里藏刀：弃置对手面前区 2 张', () => {
  const { e, state, seat, others, mote } = moteScene('笑里藏刀');
  const target = others[0];
  setField(state, target, takeCards(state, ['关羽', '张飞', '赵云']));
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打笑里藏刀', state);
  assert.equal(fieldOf(after, target).length, 1, `对手面前区应只剩 1 张\n${digest(after)}`);
});

test('计谋 11 李代桃僵：我 1 张手牌换走对手面前区 1 张，固定 +2 粮', () => {
  const { e, state, seat, others, mote } = moteScene('李代桃僵');
  const target = others[0];
  setField(state, target, takeCards(state, ['关羽']));
  const myHandBefore = handOf(state, seat).map((c) => c.name);
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打李代桃僵', state);
  assert.deepEqual(fieldOf(after, seat).map((c) => c.name), ['关羽'], '我应得到关羽');
  assert.equal(fieldOf(after, target).length, 1, '对手面前区应换成我的牌');
  const given = fieldOf(after, target)[0].name;
  assert.ok(myHandBefore.includes(given), `换给对手的应是我的手牌（实际 ${given}）`);
  assert.equal(grainOf(after, seat), 5, '应固定 +2 粮（不再看换到的是不是武将）');
});

test('计谋 12 顺手牵羊：随机抽对手 1 张手牌', () => {
  const { e, state, seat, others, mote } = moteScene('顺手牵羊');
  const target = others[0];
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打顺手牵羊', state);
  assert.equal(handOf(after, target).length, 2, `对手应只剩 2 张\n${digest(after)}`);
  assert.equal(handOf(after, seat).length, 4, '我应得 1 张');
});

test('计谋 13 打草惊蛇：公开对手手牌 + 2 粮', () => {
  const { e, state, seat, others, mote } = moteScene('打草惊蛇');
  const target = others[0];
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打打草惊蛇', state);
  assert.equal(grainOf(after, seat), 5, '应 +2 粮');
  const view = e.view({ state: after, seat });
  const pv = view.players.find((p) => p.seat === target);
  assert.ok(Array.isArray(pv.hand) && pv.hand.length === 3, `对手手牌应对所有人生效可见\n${digest(after)}`);
  // 「直到你的下个回合开始」：别人回合里依然公开，轮到自己才收起
  const afterEnd = must(actEndTurn(e, after, seat), '结束回合', after);
  const view2 = e.view({ state: afterEnd, seat });
  const pv2 = view2.players.find((p) => p.seat === target);
  assert.ok(Array.isArray(pv2.hand), '还在别人的回合里，手牌应保持公开');

  // 走一圈回到自己
  let cur = afterEnd;
  for (let i = 0; i < others.length; i += 1) {
    cur = must(actEndTurn(e, cur, cur.turnSeat), '推进回合', cur);
  }
  assert.equal(cur.turnSeat, seat, '应轮回到自己');
  const pv3 = e.view({ state: cur, seat }).players.find((p) => p.seat === target);
  assert.ok(!Array.isArray(pv3.hand), '我的下个回合开始后应恢复隐藏');
});

test('计谋 14 借尸还魂：从弃牌堆取回 1 张 + 1 粮', () => {
  const { e, state, seat, mote } = moteScene('借尸还魂');
  const salvage = takeCards(state, ['荀彧'])[0];
  state.discard.push(salvage);
  const after = must(actPlayMote(e, state, seat, mote), '打借尸还魂', state);
  assert.equal(handOf(after, seat).length, 4, `应取回 1 张手牌\n${digest(after)}`);
  assert.equal(grainOf(after, seat), 4, '应 +1 粮');
});

test('计谋 15 调虎离山：对手下回合不能起事', () => {
  const { e, state, seat, nextSeat, mote } = moteScene('调虎离山');
  const z = rigUprisingScene(state, nextSeat, '徐州', takeCards(state, ['关羽', '张飞', '赵云']), 3);
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: nextSeat }), '打调虎离山', state);
  const next = must(actEndTurn(e, after, seat), '结束回合', after);
  assert.equal(next.turnSeat, nextSeat, '应轮到被指定的对手');
  const blocked = actStartUprising(e, next, nextSeat, z);
  assert.ok(!blocked.state, `下回合不该能起事，却成功了\n${digest(next)}`);
});

test('计谋 16 欲擒故纵：弃 1 张手牌，本回合真的能多执行 1 个行动', () => {
  const { e, state, seat, mote } = moteScene('欲擒故纵');
  const afterMote = must(actPlayMote(e, state, seat, mote), '打欲擒故纵', state);
  assert.equal(handOf(afterMote, seat).length, 2, '应弃 1 张');
  const first = must(actDiscardForGrain(e, afterMote, seat, [handOf(afterMote, seat)[0].id]), '第一个行动', afterMote);
  assert.equal(pl(first, seat).turnDone, false, '还有额外行动，不该标记行动结束');
  const second = must(actPlayChain(e, first, seat, [handOf(first, seat)[0].id]), '第二个行动', first);
  assert.ok(second, '第二个行动应能执行');
});

test('计谋 17 抛砖引玉：弃 2 张手牌，抽 2 张计谋', () => {
  const { e, state, seat, mote } = moteScene('抛砖引玉');
  const after = must(actPlayMote(e, state, seat, mote), '打抛砖引玉', state);
  assert.equal(handOf(after, seat).length, 1, `手牌应 3 → 1\n${digest(after)}`);
  assert.equal(moOf(after, seat).length, 2, `应抽到 2 张计谋（实际 ${moOf(after, seat).length}）`);
});

test('计谋 18 擒贼擒王：弃置对手面前区 2 张', () => {
  const { e, state, seat, others, mote } = moteScene('擒贼擒王');
  const target = others[0];
  setField(state, target, takeCards(state, ['关羽', '张飞', '赵云']));
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打擒贼擒王', state);
  assert.equal(fieldOf(after, target).length, 1, `应弃 2 张\n${digest(after)}`);
});

test('计谋 19 釜底抽薪：对手失去 3 粮（不足全失）', () => {
  const { e, state, seat, others, mote } = moteScene('釜底抽薪');
  const target = others[0];
  setGrain(state, target, 5);
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打釜底抽薪', state);
  assert.equal(grainOf(after, target), 2, `5 → 2\n${digest(after)}`);
});

test('计谋 20 浑水摸鱼：两名对手各随机弃 1 张（不再附带摸牌）', () => {
  const { e, state, seat, others, mote } = moteScene('浑水摸鱼');
  const after = must(
    actPlayMote(e, state, seat, mote, { targetSeats: [others[0], others[1]] }),
    '打浑水摸鱼',
    state
  );
  others.forEach((s) => assert.equal(handOf(after, s).length, 2, `对手应弃 1 张\n${digest(after)}`));
  assert.equal(handOf(after, seat).length, 3, 'v5.12：自己不再摸牌，手牌不变');
});

test('计谋 21 金蝉脱壳：弃 1 张，抽 1 张计谋 + 1 粮', () => {
  const { e, state, seat, mote } = moteScene('金蝉脱壳');
  const after = must(actPlayMote(e, state, seat, mote), '打金蝉脱壳', state);
  assert.equal(handOf(after, seat).length, 2, '手牌 3 → 2');
  assert.equal(moOf(after, seat).length, 1, `应抽到 1 张计谋（实际 ${moOf(after, seat).length}）`);
  assert.equal(grainOf(after, seat), 4, '应 +1 粮');
});

test('计谋 22 关门捉贼：对手下回合不能出牌连锁 + 我 1 粮', () => {
  const { e, state, seat, nextSeat, mote } = moteScene('关门捉贼');
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: nextSeat }), '打关门捉贼', state);
  assert.equal(grainOf(after, seat), 4, '应 +1 粮');
  const next = must(actEndTurn(e, after, seat), '结束回合', after);
  assert.equal(next.turnSeat, nextSeat, '应轮到被指定的对手');
  const hand = handOf(next, nextSeat);
  const blocked = actPlayChain(e, next, nextSeat, [hand[0].id]);
  assert.ok(!blocked.state, `下回合不该能出牌连锁，却成功了\n${digest(next)}`);
});

test('计谋 23 远交近攻：从上下家各抽 1 张，然后自己弃 2 张', () => {
  const { e, state, seat, others, mote } = moteScene('远交近攻');
  const after = must(actPlayMote(e, state, seat, mote), '打远交近攻', state);
  assert.equal(handOf(after, seat).length, 3, `抽 2 再弃 2，手牌净不变\n${digest(after)}`);
  others.forEach((s) => assert.equal(handOf(after, s).length, 2, '相邻两家各失 1 张'));
  const d = (after.discard || []).filter((c) => c && c.type && c.no === undefined);
  assert.ok((after.discard || []).length >= 2, '抽到的牌里有 2 张应进弃牌堆');
  void d;
});

test('计谋 24 假道伐虢：对手弃 1 张面前区，我 1 粮', () => {
  const { e, state, seat, others, mote } = moteScene('假道伐虢');
  const target = others[0];
  setField(state, target, takeCards(state, ['关羽', '张飞']));
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打假道伐虢', state);
  assert.equal(fieldOf(after, target).length, 1, '对手面前区应少 1 张');
  assert.equal(grainOf(after, seat), 4, '应 +1 粮');
});

test('计谋 25 偷梁换柱：面前区与手牌互换 + 抽 1 张计谋', () => {
  const { e, state, seat, mote } = moteScene('偷梁换柱');
  setField(state, seat, takeCards(state, ['孙策']));
  const handBefore = handOf(state, seat).map((c) => c.id);
  const after = must(actPlayMote(e, state, seat, mote), '打偷梁换柱', state);
  assert.equal(fieldOf(after, seat).length, 1, '面前区仍 1 张');
  assert.ok(handBefore.includes(fieldOf(after, seat)[0].id), '面前区应换成原手牌');
  assert.equal(handOf(after, seat).length, 3, '手牌仍 3 张');
  assert.equal(moOf(after, seat).length, 1, `应抽到 1 张计谋（实际 ${moOf(after, seat).length}）`);
});

test('计谋 26 指桑骂槐：公开对手手牌、弃其 1 张，并 +1 粮', () => {
  const { e, state, seat, others, mote } = moteScene('指桑骂槐');
  const target = others[0];
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打指桑骂槐', state);
  assert.equal(handOf(after, target).length, 2, '对手应弃 1 张');
  assert.equal(grainOf(after, seat), 4, '应 +1 粮');
  const pv = e.view({ state: after, seat }).players.find((p) => p.seat === target);
  assert.ok(Array.isArray(pv.hand), '对手手牌应公开');
});

test('计谋 27 假痴不癫：对手下回合只能补到 2 张，且失 2 粮', () => {
  const { e, state, seat, nextSeat, mote } = moteScene('假痴不癫');
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: nextSeat }), '打假痴不癫', state);
  assert.equal(grainOf(after, nextSeat), 0, '对手应失 2 粮（2 → 0）');
  const next = must(actEndTurn(e, after, seat), '结束回合', after);
  assert.equal(next.turnSeat, nextSeat, '应轮到被指定的对手');
  const afterTargetEnd = must(actEndTurn(e, next, nextSeat), '对手结束回合', next);
  assert.ok(
    handOf(afterTargetEnd, nextSeat).length <= 2,
    `被减益者的手牌应弃到 2 张（实际 ${handOf(afterTargetEnd, nextSeat).length}）\n${digest(afterTargetEnd)}`
  );
});

test('计谋 28 上屋抽梯：对手面前区的牌下回合不能用于起事', () => {
  const { e, state, seat, nextSeat, mote } = moteScene('上屋抽梯');
  const z = rigUprisingScene(state, nextSeat, '徐州', takeCards(state, ['关羽', '张飞', '赵云']), 3);
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: nextSeat }), '打上屋抽梯', state);
  const next = must(actEndTurn(e, after, seat), '结束回合', after);
  assert.equal(next.turnSeat, nextSeat, '应轮到被指定的对手');
  const blocked = actStartUprising(e, next, nextSeat, z);
  assert.ok(!blocked.state, `面前区已被封锁，不该能起事\n${digest(next)}`);
});

test('计谋 29 树上开花：本回合起事条件 −1 张，并 +1 粮', () => {
  const { e, state, seat, mote } = moteScene('树上开花');
  const z = rigUprisingScene(state, seat, '徐州', takeCards(state, ['张辽', '许褚']), 3);
  const before = actStartUprising(e, state, seat, z);
  assert.ok(!before.state, '2 张武不该够徐州（武×3）');
  const afterMote = must(actPlayMote(e, state, seat, mote), '打树上开花', state);
  assert.equal(grainOf(afterMote, seat), 4, '顺带应 +1 粮');
  const after = must(actStartUprising(e, afterMote, seat, z), '树上开花后以 2 张起事', afterMote);
  assert.equal(zhouCountOf(after, seat), 1, `应占下徐州\n${digest(after)}`);
});

test('计谋 30 反客为主：我 +2 粮、对手 −1 粮（单向夺取，不再交换）', () => {
  const { e, state, seat, others, mote } = moteScene('反客为主');
  const target = others[0];
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打反客为主', state);
  assert.equal(grainOf(after, seat), 5, '我 3 → 5');
  assert.equal(grainOf(after, target), 1, '对手 2 → 1');
});

test('计谋 30 反客为主：对手比自己富时同样是正收益（旧版交换会亏）', () => {
  const { e, state, seat, others, mote } = moteScene('反客为主');
  const target = others[0];
  setGrain(state, seat, 1);
  setGrain(state, target, 7);
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打反客为主', state);
  assert.equal(grainOf(after, seat), 3, '自己必得 2 粮');
  assert.equal(grainOf(after, target), 6, '对手固定失 1 粮');
});

test('计谋 31 美人计：对手弃 1 张，我 +1 粮', () => {
  const { e, state, seat, others, mote } = moteScene('美人计');
  const target = others[0];
  const after = must(actPlayMote(e, state, seat, mote, { targetSeat: target }), '打美人计', state);
  assert.equal(handOf(after, target).length, 2, '对手弃 1 张手牌');
  assert.equal(grainOf(after, seat), 4, '我 +1 粮');
});

test('计谋 32 空城计：其他人不能起事该城，自己可以（并摸 1 张）', () => {
  const { e, state, seat, others, nextSeat, mote } = moteScene('空城计');
  const z = rigUprisingScene(state, nextSeat, '徐州', takeCards(state, ['关羽', '张飞', '赵云']), 3);
  const handBefore = handOf(state, seat).length;
  const after = must(actPlayMote(e, state, seat, mote, { zhouName: '徐州' }), '打空城计', state);
  assert.equal(handOf(after, seat).length, handBefore + 1, '应摸 1 张武将牌');

  const mine = e.view({ state: after, seat }).board.find((c) => c.id === z.id);
  assert.equal(mine.blocked, false, '自己不受封锁');
  const theirs = e.view({ state: after, seat: others[0] }).board.find((c) => c.id === z.id);
  assert.equal(theirs.blocked, true, '其他人视角应看到封锁');

  const next = must(actEndTurn(e, after, seat), '结束回合', after);
  assert.equal(next.turnSeat, nextSeat, '轮到被封锁者的下一位');
  const blocked = actStartUprising(e, next, nextSeat, z);
  assert.ok(!blocked.state, `别人不该能起事被封锁的城\n${digest(next)}`);
});

test('计谋 32 空城计：封锁能扛过大轮边界，到施放者的下个回合才解', () => {
  const { e, state, seat, others, mote } = moteScene('空城计');
  const z = rigUprisingScene(state, others[0], '徐州', takeCards(state, ['关羽', '张飞', '赵云']), 3);
  const after = must(actPlayMote(e, state, seat, mote, { zhouName: '徐州' }), '打空城计', state);

  // 从施放者结束回合起，一站一站往下走，中间会跨过大轮结算
  let cur = must(actEndTurn(e, after, seat), '结束回合', after);
  let guard = 0;
  for (; guard < 12; guard += 1) {
    const b = e.view({ state: cur, seat: others[1] }).board.find((c) => c.id === z.id);
    if (cur.turnSeat === seat) {
      assert.equal(b.blocked, false, '轮回到施放者，封锁应解除');
      break;
    }
    assert.equal(b.blocked, true, `第 ${cur.turnSeat} 席的回合里封锁仍应生效（跨大轮也不清）`);
    cur = must(actEndTurn(e, cur, cur.turnSeat), '推进回合', cur);
  }
  assert.ok(guard < 12, '应能在有限步内轮回到施放者');
});

test('计谋 33 反间计：两名对手各随机弃 1 张', () => {
  const { e, state, seat, others, mote } = moteScene('反间计');
  const after = must(
    actPlayMote(e, state, seat, mote, { targetSeats: [others[0], others[1]] }),
    '打反间计',
    state
  );
  others.forEach((s) => assert.equal(handOf(after, s).length, 2, '各弃 1 张'));
});

test('计谋 34 苦肉计：弃 1 张手牌 → 1 神器 + 1 粮', () => {
  const { e, state, seat, mote } = moteScene('苦肉计');
  const after = must(actPlayMote(e, state, seat, mote), '打苦肉计', state);
  assert.equal(handOf(after, seat).length, 2, '弃 1 张手牌');
  assert.equal(artifactCount(after, seat), 1, '应得 1 神器');
  assert.equal(grainOf(after, seat), 4, '应 +1 粮');
});

test('计谋 35 连环计：先抽 1 张，再让本回合每次自然连锁额外抽计谋（最多 2 张）', () => {
  const { e, state, seat, mote } = moteScene('连环计');
  setHand(state, seat, takeCards(state, ['荀彧', '程昱', '钟繇'])); // 魏·文 ×3，全自然
  const afterMote = must(actPlayMote(e, state, seat, mote), '打连环计', state);
  assert.equal(moOf(afterMote, seat).length, 1, '打出时先抽 1 张计谋（保底，空场面也不是废牌）');
  const after = must(
    actPlayChain(e, afterMote, seat, cardIds(handOf(afterMote, seat))),
    '三张文臣自然连锁',
    afterMote
  );
  // 3 张文臣全连锁本身给 2 张，连环计再加 2 张，加上打出时的保底 1 张
  assert.equal(moOf(after, seat).length, 5, `保底 1 + 文链 2 + 连环 2 = 5（实际 ${moOf(after, seat).length}）\n${digest(after)}`);
});

test('计谋 36 走为上计：弃至多 2 张，每张 2 粮，然后摸 1 张', () => {
  const { e, state, seat, mote } = moteScene('走为上计');
  const ids = handOf(state, seat).slice(0, 2).map((c) => c.id);
  const after = must(actPlayMote(e, state, seat, mote, { cardIds: ids }), '打走为上计', state);
  assert.equal(handOf(after, seat).length, 2, `弃 2 摸 1，3 → 2\n${digest(after)}`);
  assert.equal(grainOf(after, seat), 7, `3 + 4 = 7（实际 ${grainOf(after, seat)}）`);
});

test('计谋 36 走为上计：不选手牌应被拒绝（避免白打一张牌）', () => {
  const { e, state, seat, mote } = moteScene('走为上计');
  const res = actPlayMote(e, state, seat, mote);
  assert.ok(!res.state, '没选牌时不该成功');
  assert.ok(moOf(state, seat).length === 1, '计谋牌不该被消耗');
});

/* ============================================================
 * 10. v5.3 规则变更：文臣连锁给计谋卡 / 起事自选人物
 * ============================================================ */

test('文臣自然连锁也改为给 1 张计谋卡', () => {
  const e = need();
  const state = newGame(3, { trigger: 9 });
  const seat = state.turnSeat;
  setHand(state, seat, takeCards(state, ['荀彧', '程昱']));
  setField(state, seat, []);
  setGrain(state, seat, 2);
  const before = moOf(state, seat).length;
  const after = must(actPlayChain(e, state, seat, cardIds(handOf(state, seat))), '文臣 2 张自然连锁', state);
  assert.equal(handOf(after, seat).length, 0, '手牌已全部打出');
  assert.equal(
    moOf(after, seat).length,
    before + 1,
    `文臣连锁应给 1 张计谋（${before} → ${moOf(after, seat).length}）\n${digest(after)}`
  );
  assert.equal(grainOf(after, seat), 2, '文臣连锁不再给粮');
});

test('起事可自选参战人物：只弃选中的牌，未选中的留在面前区', () => {
  const e = need();
  const state = newGame(3, { trigger: 9 });
  const seat = state.turnSeat;
  const z = rigUprisingScene(state, seat, '徐州', takeCards(state, ['张辽', '许褚', '典韦', '荀彧']), 3);
  const cards = fieldOf(state, seat);
  const picked = cards.slice(0, 3).map((c) => c.id);
  const after = must(
    actStartUprising(e, state, seat, z, { fieldIds: picked }),
    '只派 3 张武起事',
    state
  );
  assert.equal(zhouCountOf(after, seat), 1, `应占下徐州\n${digest(after)}`);
  assert.deepEqual(
    fieldOf(after, seat).map((c) => c.name),
    ['荀彧'],
    `没选中的荀彧应留在面前区\n${digest(after)}`
  );
});

test('起事自选人物：选中的牌不满足条件时必须失败', () => {
  const e = need();
  const state = newGame(3, { trigger: 9 });
  const seat = state.turnSeat;
  const z = rigUprisingScene(state, seat, '徐州', takeCards(state, ['张辽', '许褚', '荀彧', '程昱']), 3);
  const cards = fieldOf(state, seat);
  // 只选 2 张武（另有 2 张文臣没选）
  const picked = cards.filter((c) => c.type === 'wu').map((c) => c.id);
  const res = actStartUprising(e, state, seat, z, { fieldIds: picked });
  assert.ok(!res.state, `只有 2 张武不该够徐州\n${digest(state)}`);
});

test('起事预演：previewUprising 与实际判定一致', () => {
  const e = need();
  const state = newGame(3, { trigger: 9 });
  const seat = state.turnSeat;
  const z = rigUprisingScene(state, seat, '徐州', takeCards(state, ['张辽', '许褚', '典韦', '荀彧']), 3);
  const cards = fieldOf(state, seat);

  const all = e.previewUprising(state, seat, { zhouId: z.id });
  assert.equal(all.ok, true, `整片面前区应满足徐州：${JSON.stringify(all)}`);
  assert.equal(all.missing, 0);

  const twoWu = e.previewUprising(state, seat, {
    zhouId: z.id,
    fieldIds: cards.filter((c) => c.type === 'wu').slice(0, 2).map((c) => c.id),
  });
  assert.equal(twoWu.ok, false, '只选 2 张武时应判定为不满足');
  assert.equal(twoWu.missing, 1, `缺口应为 1（实际 ${twoWu.missing}）`);
});

test('僵局保底：无牌可摸、无人能起事时，大轮一结束就结算（不再空转）', () => {
  const e = need();
  const state = newGame(3, { trigger: 9 });
  // 造出「牌全卡死」的局面：牌堆、弃牌堆、手牌、面前区都没有牌可用
  state.wuDeck = [];
  state.discard = [];
  state.players.forEach((p) => {
    p.hand = [];
    p.field = [];
  });

  let cur = state;
  for (let i = 0; i < 6 && !cur.over; i += 1) {
    cur = must(actEndTurn(e, cur, cur.turnSeat), '推进回合', cur);
  }
  assert.ok(cur.over, '无牌可打、无城可攻时应在一次大轮结束后判僵局');
  assert.ok(
    (cur.log || []).some((line) => /僵局/.test(String(line))),
    '战报里应有僵局提示'
  );
});

test('僵局保底：正常局面不会被误判（有人能出牌就不结算）', () => {
  const e = need();
  const state = newGame(3, { trigger: 9 });
  let cur = state;
  for (let i = 0; i < 4; i += 1) cur = must(actEndTurn(e, cur, cur.turnSeat), '推进回合', cur);
  assert.ok(!cur.over, '手里有牌、牌堆有牌时不该判僵局');
});

/* ============================================================
 * 19. 主公技（可选规则，默认关闭）
 * ============================================================ */

function heroAction(e, state, seat, payload) {
  return e.action({ state, seat, action: Object.assign({ type: 'useHero' }, payload || {}) });
}

/** 技能定义（次数/粮耗都从表里取，调价后这些用例不用再改数字） */
function heroDefOf(id) {
  const def = engine._internal.HEROES.find((h) => h.id === id);
  assert.ok(def, `技能表里没有 ${id}`);
  return def;
}

/** 把某个座位的技能改成指定 id（局内改写，便于每个用例精确布阵） */
function setHero(state, seat, id) {
  const def = heroDefOf(id);
  const p = state.players[seat];
  p.hero = id;
  p.heroLeft = def.cap;
  p.heroRoundUsed = false;
  p.moteShield = 0;
  return p;
}

test('主公技默认关闭：不传 heroes 时全员无技能，useHero 被拒', () => {
  const e = need();
  const s = newGame(3);
  assert.equal(s.players[0].hero, null, '默认不应分配技能');
  assert.equal(s.heroesOn, false, '默认 heroesOn 应为 false');
  const r = heroAction(e, s, s.turnSeat);
  assert.ok(r.error, '技能关闭时不应允许使用');
});

test('主公技可按座位指定，且技能对所有玩家公开（view 可见对手技能）', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'sunquan', 'lusu'] });
  assert.deepEqual(s.players.map((p) => p.hero), ['cao', 'sunquan', 'lusu'], '应按座位精确分配');
  const v = e.view({ state: s, seat: 1 });
  assert.deepEqual(v.players.map((p) => p.hero), ['cao', 'sunquan', 'lusu'], '技能应是公开信息');
  assert.equal(v.myHero.id, 'sunquan', 'view 应给出自己的技能');
  assert.equal(v.myHero.left, heroDefOf('sunquan').cap, '我的剩余次数应等于技能上限');
});

test('曹操·截粮：他人起事后按标价花粮随机取回 1 张，且只对最近一次起事生效', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  const b = (a + 1) % 3;
  const cards = takeCards(s, ['张辽', '关羽', '孙策']);
  const target = rigUprisingScene(s, a, '徐州', cards, 6);
  const mid = must(actStartUprising(e, s, a, target), '甲起事占徐州', s);

  assert.ok(mid.lootPool.length > 0, `起事后应留下截粮池，实际 ${mid.lootPool.length}`);
  assert.equal(mid.lootBy, a, '截粮池应记录起事者');

  // 起事者本人不能截自己的牌
  const selfTry = heroAction(e, mid, a);
  assert.ok(selfTry.error, '自己起事不能截取自己的牌');

  setGrain(mid, b, 5);
  const handBefore = handOf(mid, b).length;
  const grainBefore = grainOf(mid, b);
  const lootBefore = mid.lootPool.length;   // 引擎原地改 state，必须先留快照
  const after = heroAction(e, mid, b);
  assert.ok(!after.error, `截粮应成功：${after.error}`);
  const st = after.state || after;
  assert.equal(handOf(st, b).length, handBefore + 1, '手牌应 +1');
  assert.equal(grainOf(st, b), grainBefore - heroDefOf('cao').cost, '应扣技能标价的粮');
  assert.equal(st.players[b].heroLeft, heroDefOf('cao').cap - 1, '次数应减 1');
  assert.equal(st.lootPool.length, lootBefore - 1, '池中应少 1 张');
});

test('曹操·截粮：池子为空时被拒，且不扣粮不扣次数', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const b = (s.turnSeat + 1) % 3;
  setGrain(s, b, 9);
  const before = { grain: grainOf(s, b), left: s.players[b].heroLeft };
  const r = heroAction(e, s, b);
  assert.ok(r.error, '没人起事时不该能用截粮');
  assert.equal(grainOf(s, b), before.grain, '失败不应扣粮');
  assert.equal(s.players[b].heroLeft, before.left, '失败不应扣次数');
});

test('刘表·积粮：弃牌换粮每张 +1（弃 1 得 2）', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'liubiao');
  const two = takeCards(s, ['张辽', '关羽']);
  setHand(s, a, two);
  setGrain(s, a, 0);
  const after = must(actDiscardForGrain(e, s, a, cardIds([two[0]])), '弃 1 张换粮', s);
  assert.equal(grainOf(after, a), 2, `积粮下弃 1 张应得 2 粮，实际 ${grainOf(after, a)}`);
});

test('刘表·积粮：按标价花粮抽 1 张；粮不足时被拒', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'liubiao');

  const liuCost = heroDefOf('liubiao').cost;
  setGrain(s, a, liuCost - 1);
  const poor = heroAction(e, s, a);
  assert.ok(poor.error, `粮不足 ${liuCost} 时不该能发动`);

  setGrain(s, a, liuCost + 2);
  const handBefore = handOf(s, a).length;
  const r = heroAction(e, s, a);
  assert.ok(!r.error, `积粮应成功：${r.error}`);
  const st = r.state || r;
  assert.equal(grainOf(st, a), 2, '应扣掉标价的粮');
  assert.equal(handOf(st, a).length, handBefore + 1, '应摸 1 张');
  assert.equal(st.players[a].heroLeft, heroDefOf('liubiao').cap - 1, '次数应减 1');
});

test('孙权·制衡：花 3 粮弃 2 摸 2，手牌数不变', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'sunquan');
  const hand = takeCards(s, ['张辽', '关羽', '许褚']);
  setHand(s, a, hand);
  setGrain(s, a, 3);
  const swapIds = hand.slice(0, 2).map((c) => c.id);  // 先存 id：setHand 复用同一数组
  const r = heroAction(e, s, a, { cardIds: swapIds });
  assert.ok(!r.error, `制衡应成功：${r.error}`);
  const st = r.state || r;
  assert.equal(handOf(st, a).length, 3, '弃 2 摸 2，手牌应仍为 3');
  assert.equal(grainOf(st, a), 0, '应花 3 粮');
  assert.ok(!handOf(st, a).some((c) => swapIds.includes(c.id)), '被制衡的牌应已离手');
});

test('孙权·制衡：次数用尽后被拒', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'sunquan');
  const hand = takeCards(s, ['张辽', '关羽', '许褚']);
  const sqCap = heroDefOf('sunquan').cap;
  setHand(s, a, hand);
  setGrain(s, a, sqCap * heroDefOf('sunquan').cost + 2);
  let cur = s;
  for (let i = 0; i < sqCap; i += 1) {
    const r = heroAction(e, cur, a, { cardIds: [handOf(cur, a)[0].id] });
    assert.ok(!r.error, `第 ${i + 1} 次制衡应成功：${r.error}`);
    cur = r.state || r;
  }
  assert.equal(cur.players[a].heroLeft, 0, `${sqCap} 次后次数应为 0`);
  const more = heroAction(e, cur, a, { cardIds: [handOf(cur, a)[0].id] });
  assert.ok(more.error, `第 ${sqCap + 1} 次应被拒`);
});

test('刘备·纵横：给 1 张换 1 张，双方手牌数不变', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  const b = (a + 1) % 3;
  setHero(s, a, 'liubei');
  const mine = takeCards(s, ['张辽', '关羽']);
  const theirs = takeCards(s, ['许褚', '孙策']);
  setHand(s, a, mine);
  setHand(s, b, theirs);
  const giveId = mine[0].id;
  const r = heroAction(e, s, a, { targetSeat: b, cardId: giveId });
  assert.ok(!r.error, `纵横应成功：${r.error}`);
  const st = r.state || r;
  assert.equal(handOf(st, a).length, 2, '甲手牌应仍为 2');
  assert.equal(handOf(st, b).length, 2, '乙手牌应仍为 2');
  assert.ok(!handOf(st, a).some((c) => c.id === giveId), '甲给出的牌应已离手');
});

test('刘备·纵横：次数用尽后被拒', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  const b = (a + 1) % 3;
  setHero(s, a, 'liubei');
  const lbCap = heroDefOf('liubei').cap;
  setHand(s, a, takeCards(s, ['张辽', '关羽']));
  setHand(s, b, takeCards(s, ['许褚', '孙策']));
  setGrain(s, a, lbCap * heroDefOf('liubei').cost + 2);
  let cur = s;
  for (let i = 0; i < lbCap; i += 1) {
    const r = heroAction(e, cur, a, { targetSeat: b, cardId: handOf(cur, a)[0].id });
    assert.ok(!r.error, `第 ${i + 1} 次纵横应成功：${r.error}`);
    cur = r.state || r;
  }
  assert.equal(cur.players[a].heroLeft, 0, `${lbCap} 次后次数应为 0`);
  const more = heroAction(e, cur, a, { targetSeat: b, cardId: handOf(cur, a)[0].id });
  assert.ok(more.error, `第 ${lbCap + 1} 次应被拒`);
});

test('庞统·连环：自然连锁时额外得 1 张计谋', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'pangtong');
  // 同势力同类型两张 → 自然连锁
  const pair = takeCards(s, ['张辽', '徐晃']).filter((c) => c && c.faction === 'wei' && c.type === 'wu');
  assert.equal(pair.length, 2, '张辽、徐晃应都是魏武');
  setHand(s, a, pair);
  setGrain(s, a, 5);
  const moBefore = moOf(s, a).length;
  const r = e.action({
    state: s, seat: a,
    action: { type: 'playChain', cards: [{ cardId: pair[0].id }, { cardId: pair[1].id }], useHero: true },
  });
  assert.ok(!r.error, `连环应成功：${r.error}`);
  const st = r.state || r;
  // 自然连锁本身：武 +1 粮；连环再花 2 粮；额外 +1 计谋
  assert.equal(moOf(st, a).length, moBefore + 1, '应额外得 1 张计谋');
  assert.equal(st.players[a].heroLeft, heroDefOf('pangtong').cap - 1, '次数应减 1');
  const ptCost = heroDefOf('pangtong').cost;
  assert.equal(grainOf(st, a), 5 + 1 - ptCost,
    `自然连锁 +1 粮、连环 -${ptCost} 粮，应为 ${5 + 1 - ptCost}，实际 ${grainOf(st, a)}`);
});

test('庞统·连环：没有自然连锁时不能发动，且连锁本身照常结算', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'pangtong');
  // 张辽(魏武) + 关羽(蜀武)：同类型但不同势力 → 半连锁，不算自然
  const pair = takeCards(s, ['张辽', '关羽']);
  setHand(s, a, pair);
  setGrain(s, a, 5);
  const moBefore = moOf(s, a).length;
  const r = e.action({
    state: s, seat: a,
    action: { type: 'playChain', cards: [{ cardId: pair[0].id }, { cardId: pair[1].id }], useHero: true },
  });
  assert.ok(r.error, '半连锁不该允许发动连环');
  assert.equal(moOf(s, a).length, moBefore, '被拒时不应产生计谋');
  assert.equal(handOf(s, a).length, 2, '被拒时手牌不应被消耗');
});

test('张辽·突袭：按标价花粮把 1 张手牌直接送进面前区（不占行动）', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'zhangliao');
  const hand = takeCards(s, ['张辽', '关羽']);
  setHand(s, a, hand);
  setField(s, a, []);
  setGrain(s, a, 5);
  const r = heroAction(e, s, a, { cardId: hand[0].id });
  assert.ok(!r.error, `突袭应成功：${r.error}`);
  const st = r.state || r;
  assert.equal(fieldOf(st, a).length, 1, '面前区应 +1 张');
  assert.equal(handOf(st, a).length, 1, '手牌应 -1 张');
  assert.equal(grainOf(st, a), 5 - heroDefOf('zhangliao').cost, '应扣掉标价的粮');
  assert.equal(st.players[a].actionsLeft, 1, '不应消耗行动');
});

test('贾诩·毒士：布防后，针对自己的计谋失效且只挡一次', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  const b = (a + 1) % 3;
  setHero(s, b, 'jiaxu');
  // 先让 b 布防（需在 b 的回合才能用 when:'own'）
  let cur = s;
  while (cur.turnSeat !== b) cur = must(actEndTurn(e, cur, cur.turnSeat), '推进到乙的回合', cur);
  setGrain(cur, b, 3);
  const shield = heroAction(e, cur, b);
  assert.ok(!shield.error, `毒士应成功：${shield.error}`);
  cur = shield.state || shield;
  assert.equal(cur.players[b].moteShield, 1, '应布下 1 层暗桩');

  // 轮到 a 时用计谋打 b（围魏救赵需要目标面前区有牌）
  while (cur.turnSeat !== a) cur = must(actEndTurn(e, cur, cur.turnSeat), '推进到甲的回合', cur);
  setField(cur, b, takeCards(cur, ['许褚']));
  const mote = giveMote(cur, a, '围魏救赵');
  const moteBefore = moOf(cur, a).length;
  const r = actPlayMote(e, cur, a, mote, { targetSeat: b });
  const st = r.state || (r.error ? null : r);
  assert.ok(st, `计谋应能打出（被打断而非报错）：${r.error || ''}`);
  assert.equal(st.players[b].moteShield, 0, '暗桩应被消耗');
  assert.equal(moOf(st, a).length, moteBefore - 1, '计谋卡仍应被消耗');
  assert.equal(fieldOf(st, b).length, 1, '被挡下后，目标面前区不应被夺走');

  // 第二次没有暗桩，计谋应正常生效
  const mote2 = giveMote(st, a, '围魏救赵');
  const r2 = actPlayMote(e, st, a, mote2, { targetSeat: b });
  const st2 = r2.state || r2;
  assert.equal(fieldOf(st2, b).length, 0, '第二次应正常夺走面前区 1 张');
});

test('鲁肃·榻上策：按标价花粮撤换中央 1 座城并摸 1 张，中央数量不变', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'lusu');
  setGrain(s, a, 4);
  const target = boardOf(s)[0];
  const hand0 = handOf(s, a).length;
  const r = heroAction(e, s, a, { zhouId: target.id });
  assert.ok(!r.error, `榻上策应成功：${r.error}`);
  const st = r.state || r;
  assert.equal(boardOf(st).length, 4, '中央应仍是 4 座城');
  assert.ok(!boardOf(st).some((z) => z.id === target.id), '被撤换的城应离开中央');
  assert.equal(grainOf(st, a), 4 - heroDefOf('lusu').cost, '应扣掉标价的粮');
  assert.equal(handOf(st, a).length, hand0 + 1, '应额外摸 1 张人物牌');
});

test('张辽·突袭：粮草不足标价时被拒，且不扣次数', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'zhangliao');
  const hand = takeCards(s, ['张辽', '关羽']);
  setHand(s, a, hand);
  setField(s, a, []);
  setGrain(s, a, heroDefOf('zhangliao').cost - 1);
  const r = heroAction(e, s, a, { cardId: hand[0].id });
  assert.ok(r.error, '粮不够标价时不能发动突袭');
  assert.ok(/粮草不足/.test(r.error), `报错应说明粮不足：${r.error}`);
  assert.equal(s.players[a].heroLeft, heroDefOf('zhangliao').cap, '失败不应扣次数');
  assert.equal(handOf(s, a).length, 2, '失败不应把牌送进面前区');
});

test('主公技不占行动：用完技能后本回合仍可正常行动', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'sunquan');
  setHand(s, a, takeCards(s, ['张辽', '关羽', '许褚']));
  setGrain(s, a, 5);
  const r = heroAction(e, s, a, { cardIds: [handOf(s, a)[0].id] });
  assert.ok(!r.error, `制衡应成功：${r.error}`);
  const st = r.state || r;
  assert.equal(st.players[a].turnDone, false, '用技能不应结束本回合行动');
  assert.equal(st.players[a].actionsLeft, 1, '行动数应仍为 1');
});

test('贾诩·毒士：群体计谋「浑水摸鱼」也会被暗桩化解（不能靠 targetSeats 绕过）', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  const b = (a + 1) % 3;
  const c = (a + 2) % 3;
  setHand(s, b, takeCards(s, ['张辽']));
  setHand(s, c, takeCards(s, ['关羽']));
  s.players[b].moteShield = 1;
  const mote = giveMote(s, a, '浑水摸鱼');
  const handB0 = handOf(s, b).length;
  const handA0 = handOf(s, a).length;
  const r = actPlayMote(e, s, a, mote, { targetSeats: [b, c] });
  const st = r.state || (r.error ? null : r);
  assert.ok(st, `计谋应能打出（被打断而非报错）：${r.error || ''}`);
  assert.equal(st.players[b].moteShield, 0, '暗桩应被消耗');
  assert.equal(handOf(st, b).length, handB0, '被挡后目标不应弃牌');
  assert.equal(handOf(st, a).length, handA0, '被挡后自己也不该摸牌');
  assert.equal(moOf(st, a).length, 0, '计谋卡仍应被消耗');
});

test('贾诩·毒士：远交近攻（无目标字段，自动取上下家）也会被暗桩化解', () => {
  const e = need();
  const s = newGame(4, { heroes: ['cao', 'cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  const oi = s.order.indexOf(a);
  const nextS = s.order[(oi + 1) % s.order.length];
  setHand(s, nextS, takeCards(s, ['张辽', '关羽']));
  s.players[nextS].moteShield = 1;
  const mote = giveMote(s, a, '远交近攻');
  const handA0 = handOf(s, a).length;
  const r = actPlayMote(e, s, a, mote);
  const st = r.state || (r.error ? null : r);
  assert.ok(st, `计谋应能打出（被打断而非报错）：${r.error || ''}`);
  assert.equal(st.players[nextS].moteShield, 0, '暗桩应被消耗');
  assert.equal(handOf(st, a).length, handA0, '被挡后不应从上下家抽到牌');
});

test('孙权·制衡：一次最多换 2 张，选 3 张被拒', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'sunquan');
  const hand = takeCards(s, ['张辽', '关羽', '许褚']);
  setHand(s, a, hand);
  setGrain(s, a, 6);
  const r = heroAction(e, s, a, { cardIds: hand.map((c) => c.id) });
  assert.ok(r.error, '选 3 张应被拒');
  assert.equal(grainOf(s, a), 6, '失败不应扣粮');
  assert.equal(s.players[a].heroLeft, heroDefOf('sunquan').cap, '失败不应扣次数');
});

test('刘备·纵横：目标手里没牌时被拒，且不扣次数', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  const b = (a + 1) % 3;
  setHero(s, a, 'liubei');
  const mine = takeCards(s, ['张辽']);
  setHand(s, a, mine);
  setHand(s, b, []);
  const r = heroAction(e, s, a, { targetSeat: b, cardId: mine[0].id });
  assert.ok(r.error, '目标空手应被拒');
  assert.equal(s.players[a].heroLeft, heroDefOf('liubei').cap, '失败不应扣次数');
  assert.equal(handOf(s, a).length, 1, '失败不应把牌送出去');
});

test('鲁肃·榻上策：中央没有城时被拒（不空转扣粮）', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'lusu');
  setGrain(s, a, 6);
  const keep = s.board.slice();
  s.board = [];
  const r = heroAction(e, s, a, { zhouId: keep[0].id });
  s.board = keep;
  assert.ok(r.error, '中央无城应被拒');
});

test('主公技的「只能自己回合」限制：非当前回合玩家用电容类技能被拒', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const cur = s.turnSeat;
  const other = (cur + 1) % 3;
  setHero(s, other, 'sunquan');
  setHand(s, other, takeCards(s, ['张辽', '关羽']));
  setGrain(s, other, 6);
  const r = heroAction(e, s, other, { cardIds: [handOf(s, other)[0].id] });
  assert.ok(r.error, '非自己回合应被拒');
  assert.ok(/只能在自己回合/.test(r.error), `报错应说明时机不对：${r.error}`);
});

/* ============================================================
 * 21. v5.8 新规则：面前区 13 张上限 + 半连锁整条同一维度
 * ============================================================ */

/** 用 13 张魏国武将把面前区塞满（面前区上限正好 13） */
const FIELD_FULLERS = ['张辽', '许褚', '典韦', '夏侯惇', '夏侯渊', '张郃', '徐晃',
  '曹仁', '曹洪', '庞德', '乐进', '于禁', '李典'];

/** 直接按引擎协议出牌（要看具体拒绝理由时用，actPlayChain 会把错误吞成最后一种 payload 的） */
function playChainRaw(e, state, seat, cards) {
  return e.action({
    state: state,
    seat: seat,
    action: { type: 'playChain', cards: cards.map((c) => ({ cardId: c.id })) },
  });
}

/* v5.11：13 张从「打出上限」改成「回末上限」——
   回合内可以打过 13 张，但结束回合前必须弃回 13 张以内（trimField 只弃不换粮）。 */

/** 直接按引擎协议整理面前区（只弃不换粮） */
function trimFieldRaw(e, state, seat, ids) {
  return e.action({
    state: state,
    seat: seat,
    action: { type: 'trimField', fieldIds: ids },
  });
}

test('面前区 12 张时再打 2 张：允许，打到 14 张', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const full = takeCards(s, FIELD_FULLERS);
  setField(s, a, full.slice(0, 12));
  const pair = takeCards(s, ['关羽', '张飞']); // 蜀·武，自然连锁
  setHand(s, a, pair);

  const after = must(actPlayChain(e, s, a, cardIds(pair)), '12+2 打到 14 张', s);
  assert.equal(fieldOf(after, a).length, 14, `应打到 14 张，实际 ${fieldOf(after, a).length}`);
});

test('面前区 11 张时打 2 张到 13 张：允许，且能直接结束回合', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  setField(s, a, takeCards(s, FIELD_FULLERS).slice(0, 11));
  const pair = takeCards(s, ['关羽', '张飞']);
  setHand(s, a, pair);

  const after = must(actPlayChain(e, s, a, cardIds(pair)), '11+2 打到 13 张', s);
  assert.equal(fieldOf(after, a).length, 13, `应正好 13 张，实际 ${fieldOf(after, a).length}`);
  const ended = actEndTurn(e, after, a);
  assert.ok(ended && ended.state, `13 张是回末上限，应能结束回合：${ended && ended.error}`);
});

test('面前区满 13 张仍可继续出牌（第 14 张不再被拦）', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  setField(s, a, takeCards(s, FIELD_FULLERS));
  const one = takeCards(s, ['关羽']);
  setHand(s, a, one);

  const after = must(actPlayChain(e, s, a, cardIds(one)), '13 张时打第 14 张', s);
  assert.equal(fieldOf(after, a).length, 14, `应打到 14 张，实际 ${fieldOf(after, a).length}`);
});

test('回末校验：面前区 14 张时结束回合被拒，理由点出超出张数', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  setField(s, a, takeCards(s, FIELD_FULLERS).concat(takeCards(s, ['关羽'])));
  assert.equal(fieldOf(s, a).length, 14, '场景搭建：面前区应 14 张');

  const r = e.action({ state: s, seat: a, action: { type: 'endTurn' } });
  assert.ok(r.error, '面前区 14 张时应拒绝结束回合');
  assert.match(String(r.error), /14/, `理由应点出当前张数，实际：${r.error}`);
  assert.match(String(r.error), /1/, `理由应点出超出张数，实际：${r.error}`);
  assert.equal(s.turnSeat, a, '被拒后回合不应推进');
});

test('整理面前区：弃回 13 张后即可结束回合', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const field = takeCards(s, FIELD_FULLERS).concat(takeCards(s, ['关羽']));
  setField(s, a, field);
  const spare = field[field.length - 1]; // 关羽

  const trimmed = must(trimFieldRaw(e, s, a, [spare.id]), '弃 1 张整理到 13', s);
  assert.equal(fieldOf(trimmed, a).length, 13, `整理后应 13 张，实际 ${fieldOf(trimmed, a).length}`);
  assert.ok(
    !fieldOf(trimmed, a).some((c) => c.id === spare.id),
    '被整理的牌应离开面前区'
  );
  const ended = actEndTurn(e, trimmed, a);
  assert.ok(ended && ended.state, `整理到 13 张后应能结束回合：${ended && ended.error}`);
});

test('整理面前区：不占行动、不给粮草，行动用完后仍能清（防锁死）', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const field = takeCards(s, FIELD_FULLERS).concat(takeCards(s, ['关羽', '张飞']));
  setField(s, a, field.slice(0, 15));
  setGrain(s, a, 3);
  // 模拟「打完最后一手牌，行动已用完」
  s.players[a].turnDone = true;
  s.players[a].actionUsed = true;

  const trimmed = must(
    trimFieldRaw(e, s, a, [field[13].id, field[14].id]),
    '行动用完后整理面前区',
    s
  );
  assert.equal(fieldOf(trimmed, a).length, 13, `整理后应 13 张，实际 ${fieldOf(trimmed, a).length}`);
  assert.equal(trimmed.players[a].grain, 3, '整理面前区不该给粮草');
  assert.equal(trimmed.players[a].turnDone, true, '整理面前区不该恢复行动');
  const ended = actEndTurn(e, trimmed, a);
  assert.ok(ended && ended.state, `整理后应能结束回合：${ended && ended.error}`);
});

test('整理面前区：没超限时不可用，且一次不能弃超过超出数', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const field = takeCards(s, FIELD_FULLERS).concat(takeCards(s, ['关羽']));
  setField(s, a, field);

  const tooMany = trimFieldRaw(e, s, a, [field[0].id, field[1].id]);
  assert.ok(tooMany.error, '只超出 1 张时不能一次弃 2 张');

  setField(s, a, field.slice(0, 13));
  const notOver = trimFieldRaw(e, s, a, [field[0].id]);
  assert.ok(notOver.error, '没超限时不应允许整理（否则等于白送弃牌）');
});

test('半连锁 · 整条同势力：魏武→魏文→魏文 成立（类型可以变）', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const cards = takeCards(s, ['张辽', '荀彧', '程昱']);
  setHand(s, a, cards);

  const after = must(actPlayChain(e, s, a, cardIds(cards)), '全魏半连锁', s);
  assert.equal(fieldOf(after, a).length, 3, '三张都应进入面前区');
});

test('半连锁 · 整条同类型：魏武→蜀武→吴武 成立（势力可以变）', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const cards = takeCards(s, ['张辽', '关羽', '孙策']);
  setHand(s, a, cards);

  const after = must(actPlayChain(e, s, a, cardIds(cards)), '全武半连锁', s);
  assert.equal(fieldOf(after, a).length, 3, '三张都应进入面前区');
});

test('半连锁 · 中途换维度：魏武→魏文（势力）→蜀文（类型）应被拒', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const cards = takeCards(s, ['张辽', '荀彧', '关羽']);
  setHand(s, a, cards);

  const r = playChainRaw(e, s, a, cards);
  assert.ok(r.error, '前段同势力、后段同类型的混合链应被拒绝');
  assert.match(String(r.error), /同势力|同类型/, `拒绝理由应说明维度要求，实际：${r.error}`);
  assert.equal(fieldOf(s, a).length, 0, '被拒后不得有牌进入面前区');
  assert.equal(handOf(s, a).length, 3, '被拒后手牌不得减少');
});

test('半连锁 · 强连锁断开后，各段自己成立即可（魏武→魏文 ｜ 吴武）', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const cards = takeCards(s, ['张辽', '荀彧', '孙策']);
  setHand(s, a, cards);
  setGrain(s, a, 2);

  const after = must(actPlayChain(e, s, a, cardIds(cards), [false, false, true]), '第三张强连锁断开', s);
  assert.equal(fieldOf(after, a).length, 3, '三张都应进入面前区');
  assert.equal(grainOf(after, a), 0, '强连锁应花掉 2 粮');
});

test('张辽·突袭：面前区 13 张时仍可发动（越到 14 张，回末再整理）', () => {
  const e = need();
  const s = newGame(3, { heroes: ['cao', 'cao', 'cao'] });
  const a = s.turnSeat;
  setHero(s, a, 'zhangliao');
  setField(s, a, takeCards(s, FIELD_FULLERS));
  setGrain(s, a, 5);
  const hand = takeCards(s, ['关羽']);
  setHand(s, a, hand);

  const view = engine.view({ state: s, seat: a });
  assert.equal(view.myHero.usable, true, '13 张只是回末上限，突袭应仍可用');

  const r = heroAction(e, s, a, { cardId: hand[0].id });
  assert.ok(r && r.state, `13 张时应允许突袭：${r && r.error}`);
  assert.equal(fieldOf(r.state, a).length, 14, `应打到 14 张，实际 ${fieldOf(r.state, a).length}`);
  assert.equal(handOf(r.state, a).length, 0, '手牌应被送进面前区');
});

test('计谋·围魏救赵：面前区 13 张时仍可夺牌（计谋不消耗）', () => {
  const e = need();
  const s = newGame(3, { trigger: 9 });
  const a = s.turnSeat;
  const t = (a + 1) % 3;
  setField(s, a, takeCards(s, FIELD_FULLERS));
  setField(s, t, takeCards(s, ['关羽']));
  const mote = giveMote(s, a, '围魏救赵');

  const r = actPlayMote(e, s, a, mote, { targetSeat: t });
  assert.ok(r && r.state, `13 张时应允许夺牌：${r && r.error}`);
  assert.equal(fieldOf(r.state, a).length, 14, `应变成 14 张，实际 ${fieldOf(r.state, a).length}`);
  assert.equal(fieldOf(r.state, t).length, 0, '对手面前区应少 1 张');
  assert.equal(moOf(r.state, a).length, 0, '计谋卡应被消耗');
});

test('弃牌换粮：可以弃面前区的牌换粮（面前区满时的唯一出口）', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const field = takeCards(s, FIELD_FULLERS).slice(0, 3);
  setField(s, a, field);
  setGrain(s, a, 0);
  // 引擎原地改写 state（会 splice 这个数组），先把 id 存下来
  const targetId = field[0].id;

  const r = e.action({
    state: s,
    seat: a,
    action: { type: 'discardForGrain', cardIds: [], fieldIds: [targetId] },
  });
  assert.ok(!r.error, `弃面前区牌应被接受：${r.error}`);
  const st = r.state || r;
  assert.equal(fieldOf(st, a).length, 2, '面前区应从 3 减到 2');
  assert.equal(grainOf(st, a), 1, '弃 1 张应得 1 粮');
  assert.ok(st.discard.some((c) => c && c.id === targetId), '弃掉的牌应进弃牌堆');
});

test('面前区满 13 张 → 弃 2 张面前区牌后可以继续出牌（整条链路走通）', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const full = takeCards(s, FIELD_FULLERS);
  setField(s, a, full);
  setGrain(s, a, 0);
  const dumpIds = full.slice(0, 2).map((c) => c.id); // 引擎会原地改写数组，先存 id
  const pair = takeCards(s, ['关羽', '张飞']);
  setHand(s, a, pair);

  const r1 = e.action({
    state: s, seat: a,
    action: { type: 'discardForGrain', cardIds: [], fieldIds: dumpIds },
  });
  assert.ok(!r1.error, `清位置应成功：${r1.error}`);
  const cleared = r1.state || r1;
  assert.equal(fieldOf(cleared, a).length, 11, '应清出 2 个位置');
  assert.equal(cleared.players[a].turnDone, true, '清位置用了本回合行动');

  // 腾出位置是「这回合清、下回合打」——先结束本回合，再轮回自己
  const pairIds = cardIds(pair);
  let cur = must(actEndTurn(e, cleared, a), '结束清位置的这个回合', cleared);
  for (let i = 0; i < 8 && cur.turnSeat !== a; i += 1) {
    cur = must(actEndTurn(e, cur, cur.turnSeat), '推进回合', cur);
  }
  assert.equal(cur.turnSeat, a, '应轮回自己');

  const r2 = e.action({
    state: cur,
    seat: a,
    action: { type: 'playChain', cards: pairIds.map((id) => ({ cardId: id })) },
  });
  assert.ok(!r2.error, `清出位置后应能出牌：${r2.error}`);
  assert.equal(fieldOf(cur, a).length, 13, '打完后应回到 13 张');
});

/* ============================================================
 * 22. v5.9 名将收集：凑齐一组得神器
 * ============================================================ */

test('名将收集表：8 组、每组不少于 5 人，且每个名字都真实存在于牌库', () => {
  const e = need();
  const cols = e._internal.COLLECTIONS;
  assert.ok(Array.isArray(cols), '引擎应导出 COLLECTIONS');
  assert.equal(cols.length, 8, `应有 8 组收集，实际 ${cols.length}`);

  const deck = e._internal.buildGeneralDeck();
  const names = new Set(deck.map((c) => c.name));
  const seenNames = new Set();
  cols.forEach((col) => {
    assert.ok(col.need.length >= 5, `「${col.name}」应不少于 5 人，实际 ${col.need.length}`);
    col.need.forEach((n) => {
      assert.ok(names.has(n), `「${col.name}」里的 ${n} 在牌库里不存在（错字？）`);
      assert.ok(!seenNames.has(n), `${n} 同时出现在两组收集里，会让收集互相重叠`);
      seenNames.add(n);
      const card = deck.find((c) => c.name === n);
      assert.equal(card.type, col.type, `${n} 的类型应是 ${col.type}`);
      assert.equal(card.faction, col.faction, `${n} 的势力应是 ${col.faction}`);
    });
  });
});

test('五子良将：出牌连锁让 5 人同框 → 立刻 +1 神器', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const cards = takeCards(s, ['张辽', '乐进', '于禁', '张郃', '徐晃']);
  setHand(s, a, cards);
  setArtifacts(s, a, 0);

  const after = must(actPlayChain(e, s, a, cardIds(cards)), '连出五子良将', s);
  assert.equal(artifactCount(after, a), 1, `应得 1 个神器，实际 ${artifactCount(after, a)}`);
  assert.ok(
    after.players[a].collections && after.players[a].collections.wuzi,
    `应记录已收集 wuzi，实际 ${JSON.stringify(after.players[a].collections)}`
  );
  assert.ok(
    after.log.some((l) => l.indexOf('五子良将') >= 0),
    '战报里应有「凑齐五子良将」的提示'
  );
});

test('名将收集：只齐 4 人不发神器', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const cards = takeCards(s, ['关羽', '张飞', '赵云', '马超']);
  setHand(s, a, cards);
  setArtifacts(s, a, 0);

  const after = must(actPlayChain(e, s, a, cardIds(cards)), '连出四虎', s);
  assert.equal(artifactCount(after, a), 0, '缺 1 人不应发神器');
  assert.ok(!after.players[a].collections || !after.players[a].collections.wuhu, '不应记为已收集');
});

test('名将收集：同一组一局只发一次（拆散再凑齐不重复发）', () => {
  const e = need();
  const s = newGame(4, { trigger: 9 });
  const a = s.turnSeat;
  const cards = takeCards(s, ['孙策', '太史慈', '甘宁', '周泰', '凌统']);
  setHand(s, a, cards);
  setArtifacts(s, a, 0);

  let cur = must(actPlayChain(e, s, a, cardIds(cards)), '凑齐江东虎臣', s);
  assert.equal(artifactCount(cur, a), 1, '首次应发 1 个');

  // 把面前区清空，再把同样的 5 人放回去 → 不得第二次发放
  setField(cur, a, []);
  setField(cur, a, cards);
  cur = must(actEndTurn(e, cur, a), '结束回合', cur);
  assert.equal(artifactCount(cur, a), 1, `同组不得重复发神器，实际 ${artifactCount(cur, a)}`);
});

test('名将收集（收集册口径）：分批进面前区、中途被起事清空，仍算凑齐', () => {
  const e = need();
  const s = newGame(3, { trigger: 9 });
  const seat = s.turnSeat;
  setArtifacts(s, seat, 0);

  // 第一批 3 人进面前区
  const first = takeCards(s, ['田丰', '沮授', '王允']);
  setField(s, seat, first);
  let cur = must(actEndTurn(e, s, seat), '第一批结算', s);
  assert.equal(artifactCount(cur, seat), 0, '3/5 不该发');

  // 起事把兵吃光，再补最后 2 人
  setField(cur, seat, []);
  for (let i = 0; i < 8 && cur.turnSeat !== seat; i += 1) {
    cur = must(actEndTurn(e, cur, cur.turnSeat), '推进回合', cur);
  }
  const rest = takeCards(cur, ['孔融', '陈登']);
  setField(cur, seat, rest);
  cur = must(actEndTurn(e, cur, seat), '第二批结算', cur);

  assert.equal(artifactCount(cur, seat), 1, `先后凑齐也应发 1 个神器，实际 ${artifactCount(cur, seat)}`);
});

test('名将收集：视图暴露自己的收集进度（含已收录 / 场上同框数）', () => {
  const e = need();
  const s = newGame(3, { trigger: 9 });
  const seat = s.turnSeat;
  const cards = takeCards(s, ['郭嘉', '贾诩', '荀攸']);
  setField(s, seat, cards);

  const v = e.view({ state: s, seat: seat });
  assert.ok(Array.isArray(v.myCollections), 'view 应给出 myCollections');
  assert.equal(v.myCollections.length, 8, `应列出 8 组，实际 ${v.myCollections.length}`);
  const wei = v.myCollections.find((c) => c.id === 'mouzhu_wei');
  assert.ok(wei, '应有曹魏谋士');
  assert.equal(wei.have, 3, `应显示 3/5 已收录，实际 ${wei.have}`);
  assert.equal(wei.onField, 3, '场上同框数应为 3');
  assert.equal(wei.total, 5);
  assert.equal(wei.done, false);
});
