# 逐鹿中原 · 联机版

三国主题聚会桌游《逐鹿中原》的**网页联机版**。

- 3–6 人，浏览器打开即玩，无需安装
- 服务端权威 + SSE 实时推送
- **零依赖**：只用 Node 内置模块，不需要 `npm install`，不需要构建

> 本项目**独立**于仓库根目录的「开桌」网站，互不影响。
>
> 界面截图：[`screenshot-ol-layout.png`](screenshot-ol-layout.png)（对局中的环形牌桌）、[`screenshot-uprising.png`](screenshot-uprising.png)（起事自选参战牌）。

---

## 快速开始

需要 Node.js 18 或更高（`node -v` 检查）。

```bash
node 逐鹿中原/web/server.js
```

浏览器打开 <http://127.0.0.1:3100>。

改端口 / 让局域网可访问：

```bash
# Windows PowerShell
$env:PORT=3200; node 逐鹿中原/web/server.js
$env:HOST='0.0.0.0'; node 逐鹿中原/web/server.js

# macOS / Linux
PORT=3200 node 逐鹿中原/web/server.js
HOST=0.0.0.0 node 逐鹿中原/web/server.js
```

局域网联机：查本机 IPv4（Windows `ipconfig`），把 `http://<你的IP>:3100` 发给同一 WiFi 的朋友。

异地联机：用 Cloudflare Tunnel 或 ngrok 把 3100 端口暴露成公网地址。

---

## 怎么玩

1. 首页填昵称 → 建房（选触发值）或输入 6 位房间码加入
2. 等人齐（3–6 人），房主点「开始对局」
3. 邀请链接：`http://<host>/#/room/<房间码>`

规则详见 [说明书.md](../说明书.md)。核心三句话：

1. 每回合只做一件事：弃牌换粮 / 出牌连锁 / 起事占城
2. 连锁：同势力**或**同类型即可连（半连锁，无奖励）；同势力**+**同类型是全连锁，武 +1 粮、文/谋 各 +1 计谋卡；三张全连锁得神器
3. 有人占城数到触发值（开房时定，与人数无关）→ 本大轮打完 → **再战最后一轮（追分）** → 比分值总和

---

## 目录

```
逐鹿中原/
 说明书.md              规则书 v5.5
 计谋卡强度测试报告.md   36 张计谋平衡测试
 web/
  server.js            HTTP + SSE + 房间
  engine.js            规则引擎（纯逻辑，可单测）
  public/              前端（原生 ES module）
  tests/               测试
    engine.test.js     规则引擎用例
    server.test.js     服务端用例
    sim.js             离线 AI 对局模拟器（平衡/牌库压力）
```

## 测试

```bash
node --test 逐鹿中原/web/tests/engine.test.js 逐鹿中原/web/tests/server.test.js
```

> 注意：`node --test <目录>` 在部分 Node 版本下会把目录当模块加载而报 `MODULE_NOT_FOUND`，
> 请像上面这样显式列出两个测试文件。需要强制退出时加 `--test-force-exit`。

**当前状态**：121 个用例全绿（引擎 103 + 服务端 18），36 张计谋**逐张**都有对应用例，8 个主公技各有正反例。
浏览器实机（3 个窗口建房→开局→出牌→跨端同步）、SSE 推流、1440/1280/1080/900/390 五档布局均已实测，控制台 0 错误。

### 平衡模拟（改规则后必跑）

```bash
node tests/sim.js 4 100            # 4 人 100 局：大轮/回合/占城/饥饿度
node tests/sim.js 4 1000 --heroes  # 开启主公技，附带每个技能的胜率与发动次数
node tests/sim.js --hands          # 起手 3 张的连锁率（全连锁 vs 半连锁，静态抽样）
node tests/sim.js 4 80 --copies=2  # 武将牌堆翻倍，用来判断「是不是牌不够」
node tests/sim.js 3 80 --trigger=7 # 指定触发值扫描
```

输出里多了一段「名将收集」：`有收集的局` 是至少收到一组的局占比，下面的 `五虎 6｜五子 14｜…` 是各组在本次模拟里被收到的人次（同一组一局可能被两人各收一次）。AI 不专门凑收集，所以这组数字代表「顺着正常打法，偶然能收到多少」，不是上限。改 `COLLECTION_SCOPE` 或名单后可以直接对比。

只调 `engine.action()`，不碰网络与 UI，秒级出结果。结论汇总见 `../测试报告_牌库与节奏_v5.3.md`；主公技数值见 `../测试报告_主公技_v5.6.md`。
技能胜率的统计口径：**基线 = 1/人数**，`--heroes` 下每个技能分配约 500 人次（4 人 1000 局），±4pp 内的差异属随机波动，不能当强弱结论。

---

## 工程要点（改代码前请读）

### 引擎与界面必须同口径
计分只有一个入口 `computeScores()`，阅兵式也复用它。**不要**在别处再写一遍算分逻辑——
早期 `finishGame` 和 `view().zhouValue` 各算一套，导致「界面显示 15 分、结算 16 分」。

### 州郡被占领后要从中央移除
所以**不能再回头去 `state.board` 里查已占领的城**（查不到，会算成 0 分）。
占领时把快照存进 `p.zhousInfo[zid]`，后续一律读快照。

