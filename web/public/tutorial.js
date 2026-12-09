/* ==========================================================================
   逐鹿中原 · 新手教学

   一个不打服务端的本地沙盒：手牌、州郡都是固定的，用真实牌面把
   「出牌攒兵 → 连锁拿奖励 → 起事占城 → 补牌/换粮 → 先到两城终局」走一遍。

   为什么不做成「真对局 + 浮层」：真对局要等 AI、要洗牌，牌一随机，
   提示就没法保证「点这张一定对」。教学里所有交互都是确定的，
   但按钮、牌面、大图预览与真牌桌一致（①②③ 三个行动、连锁起事、
   点卡看大图），学完换到真桌上是同一套手感。

   本局规则按教学缩水：先到 2 座州郡即终局（真对局是触发值 7 座 + 加赛一轮）。
   缩水的理由写在最后两步里——先让人完整看到「一局怎么收尾」。

   对外只暴露 initTutorial / openTutorial / closeTutorial。
   ========================================================================== */

const LS_DONE = 'zl_tutorial_done';

/* ---------------------------------------------------------------- 固定牌面 */

const FACTION = {
  wei: { name: '魏', color: '#1f4e79' },
  shu: { name: '蜀', color: '#a02c1f' },
  wu: { name: '吴', color: '#17685f' },
  qun: { name: '群', color: '#7a6338' },
};
const TYPE = {
  wu: { name: '武', color: '#8f2b18' },
  wen: { name: '文', color: '#1f5f7d' },
  mou: { name: '谋', color: '#5d3a86' },
};

const C = {
  zhangfei: { id: 'c_zhangfei', name: '张飞', faction: 'shu', type: 'wu' },
  guanyu: { id: 'c_guanyu', name: '关羽', faction: 'shu', type: 'wu' },
  huangzhong: { id: 'c_huangzhong', name: '黄忠', faction: 'shu', type: 'wu' },
  xuchu: { id: 'c_xuchu', name: '许褚', faction: 'wei', type: 'wu' },
  caoren: { id: 'c_caoren', name: '曹仁', faction: 'wei', type: 'wu' },
  xunyu: { id: 'c_xunyu', name: '荀彧', faction: 'wei', type: 'wen' },
  chengong: { id: 'c_chengong', name: '陈宫', faction: 'qun', type: 'mou' },
};

const Z = {
  xuzhou: { id: 'z01', name: '徐州', value: 1, text: '武 ×3', need: [{ kind: 'any', type: 'wu', count: 3 }] },
  xiaopei: { id: 'z02', name: '小沛', value: 1, text: '文 ×3', need: [{ kind: 'any', type: 'wen', count: 3 }] },
  xiapi: { id: 'z03', name: '下邳', value: 1, text: '谋 ×3', need: [{ kind: 'any', type: 'mou', count: 3 }] },
  runan: { id: 'z04', name: '汝南', value: 1, text: '群势力 ×3', need: [{ kind: 'faction', faction: 'qun', count: 3 }] },
  pingyuan: {
    id: 'z05',
    name: '平原',
    value: 1,
    text: '武 ×2 ＋ 文 ×1',
    need: [{ kind: 'any', type: 'wu', count: 2 }, { kind: 'any', type: 'wen', count: 1 }],
  },
  wancheng: {
    id: 'z06',
    name: '宛城',
    value: 1,
    text: '谋 ×2 ＋ 武 ×1',
    need: [{ kind: 'any', type: 'mou', count: 2 }, { kind: 'any', type: 'wu', count: 1 }],
  },
};

/** 占掉某座城后，中央补翻哪一张（真牌桌是从牌堆顶翻，教学里写死） */
const NEXT_ZHOU = { z01: 'pingyuan', z05: 'wancheng' };

const M_WUZHONG = { id: 'm7', no: 7, name: '无中生有', text: '获得 1 粮草，并摸 1 张武将牌。' };

const COST_LINK = 2; // 连锁起事的粮草
const TRIGGER = 7; // 真对局的触发值（教学里只做说明）
const WIN_CITIES = 2; // 教学局：先到两城即终局
const RIVAL = { name: '曹操', cities: 1, score: 1 }; // 对手家底，全程不变

const ART_ZHOU = (id) => '/zhous/' + id + '.webp';
const ART_MOTE = (no) => '/motes/m' + String(no).padStart(2, '0') + '.webp';

/* ---------------------------------------------------------------- 工具 */

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

let toastTimer = null;
/** 轻提示：和主界面共用 #toast，样式一致 */
function note(msg, kind) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.className = 'zl-toast is-show' + (kind === 'ok' ? ' is-ok' : kind === 'err' ? ' is-err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.className = 'zl-toast';
  }, 2600);
}

function stat(icon, label, value) {
  const s = el('span', 'zl-stat');
  const i = el('span', 'zl-ico zl-ico-' + icon);
  i.setAttribute('aria-hidden', 'true');
  s.appendChild(i);
  s.appendChild(el('span', 'zl-stat-label', label));
  s.appendChild(el('b', '', typeof value === 'string' ? value : String(value)));
  return s;
}

/* ---------------------------------------------------------------- 状态 */

const T = {
  started: false,
  grain: 2,
  artifacts: 0,
  score: 0,
  cities: [],
  hand: [],
  field: [],
  motes: [],
  discards: [],
  board: [],
  links: [], // 每接一张记一次 'full' | 'half' | 'strong'
  mode: null, // null | 'chain' | 'discard' | 'uprising'
  picks: [], // 弃牌换粮选中的手牌
  fieldPicks: [], // 起事选中的面前区牌
  upriseZhou: null,
  played: false, // 本回合出过牌（出过就不能直接起事）
  over: false, // 已经到 2 城，本局结束
  step: 0,
  lastEvent: '',
};

function reset() {
  T.grain = 2;
  T.artifacts = 0;
  T.score = 0;
  T.cities = [];
  T.hand = [C.zhangfei, C.guanyu, C.huangzhong];
  T.field = [];
  T.motes = [];
  T.discards = [];
  T.board = [Z.xuzhou, Z.xiaopei, Z.xiapi, Z.runan];
  T.links = [];
  T.mode = null;
  T.picks = [];
  T.fieldPicks = [];
  T.upriseZhou = null;
  T.played = false;
  T.over = false;
  T.step = 0;
  T.lastEvent = '开局：3 张手牌、2 粮草、面前区空着';
}

/* ---------------------------------------------------------------- 规则小工具 */

function needTotal(z) {
  return (z.need || []).reduce((s, r) => s + (Number(r.count) || 0), 0);
}

function matches(card, req) {
  return req.kind === 'faction' ? card.faction === req.faction : card.type === req.type;
}

