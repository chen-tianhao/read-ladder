/**
 * 版面推断
 * ---------------------------------------------------------------------------
 * 输入是识别出来的文本行框和预处理后的灰度图，输出按阅读顺序排列的节点：
 * 段落、标题、表格、插图（含图注）。
 *
 * 不引入版面分析模型 —— PP-DocLayoutV3 的 ONNX 权重 125 MB，与整体的
 * 十几 MB 预算不相容。这里用「文本行框补集 + 像素判据」找插图，
 * 拿不准的地方交给人工框选。
 */

import type { Block, ImageBlock } from '../blocks';
import type { Box, OcrLine } from './types';

export type PageNode =
  | { type: 'text'; text: string; heading: 0 | 1 | 2; conf: number; x?: number }
  | { type: 'table'; rows: string[][] }
  | { type: 'figure'; box: Box; caption: string };

interface Metrics {
  medianH: number;
  medianGap: number;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function metricsOf(lines: OcrLine[]): Metrics {
  const heights = lines.map((l) => l.box.y1 - l.box.y0);
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i].box.y0 - lines[i - 1].box.y1;
    if (g > 0 && g < median(heights) * 3) gaps.push(g);
  }
  return { medianH: median(heights) || 20, medianGap: median(gaps) || 8 };
}

function overlapRatio(a: Box, b: Box): number {
  const x0 = Math.max(a.x0, b.x0);
  const x1 = Math.min(a.x1, b.x1);
  if (x1 <= x0) return 0;
  return (x1 - x0) / Math.max(1, Math.min(a.x1 - a.x0, b.x1 - b.x0));
}

function area(b: Box): number {
  return Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
}

function intersect(a: Box, b: Box): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * 插图候选：先取「非背景像素」，再剔除文本行区域，最后按格子聚合。
 *
 * 不能反过来找「空白连通域」—— 行间空隙会把左右页边距和正文空白连成一片，
 * 整页空白成为一个巨大连通域，单个图标反而检不出来。
 */
