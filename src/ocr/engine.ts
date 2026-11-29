/**
 * OCR 引擎
 * ---------------------------------------------------------------------------
 * PP-OCRv5 mobile 的 det + rec，经 onnxruntime-web 的 wasm 后端运行。
 * 全部在浏览器内完成，不上传任何图像。
 *
 * 两个参数在阶段 0 实测后定死，改动前先看 docs/stage0-report.md：
 *   - det 外扩量按 area × (ratio − 1) / perimeter 计算，不是按宽度
 *   - 识别输入宽度上限 2560，压到 960 会把单词间空格挤没
 */

import { MODEL_BASE, type Box, type OcrLine, type OcrPage, type OcrProgress } from './types';

interface OrtTensor {
  data: Float32Array;
  dims: number[];
}

interface OrtSession {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
}

interface OrtApi {
  env: { wasm: { numThreads: number; simd: boolean; wasmPaths: string | Record<string, string> } };
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => OrtTensor;
  InferenceSession: {
    create(path: string, opts?: Record<string, unknown>): Promise<OrtSession>;
  };
}

const DET_MAX_SIDE = 960;
const DET_THRESH = 0.3;
const DET_BOX_THRESH = 0.55;
const DET_UNCLIP = 1.6;
const REC_H = 48;
const REC_MAX_W = 2560;

let ortPromise: Promise<OrtApi> | null = null;

function loadOrt(): Promise<OrtApi> {
  if (!ortPromise) {
    ortPromise = import('ort-wasm').then((mod) => {
      const ort = ((mod as { default?: unknown }).default ?? mod) as unknown as OrtApi;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.simd = true;
      // 字符串形式让 ort 同时从该目录取 .mjs 胶水与 .wasm
      ort.env.wasm.wasmPaths = new URL('ort/', document.baseURI).href;
      return ort;
    });
  }
  return ortPromise;
}

/** 识别裁切用的外扩框：按面积比例外扩，和 PaddleOCR 的 unclip 等价 */
function expandBox(box: Box, w: number, h: number): Box {
  const bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  const area = bw * bh;
  const perim = 2 * (bw + bh);
  const dist = (area * (DET_UNCLIP - 1)) / Math.max(perim, 1) + 2;
  return {
    x0: Math.max(0, box.x0 - dist),
    y0: Math.max(0, box.y0 - dist),
    x1: Math.min(w, box.x1 + dist),
    y1: Math.min(h, box.y1 + dist),
  };
}

function round32(v: number): number {
  return Math.max(32, Math.round(v / 32) * 32);
}