### 「下回合」类减益用两段式
对手施加 → 进 `pendingDebuffs` 队列；被减益者回合开始 → 激活；回合结束 → 清除。
**不能**在自己回合开始就清空，否则这类牌 100% 失效。

### 需求匹配用回溯，不用贪心
固定顺序贪心会把「本可满足」的组合判成不满足（如「魏×2+文×1」配 `[荀彧(魏文), 张辽(魏武), 许褚(魏武)]`）。
`solveRequirement` 用 `dfs` + 剪枝，`missing` 按**张数**算（供神器顶替）。

### 牌张守恒要守住
武将类 108 张、计谋类 36 张，任何时刻总数不变。
所有「取回 / 洗回 / 弃置」都要**先从一个地方移除再放进另一个地方**，否则会出现重复或凭空消失。

### 州郡难度与分值绑定（v5.2）
条件张数 = 分值 × 2 + 1：**1 分 3 张、2 分 5 张、3 分 7 张、4 分 9 张**。
每个原子必须是**具体势力**（`faction`）或**具体类型**（`any + type`），不要再用 `any`（无类型）或 `sameFaction` 这类万能条件。

改 `ZHOUS[].need` 时**必须同步改 `text`**：大图预览、起事面板、说明书表格都读这份文案。
州郡卡图（`/zhous/zNN.webp`）**已把条件直接印在卡面挂轴上**（2026-12 重制 36 张，见文末），所以改了 `need` 之后卡图要一起重渲，否则图面与引擎不一致。

### v5.3 三处改动的落点

**① 起事可自选参战牌**判定只有一份：`evaluateUprising(pool, z, opts)` → `{ok, missing, artifactsUsed, consumed, reason}`。
`previewUprising(state, seat, opts)` 把它包成「只算不判」的预演，服务端 `/api/rooms/:code/preview-uprising` 转给前端做实时提示，
`doUprising()` 用同一个函数**再算一次**才真正执行——预演和实战永远同口径，改规则只改 `evaluateUprising`。

**② 文臣链改为给计谋卡**
连锁奖励只剩两支：`wu` → `grain += 1`；`wen` / `mou` → `mo += 1`（走 `drawMo()`）。
`drawMo()` 在计谋牌堆空时会**把弃牌堆的计谋洗回来**，否则文臣链会让计谋断供。

**③ 计谋卡逐张校准**
- 额外行动统一走 `consumeAction(p)`：它维护 `p.actionsLeft`，`turnDone` 只是它的派生值。要发额外行动就 `actionsLeft += 1`，别再直接改 `turnDone`。
- 持续效果一律用「施放者座位」计时，**不要**在大轮结算里清：
  `q.revealedUntilSeat`（打草惊蛇 / 指桑骂槐）、`z.blockSeat`（空城计）在 `beginTurn()` 里「谁回到座位谁清自己的」，`endRound()` 只清 `lockedBy`。
- 隔岸观火的 `z.valueBonus` 同样**不随大轮清零**，它属于那张州郡，直到城被占走（占领时把 `value + valueBonus` 快照进 `zhousInfo`）。

### 终局有三条路，别只记「触发值」

`endRound()` 与 `doUprising()` 里一共三个收尾点：
1. `finishedRound !== null` → 有人达到触发值。**注意 v5.5 起不再是「本大轮打完即结算」**：
   - 触发时 `doUprising()` 记 `finishedRound = state.round` 并 `graceLeft = GRACE_ROUNDS(1)`；
   - `endRound()` 里若 `graceLeft > 0` → 减 1、照常进入下一大轮（追分轮）；
   - 若 `graceLeft === 0` → `finishGame()`。所以触发后要**多打一整轮**才结算；
   - 追分轮里再有人达触发值也不延长（`finishedRound === null` 守卫，只在首次触发时写入）。
2. 中央无城可翻（`state.board.length === 0`）→ 瓜分殆尽，立即结算；
3. `isDeadlocked()` → **全桌手牌 0 + 牌堆空 + 弃牌堆无武将牌 + 无人能起事**，说明局面再打一万回合也不会变，立即结算。

第 3 条是实跑 6 人局挖出来的：108 张武将牌会**全部压在 6 个人的面前区**，此时谁也摸不到牌、谁也凑不齐最后一座 4 分城，对局永远结束不了（约 1.7% 命中）。加判定后各人数终局率都是 100%。
写死循环相关的代码时，先看 `isDeadlocked()` 的口径，别在别处再判一套。

### 背景：桌面麻布（2026-12）

**为什么**：原来 `body` 用两条 `repeating-linear-gradient` 做纸纹，1px 等距正交，放大看就是一张方格纸——放在「一桌人围着州郡抢地盘」的场景里，桌面没有存在感。

**做法**：织纹本体改成一张程序生成的布片，页面只负责打光。