export function findFigures(
  lines: OcrLine[],
  gray: HTMLCanvasElement,
  limit = 8,
  exclude: Box[] = [],
): Box[] {
  const w = gray.width;
  const h = gray.height;
  if (w < 80 || h < 80) return [];

  const ctx = gray.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  const px = ctx.getImageData(0, 0, w, h).data;

  const STEP = 2;
  const mw = Math.ceil(w / STEP);
  const mh = Math.ceil(h / STEP);
  const ink = new Uint8Array(mw * mh);
  let inkTotal = 0;

  for (let y = 0; y < mh; y++) {
    const sy = y * STEP;
    const rowOff = sy * w * 4;
    for (let x = 0; x < mw; x++) {
      const v = px[rowOff + x * STEP * 4];
      if (v < 200) {
        ink[y * mw + x] = 1;
        inkTotal++;
      }
    }
  }
  if (!inkTotal) return [];

  // 文本行占的区域不算图形；表格区域整块排除，否则网格线会被当插图
  const pad = 2;
  const blocks = [...lines.map((l) => l.box), ...exclude];
  for (const line of lines.map((l) => ({ box: l.box }))) {
    void line;
  }
  for (const raw of blocks) {
    const x0 = Math.max(0, Math.floor((raw.x0 - pad) / STEP));
    const x1 = Math.min(mw - 1, Math.ceil((raw.x1 + pad) / STEP));
    const y0 = Math.max(0, Math.floor((raw.y0 - pad) / STEP));
    const y1 = Math.min(mh - 1, Math.ceil((raw.y1 + pad) / STEP));
    for (let y = y0; y <= y1; y++) {
      const off = y * mw;
      for (let x = x0; x <= x1; x++) ink[off + x] = 0;
    }
  }

  // 格子聚合：格子边长 6 个采样点（约 12px），把相邻笔画并成一块
  const CELL = 6;
  const gw = Math.ceil(mw / CELL);
  const gh = Math.ceil(mh / CELL);
  const grid = new Uint8Array(gw * gh);
  for (let y = 0; y < mh; y++) {
    const gy = Math.floor(y / CELL);
    for (let x = 0; x < mw; x++) {
      if (ink[y * mw + x]) grid[gy * gw + Math.floor(x / CELL)] = 1;
    }
  }

  const seen = new Uint8Array(gw * gh);
  const queue = new Int32Array(gw * gh);
  const pageArea = w * h;
  const found: { box: Box; score: number }[] = [];

  for (let start = 0; start < gw * gh; start++) {
    if (!grid[start] || seen[start]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;

    let minX = gw;
    let maxX = 0;
    let minY = gh;
    let maxY = 0;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % gw;
      const y = (idx - x) / gw;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0 && grid[idx - 1] && !seen[idx - 1]) {
        seen[idx - 1] = 1;
        queue[tail++] = idx - 1;
      }
      if (x < gw - 1 && grid[idx + 1] && !seen[idx + 1]) {
        seen[idx + 1] = 1;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && grid[idx - gw] && !seen[idx - gw]) {
        seen[idx - gw] = 1;
        queue[tail++] = idx - gw;
      }
      if (y < gh - 1 && grid[idx + gw] && !seen[idx + gw]) {
        seen[idx + gw] = 1;
        queue[tail++] = idx + gw;
      }
    }

    const box: Box = {
      x0: minX * CELL * STEP,
      y0: minY * CELL * STEP,
      x1: Math.min(w, (maxX + 1) * CELL * STEP),
      y1: Math.min(h, (maxY + 1) * CELL * STEP),
    };

    const bw = box.x1 - box.x0;
    const bh = box.y1 - box.y0;
    if (bw < 40 || bh < 28) continue;

    const ratio = bw / bh;
    if (ratio < 0.1 || ratio > 10) continue;

    const areaRatio = (bw * bh) / pageArea;
    if (areaRatio < 0.0025 || areaRatio > 0.6) continue;

    // 贴页边的框多半是页边距、装订阴影或纸边
    if (box.x0 < w * 0.03 && box.x1 > w * 0.97) continue;
    if (box.x1 > w * 0.985 && bw < w * 0.12) continue;
    if (box.x0 < w * 0.015 && bw < w * 0.12) continue;
    if (box.y0 < h * 0.02 && box.y1 > h * 0.98) continue;

    // 框里塞了多个文本行的，是版面区域而不是插图
    const inside = lines.filter(
      (l) => intersect(l.box, box) / Math.max(1, area(l.box)) > 0.5,
    ).length;
    if (inside >= 3) continue;

    // 罩住「完整成句的文字」的框不是插图，多半是切在标题或正文上的假框。
    // 不能只看重叠比例：插图内部的孤立符号（如电池上的 +、开关里的 M）
    // 同样落在框内，但它们又短又低置信，不应据此否掉整张图。
    const coversText = lines.some(
      (l) =>
        l.text.trim().length >= 8 &&
        l.conf > 0.6 &&
        intersect(l.box, box) / Math.max(1, area(l.box)) > 0.7,
    );
    if (coversText) continue;

    const density = inkDensity(box, ink, mw, mh, STEP);
    // 细线框（强调框的边框）密度很低，靠这一条排掉
    if (density < 0.035) continue;

    found.push({ box, score: density * bw * bh });
  }

  found.sort((a, b) => b.score - a.score);
  return mergeBoxes(
    found.slice(0, limit * 2).map((f) => f.box),
    26,
  ).slice(0, limit);
}

