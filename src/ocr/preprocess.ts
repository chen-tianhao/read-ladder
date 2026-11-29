/**
 * 图像预处理
 * ---------------------------------------------------------------------------
 * 六步：解码定向 → 缩放 → 灰度 → 光照归一化 → 对比度拉伸 → 去倾斜 → 页边裁剪。
 *
 * 刻意不做二值化：样例的彩色标题与浅灰底纹共存，全局阈值会把笔画切断，
 * PP-OCR 的 det/rec 内部已有归一化，喂灰度原图效果更好。
 */

export const MAX_PIXELS = 24_000_000;
export const MAX_SIDE = 2048;

export class ImageTooLargeError extends Error {
  constructor(public readonly pixels: number) {
    super('image too large');
    this.name = 'ImageTooLargeError';
  }
}

export class ImageDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageDecodeError';
  }
}

/** 解码阶段超时：个别图片会让 createImageBitmap 一直不返回 */
const DECODE_TIMEOUT = 20000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new ImageDecodeError('decode timeout')), ms),
    ),
  ]);
}

export type PrepStep = 'decode' | 'gray' | 'light' | 'contrast' | 'skew' | 'crop';

export interface Prepared {
  /** 灰度图，只用于识别 */
  canvas: HTMLCanvasElement;
  /** 同尺寸同坐标系的彩色图，用于裁切插图 */
  color: HTMLCanvasElement;
  /** 是否发生过降采样，用于提示 */
  scaled: boolean;
}

function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export async function decodeImage(file: Blob): Promise<ImageBitmap> {
  // imageOrientation 让 iPhone 的 EXIF 旋转在解码阶段就被纠正
  try {
    return await withTimeout(
      createImageBitmap(file, { imageOrientation: 'from-image' }),
      DECODE_TIMEOUT,
    );
  } catch (err) {
    if (err instanceof ImageDecodeError) throw err;
    try {
      return await withTimeout(createImageBitmap(file), DECODE_TIMEOUT);
    } catch (err2) {
      if (err2 instanceof ImageDecodeError) throw err2;
      throw new ImageDecodeError('unsupported image');
    }
  }
}

/** 从彩色画布复制一份灰度图，彩色原图保留下来给裁图用 */
function grayCopy(color: HTMLCanvasElement): HTMLCanvasElement {
  const c = newCanvas(color.width, color.height);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return c;
  ctx.drawImage(color, 0, 0);
  const data = ctx.getImageData(0, 0, color.width, color.height);
  const px = data.data;
  for (let i = 0; i < px.length; i += 4) {
    const v = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
    px[i] = v;
    px[i + 1] = v;
    px[i + 2] = v;
  }
  ctx.putImageData(data, 0, 0);
  return c;
}

/**
 * 光照归一化：把图缩到 1/8，再放大回原尺寸作为背景估计，
 * 逐像素做除法。解决手机拍照的渐变阴影与页面弯曲造成的明暗不均。
 */
function normalizeLight(canvas: HTMLCanvasElement): void {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w < 64 || h < 64) return;

  const sw = Math.max(8, Math.round(w / 8));
  const sh = Math.max(8, Math.round(h / 8));

  const small = newCanvas(sw, sh);
  const sctx = small.getContext('2d', { willReadFrequently: true });
  if (!sctx) return;
  sctx.drawImage(canvas, 0, 0, sw, sh);

  const bg = newCanvas(w, h);
  const bctx = bg.getContext('2d', { willReadFrequently: true });
  if (!bctx) return;
  bctx.imageSmoothingEnabled = true;
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(small, 0, 0, w, h);

  const src = ctx.getImageData(0, 0, w, h);
  const bgData = bctx.getImageData(0, 0, w, h).data;
  const px = src.data;

  for (let i = 0; i < px.length; i += 4) {
    const bgv = bgData[i] || 255;
    // 除以背景把明暗拉平：白底回到 255，文字按比例变暗
    const v = Math.min(255, (px[i] * 255) / Math.max(bgv, 24));
    px[i] = v;
    px[i + 1] = v;
    px[i + 2] = v;
  }
  ctx.putImageData(src, 0, 0);
}

