'use strict';
/**
 * hero-balance 的并行版：开 K 个进程各跑一份 hero-balance --json，然后**按局数合并**（不是平均百分比）。
 * 单进程 2100 样本的标准误约 ±1.6pp，8 进程合并把标准误压到 ~0.6pp，
 * 才够判断「8 个技能胜率差距 ≤ 3pp」这种量级。
 *
 * 用法：
 *   node _build/hero-batch.js --workers=8 --games=40 --cost=cao:1,liubiao:1,...
 *   node _build/hero-batch.js --workers=8 --games=40 --seats=4 --json
 */

const { spawn } = require('child_process');
const path = require('path');

const argv = process.argv.slice(2);
const numArg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? Number(hit.split('=')[1]) : dflt;
};
const strArg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.split('=')[1] : dflt;
};

const WORKERS = Math.max(1, numArg('workers', 8));
const GAMES = numArg('games', 40);
const SEATS = numArg('seats', 4);
const TRIGGER = numArg('trigger', 9);
const CAP = numArg('cap', 5);
const COST = strArg('cost', '');
const AS_JSON = argv.includes('--json');

const SCRIPT = path.join(__dirname, 'hero-balance.js');
const args = [SCRIPT, '--json', '--games=' + GAMES, '--seats=' + SEATS, '--trigger=' + TRIGGER, '--cap=' + CAP];
if (COST) args.push('--cost=' + COST);

const runOne = () => new Promise((resolve, reject) => {
  const cp = spawn(process.execPath, args, { cwd: path.join(__dirname, '..') });
  let out = '';
  let err = '';
  cp.stdout.on('data', (d) => { out += d; });
  cp.stderr.on('data', (d) => { err += d; });
  cp.on('close', (code) => {
    if (code !== 0) return reject(new Error('worker exit ' + code + ': ' + err.slice(0, 400)));
    try { resolve(JSON.parse(out)); } catch (e) { reject(new Error('bad json: ' + out.slice(0, 200))); }
  });
});

(async () => {
  const t0 = Date.now();
  const parts = await Promise.all(Array.from({ length: WORKERS }, () => runOne()));

  const pool = {};
  let games = 0;
  let over = 0;
  let turns = 0;
  parts.forEach((p) => {
    games += p.games;
    over += p.games * p.overRate;
    turns += p.games * p.avgTurns;
    p.rows.forEach((r) => {
      if (!pool[r.id]) pool[r.id] = { id: r.id, name: r.name, cost: r.cost, wins: 0, games: 0, uses: 0, turnsW: 0 };
      const s = pool[r.id];
      s.wins += r.wins;
      s.games += r.games;
      s.uses += r.usesPerGame * r.games;
      s.name = r.name;
      s.cost = r.cost;
    });
  });

  const baseline = 1 / SEATS;
  const rows = Object.values(pool).map((s) => {
    const rate = s.wins / s.games;
    const se = Math.sqrt(rate * (1 - rate) / s.games);
    return {
      id: s.id, name: s.name, cost: s.cost, games: s.games,
      wins: s.wins, rate, dev: (rate - baseline) * 100, se: se * 100,
      usesPerGame: s.uses / s.games,
    };
  }).sort((a, b) => b.rate - a.rate);

  const spread = (rows[0].rate - rows[rows.length - 1].rate) * 100;
  const seAvg = rows.reduce((a, r) => a + r.se, 0) / rows.length;
  const result = {
    seats: SEATS, games, trigger: TRIGGER, cap: CAP, workers: WORKERS,
    perWorkerGames: GAMES,
    overRate: over / games, avgTurns: turns / games,
    baseline: baseline * 100, spread, seAvg, rows,
    seconds: Math.round((Date.now() - t0) / 1000),
  };

  if (AS_JSON) {
    console.log(JSON.stringify(result, null, 1));
    return;
  }
  console.log(`\n【主公技胜率 · 并行】${SEATS} 人局 · 每局 ${CAP} 次 · 触发值 ${TRIGGER}`);
  console.log(`${WORKERS} 进程 × ${GAMES} 局/组合 = ${games} 局（${result.seconds}s）｜终局率 ${(result.overRate * 100).toFixed(1)}%｜基线 ${(baseline * 100).toFixed(1)}%`);
  console.log(`每个技能样本 ≈ ${rows[0].games}，单人标准误 ±${seAvg.toFixed(2)}pp\n`);
  console.log('  技能            粮耗  样本   胜率     偏离     发动/局');
  rows.forEach((r) => {
    const w = [...r.name].reduce((a, ch) => a + (/[\u4e00-\u9fa5]/.test(ch) ? 2 : 1), 0);
    console.log('  ' + r.name + ' '.repeat(Math.max(1, 16 - w)) + String(r.cost).padEnd(5)
      + String(r.games).padEnd(7) + ((r.rate * 100).toFixed(1) + '%').padEnd(9)
      + (((r.dev >= 0 ? '+' : '') + r.dev.toFixed(1) + 'pp')).padEnd(9)
      + r.usesPerGame.toFixed(1));
  });
  console.log(`\n  最高 ${(rows[0].rate * 100).toFixed(1)}%（${rows[0].name}）  最低 ${(rows[rows.length - 1].rate * 100).toFixed(1)}%（${rows[rows.length - 1].name}）`);
  console.log(`  差距 ${spread.toFixed(1)}pp（目标 ≤ 3.0；当前标准误 ±${seAvg.toFixed(2)}pp）`);
})().catch((e) => {
  console.error('批量跑失败：', e.message);
  process.exit(1);
});