1. `_build/cloth.mjs` 按固定种子逐根画线：每根麻线用两个不同频率的正弦叠加做弯曲，粗细、受光、阴影各自抖动，约 18% 的线是粗一档的「竹节」；每根线下缘再压一道偏下 1.1px、更宽的暗影，线就鼓起来了。
2. 无缝：正弦周期整除 400px 布片边长，横向 400÷5＝80 根整，所以 `background-repeat` 拼起来没有接缝（这也是 `spacing` 必须整除 `size` 的原因）。
3. 页面层（`body` 的 `background-image`）只叠光：桌沿暗角 → 左上来光 → 一道折痕 → 三团洗染不均 → 麻线毛头（`feTurbulence` 高频噪点）→ 麻结（低频横向拉长的噪点）→ 布片。全部 `background-attachment:fixed`，滚动时布面不动，像桌子本身。
4. 底色 `--cloth:#e7d8ba`，比原来的 `--paper-2` 深一档，白色面板压上去才有「纸卡摊在布桌上」的层次；`theme-color` 同步改。

**调参**：改手感就改 `_build/cloth.mjs` 顶部的 `spacing / amp / hi / lo / probSlub / seed`，然后 `cd _build && node cloth.mjs`（直接覆盖 `web/public/cloth.svg`，86KB，服务端已按 `image/svg+xml` 提供）。`spacing` 变大 = 布更粗；`amp` 变大 = 更像手织；`hi/lo` 是线的明暗对比。

**别再用渐变堆织纹**：试过 10 层 `repeating-linear-gradient` 叠加，结果只会变成更密的方格纸，因为渐变做不出「每根线都不一样」。

### 面前区自动归类：按势力分段、段内 武→文→谋（2026-12）

**为什么**：面前区上限 13 张，出牌顺序由打法决定，混在一起时根本看不出「五子差谁」「虎臣还差几个」。收集本来就要凑同势力同类型，牌面却按落子顺序堆。

**做法**（`app.js`）：

1. `fieldGroups(cards)` 统一排序：势力 魏→蜀→吴→群，同势力内 武→文→谋，再按名字（`localeCompare 'zh-Hans-CN'`）；返回分段数组，段内已排好序。
2. 自己的面前区：段首那张牌加 `is-run-start`（CSS 里多留 0.62rem 左距），换势力就有个口子；张数不进卡片，写进标题 —— `9/13 张 · 魏1 蜀2 吴3 群3`（`fieldSummary()`），格子窄，标签太占宽度。
3. 对手的座位卡同理：小方块按同一顺序排，换势力加 `is-mini-card.is-group-start` 的间距。
4. 卡牌高度改成写死（54×72 / 牌多 44×60，并且 `min-height:0`）：原来只给 `min-height`，三字名（诸葛亮）会把牌撑高，一行里高低不齐，竖签和行数全乱。

**没走的路**：先试过「每段一个竖签（魏5）+ 牌跟在后面」的分组容器，看着是清楚，但每个容器要占一整行（段多则四行 260px），面前区那个格子只有 120~180px，直接被顶穿。格子太小的时候，效率比标签重要。

### 缩放 / 矮屏适配：不再把牌桌钉死在 100dvh（2026-12）

**为什么**：`.zl-screen-room` 是 `height:100dvh; overflow:hidden`，中栏四列网格也 `overflow:hidden`。浏览器缩放到 125%（1366 屏 → 视口 614~760 高）时，中栏内容 761px 塞不进去，操作面板把「我的行动」压到 156px，面前区只剩一条缝——牌被裁在格子外，还找不到滚动条。100% 下只要操作面板展开（主公技 + 四个连锁起事选项）也会这样。

**结构性改动**：

1. `index.html`：中栏拆成 `.zl-center-scroll`（州郡 + 我的行动 + 收集条，单独滚）和 `.zl-actions`（钉在底部）。操作面板再高，挤的是上面那条滚动区，按钮永远够得着。
2. `.zl-me-panel` 改 `flex:1 0 auto`（能长不能缩）+ `min-height:214px`；`.zl-cell` 不再各自内部滚动，面前区把面板顶高，**只留一条滚动条**（嵌套滚动最容易被当成「显示不全」）。手牌/计谋仍有 `max-height:150px` 上限。
3. `app.js` 的 `fitCenter()`：每次渲染量一次中栏，内容超出可视高度就给 `.zl-center` 加 `is-tight` —— 州郡牌自动收成 104px（`is-operating` 那套样式），把高度让给面前区；收得太狠（富余 >64px）就还原。同时给滚动容器加 `is-scrollable`（底边一道内阴影：下面还有，不是被裁掉）。
4. 矮视口（`@media (min-width:1081px) and (max-height:899px)`）：整页纵向滚动，顶栏与战报 `position:sticky`，不再内部硬裁。窄屏（≤1080）本来就走这条。

**顺带**：

- 连锁起事四个选项从两行改一行（`repeat(auto-fit,minmax(168px,1fr))`，窄了自动降列），`title` 里放完整条件，省 40~50px 高度。
- 最小的那一档字号整体抬了一档（`.zl-card-type` .62→.66rem、`.zl-zhou-badge` .64→.68rem 等），缩放到 80% 时不至于糊成一片。
- 名将收集条原来直接摊在麻布上，浅色小签几乎看不见，改成和操作条一样的纸面底板。
- 给牌桌里所有会滚的地方配了细麻色滚动条（`scrollbar-width:thin` + webkit 规则）。
- `[hidden]{display:none!important}`：`.zl-collect` 等块用了 `display:flex`，会盖掉 UA 的 `[hidden]`。