/** 1%–99% 分位拉伸，提升淡字对比度 */
function stretchContrast(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const img = ctx.getImageData(0, 0, w, h);
  const px = img.data;

  const hist = new Uint32Array(256);
  for (let i = 0; i < px.length; i += 4) hist[px[i]]++;

  const total = (px.length / 4) | 0;
  const lowCut = total * 0.01;
  const highCut = total * 0.99;
  let acc = 0;
  let low = 0;
  let high = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= lowCut) {
      low = v;
      break;
    }
  }
  acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= highCut) {
      high = v;
      break;
    }
  }
  if (high - low < 20) return;

  const scale = 255 / (high - low);
  for (let i = 0; i < px.length; i += 4) {
    const v = Math.max(0, Math.min(255, (px[i] - low) * scale));
    px[i] = v;
    px[i + 1] = v;
    px[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * 用小图 + 行投影锐度估算倾斜角，返回需要施加的旋转角（度）。
 * 旋转在小图上用对角线画布完成，避免裁切造成的评分失真。
 * 估算不可靠时返回 0 —— 宁可不动，也不要转错方向。
 */
function estimateSkew(canvas: HTMLCanvasElement): number {
  const w = 240;
  const h = Math.max(60, Math.round((canvas.height / canvas.width) * w));
  const probe = newCanvas(w, h);
  const pctx = probe.getContext('2d', { willReadFrequently: true });
  if (!pctx) return 0;
  pctx.drawImage(canvas, 0, 0, w, h);

  const diag = Math.ceil(Math.hypot(w, h));
  const base = newCanvas(diag, diag);
  const bctx = base.getContext('2d', { willReadFrequently: true });
  if (!bctx) return 0;
  bctx.fillStyle = '#fff';
  bctx.fillRect(0, 0, diag, diag);
  bctx.drawImage(probe, (diag - w) / 2, (diag - h) / 2);

  const tmp = newCanvas(diag, diag);
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!tctx) return 0;

  let best = 0;
  let bestScore = -1;

  for (let deg = -6; deg <= 6; deg += 1) {
    const rad = (deg * Math.PI) / 180;
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    tctx.fillStyle = '#fff';
    tctx.fillRect(0, 0, diag, diag);
    tctx.translate(diag / 2, diag / 2);
    tctx.rotate(rad);
    tctx.drawImage(base, -diag / 2, -diag / 2);

    const data = tctx.getImageData(0, 0, diag, diag).data;
    const y0 = Math.floor(diag * 0.15);
    const y1 = Math.ceil(diag * 0.85);
    const rows = new Float64Array(y1 - y0);
    for (let y = y0; y < y1; y++) {
      let sum = 0;
      const off = y * diag * 4;
      for (let x = Math.floor(diag * 0.15); x < diag * 0.85; x++) {
        sum += 255 - data[off + x * 4];
      }
      rows[y - y0] = sum;
    }

    // 行边界越锐利，相邻行的差值越大 —— 比方差更不容易被空白页骗到
    let score = 0;
    for (let i = 1; i < rows.length; i++) {
      const d = rows[i] - rows[i - 1];
      score += d * d;
    }
    if (score > bestScore) {
      bestScore = score;
      best = deg;
    }
  }

  // 打印稿的倾斜通常很小，估出来的角度太夸张多半是错的
  if (Math.abs(best) < 1.5 || Math.abs(best) > 5.5) return 0;
  return best;
}

function rotate(canvas: HTMLCanvasElement, deg: number): HTMLCanvasElement {
  if (!deg) return canvas;
  const rad = (deg * Math.PI) / 180;
  const sin = Math.abs(Math.sin(rad));
  const cos = Math.abs(Math.cos(rad));
  const w = canvas.width;
  const h = canvas.height;
  const nw = Math.round(w * cos + h * sin);
  const nh = Math.round(w * sin + h * cos);

  const out = newCanvas(nw, nh);
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, nw, nh);
  ctx.translate(nw / 2, nh / 2);
  ctx.rotate(rad);
  ctx.drawImage(canvas, -w / 2, -h / 2);
  return out;
}