/** 这套牌够不够占这座城（回溯分配，够不够都算得准） */
function canTake(z, cards) {
  const need = z.need || [];
  if (cards.length < needTotal(z)) return false;
  const used = new Array(cards.length).fill(false);
  const assign = (i) => {
    if (i >= need.length) return true;
    const req = need[i];
    const pool = [];
    cards.forEach((c, idx) => {
      if (!used[idx] && matches(c, req)) pool.push(idx);
    });
    if (pool.length < req.count) return false;
    const pick = (start, chosen) => {
      if (chosen.length === req.count) {
        chosen.forEach((x) => {
          used[x] = true;
        });
        const ok = assign(i + 1);
        if (ok) return true;
        chosen.forEach((x) => {
          used[x] = false;
        });
        return false;
      }
      for (let k = start; k < pool.length; k += 1) {
        chosen.push(pool[k]);
        if (pick(k + 1, chosen)) return true;
        chosen.pop();
      }
      return false;
    };
    return pick(0, []);
  };
  return assign(0);
}

/** 两张牌的关系：势力类型都同 / 只同一项 / 都不同 */
function relation(prev, cur) {
  const sameF = prev.faction === cur.faction;
  const sameT = prev.type === cur.type;
  if (sameF && sameT) return 'full';
  if (sameF || sameT) return 'half';
  return 'none';
}

/* ---------------------------------------------------------------- 渲染 */

function renderRival() {
  const box = $('tutRival');
  if (!box) return;
  box.innerHTML = '';
  const me = el('span', 'zl-tut-score is-me');
  me.appendChild(el('b', '', '我'));
  me.appendChild(el('em', '', `${T.cities.length} 城 · ${T.score} 分`));
  box.appendChild(me);

  const foe = el('span', 'zl-tut-score');
  foe.appendChild(el('b', '', RIVAL.name));
  foe.appendChild(el('em', '', `${RIVAL.cities} 城 · ${RIVAL.score} 分`));
  box.appendChild(foe);

  box.appendChild(el('span', 'zl-tut-trigger', `先到 ${WIN_CITIES} 城终局`));
}

function renderBoard() {
  const box = $('tutBoard');
  if (!box) return;
  box.innerHTML = '';
  T.board.forEach((z) => {
    const taken = T.cities.some((c) => c.id === z.id);
    const node = el('button', 'zl-zhou zl-zhou-art zl-tut-zhou' + (taken ? ' is-taken' : ''));
    node.type = 'button';
    node.dataset.zhou = z.id;

    const img = new Image();
    img.className = 'zl-zhou-img';
    img.src = ART_ZHOU(z.id);
    img.alt = `${z.name}：${z.text}`;
    img.decoding = 'async';
    node.appendChild(img);

    // 分值角标：和正式对局一致，卡面印的「N 分」在这个尺寸下看不清
    if (z.value != null) node.appendChild(el('span', 'zl-zhou-score', z.value + '分'));

    const line = el('div', 'zl-zhou-reqline');
    line.appendChild(el('b', '', needTotal(z) + '张｜'));
    z.text.split(/\s*＋\s*/).forEach((part, i) => {
      const p = part.replace(/\s*×\s*/g, '×').trim();
      if (!p) return;
      line.appendChild(el('span', 'zl-req-part', (i ? '＋' : '') + p));
    });
    node.appendChild(line);

    if (taken) node.appendChild(el('span', 'zl-tut-taken', '已占'));

    node.addEventListener('click', () => openZhou(z, taken));
    box.appendChild(node);
  });
}

function renderMeHead() {
  const head = $('tutMeHead');
  if (!head) return;
  head.innerHTML = '';
  head.appendChild(el('span', 'zl-tut-seal', '我'));
  head.appendChild(el('span', 'zl-tut-my-name', '徐州牧·阿飞'));
  const meta = el('span', 'zl-me-meta');
  meta.appendChild(stat('grain', '粮', T.grain));
  meta.appendChild(stat('city', '城', `${T.cities.length} 座 · ${T.score} 分`));
  meta.appendChild(stat('relic', '神器', T.artifacts));
  meta.appendChild(stat('hand', '手牌', T.hand.length));
  head.appendChild(meta);
}

function cardEl(card, opts) {
  const o = opts || {};
  const f = FACTION[card.faction] || { name: '?', color: '#8a7663' };
  const t = TYPE[card.type] || { name: '?', color: '#666' };
  const node = el(o.button ? 'button' : 'div', 'zl-card');
  if (o.button) node.type = 'button';
  if (o.selected) node.classList.add('is-selected');

  const bar = el('span', 'zl-card-faction-bar');
  bar.style.background = f.color;
  node.appendChild(bar);
  node.appendChild(el('span', 'zl-card-type', t.name));
  node.appendChild(el('span', 'zl-card-name', card.name));
  node.appendChild(el('span', 'zl-card-faction', f.name));
  node.title = `${f.name} · ${t.name} · ${card.name}`;
  return node;
}

/** 当前步骤「希望玩家点的那张牌」——给它加个呼吸框 */
function expectOf() {
  const s = STEPS[T.step];
  return (s && s.expect) || null;
}

function expectCardId() {
  const e = expectOf();
  if (!e) return null;
  if (e.type === 'card') return e.id;
  if (e.type === 'discard-confirm' && e.card) return e.card;
  return null;
}

/** 只有「必须点这张」的步骤才把别的牌压暗；可自选的步骤不动 */
function hardCardStep() {
  const e = expectOf();
  return !!(e && e.type === 'card');
}

function renderField() {
  const box = $('tutField');
  if (!box) return;
  box.innerHTML = '';
  if (!T.field.length) {
    box.appendChild(el('span', 'zl-tut-empty', '面前区还空着'));
  } else {
    T.field.forEach((c) => {
      const pickable = T.mode === 'uprising';
      const node = cardEl(c, { button: pickable, selected: T.fieldPicks.includes(c.id) });
      if (pickable) node.addEventListener('click', () => togglePick(T.fieldPicks, c.id));
      box.appendChild(node);
    });
  }
  $('tutFieldHint').textContent = T.field.length ? `${T.field.length}/13 张` : '';
}

function renderHand() {
  const box = $('tutHand');
  if (!box) return;
  box.innerHTML = '';
  const want = expectCardId();
  const strict = hardCardStep();
  T.hand.forEach((c) => {
    const selected = T.mode === 'discard' && T.picks.includes(c.id);
    const node = cardEl(c, { button: true, selected });
    if (want === c.id) node.classList.add('is-hint');
    else if (strict) node.classList.add('is-mute');
    node.addEventListener('click', () => onHandClick(c));
    box.appendChild(node);
  });
  if (!T.hand.length) box.appendChild(el('span', 'zl-tut-empty', '手上没有牌了'));
  $('tutHandHint').textContent = T.hand.length ? `${T.hand.length} 张` : '';
}