**验过**：1512×950 / 1366×768 / 1008×633（150%）/ 1210×760（125%）/ 390×780 五档截图，没有卡片被裁在格子外；146 例测试全过。


### 卡牌大图：点卡面放大，点旁边的空白处返回（2026-12）

**为什么**：中央州郡卡在牌桌上只有 138px 宽，计谋卡 66~78px，卡面挂轴上的条件、规则文字必然看不清——靠 hover 才浮出来的小字条只是兜底，不是读法。

**做法**（`index.html` 的 `#cardZoom` + `app.js` 的 `openCardZoom / closeCardZoom`）：

1. 州郡卡与计谋卡**整张都是按钮**，点一下 → 整张卡按 `height:min(80vh,780px)` + `aspect-ratio:2/3` 放大（900×1350 原图不裁），右侧一块深色说明面板：分值/第几计、名字、完整条件或规则、操作按钮。
2. **点卡面之外的空白处**（`.zl-zoom-stage`）或按 **Esc** 返回；点卡面本身不关。`[hidden]{display:none!important}` 保证不闪。
3. 原来的操作挪进大图：州郡 → 「以这座城起事」（带 `canUprising` 的缺牌数判断，点之前按最新 `S.view` 再校验一次城还在不在）；计谋 → 「用这张计谋」/「取消选中」。这样「想读一眼条件」不会被误当成起事。
4. 竖屏/≤880px：图在上、说明在下，整层可滚；矮横屏（≤620px 高）图占 88vh、说明在右。

**字号**：条件叠加条 `clamp(.72rem,.82vw,.86rem)`（紧凑态 .68rem），计谋卡名 `clamp(.78rem,.86vw,.92rem)`，大图说明 `clamp(.94rem,1.1vw,1.1rem)`。

**顺手**：放大镜角标从「hover 才出现」改成常显 .55（`cursor:zoom-in` 也在），不然没人知道卡能点。

**验过**：1512×950 / 1210×760(125%) / 390×780 三档，大图 507×760 与 250×374 均不裁；点空白与 Esc 都能关、点卡面不关；「起事」「用计」两条链路点完与大图关闭前行为一致；146 例测试全过。

### 新手教学：本地沙盒，不走服务端（2026-12）

**为什么不做「真对局 + 浮层」**：真对局要等 AI、要洗牌，牌一随机，提示就没法保证「点这张一定对」；AI 打一张计谋，教程就崩了。教学里所有手牌与州郡都是写死的，每一步只认一种操作，走完必然理解流程。

**文件**：`public/tutorial.js`（全部逻辑）+ `index.html` 的 `#tutorial` 骨架与首页入口条 + `style.css` 的「新手教学」段。

**做法**：

1. **一个 22 步的状态机**（`STEPS`）。每步有 `title / text / hint / focus / expect / onEnter / btn`：`focus` 是这一步要「亮」的块（`board / me / field / hand / motes / event / actions / final / rival`），`expect` 是这一步唯一接受的操作（点某张牌 / 某个按钮 / 某座城的连锁起事 / 确认起事 / 确认弃牌 / 用计谋），`onEnter` 负责这步要发生的状态变化（补牌、摸计谋卡）。
2. **聚焦：亮一块，压暗其余**。`applySpotlight()` 先给 `focus` 里的块加 `.is-tut-spot`（朱红 outline + 柔光），其余块加 `.is-tut-mute`；压暗用**整屏蒙层**（`.zl-tut-stage::before`，`position:fixed; z-index:-1`），不是给每个块贴暗底——只给 `.zl-tut-stage` 上底色的话，蒙层只有中间 860px 那一列，两侧会留白，看着像一条咖啡渍。蒙层放在内容之下、页面底色之上，所以块本身不用抬 `z-index`，也不会被 `overflow` 裁。父块（如整块「我的区域」）里只有某个子格要高亮时，父块不压暗（否则子格跟着变灰）。
3. **「该点哪个」有两级**：块级 `is-tut-spot` 告诉你「看这块」，元素级再给一圈呼吸框——手牌 `.is-hint`（其余手牌 `.is-mute` 压暗，只有「必须点这张」的步骤才压，可自选的步骤留亮）、按钮/州郡栏 `.is-call`（同组其他按钮顺带 `.is-quiet`，视线只留一条路）。
4. **复用真牌桌的组件**：`.zl-card`、`.zl-zhou-art` 卡图、`.zl-btn`、`.zl-opt`、以及 `#cardZoom` 大图。①②③ 三个行动按钮的编号与真牌桌一致，学完切过去不生疏。
5. **点错不惩罚，只解释**：`expect` 不匹配时给一句具体的话（「这一张要接关羽：他才是蜀·武」），不是「操作无效」。
6. **流程（22 步 / 约 5 分钟）**：目标与「先到 2 城」→ 认识牌桌 → 三选一 → 张飞起手（第一张不用接）→ 关羽全连锁（+1 粮）→ 黄忠完美连锁（+1 神器）→ 出完不能起事 → 连锁起事选徐州 → 参战牌自己勾 → 徐州到手 → 补满 3 张 → 先算再出（目标平原）→ 弃牌换粮（弃陈宫）→ 计谋不占行动（摸许褚）→ 许褚起手 → 曹仁全连锁 → 荀彧半连锁 → 这次没有完美连锁 → 连锁起事拿平原 → **两城定局** → 真对局的结束方式 → 完成。
7. **为什么第二局才教半连锁**：第一局全是蜀·武，全连锁太顺；第二局用「魏·武 + 魏·武 + 魏·文」凑平原（武2+文1），第二段只对势力，正好把「半连锁接得上但没奖励」和「完美连锁要两段都全」讲清楚。
8. **终局缩成 2 城**：`WIN_CITIES = 2`，`confirmUprise` 里一到 2 城就置 `T.over`，操作条 `hidden`、亮出 `#tutFinal` 成绩单（我 2 城 2 分 + 首达奖励 3 = 5 分 vs 曹操 1 城 1 分）；随后两步解释真对局是「触发值 7 座 + 加赛一轮 + 总分排名」。缩短的理由写在终点那一步里，不让人以为真规则就是 2 城。
9. **入口**：首页顶部的 `#tutBtn` 条，路由是 `#/tutorial`（`parseRoute` 新增一支）。学完写 `localStorage.zl_tutorial_done`，入口文案变「再走一遍」，不再闪动。
10. **窄屏**：≤760px 军师面板变成底部浮层，州郡改一行横滑（`flex + overflow-x:auto`）。`scrollFocusIntoView()` 把本步要动的块滚到面板上沿以上：亮的几块放得下就一起露出来，放不下就以「该按的那个」为准——否则手机上提示「按确认起事」时按钮正好藏在面板底下。

