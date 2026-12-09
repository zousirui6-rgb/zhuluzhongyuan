'use strict';
/**
 * 《逐鹿中原》规则引擎 v5.4
 * 纯逻辑：不读写文件、不发网络、不依赖全局状态。所有函数返回可 JSON 序列化对象。
 *
 * 规则依据：../说明书.md v5.4
 */

// ============================================================
// 常量与牌库数据
// ============================================================

const FACTIONS = ['wei', 'shu', 'wu', 'qun'];
const FACTION_NAME = { wei: '魏', shu: '蜀', wu: '吴', qun: '群' };
const TYPES = ['wu', 'wen', 'mou'];
const TYPE_NAME = { wu: '武', wen: '文', mou: '谋' };

// 武将 52 张：每势力 13 名
const GENERALS = {
  wei: ['张辽', '许褚', '典韦', '夏侯惇', '夏侯渊', '张郃', '徐晃', '曹仁', '曹洪', '庞德', '乐进', '于禁', '李典'],
  shu: ['关羽', '张飞', '赵云', '马超', '黄忠', '魏延', '姜维', '关平', '廖化', '张苞', '严颜', '王平', '马岱'],
  wu: ['孙策', '甘宁', '太史慈', '吕蒙', '周泰', '凌统', '程普', '黄盖', '韩当', '丁奉', '蒋钦', '陈武', '潘璋'],
  qun: ['吕布', '颜良', '文丑', '华雄', '董卓', '高顺', '张绣', '臧霸', '公孙瓒', '纪灵', '马腾', '韩遂', '胡车儿'],
};

// 文臣 28 张：每势力 7 名
const CIVILS = {
  wei: ['荀彧', '程昱', '钟繇', '陈群', '华歆', '王朗', '崔琰'],
  shu: ['糜竺', '孙乾', '蒋琬', '费祎', '董允', '许靖', '秦宓'],
  wu: ['张昭', '张纮', '诸葛瑾', '顾雍', '阚泽', '严畯', '薛综'],
  qun: ['田丰', '沮授', '审配', '逢纪', '陈登', '孔融', '王允'],
};

// 谋士 28 张：每势力 7 名
const STRATEGISTS = {
  wei: ['郭嘉', '贾诩', '荀攸', '司马懿', '刘晔', '钟会', '董昭'],
  shu: ['诸葛亮', '庞统', '法正', '徐庶', '马谡', '黄权', '李严'],
  wu: ['周瑜', '鲁肃', '陆逊', '步骘', '诸葛恪', '吕范', '张温'],
  qun: ['陈宫', '许攸', '李儒', '郭图', '荀谌', '蒯越', '蒯良'],
};

/**
 * 州郡 36 张。requirement 用结构化原子表达：
 *  - { kind:'any', type?:'wu'|'wen'|'mou', count:n }   任意（或指定类型）n 张
 *  - { kind:'faction', faction:'wei'|..., count:n }     指定势力 n 张
 *  - { kind:'sameFaction', count:n }                    任意同一势力 n 张（互不相同？不，是同一势力）
 *  - { kind:'distinctFaction', count:n, plusAny?:m }     n 种不同势力各 1 张，可再加 m 张任意
 */
/*
 * 难度口径：条件数 = 该城要求的总张数，与分值严格挂钩
 *   1 分 → 3 张条件 ｜ 2 分 → 5 张 ｜ 3 分 → 7 张 ｜ 4 分 → 9 张
 * 每个原子都必须是「具体势力」或「具体类型」，不再出现「任意 ×N」这类万能条件，
 * 且势力条件取该州郡在三国里的归属势力（如江东=吴、汉中=蜀、官渡/许昌/邺城=魏）。
 * 分值 1/2/3/4 各 9 张，合计 36 张。
 */