function renderMotes() {
  const box = $('tutMotes');
  if (!box) return;
  box.innerHTML = '';
  if (!T.motes.length) {
    box.appendChild(el('span', 'zl-tut-empty', '暂无计谋'));
    return;
  }
  const e = expectOf();
  const wantUse = !!(e && e.type === 'mote-use');
  T.motes.forEach((m) => {
    const node = el('button', 'zl-mo zl-mo-art zl-tut-mo' + (wantUse ? ' is-hint' : ''));
    node.type = 'button';
    const img = new Image();
    img.className = 'zl-mo-img';
    img.src = ART_MOTE(m.no);
    img.alt = `第 ${m.no} 计 · ${m.name}`;
    img.decoding = 'async';
    node.appendChild(img);
    const meta = el('span', 'zl-mo-meta');
    meta.appendChild(el('span', 'zl-mo-no', '第 ' + m.no + ' 计'));
    meta.appendChild(el('span', 'zl-mo-name', m.name));
    node.appendChild(meta);
    node.addEventListener('click', () => openMote(m));
    box.appendChild(node);
  });
}

function renderEvent() {
  const box = $('tutEvent');
  if (!box) return;
  if (!T.lastEvent) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = '';
  box.appendChild(el('b', 'zl-tut-event-tag', '战报'));
  box.appendChild(el('span', '', T.lastEvent));
}

/** 结算：两城到手时的成绩单（口径照真对局的 computeScores：州郡分 + 首达奖励） */
function renderFinal() {
  const box = $('tutFinal');
  if (!box) return;
  if (!T.over) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const base = T.score;
  const first = 3; // 首达奖励：最先达到触发值的人独得 +3 分
  box.innerHTML = '';
  const head = el('div', 'zl-tut-final-head');
  head.appendChild(el('span', 'zl-tut-final-seal', '胜'));
  const main = el('div', 'zl-tut-final-main');
  main.appendChild(el('b', '', `${T.cities.length} 城定局 · 你赢了`));
  main.appendChild(el('em', '', `先到 ${WIN_CITIES} 座州郡，本局立刻结束——这是教学局的缩短规则`));
  head.appendChild(main);
  box.appendChild(head);

  const rows = el('ul', 'zl-tut-final-rows');
  const mine = el('li', 'is-me');
  mine.appendChild(el('b', '', '我'));
  mine.appendChild(el('span', '', `${T.cities.length} 城`));
  mine.appendChild(el('span', '', `州郡 ${base} 分`));
  mine.appendChild(el('span', 'is-bonus', `首达 +${first}`));
  mine.appendChild(el('strong', '', `${base + first} 分`));
  rows.appendChild(mine);

  const foe = el('li');
  foe.appendChild(el('b', '', RIVAL.name));
  foe.appendChild(el('span', '', `${RIVAL.cities} 城`));
  foe.appendChild(el('span', '', `州郡 ${RIVAL.score} 分`));
  foe.appendChild(el('span', '', '—'));
  foe.appendChild(el('strong', '', `${RIVAL.score} 分`));
  rows.appendChild(foe);
  box.appendChild(rows);

  box.appendChild(
    el('p', 'zl-tut-final-note', `神器 ${T.artifacts} 个（起事时能顶 1 张缺的牌）。真对局触发值是 ${TRIGGER} 座，达成后本大轮打完还要加赛一轮。`)
  );
  box.hidden = false;
}

/* ---------------------------------------------------------------- 操作条 */

function actionBtn(label, onClick, cls, act) {
  const b = el('button', 'zl-btn' + (cls ? ' ' + cls : ''), label);
  b.type = 'button';
  if (act) b.dataset.act = act;
  b.addEventListener('click', onClick);
  return b;
}

function renderActions() {
  const bar = $('tutActions');
  if (!bar) return;
  bar.hidden = T.over;
  bar.innerHTML = '';
  if (T.over) return;

  if (T.mode === 'uprising') return renderUprise(bar);
  if (T.mode === 'discard') return renderDiscard(bar);
  const e = expectOf();
  if (e && e.type === 'link') return renderLinkUprise(bar);

  if (T.field.length && !T.played) {
    bar.appendChild(el('div', 'zl-actions-prompt', `面前区 ${T.field.length} 张 · 还能接着接牌`));
  }

  const group = el('div', 'zl-action-group');
  group.appendChild(actionBtn('① 弃牌换粮', onDiscardBtn, '', 'discard'));
  group.appendChild(actionBtn('② 出牌连锁', onChainBtn, '', 'chain'));
  group.appendChild(actionBtn('③ 起事', onUpriseBtn, '', 'uprise'));
  group.appendChild(actionBtn('结束回合', onEndTurn, 'zl-btn-teal', 'end'));
  bar.appendChild(group);
}

/** 出完牌、还能花 2 粮连锁起事——和真牌桌一样的排布 */
function renderLinkUprise(bar) {
  bar.appendChild(
    el('div', 'zl-actions-prompt', `出牌已完成，这回合不能再直接起事。可花 ${COST_LINK} 粮「连锁起事」当场占城。`)
  );
  const box = el('div', 'zl-opts zl-opts-zhou');
  T.board.forEach((z) => {
    if (T.cities.some((c) => c.id === z.id)) return;
    const viable = canTake(z, T.field);
    const b = el('button', 'zl-opt' + (viable ? '' : ' is-off'));
    b.type = 'button';
    b.dataset.act = 'link';
    b.dataset.zhou = z.id;
    b.appendChild(el('span', 'zl-opt-main', `连锁起事 · ${z.name} ${z.value}分`));
    b.appendChild(el('span', 'zl-opt-note', `${z.text}（另花 ${COST_LINK} 粮）`));
    b.title = `连锁起事 · ${z.name}（${z.value} 分）\n${z.text}\n另花 ${COST_LINK} 粮`;
    b.addEventListener('click', () => tryStartUprise(z));
    box.appendChild(b);
  });
  bar.appendChild(box);
}

function renderDiscard(bar) {
  const n = T.picks.length;
  const info = el('div', 'zl-selection-bar');
  info.appendChild(el('b', '', '弃牌换粮'));
  info.appendChild(el('span', '', `已选 ${n} 张 → 可得 ${n} 粮`));
  bar.appendChild(info);
  const group = el('div', 'zl-action-group');
  const ok = actionBtn(n ? `弃 ${n} 张，+${n} 粮` : '先选牌', confirmDiscard, 'zl-btn-primary', 'confirm-discard');
  ok.disabled = !n;
  group.appendChild(ok);
  group.appendChild(
    actionBtn('取消', () => {
      T.mode = null;
      T.picks = [];
      renderAll();
    }, '', 'cancel')
  );
  bar.appendChild(group);
}