/** 相邻的小块往往属于同一张插图（例如并排的两节电池），合并成一块 */
function mergeBoxes(boxes: Box[], gap: number): Box[] {
  const list = boxes.map((b) => ({ ...b }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < list.length && !changed; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const near =
          a.x0 - gap < b.x1 &&
          b.x0 - gap < a.x1 &&
          a.y0 - gap < b.y1 &&
          b.y0 - gap < a.y1;
        if (!near) continue;
        list[i] = {
          x0: Math.min(a.x0, b.x0),
          y0: Math.min(a.y0, b.y0),
          x1: Math.max(a.x1, b.x1),
          y1: Math.max(a.y1, b.y1),
        };
        list.splice(j, 1);
        changed = true;
        break;
      }
    }
  }
  return list;
}

/** 候选框内 ink 像素的占比，用于区分实心图形与边框线 */
function inkDensity(
  box: Box,
  ink: Uint8Array,
  mw: number,
  mh: number,
  step: number,
): number {
  const x0 = Math.max(0, Math.floor(box.x0 / step));
  const x1 = Math.min(mw - 1, Math.ceil(box.x1 / step));
  const y0 = Math.max(0, Math.floor(box.y0 / step));
  const y1 = Math.min(mh - 1, Math.ceil(box.y1 / step));
  if (x1 <= x0 || y1 <= y0) return 0;

  let hit = 0;
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    const off = y * mw;
    for (let x = x0; x <= x1; x++) {
      if (ink[off + x]) hit++;
      total++;
    }
  }
  return total ? hit / total : 0;
}

/** 表格：同一水平带上有多个互不重叠的框，且连续出现至少两带 */
function findTableRows(
  lines: OcrLine[],
  m: Metrics,
  skip: Set<number> = new Set(),
): Map<number, number[]> {
  const groups: number[][] = [];
  let current: number[] = [0];

  for (let i = 1; i < lines.length; i++) {
    const prev = lines[current[current.length - 1]];
    const cur = lines[i];
    const gap = cur.box.y0 - prev.box.y1;
    if (gap < m.medianH * 0.6) current.push(i);
    else {
      groups.push(current);
      current = [i];
    }
  }
  groups.push(current);

  // 只保留「一带有 ≥2 个水平分离的框」的连续组
  const rowGroups: number[][] = [];
  for (const g of groups) {
    if (g.length >= 2 && !g.every((i) => skip.has(i))) {
      const sorted = [...g].sort((a, b) => lines[a].box.x0 - lines[b].box.x0);
      let separated = true;
      for (let i = 1; i < sorted.length; i++) {
        if (lines[sorted[i]].box.x0 < lines[sorted[i - 1]].box.x1) {
          separated = false;
          break;
        }
      }
      if (separated) rowGroups.push(sorted);
    }
  }

  const result = new Map<number, number[]>();
  let run: number[][] = [];
  const flush = (): void => {
    if (run.length >= 2) {
      // 列数一致度检查，避免把并排的图注误判成表格
      const widths = new Set(run.map((r) => r.length));
      if (widths.size === 1) {
        for (const r of run) for (const idx of r) result.set(idx, r);
      }
    }
    run = [];
  };

  for (const row of rowGroups) {
    if (run.length && run[0].length !== row.length) flush();
    run.push(row);
  }
  flush();

  return result;
}

/** 图框下方、水平重叠足够的行判为该图的图注 */
function assignCaptions(lines: OcrLine[], figures: Box[], m: Metrics): Map<number, number> {
  const map = new Map<number, number>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let best = -1;
    let bestOverlap = 0.6;
    for (let f = 0; f < figures.length; f++) {
      const fb = figures[f];
      const dy = line.box.y0 - fb.y1;
      const reach = Math.max(m.medianH * 2.2, 72);
      if (dy < -4 || dy > reach) continue;
      const ov = overlapRatio(line.box, fb);
      if (ov > bestOverlap) {
        bestOverlap = ov;
        best = f;
      }
    }
    if (best >= 0) map.set(i, best);
  }
  return map;
}

