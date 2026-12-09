# -*- coding: utf-8 -*-
"""
计谋卡面文字重绘：保留原插画与书法标题，只替换底部「效果说明」小字。
用法：
  python _build/mote-face.py --pilot 5 28      # 出试点图到 _build/mote_face/
  python _build/mote-face.py --all             # 全量覆盖 web/public/motes/*.webp
"""
import os
import re
import sys
import random
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MOTE_DIR = os.path.join(ROOT, 'web', 'public', 'motes')
SRC_DIR = os.path.join(ROOT, '_build', 'mote_face', 'orig')   # 原始卡面备份，重绘始终基于它
PILOT_DIR = os.path.join(ROOT, '_build', 'mote_face')
FONT_PATH = 'C:/Windows/Fonts/simhei.ttf'

# 清扫范围：整条纸条内腔（旧字最宽会顶到卷轴内侧）
FILL_X0, FILL_X1 = 76, 392
# 书写范围：比清扫窄一点，两侧留白，观感与原卡一致
WRITE_X0, WRITE_X1 = 102, 358
BAND_TOP, BAND_BOT = 624, 655
INK = (42, 36, 31)
FSIZE = 12
LINE_H = 14


def parse_motes():
    src = open(os.path.join(ROOT, 'web', 'engine.js'), encoding='utf-8').read()
    body = re.search(r'const MOTES = \[(.*?)\n\];', src, re.S).group(1)
    out = {}
    for no, name, text in re.findall(r"\{ no: (\d+), name: '([^']+)', text: '([^']+)' \}", body):
        out[int(no)] = {'name': name, 'text': text}
    return out


def text_rows(img, x0=95, x1=365, y0=575, y1=662):
    """返回 [(start,end,peak)]；peak 接近全宽的是插画/边框，其余是标题与正文"""
    px = img.convert('L').load()
    runs, inrun, start, peak = [], False, 0, 0
    for y in range(y0, y1):
        dark = sum(1 for x in range(x0, x1) if px[x, y] < 110)
        if dark > 2:
            if not inrun:
                start, inrun, peak = y, True, dark
            else:
                peak = max(peak, dark)
        else:
            if inrun:
                runs.append((start, y - 1, peak))
                inrun, peak = False, 0
    if inrun:
        runs.append((start, y1 - 1, peak))
    return [r for r in runs if r[1] - r[0] >= 5]


def paper_level(img, y0, y1):
    """纸条底色：band 内亮度的 75 分位（每张卡明暗不同，必须逐张量）"""
    px = img.convert('L').load()
    vals = sorted(px[x, y] for y in range(y0, y1 + 1) for x in range(FILL_X0, FILL_X1))
    return vals[int(len(vals) * 0.75)] if vals else 200


def fill_band(img, y0, y1, thresh=None):
    """只修补文字笔画：检测暗像素→膨胀→按行左右插值，保留纸纹与边框"""
    px = img.load()
    W = FILL_X1 - FILL_X0
    if thresh is None:
        thresh = max(105, paper_level(img, y0, y1) - 42)
    for y in range(y0, y1 + 1):
        mask = []
        for i in range(W):
            p = px[FILL_X0 + i, y]
            mask.append((p[0] + p[1] + p[2]) / 3 < thresh)
        # 纸条底边描边：暗像素连续通栏；文字行是一段段短笔画，不会连续超过半宽
        best_run, cur = 0, 0
        for v in mask:
            cur = cur + 1 if v else 0
            if cur > best_run:
                best_run = cur
        if best_run > W * 0.55:
            continue
        grown = mask[:]
        for i in range(1, W - 1):
            if mask[i]:
                grown[i - 1] = True
                grown[i + 1] = True
        for i in range(2, W - 2):
            if mask[i]:
                grown[i - 2] = True
                grown[i + 2] = True
        i = 0
        while i < W:
            if not grown[i]:
                i += 1
                continue
            j = i
            while j < W and grown[j]:
                j += 1
            left = px[FILL_X0 + i - 1, y] if i > 0 else None
            right = px[FILL_X0 + j, y] if j < W else None
            if left is None and right is None:
                for k in range(i, j):
                    px[FILL_X0 + k, y] = px[FILL_X0 + k, max(y0, y - 4)]
                i = j
                continue
            if left is None:
                left = right
            if right is None:
                right = left
            n = j - i
            for k in range(i, j):
                t = (k - i + 1) / (n + 1)
                px[FILL_X0 + k, y] = tuple(
                    int(left[c] * (1 - t) + right[c] * t) for c in range(3))
            i = j


def band_bottom(img, y0, y1):
    """从 band 顶部往下找纸条下边框（暗像素连续通栏）的第一行，返回它上面一行"""
    px = img.convert('L').load()
    W = FILL_X1 - FILL_X0
    th = max(105, paper_level(img, y0, y1) - 42)
    for y in range(y0, y1 + 1):
        best, cur = 0, 0
        for x in range(FILL_X0, FILL_X1):
            cur = cur + 1 if px[x, y] < th else 0
            if cur > best:
                best = cur
        if best > W * 0.55:
            return y - 1
    return y1