**踩过的坑**：

- `.zl-tut-inner` 的子块必须 `flex:0 0 auto`。州郡行是 `overflow-x:auto` 的滚动容器，`min-height:auto` 会算成 0，在纵向 flex 里被压成 3px（卡牌只剩一条线）。
- 横滑的卡片要 `align-items:flex-start`，否则 flex 的 `stretch` 会盖掉 `aspect-ratio:2/3`，卡高同样塌成 0。
- 军师面板是 `position:fixed`，文案一变高就会盖住底下的内容：`syncCoachPad()` 每次渲染后把 `.zl-tut-stage` 的 `padding-bottom` 设成「面板高 + 28」，别写死 200px。
- `filter`/`opacity` 压暗父块会把子块一起压（滤镜在父层合成），所以「只亮手牌」时不能压「我的区域」——先点亮再压暗，压暗前检查 `querySelector('.is-tut-spot')` 与父块是否在 focus 里。
- 教学用到的牌必须是真牌库里的：贾诩是魏·谋，当「群·谋」用会自打脸，换陈宫（群·谋）；许褚/曹仁（魏·武）、荀彧（魏·文）都在 `GENERALS` / `CIVILS` 里。

**验过**：`_build/tut-shots.mjs`（CDP 无头 Chrome，直接按 DOM 点）自动跑完 22 步，1512×900 / 1366×768 / 1210×696(125%) / 1008×580(150%) / 390×844 五档均无控制台报错、每步标题与预期一致；终局结算「我 5 分 / 曹操 1 分」；退出后首页无残留蒙层与文案切换正常；146 例测试不受影响（教学不碰引擎）。


### 州郡卡重制：36 张卡面按 v5.10 条件重画（2026-12）

**为什么**：原图包只有 24 张州郡卡（z01–z24），且卡面挂轴印的是旧条件（如官渡印「魏势力×3」，v5.10 实际要「魏势力×4 ＋ 武×3」）。界面只能靠在卡底压一条半透明「条件叠加条」兜底，既遮插画又和图面重复。

**做法**：插画与文字分离。

1. 用图像模型给 36 个州郡各生成一张**无字**水墨插画（1024×1536，米黄宣纸底、水彩渗边、四角墨点），每个州郡按地理与战事定制场景（官渡=浮桥渡口、赤壁=江上火攻、梓潼=剑门绝壁、洛阳=焚毁的故都）。
2. `_build/card.html` 是**版式模板**：宣纸底 + 双线边框 + 四角墨渍 + 左上红印章（州郡名）+ 右上圆形分值章 + 右侧墨色挂轴（需求条件）。插画只是底图，文字全部由 DOM 渲染，**永不出现错字**。
3. `_build/render.js` 用 headless Chrome 逐张截 900×1350，直接输出 webp（CDP `Page.captureScreenshot` 支持 `format:'webp'`，不需要额外的转换工具）。

**挂轴排版规则**（`_build/card.html` 末尾）：

- 势力名收成单字：`魏势力×2 → 魏×2`；类型保留全称：`武将×3`。这样一条条件只占 3–4 个字符位。
- 条件贪心装箱成列：先按每列 ≤7 字排，列数超过 3 就放宽到 9 字、再不行 11 字（洛阳 5 条条件最终 3 列）。
- 字号按「目标高度 420px ÷ 最长列字数」回推，多列时上限 52px、单列可到 76px，最短挂轴补到 300px，避免 z01 这种单条件卡挂轴太短。

