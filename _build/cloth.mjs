/**
 * 生成桌面麻布织纹：node cloth.mjs  →  写到 ../web/public/cloth.svg
 *
 * 为什么不用 CSS 渐变：纯 repeating-linear-gradient 做出来是一张「方格纸」，
 * 每根线都笔直、等距、等深。麻布的关键是每根线都不一样——弯曲、粗细、颜色、
 * 偶尔一段粗纱（竹节）。所以这里按种子逐根生成路径，线是带正弦扰动的 path，
 * 下面再压一道略偏下、更宽的暗影，看起来就像线从布面上鼓起来。
 *
 * 无缝：正弦的周期整除布片高/宽，线在 0 与 400 处的位置完全一致；横向用 400/5=80
 * 根整，纵向同理，拼起来看不出接缝。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 固定种子随机：同一个 seed 每次生成同一块布
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param {object} o
 * @param {number} o.spacing 线距（px），布片边长必须被它整除
 * @param {number} o.amp     弯曲幅度（px），越大越"手织"
 * @param {number} o.hi      线的受光强度（0–1）
 * @param {number} o.lo      缝隙的阴影强度（0–1）
 * @param {number} o.probSlub 竹节的概率
 */
export function clothSvg({
  size = 400,
  spacing = 5,
  amp = 1.15,
  hi = 0.4,
  lo = 0.17,
  shadow = 1.2,
  probSlub = 0.18,
  seed = 57,
} = {}) {
  const rnd = mulberry32(seed);
  const f = (n) => Math.round(n * 100) / 100;
  const parts = [];

  const lane = (vertical) => {
    const len = size;
    const n = Math.round(size / spacing);
    for (let i = 0; i < n; i++) {
      const base = i * spacing + (rnd() - 0.5) * spacing * 0.35;
      // 一根线由两个频率的正弦叠加，避免看起来像同一道波浪复制 80 次
      const a = amp * (0.3 + rnd() * 0.9);
      const k = 1 + Math.floor(rnd() * 3);
      const ph = rnd() * Math.PI * 2;
      const k2 = 5 + Math.floor(rnd() * 4);
      const ph2 = rnd() * Math.PI * 2;
      const a2 = a * 0.35;
      const bump = (t) =>
        base + a * Math.sin((2 * Math.PI * k * t) / len + ph) + a2 * Math.sin((2 * Math.PI * k2 * t) / len + ph2);

      // 竹节：偶尔一根特别粗，这是麻布最容易被眼睛认出来的特征
      const slub = rnd() < probSlub;
      const w = (vertical ? 1.0 : 0.9) * (0.8 + rnd() * 0.55) * (slub ? 1.7 : 1);
      const aHi = (vertical ? hi : hi * 0.8) * (0.55 + rnd() * 0.85);
      const aLo = (vertical ? lo : lo * 0.85) * (0.5 + rnd() * 0.9);

      const seg = 8;
      let dHi = '';
      let dLo = '';
      for (let s = 0; s <= seg; s++) {
        const t = (len * s) / seg;
        const p = bump(t);
        const cmd = s === 0 ? 'M' : 'L';
        if (vertical) {
          dHi += `${cmd}${f(p)} ${f(t)} `;
          dLo += `${cmd}${f(p + 1.1)} ${f(t)} `;
        } else {
          dHi += `${cmd}${f(t)} ${f(p)} `;
          dLo += `${cmd}${f(t)} ${f(p + 1.1)} `;
        }
      }
      // 线的暗影（偏下）+ 受光面 + 一根最亮的线心
      parts.push(`<path d="${dLo}" stroke="#6b4c26" stroke-opacity="${f(aLo * shadow * 0.5)}" stroke-width="${f(w + 1.2)}" fill="none"/>`);
      parts.push(`<path d="${dHi}" stroke="#fff8ea" stroke-opacity="${f(aHi)}" stroke-width="${f(w)}" fill="none"/>`);
      parts.push(`<path d="${dHi}" stroke="#ffffff" stroke-opacity="${f(aHi * 0.35)}" stroke-width="${f(w * 0.42)}" fill="none"/>`);
    }
  };

  lane(true);
  lane(false);
  return `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}' viewBox='0 0 ${size} ${size}'><g>${parts.join('')}</g></svg>`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = path.resolve(here, '../web/public/cloth.svg');
  const svg = clothSvg();
  fs.writeFileSync(out, svg);
  console.log(`cloth.svg ${(svg.length / 1024).toFixed(1)} KB → ${out}`);
}