function renderUprise(bar) {
  const z = T.upriseZhou;
  if (!z) {
    T.mode = null;
    return renderActions();
  }
  const picked = T.field.filter((c) => T.fieldPicks.includes(c.id));
  const ok = canTake(z, picked);

  const info = el('div', 'zl-selection-bar zl-tut-uprise-bar');
  const head = el('div', 'zl-tut-uprise-head');
  head.appendChild(el('b', '', `起事 · ${z.name}`));
  head.appendChild(el('span', 'zl-tut-uprise-val', `${z.value} 分`));
  info.appendChild(head);

  const req = el('div', 'zl-tut-uprise-req');
  req.appendChild(el('span', '', `需要 ${needTotal(z)} 张：${z.text}`));
  req.appendChild(el('span', 'zl-tut-sep', '｜'));
  req.appendChild(el('span', '', `已选 ${picked.length} 张`));
  req.appendChild(el('span', ok ? 'zl-tut-ok' : 'zl-tut-bad', ok ? '条件已满足' : '还差条件'));
  info.appendChild(req);
  bar.appendChild(info);

  const row = el('div', 'zl-tut-picked');
  if (!picked.length) row.appendChild(el('span', 'zl-tut-empty', '点上面的牌，选这次参战的人'));
  picked.forEach((c) => row.appendChild(cardEl(c, {})));
  bar.appendChild(row);

  const group = el('div', 'zl-action-group');
  const btn = actionBtn(`确认起事（占 ${z.name}）`, confirmUprise, 'zl-btn-primary', 'confirm-uprise');
  btn.disabled = !ok;
  group.appendChild(btn);
  bar.appendChild(group);
}

/* ---------------------------------------------------------------- 高亮 / 压暗 */

/**
 * 桌上可以「亮」的块。父块被点亮时子块不单独描边也不压暗
 * （例如整块「我的区域」点亮，里面三格保持原样）。
 */
const BLOCKS = [
  ['rival', '#tutRival', null],
  ['board', '#tutBoard', null],
  ['me', '#tutMe', null],
  ['field', '#tutFieldCell', 'me'],
  ['hand', '#tutHandCell', 'me'],
  ['motes', '#tutMoteCell', 'me'],
  ['event', '#tutEvent', null],
  ['final', '#tutFinal', null],
  ['actions', '#tutActions', null],
];

function applySpotlight(step) {
  const root = $('tutorial');
  const focus = new Set((step && step.focus) || []);
  const nodes = [];
  BLOCKS.forEach(([key, sel, parent]) => {
    const n = document.querySelector(sel);
    if (n) nodes.push({ key, n, parent });
  });
  nodes.forEach(({ key, n }) => {
    n.classList.remove('is-tut-spot', 'is-tut-mute');
    if (focus.size && focus.has(key)) n.classList.add('is-tut-spot');
  });
  // 先点亮，再压暗：包着高亮块的外框不压（整块「我的区域」里只亮手牌时），
  // 已经被父块点亮时子块也不单独压（父块亮着，里面都算亮）
  nodes.forEach(({ key, n, parent }) => {
    if (!focus.size || focus.has(key)) return;
    if (parent && focus.has(parent)) return;
    if (n.querySelector('.is-tut-spot')) return;
    n.classList.add('is-tut-mute');
  });
  if (root) root.classList.toggle('is-focus', focus.size > 0);
}

/** 该按的那个按钮/那一栏：描朱红圈并轻轻呼吸；同组其他按钮顺带压暗，视线只留一条路 */
function applyActionHint() {
  const bar = $('tutActions');
  if (!bar) return;
  bar.querySelectorAll('.is-call, .is-quiet').forEach((n) => n.classList.remove('is-call', 'is-quiet'));
  const e = expectOf();
  if (!e) return;
  let sel = null;
  if (e.type === 'btn' && e.act) sel = `[data-act="${e.act}"]`;
  else if (e.type === 'link') sel = `[data-act="link"][data-zhou="${e.zhou}"]`;
  else if (e.type === 'uprise-confirm') sel = '[data-act="confirm-uprise"]';
  else if (e.type === 'discard-confirm') sel = '[data-act="confirm-discard"]';
  if (!sel) return;
  const node = bar.querySelector(sel);
  if (!node) return;
  node.classList.add('is-call');
  const sibs = node.parentNode ? node.parentNode.children : [];
  Array.prototype.forEach.call(sibs, (s) => {
    if (s !== node && s.classList && s.classList.contains('zl-btn')) s.classList.add('is-quiet');
  });
}

/* ---------------------------------------------------------------- 大图预览 */

/** 复用主界面的 #cardZoom：点卡看大图这套手感，真牌桌上是同一套 */
function openZoom(o) {
  const wrap = $('cardZoom');
  if (!wrap) return;
  const img = $('zoomImg');
  const art = img.parentNode;
  art.hidden = !o.art;
  if (o.art) img.src = o.art;
  else img.removeAttribute('src');
  img.alt = o.title || '';
  $('zoomKicker').textContent = o.kicker || '';
  $('zoomTitle').textContent = o.title || '卡牌';
  $('zoomText').textContent = o.text || '';
  const acts = $('zoomActs');
  acts.innerHTML = '';
  (o.acts || []).forEach((a) => {
    const b = el('button', 'zl-btn' + (a.primary ? ' zl-btn-primary' : ''), a.label);
    b.type = 'button';
    b.addEventListener('click', () => {
      wrap.hidden = true;
      if (typeof a.onClick === 'function') a.onClick();
    });
    acts.appendChild(b);
  });
  wrap.hidden = false;
}

function openZhou(z, taken) {
  openZoom({
    art: ART_ZHOU(z.id),
    kicker: '州郡 · ' + (z.value != null ? z.value + ' 分' : ''),
    title: z.name,
    text: taken
      ? '你已经占下这座城。'
      : `起事条件：${z.text}（共 ${needTotal(z)} 张牌，从你的面前区里挑）。` +
        '占下它得 ' + z.value + ' 分，中央立刻补翻一张新的州郡。',
    acts: [{ label: '知道了', primary: true }],
  });
}

function openMote(m) {
  const e = expectOf();
  const canUse = !!(e && e.type === 'mote-use');
  openZoom({
    art: ART_MOTE(m.no),
    kicker: '第 ' + m.no + ' 计',
    title: m.name,
    text: m.text + '（计谋不占行动，自己的回合里随时能打。）',
    acts: canUse
      ? [
          { label: '用这张计谋', primary: true, onClick: () => useMote(m) },
          { label: '先留着' },
        ]
      : [{ label: '知道了', primary: true }],
  });
}