/** 单页 → 有序节点 */
export function layoutPage(lines: OcrLine[], gray: HTMLCanvasElement): PageNode[] {
  const kept = lines.filter((l) => l.text.trim());
  if (!kept.length) return [];

  const m = metricsOf(kept);

  // 第一轮：先按图形像素找图，绑图注
  let figureBoxes = findFigures(kept, gray, 8, []);
  let captionOf = assignCaptions(kept, figureBoxes, m);

  // 图注行不能进表格，否则并排图注会被当成表头
  const tableMap = findTableRows(kept, m, new Set(captionOf.keys()));

  // 把表格整体的矩形算出来，插图检测要整块跳过它
  const tableBoxes: Box[] = [];
  const seenGroup = new Set<number>();
  for (const [, row] of tableMap) {
    const key = row[0];
    if (seenGroup.has(key)) continue;
    seenGroup.add(key);
    tableBoxes.push({
      x0: Math.min(...row.map((k) => kept[k].box.x0)),
      y0: Math.min(...row.map((k) => kept[k].box.y0)),
      x1: Math.max(...row.map((k) => kept[k].box.x1)),
      y1: Math.max(...row.map((k) => kept[k].box.y1)),
    });
  }

  // 第二轮：排除表格区域后重找插图，图注也跟着重绑一次
  figureBoxes = findFigures(kept, gray, 8, tableBoxes);
  captionOf = assignCaptions(kept, figureBoxes, m);

  // 落在插图内部的文本行不参与正文（图形里的符号、标签）
  const insideFigure = new Set<number>();
  for (let i = 0; i < kept.length; i++) {
    if (captionOf.has(i)) continue;
    for (const fb of figureBoxes) {
      if (intersect(kept[i].box, fb) / Math.max(1, area(kept[i].box)) > 0.5) {
        insideFigure.add(i);
        break;
      }
    }
  }

  const consumed = new Set<number>(insideFigure);
  // 图注只通过插图块输出一次，不能再进正文段落，否则会重复一遍
  for (const k of captionOf.keys()) consumed.add(k);

  const nodes: (PageNode & { y: number })[] = [];

  // 表格优先占位
  const tableRoots = new Map<number, number[]>();
  for (const [idx, row] of tableMap) {
    const root = row[0];
    if (!tableRoots.has(root)) tableRoots.set(root, row);
    if (idx !== root) consumed.add(idx);
  }
  for (const [root, row] of tableRoots) {
    if (consumed.has(root)) continue;

    const allRows: string[][] = [row.map((k) => kept[k].text.trim())];
    row.forEach((k) => consumed.add(k));
    let lastY = Math.max(...row.map((k) => kept[k].box.y1));

    // 同一表格的后续行：列数一致、纵向紧邻；整组跳过，不能逐行推进
    let cursor = row[row.length - 1] + 1;
    while (cursor < kept.length) {
      const entry = tableMap.get(cursor);
      if (!entry || entry.length !== row.length) break;
      if (kept[cursor].box.y0 - lastY > m.medianH * 1.9) break;
      allRows.push(entry.map((k) => kept[k].text.trim()));
      entry.forEach((k) => consumed.add(k));
      lastY = Math.max(lastY, ...entry.map((k) => kept[k].box.y1));
      cursor = entry[entry.length - 1] + 1;
    }

    if (allRows.length >= 2) {
      nodes.push({ type: 'table', rows: allRows, y: kept[root].box.y0 });
    } else if (row.length >= 2) {
      // 并排的两个元素（例如左右图各自的图注）要各自成段
      for (const k of row) {
        nodes.push({
          type: 'text',
          text: kept[k].text.trim(),
          heading: 0,
          conf: kept[k].conf,
          y: kept[k].box.y0,
          x: kept[k].box.x0,
        });
      }
    } else {
      nodes.push({
        type: 'text',
        text: allRows[0].filter(Boolean).join(' '),
        heading: 0,
        conf: kept[root].conf,
        y: kept[root].box.y0,
        x: kept[root].box.x0,
      });
    }
  }

  // 剩余行按阅读顺序聚段
  const remaining: number[] = [];
  for (let i = 0; i < kept.length; i++) if (!consumed.has(i)) remaining.push(i);

  let para: number[] = [];
  const flushPara = (): void => {
    if (!para.length) return;
    const parts = para.map((i) => kept[i].text.trim());
    const text = parts.join(' ').replace(/\s+/g, ' ').trim();
    const first = kept[para[0]];
    const lineH = first.box.y1 - first.box.y0;
    let heading: 0 | 1 | 2 = 0;
    // 「3. Bulb and Buzzer」这类编号标题最稳
    if (/^\d*[.、]\s*[A-Z\u4e00-\u9fff]/.test(text) && text.length < 60) heading = 2;
    // 页标题：字明显更大，且不是一句完整的话
    else if (lineH > m.medianH * 1.3 && text.length < 70 && !/[.。!？]$/.test(text)) {
      heading = 1;
    }
    const conf = para.reduce((sum, i) => sum + kept[i].conf, 0) / para.length;
    nodes.push({ type: 'text', text, heading, conf, y: first.box.y0, x: first.box.x0 });
    para = [];
  };

  for (const i of remaining) {
    if (!para.length) {
      para = [i];
      continue;
    }
    const prev = kept[para[para.length - 1]];
    const cur = kept[i];
    const gap = cur.box.y0 - prev.box.y1;
    // 并排（x 不重叠）的两行属于不同元素，比如两张图各自的图注
    const sideBySide =
      cur.box.x0 > prev.box.x1 - 4 || cur.box.x1 < prev.box.x0 + 4;
    const samePara = !sideBySide && gap < m.medianH * 0.85;
    if (samePara) para.push(i);
    else {
      flushPara();
      para = [i];
    }
  }
  flushPara();

  // 图注按所属插图挂上去，保持紧随其后
  for (let f = 0; f < figureBoxes.length; f++) {
    const captions = [...captionOf.entries()]
      .filter(([, v]) => v === f)
      .map(([k]) => k)
      .sort((a, b) => kept[a].box.y0 - kept[b].box.y0);
    const caption = captions.map((k) => kept[k].text.trim()).join(' ');
    nodes.push({ type: 'figure', box: figureBoxes[f], caption, y: figureBoxes[f].y0 });
  }

  // 同一水平线上并排的插图，按从左到右排
  const xOf = (n: (typeof nodes)[number]): number => {
    if (n.type === 'figure') return n.box.x0;
    return n.type === 'text' ? (n.x ?? 0) : 0;
  };
  nodes.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 12) return a.y - b.y;
    return xOf(a) - xOf(b);
  });
  return nodes.map((n) => {
    if (n.type === 'text') {
      return { type: 'text', text: n.text, heading: n.heading, conf: n.conf, x: n.x };
    }
    if (n.type === 'table') return { type: 'table', rows: n.rows };
    return { type: 'figure', box: n.box, caption: n.caption };
  });
}

/** 把节点转成文档块；插图由调用方异步裁切并填入 assetId */
export async function nodesToBlocks(
  nodes: PageNode[],
  makeImage: (box: Box, caption: string) => Promise<ImageBlock>,
): Promise<{ blocks: Block[]; confs: number[] }> {
  const out: Block[] = [];
  const confs: number[] = [];
  for (const node of nodes) {
    if (node.type === 'figure') {
      const img = await makeImage(node.box, node.caption);
      out.push(img);
      confs.push(1);
      if (node.caption) {
        out.push({ kind: 'text', text: node.caption, captionOf: img.assetId });
        confs.push(0.95);
      }
      continue;
    }
    if (node.type === 'table') {
      out.push({ kind: 'table', rows: node.rows });
      confs.push(1);
      continue;
    }
    if (!node.text) continue;
    if (node.heading === 0) {
      out.push({ kind: 'text', text: node.text });
    } else {
      out.push({ kind: 'heading', level: node.heading, text: node.text });
    }
    confs.push(node.conf);
  }
  return { blocks: out, confs };
}
