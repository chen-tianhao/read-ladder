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

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function scaledCanvas(src: HTMLCanvasElement, factor: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * factor);
  c.height = Math.round(src.height * factor);
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
  }
  return c;
}

async function cropFigure(source: HTMLCanvasElement, box: Box, alt: string): Promise<ImageBlock> {
  const w = Math.max(1, box.x1 - box.x0);
  const h = Math.max(1, box.y1 - box.y0);
  const factor = Math.min(1, FIG_MAX_SIDE / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * factor));
  const ch = Math.max(1, Math.round(h * factor));

  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, box.x0, box.y0, w, h, 0, 0, cw, ch);
  }

  const blob = await new Promise<Blob | null>((resolve) =>
    c.toBlob((b) => resolve(b), 'image/jpeg', 0.85),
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
      if (seen < 3) {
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
    let source = prepared.canvas;

    emit(page, 'det', 0);
    let result: OcrPage = await engine.recognize(source, (stage, ratio) => {
      emit(page, stage === 'det' ? 'det' : 'rec', ratio);
    });

    // 分辨率闸门：字太小时放大重跑一次，rec 的输入宽度直接决定清晰度
    const heights = result.lines.map((l) => l.box.y1 - l.box.y0);
    const medH = median(heights);
    if (medH > 0 && medH < 24) {
      const bigger = scaledCanvas(source, 1.5);
      const retry = await engine.recognize(bigger, (stage, ratio) => {
        emit(page, stage === 'det' ? 'det' : 'rec', ratio);
      });
      if (retry.lines.length >= result.lines.length) {
        result = retry;
        source = bigger;
      }
    }

    emit(page, 'layout', 0);
    const nodes: PageNode[] = layoutPage(result.lines, source);

    figures += nodes.filter((n) => n.type === 'figure').length;

    emit(page, 'crop', 0);
    const pageResult = await nodesToBlocks(nodes, (box, caption) =>
      cropFigure(source, box, caption),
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