/* ---------------------------------------------------------------- 交互 */

function togglePick(arr, id) {
  const i = arr.indexOf(id);
  if (i >= 0) arr.splice(i, 1);
  else arr.push(id);
  renderAll();
}

function onHandClick(card) {
  const s = STEPS[T.step];
  const e = s && s.expect;

  if (T.mode === 'discard') {
    togglePick(T.picks, card.id);
    return;
  }
  if (T.over) return;

  if (e && e.type === 'card' && e.id === card.id) {
    playCard(card);
    return;
  }
  if (e && e.type === 'card') {
    note(s.wrong || '这回合按提示来：点那张在呼吸的牌。');
    return;
  }
  note('现在先按军师说的做。');
}

function playCard(card) {
  const idx = T.hand.findIndex((c) => c.id === card.id);
  if (idx < 0) return;
  const prev = T.field[T.field.length - 1];
  const rel = prev ? relation(prev, card) : null;

  T.hand.splice(idx, 1);
  T.field.push(card);
  T.mode = 'chain';
  T.played = true;
  if (rel) T.links.push(rel);

  const f = FACTION[card.faction].name;
  const t = TYPE[card.type].name;
  if (rel === 'full') {
    if (card.type === 'wu') {
      T.grain += 1;
      T.lastEvent = `全连锁 · ${card.name}（${f}·${t}）：势力、类型都同，武将奖励 +1 粮`;
    } else {
      T.lastEvent = `全连锁 · ${card.name}（${f}·${t}）：抽 1 张计谋卡`;
    }
  } else if (rel === 'half') {
    T.lastEvent = `半连锁 · ${card.name}（${f}·${t}）：只对上一项，接得上但没奖励`;
  } else {
    T.lastEvent = `${card.name}（${f}·${t}）摆入面前区（起手，不需要接）`;
  }

  // 三张连满：完美连锁
  if (T.field.length === 3 && T.links.length === 2 && T.links.every((x) => x === 'full')) {
    T.artifacts += 1;
    T.lastEvent = '完美连锁！3 张两段全连锁，额外得 1 个神器';
  }

  advance();
}

function onDiscardBtn() {
  const s = STEPS[T.step];
  if (s.id === 'discardbtn') {
    T.mode = 'discard';
    T.picks = [];
    advance();
    return;
  }
  if (T.over) return;
  if (T.played) {
    note('出过牌了，这回合就剩「连锁起事」或结束回合。');
    return;
  }
  note('这回合先学「出牌连锁」：点手牌里的牌。');
}

function onChainBtn() {
  const e = expectOf();
  if (e && e.type === 'card') {
    T.mode = 'chain';
    renderAll();
    note('直接点那张在呼吸的牌，就打到面前区了');
    return;
  }
  note('出牌连锁：直接点手牌里的牌就能出。');
}

function onUpriseBtn() {
  if (T.over) return;
  if (T.played) {
    note('用下面「连锁起事」的按钮选一座城。');
    return;
  }
  if (!T.field.length) {
    note('面前区还空着——先出牌攒兵，再来起事。');
    return;
  }
  note('出牌和起事不能同回合白拿，得花 2 粮连锁起事。');
}

function onEndTurn() {
  const s = STEPS[T.step];
  if (s.expect && s.expect.type === 'card') {
    note('教学里先把手牌按提示打完，好让你看清连锁。');
    return;
  }
  note('这一回合由教学替你收尾，跟着提示走就行。');
}

function confirmDiscard() {
  const n = T.picks.length;
  if (!n) return;
  const gone = T.hand.filter((c) => T.picks.includes(c.id));
  T.hand = T.hand.filter((c) => !T.picks.includes(c.id));
  T.discards.push(...gone);
  T.grain += n;
  T.picks = [];
  T.mode = null;
  T.lastEvent = `弃 ${gone.map((c) => c.name).join('、')} 换 ${n} 粮`;
  advance();
}

function tryStartUprise(z) {
  if (T.grain < COST_LINK) {
    note(`连锁起事要花 ${COST_LINK} 粮，你现在只有 ${T.grain} 粮。`);
    return;
  }
  const ok = canTake(z, T.field);
  if (!ok) {
    note(`面前区这 ${T.field.length} 张凑不出「${z.text}」——换一座凑得出的城。`);
    return;
  }
  T.grain -= COST_LINK;
  T.upriseZhou = z;
  // 先全选，玩家想省牌可以自己取消——这一步本身就是「参战牌由你点」的教学
  T.fieldPicks = T.field.map((c) => c.id);
  T.mode = 'uprising';
  advance();
}

function confirmUprise() {
  const z = T.upriseZhou;
  if (!z) return;
  const picked = T.field.filter((c) => T.fieldPicks.includes(c.id));
  if (!canTake(z, picked)) {
    note('条件还不够：把需要的那几张都选上。');
    return;
  }
  T.field = T.field.filter((c) => !T.fieldPicks.includes(c.id));
  T.discards.push(...picked);
  T.score += z.value;
  T.cities.push(z);
  // 中央补翻一张新的
  const next = Z[NEXT_ZHOU[z.id]];
  if (next) T.board = T.board.map((x) => (x.id === z.id ? next : x));
  T.mode = null;
  T.played = false;
  T.fieldPicks = [];
  T.upriseZhou = null;
  T.links = [];

  if (T.cities.length >= WIN_CITIES) {
    T.over = true;
    T.lastEvent = `以 ${picked.length} 张兵起事，占领 ${z.name}（+${z.value} 分）——已有 ${T.cities.length} 座州郡，先到 ${WIN_CITIES} 城，本局结束`;
  } else {
    T.lastEvent = `以 ${picked.length} 张兵起事，占领 ${z.name}（+${z.value} 分），中央补翻${next ? ' ' + next.name : '一张新城'}`;
  }
  advance();
}

function useMote(m) {
  const e = expectOf();
  if (!e || e.type !== 'mote-use') {
    note('这张先留着，等会儿再用。');
    return;
  }
  T.motes = T.motes.filter((x) => x.id !== m.id);
  T.grain += 1;
  T.hand = [C.xuchu, C.caoren, C.xunyu];
  T.lastEvent = '用「无中生有」：+1 粮，摸到许褚（魏·武）——计谋不占行动，还能接着出牌';
  advance();
}

/* ---------------------------------------------------------------- 步骤脚本 */