**契入点**：`web/public/zhous/z01..z36.webp` 全部替换；`逐鹿中原图包/州郡卡/` 同步为 `zNN.webp` 命名，旧的 24 张 UUID 文件移入 `_旧版24张/` 留档。

**前端配套**：`.zl-zhou-reqline`（原条件叠加条）改为**悬停/聚焦才浮出**——卡面已经印了条件，常显只会遮插画；小尺寸下看不清时仍可 hover 查看。「查看」「可起事」两个角标从右上移到卡片底部居中，给卡面右上角的分值圆章让位。

**重渲**：改 `ZHOUS[].need`、卡面文案或版式后，`cd _build && node render.js all`（单张用 `node render.js 15`）。源插画在 `_gen_zhou/zNN/`，已列入 `.gitignore`。

### v5.10 改动落点：主公技平衡（张辽涨价、鲁肃加产出）

**只动了两处数值**，其余 6 个技能的成本与次数没碰：

| 技能 | 改动 | 位置 |
|---|---|---|
| 张辽·突袭 | `cost: 2 → 3` | `engine.js` 的 `HEROES` 表 |
| 鲁肃·榻上策 | 撤换后 `drawWu(state, 1)` 入手牌 | `doUseHero()` 的 `lusu` 分支 |

配套的 AI 守卫（不加会白扣粮）：`ai.js` 张辽分支 `myGrain >= cost + 1`、鲁肃分支 `myGrain >= cost`。

**为什么**：4 人局约 7000 局实测，张辽 29.1%（基线 25%，+4.1）、鲁肃 20.9%（−4.1），是 8 个技能里唯一两个超出噪声带的。调整后张辽 26.6%、鲁肃 24.0%，全部 8 个落在 23.2%–26.8%。数据见《测试报告_主公技_v5.10.md》第八章。

**注意**：张辽的 AI 发动率从 1.8 掉到 1.1 次/局（涨价后更谨慎），真人会比 AI 用得值，所以真局强度会略高于模拟值。

### v5.9 改动落点：名将收集（8 组 × 5 人）

**牌表**：`engine.js` 的 `COLLECTIONS`（8 组，每组 `need` 5 人，四势力各 2 组，40 个人名**互不重复**且全部来自 `GENERALS / CIVILS / STRATEGISTS`）。

**结算**：`settleCollections(state)` 扫所有人，凑齐就 `p.artifacts += 1` 并写 `p.collections[id] = round`（这个字段就是「本局已发过」的账本，靠它保证每组每局只发一次）。它被 `afterField()` 包住，出牌 / 起事 / 计谋 / 技能 / 结束回合之后都会跑——**新增任何会改 `p.field` 的行动，都要走 `afterField()`**，否则会漏结算。

**口径开关**：`COLLECTION_SCOPE`（`'album'` 默认 / `'field'` 严格同框）。`'album'` 用 `p.collectionSeen`（只增不减的收集册）；`'field'` 只看当前 `p.field`。实测 album 约 17–19% 的局能收到，field 不到 1%。

**视图**：`view()` 暴露 `myCollections[{id,name,short,faction,type,need,got,have,onField,total,done,reward}]`、`collectionScope`、`players[].collectionCount`。前端 `renderCollections()` 渲染 `#collectStrip`（8 个 chip，已收的标 `+1 神器`）。

**测量**：`sim.js` 的 `g.collect` + `summarize().collect`，输出「有收集的局 / 组/局 / 各组人次」。改名单或口径后跑 `node tests/sim.js 4 400` 横向对比。

### v5.8 改动落点：面前区 13 张上限 + 半连锁整条同一维度

**① 面前区上限**：常量 `FIELD_LIMIT = 13`（`engine.js` 顶部）。**所有把牌送进 `p.field` 的地方都要判容量**，现在有 4 处：

| 入口 | 处理 |
|---|---|
| `doPlayChain()` | 校验完 `willPlay` 后判 `field.length + willPlay.length > FIELD_LIMIT`，超了直接报错（不扣牌不扣粮） |
| 张辽·突袭 | `heroBlockReason()` 里加一条，`usable` / AI / 报错文案共用同一个判定 |
| 计谋 2 围魏救赵 | 夺牌前判自己面前区是否已满（否则白丢一张计谋） |
| 计谋 11 李代桃僵 | 同上 |

`view()` 暴露 `fieldLimit` / `players[].fieldFull`，前端 `#fieldHint` 显示「8/13 张」，`.is-many`（≥9 张）自动缩小卡面。

**② 腾位置的出口（必须有）**：`doDiscardForGrain()` 现在接受 `act.fieldIds`，和 `cardIds` 一起结算，每张 1 粮（刘表 2 粮）。
> 这不是可选优化：**不给出口时实测约 3% 的局会死锁**——四家全部 13/13、谁都凑不出任何一座城，手里有牌也没地方打，`isDeadlocked()` 也判不出来（因为手牌不是 0）。加了出口后 4 人 1000 局终局率回到 100%。

**③ 半连锁整条同一维度**：`doPlayChain()` 里按「强连锁」把牌切成 `segments`，每段长度 ≥3 时要求 `new Set(faction).size === 1` 或 `new Set(type).size === 1`，否则报错。两张牌不用判（能连上就必然满足）。
> AI 侧同步：`bestChain()` 的半连锁贪心现在带 `dim` 锁——第一次接了势力就只按势力接，反之亦然；`opts.room` 传面前区余量，满了直接返回 null。