function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export class OcrEngine {
  private constructor(
    private readonly ort: OrtApi,
    private readonly det: OrtSession,
    private readonly rec: OrtSession,
    private readonly dict: string[],
  ) {}

  static async create(onProgress: OcrProgress): Promise<OcrEngine> {
    const ort = await loadOrt();
    onProgress('model', 0.2);

    const base = new URL(MODEL_BASE, document.baseURI).href;
    const dict = (await (await fetch(base + 'dict.json')).json()) as string[];
    onProgress('model', 0.4);

    const det = await ort.InferenceSession.create(base + 'det.onnx', {
      executionProviders: ['wasm'],
    });
    onProgress('model', 0.7);

    const rec = await ort.InferenceSession.create(base + 'rec.onnx', {
      executionProviders: ['wasm'],
    });
    onProgress('model', 1);

    return new OcrEngine(ort, det, rec, dict);
  }

  /** 逐行识别整页，返回文本行、坐标与置信度 */
  async recognize(canvas: HTMLCanvasElement, onProgress: OcrProgress): Promise<OcrPage> {
    const boxes = await this.detect(canvas);
    onProgress('det', 1);

    const lines: OcrLine[] = [];
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      const text = await this.readLine(canvas, box);
      if (text.text.trim()) lines.push({ box, ...text });
      onProgress('rec', (i + 1) / Math.max(1, boxes.length));
      // 每两行让出一次，避免长页面把主线程完全占住
      if ((i & 1) === 1) await new Promise((r) => setTimeout(r, 0));
    }

    return { width: canvas.width, height: canvas.height, lines };
  }

  private async detect(canvas: HTMLCanvasElement): Promise<Box[]> {
    const scale = Math.min(1, DET_MAX_SIDE / Math.max(canvas.width, canvas.height));
    const w = round32(canvas.width * scale);
    const h = round32(canvas.height * scale);

    const small = newCanvas(w, h);
    const ctx = small.getContext('2d', { willReadFrequently: true });
    if (!ctx) return [];
    ctx.drawImage(canvas, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;

    // BGR + (x/255 − 0.5) / 0.5
    const data = new Float32Array(3 * h * w);
    for (let i = 0, p = 0; i < px.length; i += 4, p++) {
      data[p] = (px[i + 2] / 255 - 0.5) / 0.5;
      data[h * w + p] = (px[i + 1] / 255 - 0.5) / 0.5;
      data[2 * h * w + p] = (px[i] / 255 - 0.5) / 0.5;
    }

    const out = await this.det.run({
      [this.det.inputNames[0]]: new this.ort.Tensor('float32', data, [1, 3, h, w]),
    });
    const prob = Array.from(out[this.det.outputNames[0]].data);

    return this.toBoxes(prob, w, h, canvas.width / w, canvas.height / h);
  }

  /** 二值化 → 连通域 → 外接矩形 → unclip，按阅读顺序排序 */
  private toBoxes(
    prob: number[],
    w: number,
    h: number,
    scaleX: number,
    scaleY: number,
  ): Box[] {
    const bin = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) bin[i] = prob[i] > DET_THRESH ? 1 : 0;

    const seen = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    const boxes: (Box & { score: number })[] = [];

    for (let start = 0; start < w * h; start++) {
      if (!bin[start] || seen[start]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      seen[start] = 1;

      let minX = w;
      let maxX = 0;
      let minY = h;
      let maxY = 0;
      let sum = 0;
      let count = 0;

      while (head < tail) {
        const idx = queue[head++];
        const x = idx % w;
        const y = (idx - x) / w;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sum += prob[idx];
        count++;

        if (x > 0 && bin[idx - 1] && !seen[idx - 1]) {
          seen[idx - 1] = 1;
          queue[tail++] = idx - 1;
        }
        if (x < w - 1 && bin[idx + 1] && !seen[idx + 1]) {
          seen[idx + 1] = 1;
          queue[tail++] = idx + 1;
        }
        if (y > 0 && bin[idx - w] && !seen[idx - w]) {
          seen[idx - w] = 1;
          queue[tail++] = idx - w;
        }
        if (y < h - 1 && bin[idx + w] && !seen[idx + w]) {
          seen[idx + w] = 1;
          queue[tail++] = idx + w;
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < 3 || bh < 3) continue;
      const score = sum / count;
      if (score < DET_BOX_THRESH) continue;

      // 这里返回的是紧致框：版面推断要靠真实的框与间距判断段落和标题。
      // 外扩只发生在识别裁切时，见 expandBox。
      boxes.push({
        x0: minX * scaleX,
        y0: minY * scaleY,
        x1: (maxX + 1) * scaleX,
        y1: (maxY + 1) * scaleY,
        score,
      });
    }

    boxes.sort((a, b) => (Math.abs(a.y0 - b.y0) < 12 ? a.x0 - b.x0 : a.y0 - b.y0));
    return boxes.map(({ x0, y0, x1, y1 }) => ({ x0, y0, x1, y1 }));
  }

  private async readLine(
    canvas: HTMLCanvasElement,
    tight: Box,
  ): Promise<{ text: string; conf: number }> {
    const box = expandBox(tight, canvas.width, canvas.height);
    const bw = Math.max(1, box.x1 - box.x0);
    const bh = Math.max(1, box.y1 - box.y0);
    const rw = Math.min(REC_MAX_W, Math.max(16, Math.round((REC_H * bw) / bh)));

    const crop = newCanvas(rw, REC_H);
    const ctx = crop.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { text: '', conf: 0 };
    ctx.drawImage(canvas, box.x0, box.y0, bw, bh, 0, 0, rw, REC_H);
    const px = ctx.getImageData(0, 0, rw, REC_H).data;

    const data = new Float32Array(3 * REC_H * rw);
    for (let i = 0, p = 0; i < px.length; i += 4, p++) {
      data[p] = (px[i + 2] / 255 - 0.5) / 0.5;
      data[REC_H * rw + p] = (px[i + 1] / 255 - 0.5) / 0.5;
      data[2 * REC_H * rw + p] = (px[i] / 255 - 0.5) / 0.5;
    }

    const out = await this.rec.run({
      [this.rec.inputNames[0]]: new this.ort.Tensor('float32', data, [1, 3, REC_H, rw]),
    });
    const tensor = out[this.rec.outputNames[0]];
    return this.decodeCtc(tensor.data, tensor.dims);
  }

  /** 贪心 CTC：逐帧取最大，合并重复，去掉 blank */
  private decodeCtc(data: Float32Array, dims: number[]): { text: string; conf: number } {
    const steps = dims[1];
    const classes = dims[2];
    const spaceIndex = this.dict.length + 1;

    let prev = -1;
    let conf = 0;
    let count = 0;
    const chars: string[] = [];

    for (let t = 0; t < steps; t++) {
      let best = 0;
      let bestV = -Infinity;
      const off = t * classes;
      for (let c = 0; c < classes; c++) {
        const v = data[off + c];
        if (v > bestV) {
          bestV = v;
          best = c;
        }
      }
      if (best !== 0 && best !== prev) {
        const ch = best === spaceIndex ? ' ' : (this.dict[best - 1] ?? '');
        if (ch) {
          chars.push(ch);
          conf += bestV;
          count++;
        }
      }
      prev = best;
    }

    return { text: chars.join(''), conf: count ? conf / count : 0 };
  }
}