/** 用行列投影找纸张边界，返回裁剪框；判断不可靠时返回 null */
function cropBoxOf(canvas: HTMLCanvasElement): { x: number; y: number; w: number; h: number } | null {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w < 64 || h < 64) return null;
  const px = ctx.getImageData(0, 0, w, h).data;

  const corner = (x: number, y: number): number => (px[(y * w + x) * 4] + 255) / 2;
  const bg = (corner(2, 2) + corner(w - 3, 2) + corner(2, h - 3) + corner(w - 3, h - 3)) / 4;

  const isInk = (v: number): boolean => Math.abs(v - bg) > 32;

  const colInk = new Uint32Array(w);
  const rowInk = new Uint32Array(h);
  for (let y = 0; y < h; y++) {
    const off = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (isInk(px[off + x * 4])) {
        colInk[x]++;
        rowInk[y]++;
      }
    }
  }

  const colMin = w * 0.004;
  const rowMin = h * 0.004;
  let x0 = 0;
  let x1 = w - 1;
  let y0 = 0;
  let y1 = h - 1;
  while (x0 < w - 1 && colInk[x0] < colMin) x0++;
  while (x1 > x0 && colInk[x1] < colMin) x1--;
  while (y0 < h - 1 && rowInk[y0] < rowMin) y0++;
  while (y1 > y0 && rowInk[y1] < rowMin) y1--;

  // 裁剪过狠说明判断失败，退回原图
  if (x1 - x0 < w * 0.3 || y1 - y0 < h * 0.3) return null;

  const pad = 6;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad);
  y1 = Math.min(h - 1, y1 + pad);

  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function cropTo(
  canvas: HTMLCanvasElement,
  box: { x: number; y: number; w: number; h: number } | null,
): HTMLCanvasElement {
  if (!box) return canvas;
  const out = newCanvas(box.w, box.h);
  const ctx = out.getContext('2d');
  if (!ctx) return canvas;
  ctx.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
  return out;
}

/** 让出主线程，进度条才有机会重绘 —— 否则整段计算期间页面是冻结的 */
const yieldToUi = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** 整页预处理，返回可直接送进识别引擎的灰度图 */
export async function prepareImage(
  file: Blob,
  onStep?: (step: PrepStep) => void,
): Promise<Prepared> {
  const step = async (name: PrepStep): Promise<void> => {
    onStep?.(name);
    await yieldToUi();
  };

  await step('decode');
  const bmp = await decodeImage(file);
  const pixels = bmp.width * bmp.height;
  if (pixels > MAX_PIXELS) {
    bmp.close();
    throw new ImageTooLargeError(pixels);
  }

  const ratio = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * ratio));
  const h = Math.max(1, Math.round(bmp.height * ratio));

  await step('gray');
  const color = newCanvas(w, h);
  const cctx = color.getContext('2d');
  if (cctx) {
    cctx.imageSmoothingEnabled = true;
    cctx.imageSmoothingQuality = 'high';
    cctx.drawImage(bmp, 0, 0, w, h);
  }
  let gray = grayCopy(color);
  bmp.close();

  await step('light');
  normalizeLight(gray);

  await step('contrast');
  stretchContrast(gray);

  await step('skew');
  const skew = estimateSkew(gray);
  // 旋转必须同时作用在两张图上，否则裁图坐标与识别坐标错位
  let colorOut = color;
  if (Math.abs(skew) >= 1.5) {
    gray = rotate(gray, skew);
    colorOut = rotate(color, skew);
  }

  await step('crop');
  const box = cropBoxOf(gray);
  gray = cropTo(gray, box);
  colorOut = cropTo(colorOut, box);

  return { canvas: gray, color: colorOut, scaled: ratio < 1 };
}