def dark_remaining(img, y0, y1, thresh=None):
    px = img.convert('L').load()
    W = FILL_X1 - FILL_X0
    if thresh is None:
        thresh = max(105, paper_level(img, y0, y1) - 34)
    n = 0
    for y in range(y0, y1 + 1):
        row = sum(1 for x in range(FILL_X0, FILL_X1) if px[x, y] < thresh)
        if row > W * 0.8:      # 纸条描边行不算残留
            continue
        n += row
    return n


NO_HEAD = '。，、；：）」』！？…%'
BREAK_AFTER = '，；。、：」）'


def wrap(text, font, max_w):
    """两行以内：优先在标点后断，并让两行宽度尽量接近；否则贪心断行后修避头尾。"""
    if font.getlength(text) <= max_w:
        return [text]
    best = None
    for i, ch in enumerate(text):
        if ch not in BREAK_AFTER:
            continue
        a, b = text[:i + 1], text[i + 1:]
        if not b or b[0] in NO_HEAD:
            continue
        wa, wb = font.getlength(a), font.getlength(b)
        if wa <= max_w and wb <= max_w:
            score = abs(wa - wb)
            if best is None or score < best[0]:
                best = (score, a, b)
    if best:
        return [best[1], best[2]]

    # 退化：按宽度贪心断，尽量在标点或括号前收尾
    soft = '，；。、：「」（'
    lines, cur = [], ''
    for ch in text:
        if font.getlength(cur + ch) <= max_w:
            cur += ch
            continue
        cut = -1
        for i in range(len(cur) - 1, max(0, len(cur) - 10), -1):
            if cur[i] in soft:
                cut = i + 1 if cur[i] in '，；。、：」）' else i
                break
        if cut > 0:
            lines.append(cur[:cut])
            cur = cur[cut:] + ch
        else:
            lines.append(cur)
            cur = ch
    if cur:
        lines.append(cur)
    # 避头尾：行首不能是标点，往前挪一个字
    for i in range(1, len(lines)):
        while lines[i] and lines[i][0] in NO_HEAD and len(lines[i - 1]) > 1:
            lines[i] = lines[i - 1][-1] + lines[i]
            lines[i - 1] = lines[i - 1][:-1]
    return lines


def redraw(no, info):
    base = SRC_DIR if os.path.isdir(SRC_DIR) else MOTE_DIR
    src = os.path.join(base, 'm%02d.webp' % no)
    img = Image.open(src).convert('RGB')
    runs = text_rows(img)
    cand = [r for r in runs if r[2] < 200]
    if cand:
        band_top = cand[0][1] + 2          # 标题最后一笔之下
    else:
        band_top = BAND_TOP
    band_top = max(band_top, 618)
    band_bot = band_bottom(img, band_top, BAND_BOT)
    fill_band(img, band_top, band_bot)
    # 旧字的标点/抗锯齿边常常在不同阈值下才显形，反复补几次直到干净
    base = paper_level(img, band_top, band_bot)
    for bias in (34, 28):
        if dark_remaining(img, band_top, band_bot) <= 8:
            break
        fill_band(img, band_top, band_bot, max(105, base - bias))
    res = dark_remaining(img, band_top, band_bot)

    draw = ImageDraw.Draw(img)
    max_w = WRITE_X1 - WRITE_X0
    size = FSIZE
    font = ImageFont.truetype(FONT_PATH, size)
    lines = wrap(info['text'], font, max_w)
    while len(lines) > 2 and size > 9:
        size -= 0.5
        font = ImageFont.truetype(FONT_PATH, size)
        lines = wrap(info['text'], font, max_w)
    if len(lines) > 1:
        # 两行必须收进纸条内腔：缩到下号字 + 紧行距
        size, lh = 11.0, 13
    else:
        lh = LINE_H
    total = lh * len(lines)
    top = BAND_TOP + max(0, (BAND_BOT - BAND_TOP - total) // 2)
    for ln in lines:
        wpx = font.getlength(ln)
        x = WRITE_X0 + (max_w - wpx) / 2
        draw.text((x, top), ln, font=font, fill=INK)
        top += lh
    return img, lines, size, (band_top, BAND_BOT), res


def main():
    motes = parse_motes()
    os.makedirs(PILOT_DIR, exist_ok=True)
    args = [a for a in sys.argv[1:]]
    allin = '--all' in args
    todo = list(range(1, 37)) if allin else ([int(a) for a in args if a.isdigit()] or [5, 28])
    print(('全量 %d 张' % len(todo)) if allin else ('试点 %s' % todo))
    for no in todo:
        img, lines, size, band, res = redraw(no, motes[no])
        if allin:
            dst = os.path.join(MOTE_DIR, 'm%02d.webp' % no)
            img.save(dst, 'WEBP', quality=93, method=6)
            print('  %02d 行%d 残%3d %s' % (no, len(lines), res, ' / '.join(lines)))
        else:
            dst = os.path.join(PILOT_DIR, 'pilot_m%02d.png' % no)
            img.save(dst)
            w, h = img.size
            img.crop((0, 545, w, h)).resize((int(w * 2.2), int((h - 545) * 2.2)), Image.LANCZOS).save(
                os.path.join(PILOT_DIR, 'pilot_m%02d_zoom.png' % no))
            print('  %02d 行%d 残%3d band%s %s' % (no, len(lines), res, band, lines))


if __name__ == '__main__':
    main()
