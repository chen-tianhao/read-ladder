/**
 * 识别流程编排
 * ---------------------------------------------------------------------------
 * 文件 → 预处理 → 识别 → 版面推断 → 裁切插图 → 块序列。
 * 全部在本地完成，不上传任何图像。
 */

import { newAssetId, type Block, type CustomDoc, type ImageBlock } from '../blocks';
import { putAsset } from '../assets';
import type { Box, OcrPage } from './types';
import { OcrEngine } from './engine';
import { layoutPage, nodesToBlocks, type PageNode } from './layout';
import { ImageDecodeError, ImageTooLargeError, prepareImage } from './preprocess';

export interface FlowProgress {
  /** 当前第几页，从 1 开始 */
  page: number;
  total: number;
  stage: 'model' | 'prepare' | 'det' | 'rec' | 'layout' | 'crop';
  /** 当前页内的进度 0–1 */
  ratio: number;
}

export interface FlowResult {
  doc: CustomDoc;
  /** 识别为空白的页码 */
  warnings: string[];
  /** 置信度偏低的块下标，用于校对时标黄 */
  lowConf: number[];
  figures: number;
}

const FIG_MAX_SIDE = 1200;

/** 裁出的图再按内容边界收紧一次，去掉四周多余空白 */
function trimCanvas(canvas: HTMLCanvasElement, pad = 8): HTMLCanvasElement {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w < 8 || h < 8) return canvas;
  const px = ctx.getImageData(0, 0, w, h).data;

  // 以四角均值作为背景色
  const at = (x: number, y: number): number => (px[(y * w + x) * 4] + px[(y * w + x) * 4 + 1] + px[(y * w + x) * 4 + 2]) / 3;
  const bg = (at(0, 0) + at(w - 1, 0) + at(0, h - 1) + at(w - 1, h - 1)) / 4;
  const near = 26;

  let x0 = w;
  let y0 = h;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < h; y++) {
    const off = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = off + x * 4;
      const v = (px[i] + px[i + 1] + px[i + 2]) / 3;
      if (Math.abs(v - bg) > near) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }

  if (x1 <= x0 || y1 <= y0) return canvas;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad);
  y1 = Math.min(h - 1, y1 + pad);

  // 收紧幅度不足 4% 就不折腾了
  if ((x1 - x0) > w * 0.96 && (y1 - y0) > h * 0.96) return canvas;

  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  const octx = out.getContext('2d');
  if (octx) octx.drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

async function cropFigure(source: HTMLCanvasElement, box: Box, alt: string): Promise<ImageBlock> {
  const w = Math.max(1, box.x1 - box.x0);
  const h = Math.max(1, box.y1 - box.y0);
  const factor = Math.min(1, FIG_MAX_SIDE / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * factor));
  const ch = Math.max(1, Math.round(h * factor));

  const raw = document.createElement('canvas');
  raw.width = cw;
  raw.height = ch;
  const ctx = raw.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, box.x0, box.y0, w, h, 0, 0, cw, ch);
  }

  const c = trimCanvas(raw);
  const blob = await new Promise<Blob | null>((resolve) =>
    c.toBlob((b) => resolve(b), 'image/jpeg', 0.88),
  );

  const assetId = newAssetId();
  if (blob) await putAsset(assetId, blob);

  return { kind: 'image', assetId, w: cw, h: ch, alt };
}

const SKIP_BLOCK = /^[（(]?\s*(name|date|class|grade|score|student)\s*[:：]/i;

/** 页首的表单行与横线填空白，识别出来只是噪声。同步过滤置信度数组 */
function dropFormLines(
  blocks: Block[],
  confs: number[],
): { blocks: Block[]; confs: number[] } {
  const keptBlocks: Block[] = [];
  const keptConfs: number[] = [];
  let seen = 0;

  blocks.forEach((b, i) => {
    let keep = true;
    if (b.kind === 'text' || b.kind === 'heading') {
      if (seen < 5) {
        seen++;
        const t = b.text.trim();
        if (!t) keep = false;
        else if (/_{3,}/.test(t)) keep = false;
        else if (SKIP_BLOCK.test(t) && t.length < 40) keep = false;
      }
    }
    if (keep) {
      keptBlocks.push(b);
      keptConfs.push(confs[i] ?? 1);
    }
  });

  return { blocks: keptBlocks, confs: keptConfs };
}

/** 各阶段在单页进度里占的区间，保证进度条单调递增 */
const SPAN: Record<FlowProgress['stage'], [number, number]> = {
  model: [0, 0.15],
  prepare: [0.15, 0.35],
  det: [0.35, 0.45],
  rec: [0.45, 0.92],
  layout: [0.92, 0.96],
  crop: [0.96, 1],
};

export async function recognizeFiles(
  files: File[],
  onProgress: (p: FlowProgress) => void,
): Promise<FlowResult> {
  const emit = (page: number, stage: FlowProgress['stage'], ratio: number): void => {
    const [from, to] = SPAN[stage];
    onProgress({ page, total: files.length, stage, ratio: from + (to - from) * Math.min(1, ratio) });
  };

  emit(1, 'model', 0);
  const engine = await OcrEngine.create((_stage, ratio) => emit(1, 'model', ratio));

  const warnings: string[] = [];
  const lowConf: number[] = [];
  const blocks: Block[] = [];
  let figures = 0;

  for (let i = 0; i < files.length; i++) {
    const page = i + 1;
    try {
      await processPage(page);
    } catch (err) {
      // 单页失败只跳过这一页，前面已经成功的页面不能作废
      if (err instanceof ImageTooLargeError || err instanceof ImageDecodeError) {
        warnings.push(String(page));
        continue;
      }
      throw err;
    }
  }

  async function processPage(page: number): Promise<void> {
    const i = page - 1;
    emit(page, 'prepare', 0);

    const prepared = await prepareImage(files[i], (step) => {
      const at = {
        decode: 0.1,
        gray: 0.25,
        light: 0.4,
        contrast: 0.55,
        skew: 0.7,
        crop: 0.9,
      }[step];
      emit(page, 'prepare', at);
    });
    const source = prepared.canvas;
    // 识别用灰度，裁图用彩色：两者同尺寸同坐标系
    const colorSource = prepared.color;

    emit(page, 'det', 0);
    const result: OcrPage = await engine.recognize(source, (stage, ratio) => {
      emit(page, stage === 'det' ? 'det' : 'rec', ratio);
    });

    emit(page, 'layout', 0);
    const nodes: PageNode[] = layoutPage(result.lines, source);

    figures += nodes.filter((n) => n.type === 'figure').length;

    emit(page, 'crop', 0);
    const pageResult = await nodesToBlocks(nodes, (box, caption) =>
      cropFigure(colorSource, box, caption),
    );

    if (!pageResult.blocks.length) warnings.push(String(page));

    const kept = dropFormLines(pageResult.blocks, pageResult.confs);
    const base = blocks.length;
    kept.confs.forEach((conf, k) => {
      if (conf < 0.85) lowConf.push(base + k);
    });
    blocks.push(...kept.blocks);
  }

  return {
    doc: { blocks, createdAt: Date.now() },
    warnings,
    lowConf,
    figures,
  };
}