**④ AI 的满区处理**：`decideTurn()` 第 3.5 步——面前区满时先弃 2 张「对中央各城最没用」的面前区牌换粮，而不是傻站着结束回合（否则会复现上面的死锁）。

**测试**：`engine.test.js` 第 21 节 + 末两条，共 9 项（12+2 越界、满 13 单张也打不出、全势力/全类型/混维度、强连锁断开、张辽满区、围魏救赵满区、弃面前区换粮、清位置后下回合能出牌）。

### v5.7 改动落点：首达奖励（+3）

- 常量 `FIRST_BONUS = 3`；触发瞬间 `doUprising()` 在写 `finishedRound` 的同一分支里写 `state.firstToTrigger = p.seat`（只写一次，靠 `finishedRound === null` 守卫）。
- 加分**只放在 `computeScores()`**：`basePoints`（州郡分）与 `bonus`（首达）分开返回，`points = basePoints + bonus`，排序与 `winnerSeats` 都用 `points`。**不要在别处给某个座位补分**，否则阅兵式和结算又会对不上。
- 认输者（`out`）不拿奖励；州郡瓜分完 / 僵局收尾时若无人达标，`firstToTrigger === null`，自然不发。
- `view()` 暴露 `firstToTrigger` / `firstBonus`，前端在玩家卡打「首达 +3」标签，结算弹窗改用 `over.scores` 展示「州郡 x + 首达奖励 y」。
- 调平衡只改这一个常量（实测见《测试报告_首达奖励_v5.7.md》）。

### v5.6 改动落点：主公技（可选规则）

**总开关**：`create({ heroes })`。不传 / `false` 时 `state.heroesOn = false`，玩家 `hero = null`，**引擎行为与 v5.5 完全一致**（这是旧测试不用改的原因）。传 `true` 随机分配不重复技能，传数组按座位指定。

**技能表**：`engine.js` 顶部的 `HEROES` 常量，每项含 `when`（`own` 自己回合 / `any` 随时 / `chain` 连锁中）、`cap`（每局次数）、`cost`（粮草）、`perRound`。加新技能只改这张表 + `doUseHero()` 里一个分支 + `heroBlockReason()` 一条判定。

**三条不变式**：
1. **不占行动** —— `doUseHero()` 里没有 `consumeAction()`。技能靠 `cap` 限量，不靠行动。
2. **不直接补起事条件** —— 造牌类技能一律带粮草成本或随机。
3. **公开** —— `view().players[i].hero` 对所有人可见，`view().heroTable` 给前端查名字。

**各技能的挂载点**：

| 技能 | 落点 |
|---|---|
| 曹操·截粮 | `doUprising()` 写 `state.lootPool = consumed.map(c=>c.id)` + `state.lootBy`；取牌从 `state.discard` 里按 id 摘，保证牌张守恒 |
| 刘表·积粮 | `doDiscardForGrain()` 里 `perCard = hero==='liubiao' ? 2 : 1`（被动），主动在 `doUseHero()` |
| 孙权·制衡 | `doUseHero()` 内限 `ids.length > 2` 直接报错 |
| 刘备·纵横 | 随机取牌时 `pool = q.hand.filter(c => c !== give)`，**必须排除刚送出的那张**，否则会「送出去又换回来」 |
| 庞统·连环 | `doPlayChain()` 里 `act.useHero === true` 才触发；**必须在扣粮扣牌之前校验**，否则会出现「牌已打、技能不成立」的脏状态；`view()` 里 `when==='chain'` 的技能 `usable` 不受回合时机影响 |
| 张辽·突袭 | 手牌 → 面前区，不 `consumeAction()` |
| 贾诩·毒士 | `p.moteShield`；`doPlayMote()` 开头检查 `state.players[t].moteShield > 0` 就消耗一层并让计谋失效（**计谋卡照样消耗**） |
| 鲁肃·榻上策 | 从 `board` 移除 → `zhouDeck.unshift()` 洗回牌底 → `pop()` 抽顶补上；顺序错了会等于「换了等于没换」 |

**AI**：`ai.js` 的 `decideHero()`，在 `decideTurn()` 里排在「能起事」之后、「出牌连锁」之前。庞统的 `useHero` 是在 `playChain` 动作里附带 `useHero: true`，不走 `useHero` 动作类型——**统计时要单独计一次**（`sim.js` 里踩过这个坑）。

**前端**：`heroGroup()` 常驻渲染在行动区；不是自己回合也保留（曹操的截粮本就是「他人起事时」响应的）。`playerCardNode()` 用 `v.heroes`（房间级）或 `v.gameView.heroesOn` 判断是否显示技能标签——注意 **room view 里字段叫 `heroes`，引擎 view 里叫 `heroesOn`**，写错就整块不显示。

**测试**：`engine.test.js` 第 19 节，16 项（每技能正例 + 次数用尽/无效目标反例 + 「不占行动」+「默认关闭」）。

### v5.5 改动落点：触发后加赛一轮