const STEPS = [
  {
    id: 'intro',
    title: '你是徐州牧',
    focus: ['board', 'me', 'rival'],
    text:
      '手牌是你的<b>兵</b>：把它们打进<b>面前区</b>攒成一股，再用这股兵<b>攻下一座州郡</b>。' +
      '州郡分值高低不同，本局比的是<b>占下的州郡分值总和</b>。' +
      `<br>教学局缩短成<b>先到 ${WIN_CITIES} 座城就结束</b>——真对局要 ${TRIGGER} 座。`,
    hint: '不到 5 分钟：两次起事、两座城，把一回合从头走到尾。',
    btn: '入席',
  },
  {
    id: 'tour',
    title: '这是你的牌桌',
    focus: ['board', 'me'],
    text:
      '上排 4 张是<b>中央州郡</b>，每座条件都不一样，点卡面能看大图。' +
      '下面这格是你：左边<b>面前区</b>（打出去的兵摆这儿）、中间<b>手牌</b>（兵源）、右边<b>计谋</b>（不占行动）。' +
      '<br>右上角是家底：<b>粮草、城数、神器、手牌数</b>。',
    hint: '先点任意一张州郡卡，看清它要什么条件，再回来按「看完了」。',
    btn: '看完了',
  },
  {
    id: 'three',
    title: '一个回合，只做一件事',
    focus: ['actions', 'hand'],
    text:
      '轮到你时三选一：<b>① 弃牌换粮</b>（拿牌换粮草）、<b>② 出牌连锁</b>（把兵打进面前区）、' +
      '<b>③ 起事</b>（用面前区的兵换一座城）。' +
      '<br>计谋卡例外：<b>随时能打，不占这次行动</b>。',
    hint: '这回合学第 ② 件：点手牌里的<b>张飞</b>（蜀·武），把他摆到面前区。',
    expect: { type: 'card', id: C.zhangfei.id },
    wrong: '这回合先学出牌：点手牌里的张飞。',
  },
  {
    id: 'first',
    title: '第一张是「起手」，不用接',
    focus: ['field', 'hand'],
    text:
      '张飞落在面前区。看牌面两个标签：<b>蜀</b>是势力，<b>武</b>是类型。' +
      '<br>面前区第一张<b>不用接谁</b>；从<b>第二张</b>起，新牌必须和前一张<b>势力或类型至少对上一项</b>，接不上就出不了。',
    hint: '点<b>关羽</b>——他也是蜀、也是武，两项都对得上。',
    expect: { type: 'card', id: C.guanyu.id },
    wrong: '这一张要接关羽：蜀·武，两项都对得上。',
  },
  {
    id: 'chain2',
    title: '两项都对得上 = 全连锁',
    focus: ['field', 'hand', 'event'],
    text:
      '关羽接上了张飞：<b>势力同（蜀）＋ 类型同（武）= 全连锁</b>，武将全连锁奖励 <b>+1 粮</b>。' +
      '<br>只对上一项叫<b>半连锁</b>：接得上，但没有奖励——第二回合你会亲眼看到。',
    hint: '点<b>黄忠</b>，再全连锁一次。',
    expect: { type: 'card', id: C.huangzhong.id },
    wrong: '还差黄忠——他也是蜀·武。',
  },
  {
    id: 'perfect',
    title: '三张全连锁 = 完美连锁',
    focus: ['field', 'me', 'event'],
    text:
      '一次连出 <b>3 张</b>、两段都是全连锁 → <b>完美连锁</b>，额外得 <b>1 个神器</b>。' +
      '<br>神器的用处很实在：起事时<b>缺 1 张牌，可以拿它顶</b>。',
    hint: '现在 4 粮、1 神器，面前区 3 张蜀·武。按下面继续。',
    btn: '然后呢',
  },
  {
    id: 'cannot',
    title: '出完牌，当回合不能起事',
    focus: ['actions', 'board', 'field'],
    text:
      '面前区 3 张蜀·武，正好够<b>徐州</b>的「武 ×3」。但规则是：<b>出过牌，这回合就不能再直接起事</b>。' +
      `想吃下它，得花 <b>${COST_LINK} 粮</b>「连锁起事」，把出牌和起事压进同一回合——这就是粮草的意义。`,
    hint: '点下面被朱红框住的「连锁起事 · 徐州 1分」。',
    expect: { type: 'link', zhou: 'z01' },
    wrong: '点「连锁起事 · 徐州」那一栏。',
  },
  {
    id: 'uprise',
    title: '参战的人，由你点',
    focus: ['field', 'actions'],
    text:
      '起事要把参战的牌<b>弃掉</b>——兵是消耗品。面前区几张、城要几张，就只勾几张，多勾是白扔。' +
      '<br>面板会实时算：<b>条件已满足 / 还差条件</b>，凑不出就按不了确认。',
    hint: '现在 3/3 已经够了，直接按「确认起事」。',
    expect: { type: 'uprise-confirm' },
  },
  {
    id: 'taken',
    title: '徐州，是你的了',
    focus: ['board', 'me', 'rival', 'event'],
    text:
      '3 张兵进弃牌堆，你 <b>+1 分</b>；中央立刻补翻一张新城——<b>平原（武 ×2 ＋ 文 ×1）</b>。' +
      '<br>记住这个交换：<b>兵会消失，城留下来</b>。',
    hint: `右上角：城 1 座、1 分。曹操也是 1 城 1 分——还差一座城才能收工。`,
    btn: '继续',
  },
  {
    id: 'refill',
    title: '回合结束，手牌补满 3 张',
    focus: ['hand'],
    text:
      '补牌发生在回合<b>结束</b>时，补到 <b>3 张</b>为止（不是回合开始摸）。' +
      '<br>你摸到三张互不相干的：<b>曹仁</b>（魏·武）、<b>荀彧</b>（魏·文）、<b>陈宫</b>（群·谋）。',
    hint: '新回合开始。先看清这 3 张能拼出哪座城，再动手。',
    btn: '第二回合',
    onEnter: () => {
      T.hand = [C.caoren, C.xunyu, C.chengong];
      T.played = false;
      T.mode = null;
      T.links = [];
      T.lastEvent = '回合结束：手牌补到 3 张（曹仁 · 荀彧 · 陈宫）';
    },
  },
  {
    id: 'plan2',
    title: '先算，再出牌',
    focus: ['board', 'hand'],
    text:
      '盯着<b>平原</b>：<b>武 ×2 ＋ 文 ×1</b>。你手上曹仁是武、荀彧是文，<b>还差 1 张武</b>；陈宫是群·谋，' +
      '汝南要 3 张群势力，1 张凑不出来——他是最该腾出去的那张。' +
      '<br>顺序也有讲究：<b>先武、后文</b>，才接得下去。',
    hint: '按下面开始这一回合：先弃牌换粮，再想办法补上缺的 1 张武。',
    btn: '开始这回合',
  },
  {
    id: 'discardbtn',
    title: '① 弃牌换粮',
    focus: ['actions', 'hand'],
    text:
      '弃 1 张手牌（或面前区的牌）换 <b>1 粮</b>。' +
      '<br>粮草是「连锁起事」的通行费，一次 2 粮——所以弃牌换粮本身就是正经行动，不是浪费。',
    hint: '点下面被朱红框住的「① 弃牌换粮」。',
    expect: { type: 'btn', act: 'discard' },
    wrong: '点「① 弃牌换粮」。',
  },
  {
    id: 'discardpick',
    title: '挑一张最没用的',
    focus: ['hand', 'actions'],
    text:
      '陈宫是<b>群·谋</b>：场上没有要谋 ×3 的城，汝南要的是 3 张群势力，他一个人顶不满。' +
      '<br>弃他最不心疼。点他选中，再按确认。',
    hint: '点<b>陈宫</b>，然后按「弃 1 张，+1 粮」。',
    expect: { type: 'discard-confirm', card: C.chengong.id },
    wrong: '先点陈宫选中，再按下面的确认。',
  },
  {
    id: 'mote',
    title: '计谋卡：不占行动',
    focus: ['motes'],
    text:
      '计谋<b>不占那一次行动</b>——弃完牌、出完兵、起完事，照样能打。' +
      '<br>这张「无中生有」：<b>+1 粮、摸 1 张武将牌</b>，等于白赚，还正好补上你缺的那张武。',
    hint: '点这张计谋卡看大图，再按「用这张计谋」。',
    expect: { type: 'mote-use' },
    onEnter: () => {
      T.motes = [M_WUZHONG];
      T.lastEvent = '手里多了 1 张计谋：无中生有';
    },
  },
  {
    id: 'chain2b1',
    title: '许褚起手',
    focus: ['field', 'hand'],
    text:
      '摸上来的是<b>许褚</b>（魏·武）——手牌正好齐了：武 ×2（许褚、曹仁）＋ 文 ×1（荀彧）。' +
      '<br>面前区是空的，所以第一张不用接，直接落。',
    hint: '点<b>许褚</b>起手。',
    expect: { type: 'card', id: C.xuchu.id },
    wrong: '先点许褚（魏·武）。',
  },
  {
    id: 'chain2b2',
    title: '全连锁，再赚 1 粮',
    focus: ['field', 'hand', 'event'],
    text:
      '曹仁同样是<b>魏·武</b>：势力、类型都对上 → <b>全连锁</b>，再 <b>+1 粮</b>。' +
      '<br>你现在的粮草：2（开局）＋1（关羽）＋1（黄忠）… 一路花下来还有 4，够两次连锁起事。',
    hint: '点<b>曹仁</b>。',
    expect: { type: 'card', id: C.caoren.id },
    wrong: '这一张接曹仁（魏·武）。',
  },
  {
    id: 'chain2b3',
    title: '半连锁：接得上，没奖励',
    focus: ['field', 'hand', 'event'],
    text:
      '最后一张<b>荀彧</b>（魏·文）：<b>势力同、类型不同 → 半连锁</b>。接得上、但<b>不给奖励</b>。' +
      '<br>半连锁也是正经连锁——它照样算面前区的兵，正好补上平原要的那 1 张文。',
    hint: '点<b>荀彧</b>收尾。',
    expect: { type: 'card', id: C.xunyu.id },
    wrong: '最后点荀彧（魏·文）。',
  },
  {
    id: 'link2',
    title: '这次没有完美连锁',
    focus: ['actions', 'field', 'event'],
    text:
      '两段连锁是「全 + 半」，所以<b>不算完美连锁</b>、不给神器。门槛是<b>两段都全</b>。' +
      '<br>但平原只要 3 张：武2 ＋ 文1，面前区正好够。花 2 粮连锁起事。',
    hint: '点「连锁起事 · 平原 1分」。',
    expect: { type: 'link', zhou: 'z05' },
    wrong: '点「连锁起事 · 平原」那一栏。',
  },
  {
    id: 'uprise2',
    title: '确认起事',
    focus: ['field', 'actions'],
    text:
      '和上一次一样：勾好参战的 3 张，确认。占下平原就是 <b>2 座城</b>——按本局规则，<b>到这里就结束</b>。',
    hint: '按「确认起事（占 平原）」。',
    expect: { type: 'uprise-confirm' },
  },
  {
    id: 'win',
    title: '两城定局，本局结束',
    focus: ['final', 'me', 'rival'],
    text:
      `你拿到第 <b>${WIN_CITIES}</b> 座州郡，本局立刻结束。` +
      '<br>结算口径：<b>州郡分值相加</b>，再加上<b>首达奖励 +3</b>（最先达到触发值的人独得）。',
    hint: '看上面的成绩单：你 2 城 2 分 + 首达 3 = 5 分，曹操 1 城 1 分。',
    btn: '那我赢了？',
  },
  {
    id: 'over',
    title: '真对局怎么结束',
    focus: ['rival'],
    text:
      `真牌桌的触发值是 <b>${TRIGGER} 座州郡</b>：有人摸到 ${TRIGGER} 座，本大轮照常打完，` +
      '<b>再加赛一整轮</b>给落后的人追分，然后按<b>分值总和</b>排名。' +
      '<br>所以别只顾抢数量——一张 3 分的城抵三张 1 分的城。',
    hint: `教学局缩成 ${WIN_CITIES} 城，是为了让你 5 分钟看到完整的一局收尾。`,
    btn: '我明白了',
  },
  {
    id: 'end',
    title: '就位吧，主公',
    text:
      '你会了：<b>出牌攒兵 → 连锁拿奖励 → 起事占城 → 补牌或换粮</b>，先到触发值、分高者胜。' +
      '<br>真牌桌上还有计谋互坑、名将收集、主公技、首达奖励，边打边学最快。',
    hint: '教学完成后会记在这台设备上，下次可以直接开桌。',
    target: null,
    onEnter: () => {
      try {
        localStorage.setItem(LS_DONE, '1');
      } catch (e) {
        /* 隐私模式里存不了，不影响玩 */
      }
    },
  },
];