const ZHOUS = [
  // 1 分 9 张 —— 3 个条件
  { id: 'z01', name: '徐州', value: 1, text: '武 ×3', need: [{ kind: 'any', type: 'wu', count: 3 }] },
  { id: 'z02', name: '小沛', value: 1, text: '文 ×3', need: [{ kind: 'any', type: 'wen', count: 3 }] },
  { id: 'z03', name: '下邳', value: 1, text: '谋 ×3', need: [{ kind: 'any', type: 'mou', count: 3 }] },
  { id: 'z04', name: '汝南', value: 1, text: '群势力 ×3', need: [{ kind: 'faction', faction: 'qun', count: 3 }] },
  { id: 'z05', name: '平原', value: 1, text: '武 ×2 ＋ 文 ×1', need: [{ kind: 'any', type: 'wu', count: 2 }, { kind: 'any', type: 'wen', count: 1 }] },
  { id: 'z06', name: '宛城', value: 1, text: '谋 ×2 ＋ 武 ×1', need: [{ kind: 'any', type: 'mou', count: 2 }, { kind: 'any', type: 'wu', count: 1 }] },
  { id: 'z25', name: '北海', value: 1, text: '群势力 ×2 ＋ 文 ×1', need: [{ kind: 'faction', faction: 'qun', count: 2 }, { kind: 'any', type: 'wen', count: 1 }] },
  { id: 'z26', name: '上党', value: 1, text: '魏势力 ×2 ＋ 武 ×1', need: [{ kind: 'faction', faction: 'wei', count: 2 }, { kind: 'any', type: 'wu', count: 1 }] },
  { id: 'z27', name: '江夏', value: 1, text: '吴势力 ×2 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'wu', count: 2 }, { kind: 'any', type: 'mou', count: 1 }] },
  // 2 分 9 张 —— 5 个条件
  { id: 'z07', name: '荆襄', value: 2, text: '文 ×3 ＋ 谋 ×2', need: [{ kind: 'any', type: 'wen', count: 3 }, { kind: 'any', type: 'mou', count: 2 }] },
  { id: 'z08', name: '并州', value: 2, text: '武 ×3 ＋ 群势力 ×2', need: [{ kind: 'any', type: 'wu', count: 3 }, { kind: 'faction', faction: 'qun', count: 2 }] },
  { id: 'z09', name: '兖州', value: 2, text: '魏势力 ×2 ＋ 武 ×1 ＋ 文 ×1 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'wei', count: 2 }, { kind: 'any', type: 'wu', count: 1 }, { kind: 'any', type: 'wen', count: 1 }, { kind: 'any', type: 'mou', count: 1 }] },
  { id: 'z10', name: '豫州', value: 2, text: '魏势力 ×2 ＋ 文 ×2 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'wei', count: 2 }, { kind: 'any', type: 'wen', count: 2 }, { kind: 'any', type: 'mou', count: 1 }] },
  { id: 'z11', name: '幽州', value: 2, text: '武 ×4 ＋ 群势力 ×1', need: [{ kind: 'any', type: 'wu', count: 4 }, { kind: 'faction', faction: 'qun', count: 1 }] },
  { id: 'z12', name: '寿春', value: 2, text: '群势力 ×3 ＋ 谋 ×2', need: [{ kind: 'faction', faction: 'qun', count: 3 }, { kind: 'any', type: 'mou', count: 2 }] },
  { id: 'z28', name: '陈留', value: 2, text: '魏势力 ×3 ＋ 武 ×2', need: [{ kind: 'faction', faction: 'wei', count: 3 }, { kind: 'any', type: 'wu', count: 2 }] },
  { id: 'z29', name: '长沙', value: 2, text: '吴势力 ×3 ＋ 文 ×2', need: [{ kind: 'faction', faction: 'wu', count: 3 }, { kind: 'any', type: 'wen', count: 2 }] },
  { id: 'z30', name: '武都', value: 2, text: '蜀势力 ×3 ＋ 谋 ×2', need: [{ kind: 'faction', faction: 'shu', count: 3 }, { kind: 'any', type: 'mou', count: 2 }] },
  // 3 分 9 张 —— 7 个条件
  { id: 'z13', name: '江东', value: 3, text: '吴势力 ×4 ＋ 武 ×2 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'wu', count: 4 }, { kind: 'any', type: 'wu', count: 2 }, { kind: 'any', type: 'mou', count: 1 }] },
  { id: 'z14', name: '汉中', value: 3, text: '蜀势力 ×4 ＋ 文 ×2 ＋ 武 ×1', need: [{ kind: 'faction', faction: 'shu', count: 4 }, { kind: 'any', type: 'wen', count: 2 }, { kind: 'any', type: 'wu', count: 1 }] },
  { id: 'z15', name: '官渡', value: 3, text: '魏势力 ×4 ＋ 武 ×3', need: [{ kind: 'faction', faction: 'wei', count: 4 }, { kind: 'any', type: 'wu', count: 3 }] },
  { id: 'z16', name: '赤壁', value: 3, text: '吴势力 ×2 ＋ 武 ×2 ＋ 文 ×2 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'wu', count: 2 }, { kind: 'any', type: 'wu', count: 2 }, { kind: 'any', type: 'wen', count: 2 }, { kind: 'any', type: 'mou', count: 1 }] },
  { id: 'z17', name: '许昌', value: 3, text: '魏势力 ×3 ＋ 文 ×2 ＋ 谋 ×2', need: [{ kind: 'faction', faction: 'wei', count: 3 }, { kind: 'any', type: 'wen', count: 2 }, { kind: 'any', type: 'mou', count: 2 }] },
  { id: 'z18', name: '成都', value: 3, text: '蜀势力 ×3 ＋ 文 ×2 ＋ 武 ×1 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'shu', count: 3 }, { kind: 'any', type: 'wen', count: 2 }, { kind: 'any', type: 'wu', count: 1 }, { kind: 'any', type: 'mou', count: 1 }] },
  { id: 'z31', name: '淮南', value: 3, text: '群势力 ×4 ＋ 武 ×3', need: [{ kind: 'faction', faction: 'qun', count: 4 }, { kind: 'any', type: 'wu', count: 3 }] },
  { id: 'z32', name: '梓潼', value: 3, text: '蜀势力 ×4 ＋ 文 ×2 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'shu', count: 4 }, { kind: 'any', type: 'wen', count: 2 }, { kind: 'any', type: 'mou', count: 1 }] },
  { id: 'z33', name: '京口', value: 3, text: '吴势力 ×4 ＋ 谋 ×2 ＋ 武 ×1', need: [{ kind: 'faction', faction: 'wu', count: 4 }, { kind: 'any', type: 'mou', count: 2 }, { kind: 'any', type: 'wu', count: 1 }] },
  // 4 分 9 张 —— 9 个条件
  { id: 'z19', name: '益州', value: 4, text: '蜀势力 ×4 ＋ 文 ×2 ＋ 谋 ×2 ＋ 武 ×1', need: [{ kind: 'faction', faction: 'shu', count: 4 }, { kind: 'any', type: 'wen', count: 2 }, { kind: 'any', type: 'mou', count: 2 }, { kind: 'any', type: 'wu', count: 1 }] },
  { id: 'z20', name: '邺城', value: 4, text: '魏势力 ×4 ＋ 谋 ×2 ＋ 武 ×2 ＋ 文 ×1', need: [{ kind: 'faction', faction: 'wei', count: 4 }, { kind: 'any', type: 'mou', count: 2 }, { kind: 'any', type: 'wu', count: 2 }, { kind: 'any', type: 'wen', count: 1 }] },
  { id: 'z21', name: '长安', value: 4, text: '武 ×3 ＋ 文 ×3 ＋ 谋 ×3', need: [{ kind: 'any', type: 'wu', count: 3 }, { kind: 'any', type: 'wen', count: 3 }, { kind: 'any', type: 'mou', count: 3 }] },
  { id: 'z22', name: '建业', value: 4, text: '吴势力 ×4 ＋ 文 ×2 ＋ 武 ×2 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'wu', count: 4 }, { kind: 'any', type: 'wen', count: 2 }, { kind: 'any', type: 'wu', count: 2 }, { kind: 'any', type: 'mou', count: 1 }] },
  { id: 'z23', name: '洛阳', value: 4, text: '魏 ×2 ＋ 蜀 ×2 ＋ 吴 ×2 ＋ 群 ×2 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'wei', count: 2 }, { kind: 'faction', faction: 'shu', count: 2 }, { kind: 'faction', faction: 'wu', count: 2 }, { kind: 'faction', faction: 'qun', count: 2 }, { kind: 'any', type: 'mou', count: 1 }] },
  { id: 'z24', name: '襄阳', value: 4, text: '文 ×4 ＋ 谋 ×3 ＋ 武 ×2', need: [{ kind: 'any', type: 'wen', count: 4 }, { kind: 'any', type: 'mou', count: 3 }, { kind: 'any', type: 'wu', count: 2 }] },
  { id: 'z34', name: '晋阳', value: 4, text: '魏势力 ×5 ＋ 武 ×2 ＋ 文 ×1 ＋ 谋 ×1', need: [{ kind: 'faction', faction: 'wei', count: 5 }, { kind: 'any', type: 'wu', count: 2 }, { kind: 'any', type: 'wen', count: 1 }, { kind: 'any', type: 'mou', count: 1 }] },
  { id: 'z35', name: '江陵', value: 4, text: '蜀势力 ×2 ＋ 吴势力 ×2 ＋ 文 ×2 ＋ 谋 ×2 ＋ 武 ×1', need: [{ kind: 'faction', faction: 'shu', count: 2 }, { kind: 'faction', faction: 'wu', count: 2 }, { kind: 'any', type: 'wen', count: 2 }, { kind: 'any', type: 'mou', count: 2 }, { kind: 'any', type: 'wu', count: 1 }] },
  { id: 'z36', name: '天水', value: 4, text: '群势力 ×3 ＋ 武 ×3 ＋ 谋 ×2 ＋ 文 ×1', need: [{ kind: 'faction', faction: 'qun', count: 3 }, { kind: 'any', type: 'wu', count: 3 }, { kind: 'any', type: 'mou', count: 2 }, { kind: 'any', type: 'wen', count: 1 }] },
];

// 计谋 36 张（v5.12 收益均衡版）
// ------------------------------------------------------------
// 每张牌的期望收益都收进同一条带子（实测见 _build/mote-variance.js）：
//   ① 无条件保底：需要目标的牌也附带粮草/摸牌，空局面下不是废牌；
//   ② 上限收敛：偷牌、抢粮这类「双倍效果」（我 +1、他 −1）不再叠三份；
//   ③ 不出现负收益：反客为主原本在对手更穷时是负的，改成单向夺取。
// 改这里的文案，必须同步改 doPlayMote 的 case 与 tests 的逐张验收。
const MOTES = [
  { no: 1, name: '瞒天过海', text: '摸 2 张武将牌，然后弃 1 张，并获得 1 粮草。' },
  { no: 2, name: '围魏救赵', text: '将其面前区 1 张牌移到你的面前区，然后你失去 1 粮草。' },
  { no: 3, name: '借刀杀人', text: '令一名对手弃 1 张手牌；你摸 1 张武将牌。' },
  { no: 4, name: '以逸待劳', text: '获得 1 粮草并摸 1 张武将牌；本回合结束时手牌补到 4 张。' },
  { no: 5, name: '趁火打劫', text: '从粮最多的对手处抢 1 粮，并摸 1 张武将牌。' },
  { no: 6, name: '声东击西', text: '指定一名对手，其下回合不能使用计谋卡；你获得 1 粮草。' },
  { no: 7, name: '无中生有', text: '获得 1 粮草，并摸 1 张武将牌。' },
  { no: 8, name: '暗度陈仓', text: '面前区 1 张收回手牌，并获得 3 粮草；面前区空则只给 3 粮。' },
  { no: 9, name: '隔岸观火', text: '指定中央 1 座州郡，其分值 +1。' },
  { no: 10, name: '笑里藏刀', text: '指定一名对手，弃置其面前区 2 张牌。' },
  { no: 11, name: '李代桃僵', text: '用你手牌 1 张换走一名对手面前区 1 张牌，并获得 2 粮草。' },
  { no: 12, name: '顺手牵羊', text: '随机抽一名对手 1 张手牌。' },
  { no: 13, name: '打草惊蛇', text: '指定一名对手，公开其手牌到你下回合；你获得 2 粮草。' },
  { no: 14, name: '借尸还魂', text: '弃牌堆取回 1 张牌，并获得 1 粮草；弃牌堆空时改为摸 1 张。' },
  { no: 15, name: '调虎离山', text: '指定一名对手，其下回合不能起事。' },
  { no: 16, name: '欲擒故纵', text: '弃 1 张手牌，本回合额外执行 1 个行动。' },
  { no: 17, name: '抛砖引玉', text: '弃 2 张手牌，抽 2 张计谋卡。' },
  { no: 18, name: '擒贼擒王', text: '指定一名对手，弃其面前区 2 张牌。' },
  { no: 19, name: '釜底抽薪', text: '指定一名对手，其失去 3 粮草（不足则全失）。' },
  { no: 20, name: '浑水摸鱼', text: '指定两名对手，他们各随机弃 1 张手牌。' },
  { no: 21, name: '金蝉脱壳', text: '弃 1 张手牌，抽 1 张计谋卡并获得 1 粮草。' },
  { no: 22, name: '关门捉贼', text: '指定一名对手，其下回合不能出牌连锁；你获得 1 粮草。' },
  { no: 23, name: '远交近攻', text: '从你上家与下家处各随机抽 1 张手牌，然后你弃 2 张手牌。' },
  { no: 24, name: '假道伐虢', text: '指定一名对手，其弃 1 张面前区牌；你获得 1 粮草。' },
  { no: 25, name: '偷梁换柱', text: '手牌 1 张与面前区 1 张互换，并抽 1 张计谋卡；凑不出则只抽计谋。' },
  { no: 26, name: '指桑骂槐', text: '公开一名对手的手牌，令其弃置其中 1 张；你获得 1 粮草。' },
  { no: 27, name: '假痴不癫', text: '指定一名对手，其下回合补牌只能补到 2 张，且失去 2 粮草。' },
  { no: 28, name: '上屋抽梯', text: '指定一名对手，其面前区牌到你下回合前不能用于起事。' },
  { no: 29, name: '树上开花', text: '本回合你起事所需条件 −1 张（最少 1 张），并获得 1 粮草。' },
  { no: 30, name: '反客为主', text: '你获得 2 粮草，并令一名对手失去 1 粮草。' },
  { no: 31, name: '美人计', text: '指定一名对手，其弃 1 张手牌或面前区牌（由其选择），你获得 1 粮草。' },
  { no: 32, name: '空城计', text: '指定 1 座州郡，他人到你下回合前不能起事该城；你摸 1 张。' },
  { no: 33, name: '反间计', text: '指定两名对手，各随机弃 1 张手牌。' },
  { no: 34, name: '苦肉计', text: '弃 1 张手牌，获得 1 个神器标记 ＋ 1 粮草。' },
  { no: 35, name: '连环计', text: '抽 1 张计谋卡；本回合每次全连锁额外抽 1 张，最多 2 张。' },
  { no: 36, name: '走为上计', text: '弃至多 2 张手牌，每弃 1 张得 2 粮草，然后摸 1 张武将牌。' },
];

const HAND_LIMIT = 3;
const FIELD_LIMIT = 13;        // 面前区回末上限：回合内可超过 13 张，结束回合前必须弃回 13 张
const CHAIN_STRONG_COST = 2;   // 强连锁粮草
const UPRISING_LINK_COST = 2;  // 连锁起事粮草
// 触发值（占几座州郡终局）只由开房时决定，不再跟人数挂钩。
// 这里只提供一个兜底值，供离线模拟/测试直接 create() 时使用。
const DEFAULT_TRIGGER = 7;
const TRIGGER_MIN = 4;
const TRIGGER_MAX = 24;
// 触发值达成后，本大轮打完再额外加赛的大轮数（给落后玩家追分机会）
const GRACE_ROUNDS = 1;
// 最先达到触发值的玩家，结算时的奖励分（只发一次，按「先达标」判定，不看最终名次）
const FIRST_BONUS = 3;

// ============================================================
// 主公技（可选规则，默认关闭）
// ------------------------------------------------------------
// 设计约束：
//  1. 所有技能都是「主动 + 有限次」，不做纯数值被动，否则不产生决策。
//  2. 不直接「补足起事条件」——造牌类技能一律带代价或带随机，
//     避免把 36 座城的凑牌谜题抹平。
//  3. when: 'own' 只能在自己回合用；'any' 可在任意时刻响应（如截粮）。
// ============================================================
// v5.15：次数统一 5 次，粮耗按实测强度定价（_build/hero-batch.js 三局型并行实测，
// 4 人 2.24 万局 24.0%–26.0%（极差 2.0pp）、3 人 1.79 万局 31.9%–34.5%（2.7pp）、
// 6 人 8960 局 15.5%–17.5%（2.0pp）；详见 测试报告_主公技_v5.15.md）。
// 定价原则：一次技能 ≈ 一张牌/一次换牌（1.5–2 点收益）；发动率越接近 5/5 越要贵，
// 只能打 1.3–1.6 次的张辽/孙权则相反——按「实际能兑现的次数」折算单次价值。
const HEROES = [
  {
    id: 'cao', name: '曹操', title: '截粮', when: 'any', cap: 5, cost: 1,
    text: '他人起事后，花 1 粮，从该次起事消耗的人物中随机取 1 张进手牌。',
  },
  {
    id: 'liubiao', name: '刘表', title: '积粮', when: 'own', cap: 5, cost: 1,
    text: '弃牌换粮时每张多 +1 粮；回合内花 1 粮抽 1 张人物牌。',
  },
  {
    id: 'sunquan', name: '孙权', title: '制衡', when: 'own', cap: 5, cost: 3,
    text: '花 3 粮，弃至多 2 张手牌，然后摸等量牌。',
  },
  {
    id: 'liubei', name: '刘备', title: '纵横', when: 'own', cap: 5, cost: 1,
    text: '花 1 粮：给一名玩家 1 张你选的牌，获得他随机 1 张手牌。',
  },
  {
    id: 'pangtong', name: '庞统', title: '连环', when: 'chain', cap: 5, cost: 2,
    text: '出牌连锁时若完成自然连锁，花 2 粮额外获得 1 张计谋卡。',
  },
  {
    id: 'zhangliao', name: '张辽', title: '突袭', when: 'own', cap: 5, cost: 4,
    text: '花 4 粮，将 1 张手牌直接置于面前区（不占行动）。',
  },
  {
    id: 'jiaxu', name: '贾诩', title: '毒士', when: 'own', cap: 5, cost: 1,
    text: '花 1 粮布防：下一次针对你的计谋无效（直到用掉）。',
  },
  {
    id: 'lusu', name: '鲁肃', title: '榻上策', when: 'own', cap: 5, cost: 2,
    text: '花 2 粮，弃掉中央 1 座州郡并重翻 1 张，然后摸 1 张人物牌。',
  },
];

const HERO_MAP = {};
HEROES.forEach((h) => { HERO_MAP[h.id] = h; });

function heroDef(id) {
  if (!id) return null;
  return HERO_MAP[id] || null;
}

// 供 view / AI / 前端复用：技能是否满足「时机 + 次数 + 粮草」以外的结构条件
function heroBlockReason(state, p, def) {
  if (!def) return '无技能';
  if (def.when === 'chain') return '需在出牌连锁中发动';
  if (def.when === 'own' && state.turnSeat !== p.seat) return '只能在自己回合使用';
  if (def.perRound && p.heroRoundUsed) return '本大轮已用过';
  if (def.id === 'cao') {
    const pool = state.lootPool || [];
    if (pool.length === 0) return '还没有人起事';
    if (state.lootBy === p.seat) return '自己起事不能截取';
  }
  if (def.id === 'sunquan' && p.hand.length === 0) return '手里没有牌';
  if (def.id === 'zhangliao' && p.hand.length === 0) return '手里没有牌';
  // v5.11：面前区 13 张只是回末上限，回合内送牌进面前区仍然允许（越界在结束回合时清理）
  if (def.id === 'lusu' && (state.board.length === 0 || state.zhouDeck.length === 0)) return '没有可更换的州郡';
  if (def.id === 'liubei' && p.hand.length === 0) return '手里没有牌';
  return null;
}

// ============================================================
// 名将收集（v5.9）
// ------------------------------------------------------------
// 同一个人的面前区里同时凑齐一组名单 → 立刻得 1 个神器。
//  1. 每组 5 人，全部来自牌库真实存在的牌，且同势力同类型
//     （与起事的「势力 ×N ＋ 类型 ×N」条件天然同向，专精一路才有得收）。
//  2. 每组每局只发一次（p.collections 记账），避免用「暗度陈仓 / 偷梁换柱」
//     反复凑同一组刷神器。
//  3. 只在「面前区同时齐」时判定：起事会把牌消耗掉，收集与扩军天然冲突，
//     这让「保兵收名将」成为一个真实的取舍，而不是白送的奖励。
// ============================================================
const COLLECTIONS = [
  {
    id: 'wuhu', name: '五虎上将', short: '五虎', faction: 'shu', type: 'wu',
    need: ['关羽', '张飞', '赵云', '马超', '黄忠'],
  },
  {
    id: 'wuzi', name: '五子良将', short: '五子', faction: 'wei', type: 'wu',
    need: ['张辽', '乐进', '于禁', '张郃', '徐晃'],
  },
  {
    id: 'jiangdong', name: '江东虎臣', short: '虎臣', faction: 'wu', type: 'wu',
    need: ['孙策', '太史慈', '甘宁', '周泰', '凌统'],
  },
  {
    id: 'xiliang', name: '西凉铁骑', short: '西凉', faction: 'qun', type: 'wu',
    need: ['董卓', '马腾', '韩遂', '张绣', '胡车儿'],
  },
  {
    id: 'mouzhu_wei', name: '曹魏谋士', short: '魏谋', faction: 'wei', type: 'mou',
    need: ['郭嘉', '贾诩', '荀攸', '司马懿', '刘晔'],
  },
  {
    id: 'mouzhu_shu', name: '蜀汉谋士', short: '蜀谋', faction: 'shu', type: 'mou',
    need: ['诸葛亮', '庞统', '法正', '徐庶', '马谡'],
  },
  {
    id: 'wen_qun', name: '汉末名士', short: '名士', faction: 'qun', type: 'wen',
    need: ['田丰', '沮授', '王允', '孔融', '陈登'],
  },
  {
    id: 'wen_wu', name: '江东文臣', short: '吴文', faction: 'wu', type: 'wen',
    need: ['张昭', '张纮', '诸葛瑾', '顾雍', '阚泽'],
  },
];

const COLLECTION_MAP = {};
COLLECTIONS.forEach((c) => { COLLECTION_MAP[c.id] = c; });

/**
 * 收集口径：
 *  'album'（默认）——「收集册」：这 5 人曾经先后进过你的面前区就算凑齐。
 *                   实测约 19% 的局能收到，是「顺着自己的势力专精打，偶尔收全」。
 *  'field'        ——「同框」：必须此刻同时站在面前区（更严，实测约 0.7% 的局能收到，
 *                   因为面前区平均只有 6.6 张，5 个指定人物同框极难）。
 * 想切严格口径只改这一行。
 */
const COLLECTION_SCOPE = 'album';

function collectionDef(id) {
  return id ? (COLLECTION_MAP[id] || null) : null;
}

/** 面前区里已经凑到几个人：按口径取「收集册」或「当前同框」 */
function collectionProgress(p, col) {
  const onField = new Set((p.field || []).map((c) => c.name));
  const bag = COLLECTION_SCOPE === 'field'
    ? onField
    : new Set([...(p.collectionSeen || []), ...onField]);
  const got = col.need.filter((n) => bag.has(n));
  const here = col.need.filter((n) => onField.has(n));
  return { got: got, here: here, count: got.length, onField: here.length, done: got.length >= col.need.length };
}

/**
 * 收集结算：每次行动后统一扫一遍所有人。
 * 只发「本局还没发过」的组，发过就永不再发（所以不需要参与者/弃牌判断）。
 */
function settleCollections(state) {
  if (!state || !Array.isArray(state.players)) return;
  state.players.forEach((p) => {
    if (p.out || !p.field) return;
    if (!p.collections) p.collections = {};
    if (!Array.isArray(p.collectionSeen)) p.collectionSeen = [];
    // 面前区出现过的人，记进收集册（只增不减）
    p.field.forEach((c) => {
      if (p.collectionSeen.indexOf(c.name) < 0) p.collectionSeen.push(c.name);
    });
    if (p.field.length === 0 && COLLECTION_SCOPE === 'field') return;
    COLLECTIONS.forEach((col) => {
      if (p.collections[col.id]) return;
      const pr = collectionProgress(p, col);
      if (!pr.done) return;
      p.collections[col.id] = state.round || 1;
      p.artifacts += 1;
      pushLog(state, p.name + ' 凑齐「' + col.name + '」（' + col.need.join('、')
        + '），得 1 个神器！');
    });
  });
}

// ============================================================
// 工具
// ============================================================

let _uid = 0;
function uid(prefix) { _uid += 1; return prefix + '_' + _uid.toString(36) + '_' + Math.random().toString(36).slice(2, 6); }

function shuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function clone(o) { return JSON.parse(JSON.stringify(o)); }

/**
 * 追加一条战报。
 * 上限 2000 条（而非早先的 80），保证一整局的战报都能完整留存到终局。
 * 一局通常几百条，2000 足够覆盖，同时防止异常情况下无限增长。
 */
function pushLog(state, text) {
  state.log.push(text);
  if (state.log.length > 2000) state.log.splice(0, state.log.length - 2000);
}

// ============================================================
// 牌库构建
// ============================================================

function buildGeneralDeck() {
  const deck = [];
  let n = 0;
  TYPES.forEach((type) => {
    const table = type === 'wu' ? GENERALS : type === 'wen' ? CIVILS : STRATEGISTS;
    FACTIONS.forEach((faction) => {
      table[faction].forEach((name) => {
        n += 1;
        deck.push({
          id: 'c' + String(n).padStart(3, '0'),
          name: name,
          type: type,
          faction: faction,
        });
      });
    });
  });
  return deck;
}

function buildZhouDeck() {
  return ZHOUS.map((z) => ({
    id: z.id,
    name: z.name,
    value: z.value,
    text: z.text,
    need: clone(z.need),
    valueBonus: 0,
    lockedBy: [], // 本回合被「空城计」锁住的座位
    owner: null,
  }));
}

function buildMoteDeck() {
  return MOTES.map((m) => ({ id: 'm' + String(m.no).padStart(2, '0'), no: m.no, name: m.name, text: m.text }));
}

// ============================================================
// 需求匹配
// ============================================================

/**
 * 判断一组牌能否满足某州郡的需求。
 * 返回 { ok:bool, missing:number, picks:number[] }
 *   missing = 还缺多少「张」牌（不是缺几个原子），供神器顶替计数
 *   picks   = 实际消耗的牌在 cards 中的下标（求解失败时为空）
 *
 * 用回溯搜索，避免「固定顺序贪心」把本可满足的组合判成不满足。
 */
function solveRequirement(cards, need, relax) {
  const atoms = need.slice();
  let totalNeeded = 0;
  atoms.forEach((a) => { totalNeeded += a.count; });
  const relaxAmt = Math.max(0, Math.min(relax || 0, totalNeeded));
  const targetTotal = totalNeeded - relaxAmt;

  // 先算出每种原子在「扣除 relax」后还需要多少
  // relax 从后往前扣（先削弱最宽松的 any），保留强约束
  const order = atoms.map((a, i) => ({ a: a, i: i }));
  order.sort((x, y) => {
    const rank = (k) => (k === 'faction' ? 0 : k === 'distinctFaction' ? 1 : k === 'sameFaction' ? 2 : 3);
    return rank(x.a.kind) - rank(y.a.kind);
  });
  let rem = relaxAmt;
  const demands = order.map((o) => ({ kind: o.a.kind, type: o.a.type, faction: o.a.faction, need: o.a.count }));
  for (let i = demands.length - 1; i >= 0 && rem > 0; i -= 1) {
    const cut = Math.min(rem, demands[i].need);
    demands[i].need -= cut;
    rem -= cut;
  }
  const active = demands.filter((d) => d.need > 0);

  const used = new Array(cards.length).fill(false);
  let best = null;

  function dfs(idx, picks) {
    if (best) return; // 已找到解
    if (idx >= active.length) {
      best = picks.slice();
      return;
    }
    const d = active[idx];
    const cands = [];
    for (let i = 0; i < cards.length; i += 1) {
      if (used[i]) continue;
      const c = cards[i];
      if (d.kind === 'any') {
        if (d.type && c.type !== d.type) continue;
      } else if (d.kind === 'faction') {
        if (c.faction !== d.faction) continue;
      }
      // sameFaction / distinctFaction 需要组合搜索，见下
      cands.push(i);
    }

    if (d.kind === 'any' || d.kind === 'faction') {
      // 组合：从 cands 里选 d.need 个
      const comb = (start, acc) => {
        if (best) return;
        if (acc.length === d.need) {
          acc.forEach((i) => { used[i] = true; });
          dfs(idx + 1, picks.concat(acc));
          acc.forEach((i) => { used[i] = false; });
          return;
        }
        for (let k = start; k < cands.length; k += 1) {
          if (best) return;
          // 剪枝：剩余可选不足以凑齐
          if (cands.length - k < d.need - acc.length) return;
          comb(k + 1, acc.concat([cands[k]]));
        }
      };
      comb(0, []);
      return;
    }

    if (d.kind === 'sameFaction') {
      // 任选一种势力，凑够 d.need 张
      for (const f of FACTIONS) {
        if (best) return;
        const pool = [];
        for (let i = 0; i < cards.length; i += 1) if (!used[i] && cards[i].faction === f) pool.push(i);
        if (pool.length < d.need) continue;
        // 取前 d.need 个（同势力内部无差别）
        const take = pool.slice(0, d.need);
        take.forEach((i) => { used[i] = true; });
        dfs(idx + 1, picks.concat(take));
        take.forEach((i) => { used[i] = false; });
      }
      return;
    }

    if (d.kind === 'distinctFaction') {
      // 需要 d.need 种不同势力各 1 张
      const avail = {};
      FACTIONS.forEach((f) => {
        for (let i = 0; i < cards.length; i += 1) {
          if (!used[i] && cards[i].faction === f) { avail[f] = i; break; }
        }
      });
      const fs2 = FACTIONS.filter((f) => avail[f] !== undefined);
      const comb = (start, acc) => {
        if (best) return;
        if (acc.length === d.need) {
          acc.forEach((i) => { used[i] = true; });
          dfs(idx + 1, picks.concat(acc));
          acc.forEach((i) => { used[i] = false; });
          return;
        }
        for (let k = start; k < fs2.length; k += 1) {
          if (fs2.length - k < d.need - acc.length) return;
          comb(k + 1, acc.concat([avail[fs2[k]]]));
        }
      };
      comb(0, []);
      return;
    }
  }

  dfs(0, []);
  if (best) return { ok: true, missing: 0, picks: best };

  // 求最大可满足张数 → 得到缺口
  const bestPossible = maxSatisfiable(cards, active, relaxAmt);
  return { ok: false, missing: Math.max(1, targetTotal - bestPossible), picks: [] };
}

/**
 * 在不要求完全满足的前提下，算出最多能满足多少张。
 * 用贪心（最大化）即可，只用于算「缺口几张」以便神器顶替。
 */
function maxSatisfiable(cards, active, relaxAmt) {
  const used = new Array(cards.length).fill(false);
  let got = 0;
  const atoms = active.slice().sort((a, b) => {
    const rank = (k) => (k === 'faction' ? 0 : k === 'distinctFaction' ? 1 : k === 'sameFaction' ? 2 : 3);
    return rank(a.kind) - rank(b.kind);
  });
  for (const d of atoms) {
    if (d.kind === 'any' || d.kind === 'faction') {
      let n = 0;
      for (let i = 0; i < cards.length && n < d.need; i += 1) {
        if (used[i]) continue;
        const c = cards[i];
        if (d.kind === 'any') { if (d.type && c.type !== d.type) continue; }
        else if (c.faction !== d.faction) continue;
        used[i] = true; n += 1;
      }
      got += n;
    } else if (d.kind === 'sameFaction') {
      let bestN = 0;
      for (const f of FACTIONS) {
        let n = 0;
        for (let i = 0; i < cards.length; i += 1) if (!used[i] && cards[i].faction === f) n += 1;
        if (n > bestN) bestN = n;
      }
      got += Math.min(bestN, d.need);
    } else if (d.kind === 'distinctFaction') {
      let n = 0;
      for (const f of FACTIONS) {
        if (n >= d.need) break;
        for (let i = 0; i < cards.length; i += 1) {
          if (used[i] || cards[i].faction !== f) continue;
          used[i] = true; n += 1; break;
        }
      }
      got += n;
    }
  }
  return got;
}

/** 缺口场景下：返回能匹配上的牌的下标（贪心最大化），用于实际消耗 */
function maxSatisfiablePicks(cards, need, relax) {
  const used = new Array(cards.length).fill(false);
  const picks = [];
  let totalNeeded = 0;
  need.forEach((a) => { totalNeeded += a.count; });
  const relaxAmt = Math.max(0, Math.min(relax || 0, totalNeeded));

  const sorted = need.slice().sort((a, b) => {
    const rank = (k) => (k === 'faction' ? 0 : k === 'distinctFaction' ? 1 : k === 'sameFaction' ? 2 : 3);
    return rank(a.kind) - rank(b.kind);
  });
  let rem = relaxAmt;
  const demands = sorted.map((d) => ({ kind: d.kind, type: d.type, faction: d.faction, need: d.count }));
  for (let i = demands.length - 1; i >= 0 && rem > 0; i -= 1) {
    const cut = Math.min(rem, demands[i].need);
    demands[i].need -= cut; rem -= cut;
  }

  for (const d of demands) {
    if (d.need <= 0) continue;
    if (d.kind === 'any' || d.kind === 'faction') {
      let n = 0;
      for (let i = 0; i < cards.length && n < d.need; i += 1) {
        if (used[i]) continue;
        const c = cards[i];
        if (d.kind === 'any') { if (d.type && c.type !== d.type) continue; }
        else if (c.faction !== d.faction) continue;
        used[i] = true; picks.push(i); n += 1;
      }
    } else if (d.kind === 'sameFaction') {
      let pickF = null; let bestN = 0;
      for (const f of FACTIONS) {
        let n = 0;
        for (let i = 0; i < cards.length; i += 1) if (!used[i] && cards[i].faction === f) n += 1;
        if (n > bestN) { bestN = n; pickF = f; }
      }
      let n = 0;
      for (let i = 0; i < cards.length && n < d.need; i += 1) {
        if (used[i] || cards[i].faction !== pickF) continue;
        used[i] = true; picks.push(i); n += 1;
      }
    } else if (d.kind === 'distinctFaction') {
      let n = 0;
      for (const f of FACTIONS) {
        if (n >= d.need) break;
        for (let i = 0; i < cards.length; i += 1) {
          if (used[i] || cards[i].faction !== f) continue;
          used[i] = true; picks.push(i); n += 1; break;
        }
      }
    }
  }
  return picks;
}

/** 兼容旧调用点 */
function matchRequirement(cards, need, opts) {
  const options = opts || {};
  const r = solveRequirement(cards, need, options.relax || 0);
  return { ok: r.ok, missing: r.missing, picks: r.picks };
}

/** 找出所有「可用于起事」的州郡与所需牌组合（给前端提示） */
function findUprisingOptions(state, seat) {
  const p = state.players[seat];
  const field = p.field;
  const out = [];
  state.board.forEach((z) => {
    // 空城计：封锁期间只有施放者本人能打这座城
    if (z.blockSeat !== undefined && z.blockSeat !== null && z.blockSeat !== seat) return;
    if (z.lockedBy && z.lockedBy.indexOf(seat) >= 0) return;
    // 本回合没人能再打（例如全场手牌空、牌堆空），这里不额外过滤，交给上层判定
    const r = matchRequirement(field, z.need, {});
    if (r.ok) out.push({ zhouId: z.id, missing: 0, value: z.value });
    else if (r.missing === 1 && p.artifacts > 0) out.push({ zhouId: z.id, missing: 1, value: z.value });
  });
  return out;
}

/**
 * 僵局判定：桌上的牌全压在面前区，牌堆与弃牌堆都没有武将牌，
 * 所有人手牌为 0、也没人能起事 —— 再打一万个回合也不会有任何变化。
 * 这种情况必须直接结算，否则对局永远结束不了（实跑 6 人局约 1.7% 命中）。
 */
function isDeadlocked(state) {
  if (state.board.length === 0) return false; // 空场由 doUprising 里的收尾逻辑处理
  if ((state.wuDeck || []).length > 0) return false;
  if ((state.discard || []).some((c) => c && c.type)) return false; // 还有武将牌可洗回
  const alive = state.players.filter((p) => !p.out);
  if (!alive.length) return false;
  if (alive.some((p) => p.hand.length > 0)) return false;
  return !alive.some((p) => findUprisingOptions(state, p.seat).length > 0);
}

// ============================================================
// 创建对局
// ============================================================

function create(opts) {
  const options = opts || {};
  const playersIn = options.players || [];
  const seatCount = playersIn.length;

  const state = {
    seats: playersIn.map((p) => p.id),
    names: playersIn.map((p) => p.name),
    turnSeat: 0,
    over: null,
    log: [],
    lastMove: null,
    round: 1,
    trigger: normalizeTrigger(options.trigger),
    phase: 'turn', // turn | over
    order: [],
    orderPrev: [],
    zhouDeck: [],
    wuDeck: [],
    moDeck: [],
    discard: [],
    board: [],
    pending: null,
    players: [],
    finishedRound: null, // 触发终局所在大轮
    graceLeft: 0,        // 触发后还要加赛的大轮数（见 GRACE_ROUNDS）
    firstToTrigger: null, // 最先达到触发值的座位（结算 +FIRST_BONUS 分）
    turnFlags: null,
    lootPool: [],        // 最近一次起事消耗的人物牌（曹操·截粮 的取牌池）
    heroesOn: !!options.heroes,
  };

  state.wuDeck = shuffle(buildGeneralDeck(), Math.random);
  state.zhouDeck = shuffle(buildZhouDeck(), Math.random);
  state.moDeck = shuffle(buildMoteDeck(), Math.random);

  // 主公技分配：options.heroes 可以是 true/'random'（随机不重复）、
  // 或直接给一个 id 数组（按座位指定），null 表示本局关闭技能。
  let heroIds = null;
  if (options.heroes) {
    if (Array.isArray(options.heroes)) {
      heroIds = options.heroes.slice();
    } else {
      const pool = HEROES.map((h) => h.id);
      heroIds = shuffle(pool, Math.random).slice(0, seatCount);
      // 人数超过技能数量时循环补齐
      while (heroIds.length < seatCount) heroIds.push(pool[heroIds.length % pool.length]);
    }
  }

  playersIn.forEach((pl, i) => {
    const hid = heroIds ? (heroIds[i] || null) : null;
    const hdef = heroDef(hid);
    state.players.push({
      id: pl.id,
      name: pl.name,
      seat: i,
      hand: [],
      field: [],
      grain: 2,
      artifacts: 0,
      moCards: [],
      zhous: [],          // 已占领州郡
      bonusGrain: 0,
      skipMote: false,     // 下回合不能用计谋
      skipUprising: false, // 下回合不能起事
      skipChain: false,    // 下回合不能出牌连锁
      handCap: HAND_LIMIT, // 下回合补牌上限（假痴不癫）
      fieldLocked: false,  // 面前区不可用于起事（上屋抽梯）
      consumedField: 0,    // 累计消耗的武将牌（面前将）
      usedMoteThisTurn: 0,
      playedChainThisTurn: false,
      extraActions: 0,
      actionsLeft: 1,
      relaxNext: 0,
      chainBonusPerLink: 0,
      chainBonusMax: 0,
      turnDone: false,
      linkUprisingUsed: false,
      pendingDebuffs: [],
      handCapDebuff: false,
      zhousInfo: {},
      collections: {},     // 已收集的名将组合（id -> 达成大轮），每组每局只发一次
      collectionSeen: [],  // 收集册：曾在面前区出现过的卡名
      revealed: false,
      revealedUntilSeat: null,
      out: false,
      // ---- 主公技 ----
      hero: hid,
      heroLeft: hdef ? hdef.cap : 0,
      heroRoundUsed: false, // 每大轮限 1 次的技能（刘备·纵横）
      moteShield: 0,        // 贾诩·毒士 布防层数
    });
  });

  // 发牌：每人 3 手牌 + 1 计谋
  state.players.forEach((p) => {
    for (let i = 0; i < HAND_LIMIT; i += 1) p.hand.push(state.wuDeck.pop());
    p.moCards.push(state.moDeck.pop());
  });

  // 中央 4 张州郡
  for (let i = 0; i < 4; i += 1) state.board.push(state.zhouDeck.pop());

  // 初始行动顺序：座次顺序，随机起始
  state.order = state.players.map((p) => p.seat);
  const startIdx = Math.floor(Math.random() * seatCount);
  state.order = state.order.slice(startIdx).concat(state.order.slice(0, startIdx));
  state.orderPrev = state.order.slice();
  state.turnSeat = state.order[0];

  pushLog(state, '对局开始，' + state.names.join('、') + ' 逐鹿中原。');
  pushLog(state, '触发值：占满 ' + state.trigger + ' 座州郡即终局；达成后本大轮打完再战最后一轮。');
  pushLog(state, '首达奖励：最先达到触发值的玩家，结算时额外 +' + FIRST_BONUS + ' 分。');
  beginTurn(state, state.turnSeat);

  return state;
}

/** 把开房时传来的触发值收进合法区间；非法则落到默认值 */
function normalizeTrigger(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n)) return DEFAULT_TRIGGER;
  if (n < TRIGGER_MIN || n > TRIGGER_MAX) return DEFAULT_TRIGGER;
  return n;
}

// ============================================================
// 回合计
// ============================================================

function beginTurn(state, seat) {
  const p = state.players[seat];
  state.turnSeat = seat;
  state.phase = 'turn';
  p.playedChainThisTurn = false;
  p.extraActions = 0;
  p.actionsLeft = 1;
  p.usedMoteThisTurn = 0;
  p.turnDone = false;
  p.linkUprisingUsed = false;
  p.fieldLocked = false;
  p.relaxNext = 0;
  p.chainBonusPerLink = 0;
  p.chainBonusMax = 0;
  // 手牌上限每回合回到默认值：以逸待劳的「补到 4 张」只在当回合有效
  p.handCap = HAND_LIMIT;
  p.handCapDebuff = false;
  // 上一回合遗留的 debuff 到期解除（它们在「被减益者自己的回合结束时」清除）
  p.skipMote = false;
  p.skipUprising = false;
  p.skipChain = false;
  // 计时性状态：写「直到你的下个回合开始」的牌，在施放者自己的回合开始时失效
  state.players.forEach((q) => {
    if (q.revealed && q.revealedUntilSeat === seat) { q.revealed = false; q.revealedUntilSeat = null; }
  });
  state.board.forEach((z) => { if (z && z.blockSeat === seat) z.blockSeat = null; });
  // 激活「下回合生效」的 debuff
  if (p.pendingDebuffs && p.pendingDebuffs.length > 0) {
    p.pendingDebuffs.forEach((d) => {
      if (d === 'skipMote') p.skipMote = true;
      if (d === 'skipUprising') p.skipUprising = true;
      if (d === 'skipChain') p.skipChain = true;
      if (d === 'fieldLocked') p.fieldLocked = true;
      if (d === 'handCap2') { p.handCap = 2; p.handCapDebuff = true; }
    });
    p.pendingDebuffs = [];
  }
  state.pending = null;
  // 清除计时性 debuff（在回合开始时判断「本回合生效」）
  state.turnFlags = { seat: seat };
  pushLog(state, '—— ' + p.name + ' 的回合 ——');
}

function nextTurn(state) {
  const idx = state.order.indexOf(state.turnSeat);
  const nextIdx = (idx + 1) % state.order.length;
  // 本大轮结束？
  if (nextIdx === 0) {
    endRound(state);
    if (state.over) return;
  }
  beginTurn(state, state.order[nextIdx]);
}

function endRound(state) {
  // 终局检查：触发值达成后，本大轮打完 → 再战最后一轮（追分轮）→ 追分轮打完 → 结算
  if (state.finishedRound !== null) {
    if (state.graceLeft > 0) {
      state.graceLeft -= 1;
      pushLog(state, '已达触发值！进入最后一轮——落后的诸侯仍可追赶，本轮打完即结算。');
    } else {
      finishGame(state);
      return;
    }
  }
  // 结算下一轮顺位
  state.orderPrev = state.order.slice();
  const ranked = state.players.filter((x) => !x.out).slice().sort((a, b) => {
    if (b.grain !== a.grain) return b.grain - a.grain;
    if (a.zhous.length !== b.zhous.length) return a.zhous.length - b.zhous.length;
    if (a.field.length !== b.field.length) return a.field.length - b.field.length;
    if (a.moCards.length !== b.moCards.length) return a.moCards.length - b.moCards.length;
    const ai = state.orderPrev.indexOf(a.seat);
    const bi = state.orderPrev.indexOf(b.seat);
    return bi - ai; // 上轮倒序
  });
  state.order = ranked.map((p) => p.seat);
  state.round += 1;
  // 每大轮限 1 次的技能（刘备·纵横）在新大轮重新可用
  state.players.forEach((q) => { q.heroRoundUsed = false; });
  pushLog(state, '大轮结束，新顺位：' + state.order.map((s) => state.names[s]).join(' → '));
  // 大轮结束只清「本回合封城」这类计时锁；隔岸观火加的分值、空城计的封锁都留在牌面上，
  // 前者直到被占走，后者直到施放者的下个回合开始（与其牌面文案一致）
  state.board.forEach((z) => { z.lockedBy = []; });

  // 僵局保底：牌全压在面前区、谁也摸不到牌、谁也起不了事 → 直接结算，别让对局空转
  if (isDeadlocked(state)) {
    pushLog(state, '全场无牌可摸、无城可攻，天下已成僵局，就此结算。');
    finishGame(state);
  }
}

/** 统一算分：唯一口径，供 finishGame 与 resign 共用 */
function computeScores(state) {
  const firstSeat = (state.firstToTrigger === undefined ? null : state.firstToTrigger);
  const scores = state.players.map((p) => {
    let pts = 0;
    (p.zhous || []).forEach((zid) => {
      const info = p.zhousInfo && p.zhousInfo[zid];
      if (info) { pts += info.value + (info.valueBonus || 0); return; }
      const z = (state.board || []).find((b) => b.id === zid);
      if (z) { pts += z.value + (z.valueBonus || 0); return; }
      const all = ZHOUS.find((x) => x.id === zid);
      if (all) pts += all.value;
    });
    // 首达奖励：先达到触发值的那一位，即便终局被反超也拿到这笔分
    const bonus = (p.seat === firstSeat && !p.out) ? FIRST_BONUS : 0;
    return {
      seat: p.seat, name: p.name,
      basePoints: pts,          // 州郡分（不含奖励）
      bonus: bonus,             // 首达奖励分
      points: pts + bonus,      // 最终总分，排序与胜负都用它
      zhouCount: (p.zhous || []).length,
    };
  });
  scores.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    return b.zhouCount - a.zhouCount;
  });
  return scores;
}

function finishGame(state) {
  state.phase = 'over';
  state.turnSeat = -1;
  const scores = computeScores(state);
  const top = scores[0];
  const winners = scores.filter((s) => s.points === top.points && s.zhouCount === top.zhouCount).map((s) => s.seat);
  const bonusRow = scores.find((s) => s.bonus > 0);
  state.over = {
    winnerSeats: winners,
    draw: winners.length > 1,
    title: winners.length > 1 ? '并列称王' : state.names[winners[0]] + ' 一统天下',
    scores: scores,
    firstToTrigger: state.firstToTrigger === undefined ? null : state.firstToTrigger,
    firstBonus: FIRST_BONUS,
  };
  if (bonusRow) {
    pushLog(state, '首达奖励：' + bonusRow.name + ' 最先达到触发值，结算 +' + FIRST_BONUS + ' 分。');
  }
  state.log.push('对局结束：' + state.over.title);
}

// ============================================================
// 主入口：action
// ============================================================

function action(ctx) {
  if (!ctx || typeof ctx !== 'object') return { error: '无效操作：缺少上下文' };
  const { state, seat, action: act } = ctx;
  if (!act || typeof act !== 'object') return { error: '无效操作' };
  if (!state || state.phase === 'over') return { error: '对局已结束' };
  if (typeof seat !== 'number' || !state.players || !state.players[seat]) return { error: '座位不存在' };
  if (state.players[seat].out) return { error: '你已经退出对局' };

  const p = state.players[seat];
  if (!p) return { error: '座位不存在' };

  if (act.type === 'resign') return doResign(state, seat);

  // 主公技：曹操·截粮 可在任意时刻响应；其余只能在自己回合
  if (act.type === 'useHero') return afterField(doUseHero(state, seat, act));

  // 计谋可以在自己回合随时打（不占行动），但要先校验是否轮到自己
  if (act.type === 'playMote') {
    if (state.turnSeat !== seat) return { error: '还没轮到你' };
    return afterField(doPlayMote(state, seat, act));
  }

  if (state.turnSeat !== seat) return { error: '还没轮到你' };
  // v5.11：整理面前区（只弃不换粮）不占行动，且行动用完后仍可用——
  // 打完最后一手牌就超限时 turnDone 已经是 true，没有这个出口会把人锁死
  if (act.type === 'trimField') return afterField(doTrimField(state, seat, act));
  // 本回合行动已用完后，仍允许：结束回合、连锁起事（花 2 粮）
  const isLinkUprising = act.type === 'startUprising' && act.linkUprising === true;
  if (p.turnDone && act.type !== 'endTurn' && !isLinkUprising) return { error: '本回合行动已用完，请结束回合' };
  // 连锁起事每回合最多一次
  if (isLinkUprising && p.linkUprisingUsed) return { error: '本回合已经连锁起事过了' };

  switch (act.type) {
    case 'discardForGrain': return afterField(doDiscardForGrain(state, seat, act));
    case 'playChain': return afterField(doPlayChain(state, seat, act));
    case 'startUprising': return afterField(doUprising(state, seat, act));
    // 结束回合本身不动牌，但先扫一遍收集，免得战报次序错乱
    // （否则「凑齐名将」会排在「轮到下一家」之后）
    case 'endTurn': settleCollections(state); return doEndTurn(state, seat);
    default: return { error: '未知操作：' + act.type };
  }
}

/**
 * 任何一次操作成功后，都扫一遍名将收集。
 * 面前区的变动入口太多（出牌、突袭、围魏救赵、李代桃僵、偷梁换柱…），
 * 逐个入口加判定早晚会漏，统一在这里收口最稳。
 */
function afterField(res) {
  if (res && !res.error && res.state) settleCollections(res.state);
  return res;
}

function doResign(state, seat) {
  const p = state.players[seat];
  if (p.out) return { error: '你已经认输过了' };
  p.out = true;
  // 清空其资源，避免认输者残留数据影响顺位或计分
  p.hand.forEach((c) => state.discard.push(c));
  p.field.forEach((c) => state.discard.push(c));
  p.moCards.forEach((m) => state.discard.push(m));
  p.hand = [];
  p.field = [];
  p.moCards = [];
  pushLog(state, p.name + ' 认输退出。');

  const alive = state.players.filter((x) => !x.out);

  if (alive.length <= 1) {
    state.phase = 'over';
    state.turnSeat = -1;
    const w = alive[0];
    state.over = {
      winnerSeats: w ? [w.seat] : [],
      draw: false,
      title: w ? w.name + ' 不战而胜' : '对局结束',
      scores: computeScores(state),
    };
    return { state: state };
  }

  // 关键：如果认输的正是当前回合玩家，必须把回合推进给下一个存活者，否则整局卡死
  if (seat === state.turnSeat) {
    // 先在「未过滤」的顺位里定位认输者，才能算出他的下一位
    const oldOrder = state.order.slice();
    const oldIdx = oldOrder.indexOf(seat);
    state.order = oldOrder.filter((s) => !state.players[s].out);
    if (state.order.length > 0) {
      let nextSeat = null;
      // 从认输者的下一位开始，沿原顺位找第一个还活着的人
      for (let step = 1; step <= oldOrder.length; step += 1) {
        const cand = oldOrder[(oldIdx + step) % oldOrder.length];
        if (!state.players[cand].out) { nextSeat = cand; break; }
      }
      if (nextSeat === null) nextSeat = state.order[0];
      beginTurn(state, nextSeat);
    }
  }
  return { state: state };
}

// ---------- 弃牌换粮 ----------
// ============================================================
// 主公技：统一入口
// ------------------------------------------------------------
// 技能一律「只花粮草、不占行动」，否则技能就等于一次行动，没有增量操作感。
// 频次由各技能 cap（每局次数）与 perRound（每大轮 1 次）双重约束。
// ============================================================
function doUseHero(state, seat, act) {
  const p = state.players[seat];
  if (!state.heroesOn) return { error: '本局未开启主公技' };
  const def = heroDef(p.hero);
  if (!def) return { error: '你没有主公技' };
  if (def.when === 'chain') return { error: '【' + def.title + '】需在出牌连锁时发动' };
  if (def.when === 'own' && state.turnSeat !== seat) return { error: '【' + def.title + '】只能在自己回合使用' };
  if (def.perRound && p.heroRoundUsed) return { error: '【' + def.title + '】本大轮已用过' };
  if (p.heroLeft <= 0) return { error: '【' + def.title + '】本局次数已用尽' };
  if (p.grain < def.cost) return { error: '粮草不足，【' + def.title + '】需要 ' + def.cost + ' 粮' };

  const block = heroBlockReason(state, p, def);
  if (block) return { error: '【' + def.title + '】无法发动：' + block };

  let msg = '';

  if (def.id === 'cao') {
    // 从最近一次起事消耗的人物中随机截 1 张（从弃牌堆取回，保证牌张守恒）
    const idx = Math.floor(Math.random() * state.lootPool.length);
    const cardId = state.lootPool.splice(idx, 1)[0];
    const di = state.discard.findIndex((c) => c.id === cardId);
    if (di < 0) return { error: '该牌已不在弃牌堆' };
    const card = state.discard.splice(di, 1)[0];
    p.hand.push(card);
    msg = '发动【截粮】，从起事的余烬中夺得 ' + card.name + '（' + FACTION_NAME[card.faction] + TYPE_NAME[card.type] + '）';
  } else if (def.id === 'liubiao') {
    const got = drawWu(state, 1);
    if (got.length === 0) return { error: '牌堆已空' };
    p.hand.push(got[0]);
    msg = '发动【积粮】，以 ' + def.cost + ' 粮换来 ' + got[0].name;
  } else if (def.id === 'sunquan') {
    const ids = Array.isArray(act.cardIds) ? act.cardIds : [];
    if (ids.length === 0) return { error: '请选择要制衡的手牌' };
    if (ids.length > 2) return { error: '【制衡】每回合至多换 2 张' };
    if (new Set(ids).size !== ids.length) return { error: '同一张牌不能重复选择' };
    const picked = [];
    for (const id of ids) {
      const card = p.hand.find((c) => c.id === id);
      if (!card) return { error: '手牌中没有这张牌：' + id };
      picked.push(card);
    }
    const n = picked.length;
    picked.forEach((c) => {
      const i = p.hand.indexOf(c);
      if (i >= 0) p.hand.splice(i, 1);
      state.discard.push(c);
    });
    const got = drawWu(state, n);
    got.forEach((c) => p.hand.push(c));
    msg = '发动【制衡】，换掉 ' + n + ' 张手牌，重摸 ' + got.length + ' 张';
  } else if (def.id === 'liubei') {
    const t = act.targetSeat;
    const others = state.players.filter((x) => x.seat !== seat && !x.out).map((x) => x.seat);
    if (!others.includes(t)) return { error: '请选择一名其他玩家' };
    const q = state.players[t];
    if (q.hand.length === 0) return { error: q.name + ' 手里没有牌' };
    const give = p.hand.find((c) => c.id === act.cardId);
    if (!give) return { error: '你手里没有这张牌' };
    if (q.hand.length === 0) return { error: q.name + ' 手里没有牌' };
    p.hand.splice(p.hand.indexOf(give), 1);
    q.hand.push(give);
    // 只能拿对方「原有」的牌：否则可能把自己刚送出去的牌又换回来，等于白送一张
    const pool = q.hand.filter((c) => c !== give);
    const take = pool[Math.floor(Math.random() * pool.length)];
    q.hand.splice(q.hand.indexOf(take), 1);
    p.hand.push(take);
    msg = '发动【纵横】，赠 ' + q.name + ' ' + give.name + '，换得 ' + take.name;
  } else if (def.id === 'zhangliao') {
    const card = p.hand.find((c) => c.id === act.cardId);
    if (!card) return { error: '手牌中没有这张牌' };
    p.hand.splice(p.hand.indexOf(card), 1);
    p.field.push(card);
    msg = '发动【突袭】，令 ' + card.name + ' 直接进驻面前区（不占行动）';
  } else if (def.id === 'jiaxu') {
    p.moteShield = (p.moteShield || 0) + 1;
    msg = '发动【毒士】，布下暗桩：下一次针对你的计谋将失效';
  } else if (def.id === 'lusu') {
    const zi = state.board.findIndex((z) => z.id === act.zhouId);
    if (zi < 0) return { error: '中央没有这座州郡' };
    if (state.zhouDeck.length === 0) return { error: '州郡牌堆已空' };
    const old = state.board.splice(zi, 1)[0];
    state.zhouDeck.unshift(old);          // 洗回牌堆底
    const fresh = state.zhouDeck.pop();
    state.board.push(fresh);
    // 只换城的话收益是公共品、期望近零（实测胜率比基线低 4pp），
    // 补 1 张人物牌把「赌一手」变成「换城 + 补牌」，让这次行动有确定产出
    const gotCard = drawWu(state, 1);
    if (gotCard.length > 0) p.hand.push(gotCard[0]);
    msg = '发动【榻上策】，撤换【' + old.name + '】，新翻出【' + fresh.name + '】'
      + (gotCard.length > 0 ? '，摸到 ' + gotCard[0].name : '');
  } else {
    return { error: '该技能暂未实现' };
  }

  p.grain -= def.cost;
  p.heroLeft -= 1;
  if (def.perRound) p.heroRoundUsed = true;
  pushLog(state, p.name + ' ' + msg + (def.cost ? '（-' + def.cost + ' 粮）' : '') + '。');
  return { state: state };
}

function doDiscardForGrain(state, seat, act) {
  const p = state.players[seat];
  if (p.turnDone) return { error: '本回合行动已用完' };
  const ids = Array.isArray(act.cardIds) ? act.cardIds : [];
  const fieldIds = Array.isArray(act.fieldIds) ? act.fieldIds : [];
  const all = ids.concat(fieldIds);
  if (all.length === 0) return { error: '请选择要弃置的牌' };
  // 防止同一张牌 id 重复出现导致凭空多产粮
  if (new Set(all).size !== all.length) return { error: '同一张牌不能重复选择' };
  const picked = [];
  const fromField = [];
  for (const id of ids) {
    const idx = p.hand.findIndex((c) => c.id === id);
    if (idx < 0) return { error: '手牌中没有这张牌：' + id };
    picked.push(p.hand[idx]);
  }
  // v5.8：面前区上限 13 张后，必须给玩家一个腾位置的出口，
  // 否则「13 张凑不出任何一座城」会把全桌锁死（实跑 3% 的局打不完）。
  for (const id of fieldIds) {
    const idx = p.field.findIndex((c) => c.id === id);
    if (idx < 0) return { error: '面前区没有这张牌：' + id };
    fromField.push(p.field[idx]);
  }
  picked.forEach((c) => {
    const i = p.hand.indexOf(c);
    if (i >= 0) p.hand.splice(i, 1);
    state.discard.push(c);
  });
  fromField.forEach((c) => {
    const i = p.field.indexOf(c);
    if (i >= 0) p.field.splice(i, 1);
    state.discard.push(c);
  });
  // 刘表·积粮：每张弃牌多换 1 粮（被动，不占技能次数）
  const perCard = (p.hero === 'liubiao') ? 2 : 1;
  const total = picked.length + fromField.length;
  p.grain += total * perCard;
  consumeAction(p);
  pushLog(state, p.name + ' 弃 ' + total + ' 张牌（手牌 ' + picked.length
    + ' / 面前区 ' + fromField.length + '），得 ' + (total * perCard) + ' 粮草。'
    + (perCard > 1 ? '（积粮 +' + total + '）' : ''));
  return { state: state };
}

// ---------- 出牌连锁 ----------

/**
 * act.cards: [{cardId, strong?:bool}]  第一张 strong 无意义
 * 简化版同时支持 act.cardId 单选
 */
function doPlayChain(state, seat, act) {
  const p = state.players[seat];
  if (p.turnDone) return { error: '本回合行动已用完' };
  if (p.skipChain) return { error: '本回合不能出牌连锁' };

  let plays = [];
  if (Array.isArray(act.cards)) plays = act.cards;
  else if (act.cardId) plays = [{ cardId: act.cardId }];

  if (plays.length === 0) return { error: '请选择要打出的牌' };

  // 先验证
  const willPlay = [];
  const segments = [];    // 被强连锁断开的连续段，用于校验「整条连锁同一维度」
  let curSeg = null;
  let naturalCount = 0;   // 同势力 + 同类型 的「完美」连锁段（有奖励）
  let looseCount = 0;     // 同势力 或 同类型 的「半连锁」段（可连、无奖励）
  let strongUsed = 0;
  let grainCost = 0;
  let artifactGain = 0;
  const gains = { grain: 0, mo: 0 };

  for (let i = 0; i < plays.length; i += 1) {
    const spec = plays[i];
    const card = p.hand.find((c) => c.id === spec.cardId);
    if (!card) return { error: '手牌中没有这张牌：' + spec.cardId };
    if (willPlay.indexOf(card) >= 0) return { error: '同一张牌不能重复打出' };

    let isNatural = false;
    let newSeg = i === 0;
    if (i > 0) {
      const prevCard = willPlay[i - 1];
      const sameFaction = prevCard.faction === card.faction;
      const sameType = prevCard.type === card.type;
      // v5.4：同势力 或 同类型 即可自然连锁（半连锁，无奖励）
      const linked = sameFaction || sameType;
      // 只有同势力 + 同类型 才是「全连锁」，才吃奖励、才计入完美连锁
      isNatural = sameFaction && sameType;
      if (!linked) {
        if (!spec.strong) {
          return {
            error:
              '「' + card.name + '」与前一张既不同势力也不同类型，需要花 ' +
              CHAIN_STRONG_COST + ' 粮草强连锁',
          };
        }
        grainCost += CHAIN_STRONG_COST;
        strongUsed += 1;
        newSeg = true; // 强连锁把链条断开，新的一段重新计维度
      } else if (!isNatural) {
        looseCount += 1;
      }
    }
    if (i > 0 && isNatural) naturalCount += 1;

    // 全连锁奖励：武 +1 粮，文 / 谋 各 +1 张计谋卡；半连锁没有奖励
    if (i > 0 && isNatural) {
      if (card.type === 'wu') gains.grain += 1;
      else gains.mo += 1;
    }
    if (newSeg) { curSeg = [card]; segments.push(curSeg); } else curSeg.push(card);
    willPlay.push(card);
  }

  // v5.8：半连锁必须是「整条同一维度」——
  // 一段内要么全部同势力（类型随意），要么全部同类型（势力随意），
  // 不允许「前两张同势力、后两张同类型」这种中途换维度（要换就花 2 粮强连锁断开）。
  for (const seg of segments) {
    if (seg.length < 3) continue; // 两张牌只要能连，必然满足「同一维度」
    const factions = new Set(seg.map((c) => c.faction));
    const types = new Set(seg.map((c) => c.type));
    if (factions.size > 1 && types.size > 1) {
      return {
        error:
          '这手连锁混用了两种连法（' + seg.map((c) => c.name).join(' → ') + '）：' +
          '整条连锁必须统一——要么全部同势力，要么全部同类型；' +
          '想中途换维度，请花 ' + CHAIN_STRONG_COST + ' 粮强连锁断开。',
      };
    }
  }

  // v5.11：13 张不再是「打出上限」，而是「回末上限」——
  // 回合内可以打过 13 张（便于一口气凑齐再起事），代价是结束回合前必须弃回 13 张。
  // 这里不再拦截；越界由 doEndTurn 把关，出口是 trimField（只弃不换粮、不占行动）。

  if (p.grain < grainCost) return { error: '粮草不足，需要 ' + grainCost + ' 粮草强连锁' };

  // 庞统·连环：本手完成过自然连锁，按技能标价额外得 1 张计谋卡
  // 必须先校验再执行，否则会出现「牌已打出、粮已扣、技能却不成立」的脏状态
  // （v5.14：粮耗改读 def.cost，原来写死 2 粮，调价后会出现「0 粮技能仍扣 2 粮」）
  const wantHero = act.useHero === true;
  let heroMoCost = 0;
  if (wantHero) {
    if (p.hero !== 'pangtong') return { error: '你没有【连环】技能' };
    if (p.heroLeft <= 0) return { error: '【连环】本局次数已用尽' };
    if (naturalCount < 1) return { error: '【连环】需本次连锁完成至少一次自然连锁' };
    heroMoCost = heroDef('pangtong').cost;
    if (p.grain < grainCost + heroMoCost) {
      return { error: '粮草不足，【连环】还需 ' + heroMoCost + ' 粮' };
    }
  }

  // 完美连锁：恰好 3 张，且两段都是「同势力 + 同类型」的全连锁
  const perfect = willPlay.length === 3 && strongUsed === 0 && naturalCount === 2;

  // 执行
  p.grain -= grainCost;
  willPlay.forEach((c) => {
    const i = p.hand.indexOf(c);
    p.hand.splice(i, 1);
    p.field.push(c);
  });
  p.grain += gains.grain;
  p.artifacts += perfect ? 1 : 0;

  let moGain = gains.mo;
  let heroMo = 0;
  if (p.chainBonusPerLink > 0) moGain += Math.min(naturalCount, p.chainBonusMax);
  if (wantHero) {
    // 0 粮也要扣次数：判定条件不能写成 heroMoCost > 0
    p.grain -= heroMoCost;
    p.heroLeft -= 1;
    heroMo = 1;
    moGain += heroMo;
  }
  if (moGain > 0) {
    const got = drawMo(state, moGain);
    got.forEach((m) => p.moCards.push(m));
    moGain = got.length;
  }

  p.playedChainThisTurn = true;
  consumeAction(p);

  const parts = [];
  parts.push('打出 ' + willPlay.map((c) => c.name).join(' → '));
  if (grainCost > 0) parts.push('强连锁花费 ' + grainCost + ' 粮');
  if (looseCount > 0) parts.push('半连锁 ' + looseCount + ' 段（无奖励）');
  if (gains.grain > 0) parts.push('+' + gains.grain + ' 粮');
  if (moGain > 0) parts.push('抽 ' + moGain + ' 张计谋');
  if (heroMo > 0) parts.push('【连环】额外 +' + heroMo + ' 计谋（-2 粮）');
  if (perfect) parts.push('完美连锁，得 1 神器');
  pushLog(state, p.name + ' ' + parts.join('，') + '。');

  state.pending = {
    kind: 'chainDone',
    canLinkUprising: true,
    cost: UPRISING_LINK_COST,
  };

  return { state: state };
}

// ---------- 起事 ----------

/**
 * 起事判定的唯一口径：给定候选牌（默认整个面前区，也可由玩家自选手牌）
 * 与目标州郡，算出缺几张、要不要吃神器、最终弃掉哪些牌。
 */
function evaluateUprising(pool, z, opts) {
  const o = opts || {};
  const relax = o.relax || 0;
  const useArtifact = o.useArtifact === true;
  const artifacts = o.artifacts || 0;
  const cards = Array.isArray(pool) ? pool : [];

  const solved = solveRequirement(cards, z.need, relax);
  const missing = solved.ok ? 0 : solved.missing;
  let artifactsUsed = 0;

  if (missing > 0) {
    if (!useArtifact) return { ok: false, missing: missing, artifactsUsed: 0, consumed: [], reason: 'artifact_off' };
    if (artifacts < missing) return { ok: false, missing: missing, artifactsUsed: 0, consumed: [], reason: 'artifact_short' };
    artifactsUsed = missing;
  }

  const picks = solved.ok ? solved.picks : maxSatisfiablePicks(cards, z.need, relax);
  return {
    ok: true,
    missing: missing,
    artifactsUsed: artifactsUsed,
    consumed: picks.map((i) => cards[i]).filter(Boolean),
  };
}

/** 起事预演：给前端做「选牌 → 实时看还差几张」的反馈，不改变任何状态 */
function previewUprising(state, seat, opts) {
  const o = opts || {};
  const p = state.players[seat];
  if (!p) return { error: '座位不存在' };
  const z = state.board.find((b) => b.id === o.zhouId);
  if (!z) return { error: '州郡不存在或已被占领' };

  let pool = p.field || [];
  if (Array.isArray(o.fieldIds)) {
    if (new Set(o.fieldIds).size !== o.fieldIds.length) return { error: '同一张牌不能重复选择' };
    pool = o.fieldIds.map((id) => pool.find((c) => c.id === id)).filter(Boolean);
    if (pool.length !== o.fieldIds.length) return { error: '所选牌不在你的面前区' };
  }

  const relax = p.relaxNext || 0;
  const e = evaluateUprising(pool, z, { relax, useArtifact: o.useArtifact, artifacts: p.artifacts });
  return {
    zhouId: z.id,
    ok: !!e.ok,
    missing: e.missing,
    reason: e.reason || null,
    artifactsUsed: e.artifactsUsed,
    artifactShort: p.artifacts < e.missing,
    consumed: e.consumed.map((c) => c.id),
    usedCount: pool.length,
    relax: relax,
    myArtifacts: p.artifacts,
    need: z.need,
  };
}

function doUprising(state, seat, act) {
  const p = state.players[seat];
  if (!p) return { error: '座位不存在' };
  if (p.skipUprising) return { error: '本回合不能起事' };
  if (p.turnDone && !act.linkUprising) return { error: '本回合行动已用完' };

  const z = state.board.find((b) => b.id === act.zhouId);
  if (!z) return { error: '州郡不存在或已被占领' };
  if (z.lockedBy && z.lockedBy.indexOf(seat) >= 0) return { error: '该城本回合对你封闭' };
  if (z.blockSeat !== undefined && z.blockSeat !== null && z.blockSeat !== seat) {
    return { error: '【' + z.name + '】被空城计封锁，本回合其他人不能起事' };
  }

  // 连锁起事：出过牌 + 花 2 粮
  let cost = 0;
  if (p.turnDone || act.linkUprising) {
    if (!p.playedChainThisTurn) return { error: '需先执行「出牌连锁」才能连锁起事' };
    cost = UPRISING_LINK_COST;
    if (p.grain < cost) return { error: '粮草不足，连锁起事需要 ' + cost + ' 粮草' };
    p.linkUprisingUsed = true;
  }

  if (p.fieldLocked) return { error: '你的面前区本回合不能用于起事' };

  const relax = p.relaxNext || 0;
  if (!p.field || p.field.length === 0) return { error: '你的面前区没有牌，无法起事' };

  // 玩家可以自选面前区的哪些人物参战；不传就用整片面前区
  let pool = p.field;
  if (Array.isArray(act.fieldIds) && act.fieldIds.length > 0) {
    if (new Set(act.fieldIds).size !== act.fieldIds.length) return { error: '同一张牌不能重复选择' };
    pool = act.fieldIds.map((id) => p.field.find((c) => c.id === id)).filter(Boolean);
    if (pool.length !== act.fieldIds.length) return { error: '所选牌不在你的面前区' };
  }
  if (pool.length === 0) return { error: '请至少选择 1 张参战的人物' };

  const evald = evaluateUprising(pool, z, { relax, useArtifact: act.useArtifact, artifacts: p.artifacts });
  if (!evald.ok) {
    if (evald.reason === 'artifact_short') {
      return { error: '牌不满足要求，还差 ' + evald.missing + ' 张，神器不足（你有 ' + p.artifacts + ' 个）' };
    }
    return { error: '牌不满足要求，还差 ' + evald.missing + ' 张（可显式弃神器顶替）' };
  }
  const artifactsUsed = evald.artifactsUsed;

  // 要消耗的牌：求解命中则用求解结果；缺口由神器补时，消耗能匹配上的部分
  const consumed = evald.consumed;

  consumed.forEach((c) => {
    const i = p.field.indexOf(c);
    if (i >= 0) p.field.splice(i, 1);
    state.discard.push(c);
    if (c.type === 'wu') p.consumedField += 1;
  });
  // 曹操·截粮 的取牌池：只记「最近一次起事」，且只能由他人截取
  state.lootPool = consumed.map((c) => c.id);
  state.lootBy = seat;
  p.artifacts -= artifactsUsed;
  p.grain -= cost;

  // v5.12：隔岸观火不再「占下额外 +1 粮」，只把分值 +1 记在归属人身上（纯归属，无资源效果）
  let bonusGrain = 0;

  p.zhous.push(z.id);
  // 同时保存完整快照：州郡被占领后会从中央移除，计分时不能再回头查 board
  p.zhousInfo = p.zhousInfo || {};
  p.zhousInfo[z.id] = { id: z.id, name: z.name, value: z.value, valueBonus: z.valueBonus || 0, owner: seat };
  z.owner = seat;
  const gainedValue = z.value + (z.valueBonus || 0);
  pushLog(state, p.name + ' 起事占领【' + z.name + '】（' + gainedValue + ' 分）'
    + (consumed.length ? '，用 ' + consumed.map((c) => c.name).join('、') : '')
    + (artifactsUsed ? '＋' + artifactsUsed + ' 个神器顶替' : '')
    + (cost ? '，连锁起事花 ' + cost + ' 粮' : '')
    + (bonusGrain ? '，隔岸观火额外 +1 粮' : '') + '。');

  // 移除该城并补 1 张
  const zi = state.board.indexOf(z);
  if (zi >= 0) state.board.splice(zi, 1);
  if (state.zhouDeck.length > 0) state.board.push(state.zhouDeck.pop());

  consumeAction(p);
  state.pending = null;

  // 终局检查：达到触发值 → 记下所在大轮，并预留一整轮加赛
  if (p.zhous.length >= state.trigger && state.finishedRound === null) {
    state.finishedRound = state.round;
    state.graceLeft = GRACE_ROUNDS;
    if (state.firstToTrigger === undefined || state.firstToTrigger === null) {
      state.firstToTrigger = p.seat;
      pushLog(state, p.name + ' 最先达到触发值，结算时额外 +' + FIRST_BONUS + ' 分首达奖励。');
    }
    pushLog(state, p.name + ' 已占 ' + p.zhous.length + ' 城，达到触发值！本大轮打完后，再战最后一轮。');
  }

  // 州郡牌全被占完、中央已无城可翻 → 没有目标可分，直接结算
  // （否则所有玩家会陷入「无城可占」的死循环，永远打不完）
  if (state.board.length === 0) {
    pushLog(state, '天下州郡已被瓜分殆尽，对局结束。');
    finishGame(state);
    return { state: state };
  }

  return { state: state };
}

/** 按需求挑出实际要消耗的牌（与 matchRequirement 逻辑一致的贪心选取） */
function pickConsumed(field, need, relax) {
  const cards = field.slice();
  const used = new Array(cards.length).fill(false);
  const atoms = need.slice().sort((a, b) => {
    const rank = (k) => (k === 'faction' ? 0 : k === 'distinctFaction' ? 1 : k === 'sameFaction' ? 2 : 3);
    return rank(a.kind) - rank(b.kind);
  });
  let remainingRelax = relax || 0;

  for (const atom of atoms) {
    let needCount = atom.count;
    if (remainingRelax > 0) {
      const cut = Math.min(remainingRelax, needCount);
      needCount -= cut; remainingRelax -= cut;
    }
    if (needCount <= 0) continue;

    if (atom.kind === 'any') {
      let got = 0;
      for (let i = 0; i < cards.length && got < needCount; i += 1) {
        if (used[i]) continue;
        if (atom.type && cards[i].type !== atom.type) continue;
        used[i] = true; got += 1;
      }
    } else if (atom.kind === 'faction') {
      let got = 0;
      for (let i = 0; i < cards.length && got < needCount; i += 1) {
        if (used[i] || cards[i].faction !== atom.faction) continue;
        used[i] = true; got += 1;
      }
    } else if (atom.kind === 'sameFaction') {
      let pickF = null; let pickN = -1;
      FACTIONS.forEach((f) => {
        let n = 0;
        for (let i = 0; i < cards.length; i += 1) if (!used[i] && cards[i].faction === f) n += 1;
        if (n > pickN) { pickN = n; pickF = f; }
      });
      if (pickN < needCount) return null;
      let got = 0;
      for (let i = 0; i < cards.length && got < needCount; i += 1) {
        if (used[i] || cards[i].faction !== pickF) continue;
        used[i] = true; got += 1;
      }
    } else if (atom.kind === 'distinctFaction') {
      let got = 0;
      FACTIONS.forEach((f) => {
        if (got >= needCount) return;
        for (let i = 0; i < cards.length; i += 1) {
          if (used[i] || cards[i].faction !== f) continue;
          used[i] = true; got += 1; break;
        }
      });
      if (got < needCount) return null;
    }
  }
  return cards.filter((c, i) => used[i]);
}

// ---------- 结束回合 ----------
// ---------- 整理面前区（回末超限时只弃不换粮） ----------

/**
 * v5.11：13 张是回末上限而不是打出上限。
 * 回合内打过 13 张后，玩家必须自己选「保哪 13 张」，
 * 所以给一个不占行动、不给粮草的弃置出口：
 *  - 只在面前区超限时可用（否则等于白送弃牌）；
 *  - 最多弃到刚好 13 张（想多弃请用「弃牌换粮」换粮）；
 *  - 行动已用完（turnDone）也能用，否则「打完最后一手超限」会死锁。
 */
function doTrimField(state, seat, act) {
  const p = state.players[seat];
  const over = p.field.length - FIELD_LIMIT;
  if (over <= 0) return { error: '面前区没有超过 ' + FIELD_LIMIT + ' 张，不需要整理' };
  const ids = Array.isArray(act.fieldIds) ? act.fieldIds : [];
  if (ids.length === 0) return { error: '请选择要弃置的面前区牌' };
  if (new Set(ids).size !== ids.length) return { error: '同一张牌不能重复选择' };
  if (ids.length > over) {
    return { error: '面前区只超出 ' + over + ' 张，最多弃 ' + over + ' 张' };
  }
  const picked = [];
  for (const id of ids) {
    const idx = p.field.findIndex((c) => c.id === id);
    if (idx < 0) return { error: '面前区没有这张牌：' + id };
    picked.push(p.field[idx]);
  }
  picked.forEach((c) => {
    const i = p.field.indexOf(c);
    if (i >= 0) p.field.splice(i, 1);
    state.discard.push(c);
  });
  pushLog(state, p.name + ' 整理面前区，弃置 ' + picked.map((c) => c.name).join('、')
    + '（' + picked.length + ' 张），剩下 ' + p.field.length + ' 张。');
  return { state: state };
}

function doEndTurn(state, seat) {
  const p = state.players[seat];
  // v5.11：回末校验——面前区只能留 13 张
  const over = p.field.length - FIELD_LIMIT;
  if (over > 0) {
    return {
      error: '面前区现在 ' + p.field.length + ' 张，超过回末上限 ' + FIELD_LIMIT + ' 张，'
        + '请先弃置 ' + over + ' 张（「整理面前区」只弃不换粮），或者起事把牌用掉，再结束回合。',
    };
  }
  // 补/弃手牌到上限
  const cap = p.handCap || HAND_LIMIT;
  // 手牌补到上限（牌堆空了会自动把弃牌堆的武将牌洗回）
  while (p.hand.length < cap) {
    const got = drawWu(state, 1);
    if (got.length === 0) break;
    p.hand.push(got[0]);
  }
  while (p.hand.length > cap) state.discard.push(p.hand.pop());

  // 清除本回合的临时修正
  p.relaxNext = 0;
  p.chainBonusPerLink = 0;
  p.chainBonusMax = 0;
  p.turnDone = true;

  pushLog(state, p.name + ' 结束回合（手牌 ' + p.hand.length + '）。');

  // 下一个玩家
  nextTurn(state);
  return { state: state };
}

// ============================================================
// 计谋
// ============================================================

/**
 * 从武将牌堆摸牌；牌堆空了就把弃牌堆里的**武将牌**洗回。
 * 不洗回会导致后期所有人都抓不到牌、整局僵死（真实踩过的 bug）。
 * 注意：弃牌堆里混着计谋牌（有 no 无 type），洗回时必须剔除，避免串池。
 */
function drawWu(state, n) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    if (state.wuDeck.length === 0) {
      // 把弃牌堆里的武将牌洗回牌堆，其余（计谋牌等）留在弃牌堆
      const generals = [];
      const rest = [];
      state.discard.forEach((c) => {
        if (c && c.type) generals.push(c);
        else rest.push(c);
      });
      if (generals.length === 0) break;
      state.discard = rest;
      state.wuDeck = shuffle(generals, Math.random);
    }
    out.push(state.wuDeck.pop());
  }
  return out;
}

function drawMo(state, n) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    if (state.moDeck.length === 0) {
      // 计谋牌用完后把弃牌堆里的计谋牌洗回（牌张守恒，且避免后期计谋彻底断供）
      const used = state.discard.filter((c) => c && c.no && !c.type);
      if (used.length === 0) break;
      state.discard = state.discard.filter((c) => !(c && c.no && !c.type));
      state.moDeck = shuffle(used, Math.random);
    }
    const m = state.moDeck.pop();
    if (!m) break;
    out.push(m);
  }
  return out;
}

/**
 * 记一次「主动行动」。本回合行动点数用尽即 turnDone。
 * 欲擒故纵会额外 +1 行动，所以不能用布尔量硬写死。
 */
function consumeAction(p) {
  p.actionsLeft = (typeof p.actionsLeft === 'number' ? p.actionsLeft : 1) - 1;
  p.turnDone = p.actionsLeft <= 0;
}

function addPendingDebuff(player, key) {
  player.pendingDebuffs = player.pendingDebuffs || [];
  if (player.pendingDebuffs.indexOf(key) < 0) player.pendingDebuffs.push(key);
}

function otherSeats(state, seat) {
  return state.players.filter((p) => p.seat !== seat && !p.out).map((p) => p.seat);
}

function doPlayMote(state, seat, act) {
  const p = state.players[seat];
  if (p.skipMote) return { error: '本回合不能使用计谋卡' };
  const mote = p.moCards.find((m) => m.id === act.moteId || m.no === act.moteNo);
  if (!mote) return { error: '你没有这张计谋卡' };
  if (p.moCards.indexOf(mote) < 0) return { error: '你没有这张计谋卡' };

  const no = mote.no;
  const t = act.targetSeat;
  const others = otherSeats(state, seat);

  // 目标校验辅助
  const needTarget = () => (t === undefined || t === null || !others.includes(t)) ? ('请选择一个有效目标') : null;

  // 贾诩·毒士：目标身上有暗桩时，针对他的计谋直接失效（计谋卡照样消耗）
  // 群体计谋也要算「针对」：浑水摸鱼走 targetSeats，远交近攻按座位自动取上下家，
  // 这两张原本能绕过暗桩，属于漏洞。
  let shieldSeats = [];
  if (t !== undefined && t !== null) shieldSeats.push(t);
  if (Array.isArray(act.targetSeats)) shieldSeats = shieldSeats.concat(act.targetSeats);
  if (no === 23 && Array.isArray(state.order)) {
    const oi = state.order.indexOf(seat);
    if (oi >= 0) {
      shieldSeats.push(state.order[(oi - 1 + state.order.length) % state.order.length]);
      shieldSeats.push(state.order[(oi + 1) % state.order.length]);
    }
  }
  const shieldedSeat = shieldSeats.find((s) => state.players[s] && state.players[s].moteShield > 0);
  if (shieldedSeat !== undefined) {
    const q = state.players[shieldedSeat];
    q.moteShield -= 1;
    p.moCards.splice(p.moCards.indexOf(mote), 1);
    state.discard.push(mote);
    pushLog(state, p.name + ' 对 ' + q.name + ' 使用计谋【' + mote.name + '】，被【毒士】暗桩化解！');
    state.lastMove = { type: 'mote', seat: seat, no: no };
    return { state: state };
  }

  let msg = p.name + ' 使用计谋【' + mote.name + '】';

  switch (no) {
    case 1: { // 瞒天过海：摸2，弃1，得1粮（净 +1 手牌）
      const drawn = drawWu(state, 2);
      drawn.forEach((c) => p.hand.push(c));
      if (drawn.length > 0) { const c = p.hand.pop(); state.discard.push(c); }
      p.grain += 1;
      msg += '，摸 2 张弃 1 张，获得 1 粮草';
      break;
    }
    case 2: { // 围魏救赵：对手面前区1张移到我面前区（要花 1 粮）
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      if (q.field.length === 0) return { error: '该对手面前区没有牌' };
      const c = q.field.pop(); p.field.push(c);
      p.grain = Math.max(0, p.grain - 1);
      msg += '，夺取 ' + q.name + ' 面前区 1 张牌，消耗 1 粮草';
      break;
    }
    case 3: { // 借刀杀人：对手弃1手牌，我摸1
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      let n = 0;
      while (n < 1 && q.hand.length > 0) { state.discard.push(q.hand.pop()); n += 1; }
      drawWu(state, 1).forEach((c) => p.hand.push(c));
      msg += '，令 ' + q.name + ' 弃 ' + n + ' 张牌，自己摸 1 张';
      break;
    }
    case 4: { // 以逸待劳：1粮 + 摸1 + 回合末补到4
      p.grain += 1;
      drawWu(state, 1).forEach((c) => p.hand.push(c));
      p.handCap = 4;
      msg += '，获得 1 粮草并摸 1 张，本回合末补到 4 张';
      break;
    }
    case 5: { // 趁火打劫：从粮最多的对手处抢 1 粮（v5.13：由 2 家收敛到 1 家）
      let pick = -1;
      for (const s of others) {
        const q = state.players[s];
        if (q.grain <= 0) continue;
        if (pick < 0 || q.grain > state.players[pick].grain) pick = s;
      }
      if (pick >= 0) {
        state.players[pick].grain -= 1;
        p.grain += 1;
        msg += '，从 ' + state.players[pick].name + ' 处抢 1 粮';
      } else {
        msg += '，各家都没有粮草';
      }
      drawWu(state, 1).forEach((c) => p.hand.push(c));
      msg += '，摸 1 张武将牌';
      break;
    }
    case 6: { // 声东击西：对手下回合不能用计谋 + 我1粮
      const e = needTarget(); if (e) return { error: e };
      addPendingDebuff(state.players[t], "skipMote");
      p.grain += 1;
      msg += '，令 ' + state.players[t].name + ' 下回合不能用计谋，自己得 1 粮';
      break;
    }
    case 7: { // 无中生有：1粮 + 摸1
      p.grain += 1;
      drawWu(state, 1).forEach((c) => p.hand.push(c));
      msg += '，获得 1 粮草并摸 1 张牌';
      break;
    }
    case 8: { // 暗度陈仓：面前区1张回手 + 3粮（面前区空时保底 3 粮）
      if (p.field.length === 0) {
        p.grain += 3;
        msg += '，面前区没有牌，直接获得 3 粮草';
        break;
      }
      const fi = typeof act.fieldId === 'string' ? p.field.findIndex((c) => c.id === act.fieldId) : -1;
      const back = p.field.splice(fi >= 0 ? fi : p.field.length - 1, 1)[0];
      p.hand.push(back);
      p.grain += 3;
      msg += '，收回「' + back.name + '」并获得 3 粮草';
      break;
    }
    case 9: { // 隔岸观火：指定州郡分值+1
      const z = state.board.find((b) => b.id === act.zhouId);
      if (!z) return { error: '请选择中央一座州郡' };
      z.valueBonus = (z.valueBonus || 0) + 1;
      z.valueBonusSeat = seat;   // 归属：谁把这座城的分值推高的（仅用于展示/统计）
      msg += '，令【' + z.name + '】分值 +1';
      break;
    }
    case 10: { // 笑里藏刀：对手面前区弃2
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      let n = 0;
      while (n < 2 && q.field.length > 0) { state.discard.push(q.field.pop()); n += 1; }
      msg += '，弃置 ' + q.name + ' 面前区 ' + n + ' 张牌';
      break;
    }
    case 11: { // 李代桃僵：手牌1换对手面前区1，固定 2 粮
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      if (q.field.length === 0) return { error: '该对手面前区没有牌' };
      if (p.hand.length === 0) return { error: '你没有手牌可交换' };
      const mine = p.hand.pop();
      const theirs = q.field.pop();
      q.field.push(mine);
      p.field.push(theirs);
      p.grain += 2;
      msg += '，用 1 张手牌换走 ' + q.name + ' 面前区 1 张牌，并获得 2 粮草';
      break;
    }
    case 12: { // 顺手牵羊：随机抽对手1手牌
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      let n = 0;
      while (n < 1 && q.hand.length > 0) {
        const idx = Math.floor(Math.random() * q.hand.length);
        p.hand.push(q.hand.splice(idx, 1)[0]); n += 1;
      }
      msg += '，从 ' + q.name + ' 手中抽走 ' + n + ' 张';
      break;
    }
    case 13: { // 打草惊蛇：公开手牌（直到你的下回合开始）+ 我2粮
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      q.revealed = true;
      q.revealedUntilSeat = seat;
      p.grain += 2;
      msg += '，公开 ' + q.name + ' 手牌并获得 2 粮草';
      break;
    }
    case 14: { // 借尸还魂：弃牌堆取回1 + 1粮（弃牌堆空则改摸1，不留空打）
      let pickIdx = -1;
      for (let i = state.discard.length - 1; i >= 0; i -= 1) {
        const c = state.discard[i];
        if (!c) continue;
        if (c.type || c.no) { pickIdx = i; break; }
      }
      if (pickIdx >= 0) {
        const c = state.discard.splice(pickIdx, 1)[0];
        if (c.type) {
          p.hand.push(c);          // 武将/文臣/谋士 → 手牌
        } else {
          p.moCards.push(c);       // 计谋牌 → 计谋手牌（牌张守恒）
        }
        msg += '，从弃牌堆取回 1 张「' + c.name + '」并获得 1 粮草';
      } else {
        drawWu(state, 1).forEach((c) => p.hand.push(c));
        msg += '，弃牌堆没有可取的牌，改为摸 1 张';
      }
      p.grain += 1;
      break;
    }
    case 15: { // 调虎离山：对手下回合不能起事
      const e = needTarget(); if (e) return { error: e };
      addPendingDebuff(state.players[t], "skipUprising");
      msg += '，令 ' + state.players[t].name + ' 下回合不能起事';
      break;
    }
    case 16: { // 欲擒故纵：弃1手牌，本回合额外执行 1 个行动
      if (p.hand.length === 0) return { error: '你没有手牌可弃' };
      state.discard.push(p.hand.pop());
      // 行动点数 +1（无论先出牌还是后出牌都真能多打一手）
      p.actionsLeft = (typeof p.actionsLeft === 'number' ? p.actionsLeft : 0) + 1;
      p.extraActions += 1;
      p.turnDone = false;
      msg += '，弃 1 张牌并获得额外 1 个行动';
      break;
    }
    case 17: { // 抛砖引玉：弃2抽2计谋
      if (p.hand.length < 2) return { error: '需要 2 张手牌' };
      state.discard.push(p.hand.pop()); state.discard.push(p.hand.pop());
      drawMo(state, 2).forEach((m) => p.moCards.push(m));
      msg += '，弃 2 张牌抽 2 张计谋';
      break;
    }
    case 18: { // 擒贼擒王：对手面前区弃2
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      let n = 0;
      while (n < 2 && q.field.length > 0) { state.discard.push(q.field.pop()); n += 1; }
      msg += '，弃置 ' + q.name + ' 面前区 ' + n + ' 张牌';
      break;
    }
    case 19: { // 釜底抽薪：对手失3粮
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      const lost = Math.min(3, q.grain);
      q.grain -= lost;
      msg += '，令 ' + q.name + ' 失去 ' + lost + ' 粮草';
      break;
    }
    case 20: { // 浑水摸鱼：指定两名对手各随机弃1
      if (!Array.isArray(act.targetSeats) || act.targetSeats.length !== 2) return { error: '请选择两名对手' };
      let n = 0;
      for (const s of act.targetSeats) {
        if (!others.includes(s)) return { error: '目标无效' };
        const q = state.players[s];
        if (q.hand.length > 0) { const idx = Math.floor(Math.random() * q.hand.length); state.discard.push(q.hand.splice(idx, 1)[0]); n += 1; }
      }
      msg += '，令两名对手各弃 1 张';
      break;
    }
    case 21: { // 金蝉脱壳：弃1抽1计谋 + 1粮
      if (p.hand.length === 0) return { error: '你没有手牌可弃' };
      state.discard.push(p.hand.pop());
      drawMo(state, 1).forEach((m) => p.moCards.push(m));
      p.grain += 1;
      msg += '，弃 1 张抽 1 张计谋并获得 1 粮草';
      break;
    }
    case 22: { // 关门捉贼：对手下回合不能出牌连锁 + 我1粮
      const e = needTarget(); if (e) return { error: e };
      addPendingDebuff(state.players[t], "skipChain");
      p.grain += 1;
      msg += '，令 ' + state.players[t].name + ' 下回合不能出牌连锁，自己得 1 粮';
      break;
    }
    case 23: { // 远交近攻：上家下家各抽1，然后自己弃2
      const idx = state.order.indexOf(seat);
      const prevS = state.order[(idx - 1 + state.order.length) % state.order.length];
      const nextS = state.order[(idx + 1) % state.order.length];
      let n = 0;
      [prevS, nextS].forEach((s) => {
        if (s === seat) return;
        const q = state.players[s];
        if (q && q.hand.length > 0) { const i2 = Math.floor(Math.random() * q.hand.length); p.hand.push(q.hand.splice(i2, 1)[0]); n += 1; }
      });
      let dropped = 0;
      while (dropped < 2 && p.hand.length > 0) { state.discard.push(p.hand.pop()); dropped += 1; }
      msg += '，从上下家各抽 1 张（实得 ' + n + '），再弃 ' + dropped + ' 张';
      break;
    }
    case 24: { // 假道伐虢：对手弃1面前区，我1粮
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      if (q.field.length === 0) return { error: '该对手面前区没有牌' };
      state.discard.push(q.field.pop());
      p.grain += 1;
      msg += '，弃 ' + q.name + ' 面前区 1 张，自己得 1 粮';
      break;
    }
    case 25: { // 偷梁换柱：面前区1张与手牌1张互换 + 抽1计谋（凑不出时保底抽 1 张）
      if (p.field.length === 0 || p.hand.length === 0) {
        const got = drawMo(state, 1);
        got.forEach((m) => p.moCards.push(m));
        msg += '，凑不出可互换的两张牌，改为抽 ' + got.length + ' 张计谋';
        break;
      }
      const fi = typeof act.fieldId === 'string' ? p.field.findIndex((c) => c.id === act.fieldId) : -1;
      const hi = typeof act.cardId === 'string' ? p.hand.findIndex((c) => c.id === act.cardId) : -1;
      const f = p.field.splice(fi >= 0 ? fi : p.field.length - 1, 1)[0];
      const h = p.hand.splice(hi >= 0 ? hi : p.hand.length - 1, 1)[0];
      p.field.push(h); p.hand.push(f);
      const gotMo = drawMo(state, 1);
      gotMo.forEach((m) => p.moCards.push(m));
      msg += '，「' + f.name + '」与「' + h.name + '」互换并抽 ' + gotMo.length + ' 张计谋';
      break;
    }
    case 26: { // 指桑骂槐：公开对手手牌，指定 1 张弃置 + 我1粮
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      if (q.hand.length === 0) return { error: '该对手没有手牌' };
      q.revealed = true;
      q.revealedUntilSeat = seat;
      const idx = (typeof act.pickIndex === 'number' && act.pickIndex >= 0 && act.pickIndex < q.hand.length)
        ? act.pickIndex : Math.floor(Math.random() * q.hand.length);
      state.discard.push(q.hand.splice(idx, 1)[0]);
      p.grain += 1;
      msg += '，公开并令 ' + q.name + ' 弃 1 张手牌，自己得 1 粮';
      break;
    }
    case 27: { // 假痴不癫：下回合补牌只到2 + 失2粮
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      addPendingDebuff(q, "handCap2");
      q.grain = Math.max(0, q.grain - 2);
      msg += '，令 ' + q.name + ' 下回合补牌只到 2 张并失 2 粮';
      break;
    }
    case 28: { // 上屋抽梯：对手面前区本回合不能起事
      const e = needTarget(); if (e) return { error: e };
      addPendingDebuff(state.players[t], "fieldLocked");
      msg += '，令 ' + state.players[t].name + ' 面前区本回合不能用于起事';
      break;
    }
    case 29: { // 树上开花：本回合起事条件-1 + 1粮
      p.relaxNext = (p.relaxNext || 0) + 1;
      p.grain += 1;
      msg += '，本回合起事条件 −1 张，获得 1 粮草';
      break;
    }
    case 30: { // 反客为主：单向夺取（旧版交换粮草，对手更穷时反成负收益）
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      p.grain += 2;
      q.grain = Math.max(0, q.grain - 1);
      msg += '，自己获得 2 粮草，令 ' + q.name + ' 失去 1 粮草';
      break;
    }
    case 31: { // 美人计：对手弃1手牌或面前区（其选），我1粮
      const e = needTarget(); if (e) return { error: e };
      const q = state.players[t];
      let card = null;
      if (typeof act.pickField === 'boolean' && act.pickField) {
        if (q.field.length > 0) card = q.field.pop();
      }
      if (!card) {
        if (q.hand.length > 0) card = q.hand.pop();
        else if (q.field.length > 0) card = q.field.pop();
      }
      if (!card) return { error: '该对手没有可弃的牌' };
      state.discard.push(card);
      p.grain += 1;
      msg += '，令 ' + q.name + ' 弃 1 张牌，自己得 1 粮';
      break;
    }
    case 32: { // 空城计：指定州郡，直到你的下个回合开始其他玩家不能起事该城 + 摸1
      const z = state.board.find((b) => b.id === act.zhouId);
      if (!z) return { error: '请选择中央一座州郡' };
      z.blockSeat = seat;
      drawWu(state, 1).forEach((c) => p.hand.push(c));
      msg += '，令【' + z.name + '】在你下回合开始前不能被其他人起事，并摸 1 张';
      break;
    }
    case 33: { // 反间计：指定两名对手各随机弃1
      if (!Array.isArray(act.targetSeats) || act.targetSeats.length !== 2) return { error: '请选择两名对手' };
      let n = 0;
      for (const s of act.targetSeats) {
        if (!others.includes(s)) return { error: '目标无效' };
        const q = state.players[s];
        if (q.hand.length > 0) { const idx = Math.floor(Math.random() * q.hand.length); state.discard.push(q.hand.splice(idx, 1)[0]); n += 1; }
      }
      msg += '，令两名对手各随机弃 1 张手牌';
      break;
    }
    case 34: { // 苦肉计：弃1得神器+1粮
      if (p.hand.length === 0) return { error: '你没有手牌可弃' };
      state.discard.push(p.hand.pop());
      p.artifacts += 1;
      p.grain += 1;
      msg += '，弃 1 张牌，得 1 神器 ＋ 1 粮草';
      break;
    }
    case 35: { // 连环计：先抽1计谋保底，再挂「每全连锁额外抽1」
      drawMo(state, 1).forEach((m) => p.moCards.push(m));
      p.chainBonusPerLink = 1;
      p.chainBonusMax = 2;
      msg += '，抽 1 张计谋卡，本回合连锁额外抽计谋（最多 2 张）';
      break;
    }
    case 36: { // 走为上计：弃至多2张，每张2粮，然后摸1
      const ids = Array.isArray(act.cardIds) ? act.cardIds.slice(0, 2) : [];
      if (ids.length === 0) return { error: '请选择要弃置的牌（至多 2 张）' };
      let n = 0;
      for (const id of ids) {
        const i = p.hand.findIndex((c) => c.id === id);
        if (i < 0) continue;
        state.discard.push(p.hand.splice(i, 1)[0]);
        n += 1;
      }
      p.grain += n * 2;
      drawWu(state, 1).forEach((c) => p.hand.push(c));
      msg += '，弃 ' + n + ' 张得 ' + (n * 2) + ' 粮草，并摸 1 张';
      break;
    }
    default:
      return { error: '这张计谋暂未实现' };
  }

  // 计谋出掉
  p.moCards.splice(p.moCards.indexOf(mote), 1);
  state.discard.push(mote);
  pushLog(state, msg + '。');
  state.lastMove = { type: 'mote', seat: seat, no: no };

  return { state: state };
}

// ============================================================
// view
// ============================================================

function view(ctx) {
  if (!ctx || typeof ctx !== 'object' || !ctx.state || typeof ctx.state !== 'object') {
    return { error: '无效视角：缺少对局状态' };
  }
  const { state } = ctx;
  if (!state.players || !Array.isArray(state.players)) {
    return { error: '无效视角：对局状态不完整' };
  }
  const seat = (typeof ctx.seat === 'number') ? ctx.seat : -1;
  const mySeat = seat;
  const me = (mySeat >= 0 && state.players[mySeat]) ? state.players[mySeat] : null;

  const players = state.players.map((p) => ({
    seat: p.seat,
    name: p.name,
    handCount: p.hand.length,
    field: p.field.map((c) => ({ name: c.name, type: c.type, faction: c.faction })),
    fieldCount: p.field.length,
    fieldLimit: FIELD_LIMIT,
    // fieldFull：回合内已经打满 13 张（还能继续打，只是回末要清理）
    // fieldOver / fieldExcess：已经超限，结束回合前必须弃掉 fieldExcess 张
    fieldFull: p.field.length >= FIELD_LIMIT,
    fieldOver: p.field.length > FIELD_LIMIT,
    fieldExcess: Math.max(0, p.field.length - FIELD_LIMIT),
    grain: p.grain,
    artifacts: p.artifacts,
    moCount: p.moCards.length,
    // 已收成的名将组合数（公开信息：牌桌上的牌本来就看得见）
    collectionCount: Object.keys(p.collections || {}).length,
    collectionNames: Object.keys(p.collections || {})
      .map((id) => (COLLECTION_MAP[id] ? COLLECTION_MAP[id].name : null))
      .filter(Boolean),    zhouCount: p.zhous.length,
    zhous: (p.zhous || []).map((zid) => {
      const info = p.zhousInfo && p.zhousInfo[zid];
      if (info) return { id: zid, name: info.name, value: info.value + (info.valueBonus || 0) };
      const z = state.board.find((b) => b.id === zid);
      if (z) return { id: zid, name: z.name, value: z.value + (z.valueBonus || 0) };
      const all = ZHOUS.find((x) => x.id === zid);
      return { id: zid, name: all ? all.name : zid, value: all ? all.value : 0 };
    }),
    zhouValue: (p.zhous || []).reduce((s, zid) => {
      // 与终局算分同一口径：优先用占领时的快照（含 valueBonus）
      const info = p.zhousInfo && p.zhousInfo[zid];
      if (info) return s + info.value + (info.valueBonus || 0);
      const z = state.board.find((b) => b.id === zid);
      if (z) return s + z.value + (z.valueBonus || 0);
      const all = ZHOUS.find((x) => x.id === zid);
      return s + (all ? all.value : 0);
    }, 0),
    out: !!p.out,
    isTurn: state.turnSeat === p.seat,
    hero: p.hero || null,   // 公开信息：所有人都知道你的技能
    hand: (mySeat === p.seat || p.revealed) ? p.hand.map((c) => ({ id: c.id, name: c.name, type: c.type, faction: c.faction })) : undefined,
  }));

  const myHeroDef = me ? heroDef(me.hero) : null;
  const myHeroBlock = myHeroDef ? heroBlockReason(state, me, myHeroDef) : '无技能';
  // 连锁型技能（庞统·连环）不在回合内发动，不能用「回合时机」判定它可用与否
  const chainOnly = !!myHeroDef && myHeroDef.when === 'chain';
  const myHeroUsable = !!myHeroDef && me.heroLeft > 0 && me.grain >= myHeroDef.cost
    && (chainOnly ? true : (!myHeroBlock && !(myHeroDef.perRound && me.heroRoundUsed)));
  const myHeroBlockText = chainOnly ? null : (myHeroBlock && myHeroBlock !== '无技能' ? myHeroBlock : null);
  let heroWhy = myHeroBlockText;
  if (myHeroDef && !heroWhy) {
    if (me.heroLeft <= 0) heroWhy = '本局次数已用尽';
    else if (me.grain < myHeroDef.cost) heroWhy = '粮草不足（需 ' + myHeroDef.cost + ' 粮，现有 ' + me.grain + '）';
  }

  const myTurn = state.turnSeat === mySeat && state.phase !== 'over';
  const canAct = myTurn && me && !me.out && !me.turnDone;

  return {
    turnSeat: state.turnSeat,
    over: state.over || null,
    // 整局战报全量返回（前端负责滚动与折叠）
    log: Array.isArray(state.log) ? state.log.slice() : [],
    hint: buildHint(state, mySeat),
    myTurn: myTurn,
    mySeat: mySeat,
    fieldLimit: FIELD_LIMIT,
    round: state.round || 1,
    trigger: state.trigger || 5,
    finishedRound: state.finishedRound,
    graceLeft: state.graceLeft,
    firstToTrigger: state.firstToTrigger === undefined ? null : state.firstToTrigger,
    firstBonus: FIRST_BONUS,
    finalRound: state.finishedRound !== null && state.graceLeft === 0,
    phase: state.phase || 'turn',
    players: players,
    board: Array.isArray(state.board) ? state.board.map((z) => ({
      id: z.id, name: z.name, value: z.value + (z.valueBonus || 0), baseValue: z.value,
      text: z.text, reqText: z.text,
      locked: (z.lockedBy || []).length > 0,
      // 空城计：只有施放者自己能打这座城
      blocked: z.blockSeat !== undefined && z.blockSeat !== null && z.blockSeat !== mySeat,
      blockedSeat: (z.blockSeat === undefined ? null : z.blockSeat),
      valueBonusMine: z.valueBonusSeat === mySeat,
      owner: z.owner,
      // need 是公开信息（卡面就印着），前端/AI 都需要它来判断阵容
      need: Array.isArray(z.need) ? z.need.map((a) => Object.assign({}, a)) : [],
    })) : [],
    myHand: me ? me.hand.map((c) => ({ id: c.id, name: c.name, type: c.type, faction: c.faction })) : [],
    myField: me ? me.field.map((c) => ({ id: c.id, name: c.name, type: c.type, faction: c.faction })) : [],
    myMoCards: me ? me.moCards.map((m) => ({ id: m.id, no: m.no, name: m.name, text: m.text })) : [],
    myGrain: me ? me.grain : 0,
    myArtifacts: me ? me.artifacts : 0,
    canAct: canAct,
    canUprising: canAct ? findUprisingOptions(state, mySeat) : [],
    pending: state.pending,
    deckCounts: { wu: (state.wuDeck || []).length, zhou: (state.zhouDeck || []).length, mo: (state.moDeck || []).length },
    turnDone: me ? me.turnDone : false,
    extraActions: me ? me.extraActions : 0,
    heroesOn: !!state.heroesOn,
    // 技能定义表（公开信息，前端查名字/说明用）
    heroTable: state.heroesOn
      ? HEROES.map((h) => ({ id: h.id, name: h.name, title: h.title, text: h.text, cost: h.cost, cap: h.cap }))
      : [],
    myHero: myHeroDef ? {
      id: myHeroDef.id,
      name: myHeroDef.name,
      title: myHeroDef.title,
      text: myHeroDef.text,
      cost: myHeroDef.cost,
      left: me.heroLeft,
      usable: myHeroUsable,
      blocked: heroWhy || null,
      perRound: !!myHeroDef.perRound,
    } : null,
    lootCount: (state.lootPool || []).length,
    lootBy: (state.lootBy === undefined ? null : state.lootBy),
    myMoteShield: me ? (me.moteShield || 0) : 0,
    // 名将收集：自己的进度（含已完成的），前端拿它渲染收集条
    myCollections: COLLECTIONS.map((col) => {
      const pr = me ? collectionProgress(me, col) : { got: [], count: 0, onField: 0, done: false };
      return {
        id: col.id, name: col.name, short: col.short, faction: col.faction, type: col.type,
        need: col.need.slice(), got: pr.got,
        have: pr.count, onField: pr.onField, total: col.need.length,
        done: !!(me && me.collections && me.collections[col.id]),
        reward: 1,
      };
    }),
    collectionScope: COLLECTION_SCOPE,
  };
}

function buildHint(state, seat) {
  if (!state || !Array.isArray(state.players)) return '';
  if (state.phase === 'over') return state.over ? state.over.title : '对局结束';
  if (seat < 0 || !state.players[seat]) return '观战中';
  if (state.turnSeat !== seat) {
    const nm = state.names && state.names[state.turnSeat] ? state.names[state.turnSeat] : '对手';
    return '等待 ' + nm + ' 行动';
  }
  const p = state.players[seat];
  if (p.turnDone) return '行动已用完，点「结束回合」';
  return '轮到你：弃牌换粮 / 出牌连锁 / 起事（计谋可随时用）';
}

// ============================================================
// 导出
// ============================================================

const meta = {
  id: 'zhulu',
  name: '逐鹿中原',
  tagline: '三国运筹',
  emoji: '🏯',
  minPlayers: 3,
  maxPlayers: 6,
  seatLabels: ['一', '二', '三', '四', '五', '六'],
  rules: [
    '每人回合三选一：弃牌换粮 / 出牌连锁 / 起事',
    '连锁可同势力或同类型，但整条链只能选一种维度（全同势力或全同类型）',
    '同势力同类型 = 全连锁：武+1粮，文/谋各+1计谋；半连锁无奖励',
    '3 张自然连锁 = 完美连锁，得 1 个神器',
    '面前区上限 13 张只算回末：回合内可以打过 13 张，结束回合前须弃回 13 张以内',
    '面前区同时凑齐一组名将（如五虎上将、五子良将）→ 得 1 个神器，每组每局一次',
    '起事可自选面前区哪些人物参战，缺 1 条件可弃 1 神器顶替',
    '出牌后花 2 粮可连锁起事（同回合）',
    '占城数达触发值后，本大轮打完再战最后一轮（追分），比分值总和',
    '最先达到触发值的玩家，结算时额外 +3 分首达奖励',
  ],
};

module.exports = {
  meta: meta,
  create: create,
  action: action,
  view: view,
  previewUprising: previewUprising,
  // 供测试用
  _internal: {
    matchRequirement: matchRequirement,
    pickConsumed: pickConsumed,
    evaluateUprising: evaluateUprising,
    buildGeneralDeck: buildGeneralDeck,
    ZHOUS: ZHOUS,
    MOTES: MOTES,
    FACTIONS: FACTIONS,
    HEROES: HEROES,
    COLLECTIONS: COLLECTIONS,
    TYPE_NAME: TYPE_NAME,
    FACTION_NAME: FACTION_NAME,
  },
};