- `GRACE_ROUNDS = 1` 常量；`create()` 初始化 `graceLeft: 0`。
- `doUprising()` 触发分支：`state.graceLeft = GRACE_ROUNDS`。
- `endRound()` 触发分支：`graceLeft > 0` 减一并进下一轮，`graceLeft === 0` 才 `finishGame()`。
- `view()` 新增 `finishedRound` / `graceLeft` / `finalRound`（`finishedRound !== null && graceLeft === 0`）三个字段；前端 `roundInfo` 在 `finalRound` 时追加「｜ 最后一轮」。
- 测试见 `engine.test.js` 第 16.4 节「加赛轮（追分轮）」：结构、追分反超、第二人达触发值不延长，三条用例。

### v5.4 四处改动的落点

**① 触发值与人数解耦**
`create()` 里 `trigger: normalizeTrigger(options.trigger)`；`normalizeTrigger` 只做区间裁剪（4–24），非法落默认 `DEFAULT_TRIGGER = 7`。
`server.js` 的 `clampTrigger(raw)` 同样只裁剪区间、不再按 `minPlayers` 推默认值。前端开房表单是 `#triggerInput` 数字输入 + 快捷档位按钮，把值随 `POST /api/rooms` 一起发。

**② 连锁放宽成「同势力 或 同类型」**
`doPlayChain()` 里相邻两张：`linked = 同势力 || 同类型`；`isNatural = 同势力 && 同类型`。
- `linked && isNatural` → 全连锁，吃奖励、计入 `naturalCount`。
- `linked && !isNatural` → 半连锁（`looseCount`），零奖励、零粮草。
- `!linked` → 才需要花 2 粮强连锁。
`perfect = 3 张 && strongUsed===0 && naturalCount===2`，半连锁凑满 3 张不算完美。
AI 的 `bestChain()` 先找全连锁组、再退而求其次贪心接半连锁；前端连锁面板把每段标成「全连锁 ✓ / 半连锁（无奖励）/ 需强连锁」三态。

**③ 州郡 36 张**：`ZHOUS` 四个分值档各 9 张（1/2/3/4 分各 9），条件张数仍 = 分值 × 2 + 1。

**④ 人物 108 张**：每势力 27 = 武 13 + 文 7 + 谋 7，见 `GENERALS` / `CIVILS` / `STRATEGISTS`。
新增名录：武「乐进/于禁/李典、严颜/王平/马岱、蒋钦/陈武/潘璋、马腾/韩遂/胡车儿」；文「王朗/崔琰、许靖/秦宓、严畯/薛综、孔融/王允」；谋「钟会/董昭、黄权/李严、吕范/张温、蒯越/蒯良」。

### 布局：四列网格

`.zl-layout` 是 `left | center | right | log` 四列 + 底部 `chat` 通栏：
诸侯分坐左右，战报独占最右一列（跟牌桌等高），底部只放议事输入。
`面前区 / 手牌 / 计谋` 是三个 `.zl-cell` 方框格，靠 `border-left` 色带区分；手牌格 `flex:1 1 0` 保证永远一行 3 张不折行。

### 静态复核与实跑压测是互补的，谁也替代不了谁
- 随机压测只断言「不崩」，抓不到「界面正确但结算错误」（如终局计分恒为 0，因为 view 有兜底）。
- 静态复核抓不到「测试替身污染场面」（如测试辅助函数 `board.pop()` 把刚放入的城弹掉）。
- 改完代码**要再静态过一遍**：`cur=-1` 那个 bug 就是修完 `nextTurn` 后新引入的边界。

### 沙箱提示
本机 `pwsh` 在默认沙箱下可能以 `3221225794`（DLL 初始化失败）退出，
需要以 `danger-full-access` 重试才能运行 node 命令。

### 公网部署（三处必须注意）

1. **监听地址**：`DEFAULT_HOST = process.env.PORT ? '0.0.0.0' : '127.0.0.1'`。
   云托管注入 `PORT` 时必须绑 `0.0.0.0`，本地开发仍绑回环更安全。根目录 `package.json` 的
   `start: node server.js` 是托管识别的入口。
2. **令牌来源**：托管网关会给每个请求注入它自己的 `Authorization: Bearer sit_...`，
   把客户端的令牌顶掉。所以 `authOf()` **不能只取第一个令牌**，要按
   `Authorization → ?token= → cookie(zl_tok)` 逐个比对会话表，命中哪个用哪个；
   `/api/session` 同时下发 cookie 作为兜底。改动集中在 `tokenCandidates()`。
3. **状态在内存**：`sessions` / `rooms` 都是 `Map`，进程重启即丢。
   `/api/health` 返回的 `inst` 可以判断请求是否落到了新进程。

分享链接必须带 `?sharecode=`（网关据此下发访问 cookie，30 天有效）；只发裸域名会显示「链接不完整」。

4. **重新部署会清空登录态**：`sessions` 在内存，重新发布 = 新进程，浏览器里存的旧 token 全部失效。
   所以 `api()` 收到 401 时必须**自己恢复**：清掉本地 token、用原名字重建会话、把这一个请求重试一次
   （`app.js` 的 `retried` 参数，`/api/session` 自身除外，避免递归）。别把这个错误直接甩给用户——
   用户看到的「登录状态已失效」就是这么来的。