function currentStep() {
  return STEPS[T.step];
}

function advance() {
  if (T.step >= STEPS.length - 1) return;
  T.step += 1;
  const s = STEPS[T.step];
  if (s && s.onEnter) s.onEnter();
  renderAll();
}

/* ---------------------------------------------------------------- 渲染总入口 */

/**
 * 把本步要动的块滚到「军师面板以上」的可视带里（只滚牌桌区，不动整页）。
 * 全亮的那几块都放得下就一起露出来；放不下就以「该按的那个」为准，
 * 至少让按钮贴在军师框上沿，别让人对着提示翻不到按钮。
 */
function scrollFocusIntoView(step) {
  const stage = document.querySelector('.zl-tut-stage');
  const coach = $('tutCoach');
  if (!stage || !coach) return;
  const keys = (step && step.focus) || [];
  const nodes = keys
    .map((k) => {
      const hit = BLOCKS.find((b) => b[0] === k);
      return hit ? document.querySelector(hit[1]) : null;
    })
    .filter((n) => n && !n.hidden);
  const call = document.querySelector('#tutActions .is-call');
  const callBox = call ? call.closest('.zl-tut-actions') || call : null;
  if (callBox && nodes.indexOf(callBox) < 0) nodes.push(callBox);
  if (!nodes.length) return;

  const bandTop = stage.getBoundingClientRect().top + 10;
  const bandBottom = coach.getBoundingClientRect().top - 10;
  const rects = nodes.map((n) => n.getBoundingClientRect());
  const top = Math.min(...rects.map((r) => r.top));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  const target = callBox || nodes[nodes.length - 1];

  if (bottom - top <= bandBottom - bandTop) {
    if (top < bandTop) stage.scrollTop -= bandTop - top;
    else if (bottom > bandBottom) stage.scrollTop += bottom - bandBottom;
    return;
  }
  const t = target.getBoundingClientRect();
  if (t.bottom > bandBottom) stage.scrollTop += t.bottom - bandBottom;
  else if (t.top < bandTop) stage.scrollTop -= bandTop - t.top;
}

/** 军师面板高度会随文案变：底部留白跟着算，别让最后一块内容被盖住 */
function syncCoachPad() {
  const stage = document.querySelector('.zl-tut-stage');
  const coach = $('tutCoach');
  if (!stage || !coach) return;
  const h = coach.getBoundingClientRect().height;
  stage.style.paddingBottom = Math.round(Math.max(140, h + 28)) + 'px';
}

function renderCoach() {
  const s = currentStep();
  if (!s) return;

  $('tutStepNo').textContent = `第 ${T.step + 1} 步 / 共 ${STEPS.length} 步`;
  const bar = $('tutProgress');
  if (bar) bar.style.width = ((T.step + 1) / STEPS.length) * 100 + '%';

  $('tutKicker').textContent = s.id === 'end' ? '教学完成' : s.id === 'win' ? '终局' : `第 ${T.step + 1} 步`;
  $('tutTitle').textContent = s.title;
  $('tutText').innerHTML = s.text;
  const hint = $('tutHint');
  hint.innerHTML = s.hint || '';
  hint.hidden = !s.hint;

  applySpotlight(s);

  const acts = $('tutCoachActs');
  acts.innerHTML = '';
  if (s.id === 'end') {
    const go = el('button', 'zl-btn zl-btn-primary', '去开一局');
    go.type = 'button';
    go.addEventListener('click', finish);
    acts.appendChild(go);
    const again = el('button', 'zl-btn', '再看一遍');
    again.type = 'button';
    again.addEventListener('click', restart);
    acts.appendChild(again);
  } else if (s.btn) {
    const b = el('button', 'zl-btn zl-btn-primary', s.btn);
    b.type = 'button';
    b.addEventListener('click', advance);
    acts.appendChild(b);
  } else {
    acts.appendChild(el('span', 'zl-tut-wait', '点上面被朱红框住的地方'));
  }

  syncCoachPad();

  // 窄屏上军师面板会盖住下半屏：把要动的块滚到面板上方，别让人照着提示找不到按钮
  if (s.id !== 'intro') scrollFocusIntoView(s);
}

function renderAll() {
  renderRival();
  renderBoard();
  renderMeHead();
  renderField();
  renderHand();
  renderMotes();
  renderEvent();
  renderFinal();
  renderActions();
  applyActionHint();
  renderCoach();
  applyActionHint(); // 高亮要盖在刚建好的按钮上（起事/连锁起事面板每步重画）
}

/* ---------------------------------------------------------------- 对外 */

function restart() {
  reset();
  renderAll();
  note('从头再来一遍');
}

function finish() {
  try {
    localStorage.setItem(LS_DONE, '1');
  } catch (e) {
    /* ignore */
  }
  location.hash = '#/';
  const inp = $('nickInput');
  if (inp) {
    setTimeout(() => inp.focus(), 120);
  }
}

export function openTutorial() {
  const scr = $('tutorial');
  if (!scr) return;
  if (!scr.hidden && T.started) return; // 已经开着，别重置进度
  scr.hidden = false;
  T.started = true;
  reset();
  renderAll();
  scr.scrollTop = 0;
}

export function closeTutorial() {
  const scr = $('tutorial');
  if (scr) scr.hidden = true;
  const zoom = $('cardZoom');
  if (zoom) zoom.hidden = true;
  // 学完之后首页入口换成「再走一遍」
  markEntry();
}

/** 首页那句「第一次来」的入口文案：学过就换成复习 */
function markEntry() {
  const b = $('tutBtn');
  if (!b) return;
  let done = false;
  try {
    done = localStorage.getItem(LS_DONE) === '1';
  } catch (e) {
    done = false;
  }
  b.classList.toggle('is-done', done);
  const t = $('tutEntryTitle');
  const s = $('tutEntrySub');
  if (done) {
    if (t) t.textContent = '再走一遍新手教学';
    if (s) s.textContent = '规则忘了？5 分钟重新过一遍，随时可以退出';
  }
}

export function initTutorial() {
  // 牌桌区滚起来时给顶边压一道影，内容滑到顶栏下面是「滚动了」而不是「被切了」
  const stage = document.querySelector('.zl-tut-stage');
  if (stage) {
    const bar = document.querySelector('.zl-tut-bar');
    stage.addEventListener(
      'scroll',
      () => {
        const on = stage.scrollTop > 4;
        stage.classList.toggle('is-scrolled', on);
        if (bar) bar.classList.toggle('is-shadowed', on);
      },
      { passive: true }
    );
  }

  window.addEventListener('resize', () => {
    const scr = $('tutorial');
    if (scr && !scr.hidden) {
      syncCoachPad();
      renderCoach();
    }
  });

  const exit = $('tutExit');
  if (exit) {
    exit.addEventListener('click', () => {
      location.hash = '#/';
    });
  }
  const again = $('tutRestart');
  if (again) again.addEventListener('click', restart);

  const entry = $('tutBtn');
  if (entry) {
    entry.addEventListener('click', () => {
      location.hash = '#/tutorial';
    });
  }
  markEntry();
}
