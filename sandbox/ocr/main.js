const ort = window.ort;
ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;

const BASE = './models/';
const ALL_PAGES = ['Page_1.jpg', 'Page_2.jpg', 'Page_3.jpg', 'Page_4.jpg'];
const qs = new URLSearchParams(location.search);
const pageParam = qs.get('page');
const LANG = qs.get('lang') || 'en';
const REC_FILE = LANG === 'en' ? 'rec_en.onnx' : 'rec.onnx';
const DET_FILE = qs.get('det') === 'int8' ? 'det_int8.onnx' : 'det.onnx';
const DICT_FILE = LANG === 'en' ? 'dict_en.json' : 'dict.json';
const PAGES = pageParam === null ? ALL_PAGES : [ALL_PAGES[Number(pageParam)] ?? ALL_PAGES[0]];
const IMG_DIR = '../../images/';

const DET_MAX_SIDE = 960;
const DET_THRESH = 0.3;
const DET_BOX_THRESH = 0.55;
const DET_UNCLIP = 1.6;
const REC_H = 48;
const REC_MAX_W = 2560;

const statEl = document.getElementById('stat');
const appEl = document.getElementById('app');

function log(msg) {
  statEl.textContent = msg;
  console.log(msg);
}

function round32(v) {
  return Math.max(32, Math.round(v / 32) * 32);
}

async function loadImages() {
  const out = [];
  for (const name of PAGES) {
    const img = new Image();
    img.src = IMG_DIR + name;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    out.push({ name, canvas: c, w: c.width, h: c.height });
  }
  return out;
}

function canvasToDetTensor(canvas) {
  const scale = Math.min(1, DET_MAX_SIDE / Math.max(canvas.width, canvas.height));
  const w = round32(canvas.width * scale);
  const h = round32(canvas.height * scale);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const src = ctx.getImageData(0, 0, w, h).data;

  const data = new Float32Array(3 * h * w);
  for (let i = 0, p = 0; i < src.length; i += 4, p++) {
    const r = src[i], g = src[i + 1], b = src[i + 2];
    data[p] = (b / 255 - 0.5) / 0.5;
    data[h * w + p] = (g / 255 - 0.5) / 0.5;
    data[2 * h * w + p] = (r / 255 - 0.5) / 0.5;
  }
  return { tensor: new ort.Tensor('float32', data, [1, 3, h, w]), w, h, scaleX: canvas.width / w, scaleY: canvas.height / h };
}

function findBoxes(prob, w, h, scaleX, scaleY) {
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) bin[i] = prob[i] > DET_THRESH ? 1 : 0;

  const seen = new Uint8Array(w * h);
  const boxes = [];
  const q = new Int32Array(w * h);

  for (let start = 0; start < w * h; start++) {
    if (!bin[start] || seen[start]) continue;
    let head = 0, tail = 0;
    q[tail++] = start;
    seen[start] = 1;
    let minX = w, maxX = 0, minY = h, maxY = 0, sum = 0, n = 0;

    while (head < tail) {
      const idx = q[head++];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sum += prob[idx];
      n++;
      if (x > 0 && bin[idx - 1] && !seen[idx - 1]) { seen[idx - 1] = 1; q[tail++] = idx - 1; }
      if (x < w - 1 && bin[idx + 1] && !seen[idx + 1]) { seen[idx + 1] = 1; q[tail++] = idx + 1; }
      if (y > 0 && bin[idx - w] && !seen[idx - w]) { seen[idx - w] = 1; q[tail++] = idx - w; }
      if (y < h - 1 && bin[idx + w] && !seen[idx + w]) { seen[idx + w] = 1; q[tail++] = idx + w; }
    }

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bw < 3 || bh < 3) continue;
    if (sum / n < DET_BOX_THRESH) continue;

    const area = bw * bh;
    const perim = 2 * (bw + bh);
    const dist = (area * (DET_UNCLIP - 1)) / Math.max(perim, 1) + 2;
    const padX = dist;
    const padY = dist;

    boxes.push({
      x0: Math.max(0, (minX - padX) * scaleX),
      y0: Math.max(0, (minY - padY) * scaleY),
      x1: Math.min(w * scaleX, (maxX + 1 + padX) * scaleX),
      y1: Math.min(h * scaleY, (maxY + 1 + padY) * scaleY),
      score: sum / n,
    });
  }

  boxes.sort((a, b) => (Math.abs(a.y0 - b.y0) < 10 ? a.x0 - b.x0 : a.y0 - b.y0));
  return boxes;
}

let DICT = null;

function recTensor(canvas, box) {
  const bw = Math.max(1, box.x1 - box.x0);
  const bh = Math.max(1, box.y1 - box.y0);
  let rw = Math.round((REC_H * bw) / bh);
  rw = Math.min(REC_MAX_W, Math.max(16, rw));

  const c = document.createElement('canvas');
  c.width = rw;
  c.height = REC_H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, box.x0, box.y0, bw, bh, 0, 0, rw, REC_H);
  const src = ctx.getImageData(0, 0, rw, REC_H).data;

  const data = new Float32Array(3 * REC_H * rw);
  for (let i = 0, p = 0; i < src.length; i += 4, p++) {
    data[p] = (src[i + 2] / 255 - 0.5) / 0.5;
    data[REC_H * rw + p] = (src[i + 1] / 255 - 0.5) / 0.5;
    data[2 * REC_H * rw + p] = (src[i] / 255 - 0.5) / 0.5;
  }
  return new ort.Tensor('float32', data, [1, 3, REC_H, rw]);
}

function decodeCtc(out, dims) {
  const T = dims[1];
  const C = dims[2];
  const data = out.data;
  let prev = -1;
  const chars = [];
  let conf = 0;
  let count = 0;

  for (let t = 0; t < T; t++) {
    let best = 0, bestV = -Infinity;
    const off = t * C;
    for (let c = 0; c < C; c++) {
      const v = data[off + c];
      if (v > bestV) { bestV = v; best = c; }
    }
    if (best !== 0 && best !== prev) {
      const ch = best === DICT.length + 1 ? ' ' : (DICT[best - 1] ?? '');
      if (ch) { chars.push(ch); conf += bestV; count++; }
    }
    prev = best;
  }
  return { text: chars.join(''), conf: count ? conf / count : 0 };
}

async function run() {
  const t0 = performance.now();
  log('loading dict…');
  DICT = await (await fetch(BASE + DICT_FILE)).json();
  log('dict ' + DICT.length + ' chars');

  log('creating sessions…');
  const det = await ort.InferenceSession.create(BASE + DET_FILE, { executionProviders: ['wasm'] });
  const rec = await ort.InferenceSession.create(BASE + REC_FILE, { executionProviders: ['wasm'] });
  const tLoad = performance.now() - t0;

  const pages = await loadImages();
  const report = [];

  for (const pg of pages) {
    const t1 = performance.now();
    log('det ' + pg.name);
    const d = canvasToDetTensor(pg.canvas);
    const detOut = await det.run({ [det.inputNames[0]]: d.tensor });
    const prob = detOut[det.outputNames[0]].data;
    const boxes = findBoxes(prob, d.w, d.h, d.scaleX, d.scaleY);
    const tDet = performance.now() - t1;

    const t2 = performance.now();
    const lines = [];
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const r = recTensor(pg.canvas, b);
      const o = await rec.run({ [rec.inputNames[0]]: r });
      const ro = o[rec.outputNames[0]];
      const res = decodeCtc(ro, ro.dims);
      if (i === 0) console.log('rec out dims ' + JSON.stringify(ro.dims) + ' max=' + Math.max(...ro.data.slice(0, 2000)).toFixed(3));
      if (res.text.trim()) lines.push({ box: b, text: res.text, conf: res.conf });
      if (i % 8 === 0) log(pg.name + ' rec ' + i + '/' + boxes.length);
    }
    const tRec = performance.now() - t2;

    report.push({ name: pg.name, boxes: boxes.length, lines, tDet, tRec, w: pg.w, h: pg.h });
    renderPage(pg, lines, `det ${(tDet / 1000).toFixed(1)}s · rec ${(tRec / 1000).toFixed(1)}s · ${lines.length} 行`);
  }

  const tTotal = performance.now() - t0;
  const allText = report.map((r) => r.lines.map((l) => l.text).join('\n')).join('\n');
  const odd = [...new Set([...allText])]
    .filter((c) => !/[0-9A-Za-z\u4e00-\u9fff]/.test(c) && c !== ' ')
    .map((c) => 'U+' + c.codePointAt(0).toString(16).padStart(4, '0') + ' ' + c)
    .join('  ');
  console.log('ODD CHARS: ' + odd);
  const summary = [
    `模型加载 ${(tLoad / 1000).toFixed(1)}s`,
    `总耗时 ${(tTotal / 1000).toFixed(1)}s`,
    ...report.map((r) => `${r.name} ${r.w}x${r.h} det ${(r.tDet / 1000).toFixed(1)}s rec ${(r.tRec / 1000).toFixed(1)}s 行数 ${r.lines.length} 平均置信 ${(r.lines.reduce((a, b) => a + b.conf, 0) / Math.max(1, r.lines.length)).toFixed(3)}`),
    `输入输出 det: ${det.inputNames}/${det.outputNames} rec: ${rec.inputNames}->${rec.outputNames}`,
  ];
  statEl.textContent = summary.join('\n');
  statEl.style.whiteSpace = 'pre';
  document.body.dataset.done = '1';
  window.__report = report;
}

function renderPage(pg, lines, meta) {
  const wrap = document.createElement('div');
  const h = document.createElement('h2');
  h.textContent = pg.name + ' · ' + meta;
  wrap.append(h);

  const row = document.createElement('div');
  row.className = 'page';

  const vis = document.createElement('div');
  vis.className = 'vis';
  const im = document.createElement('img');
  im.src = pg.canvas.toDataURL('image/jpeg', 0.7);
  vis.append(im);
  const sw = 420 / pg.w;
  for (const l of lines) {
    const b = document.createElement('div');
    b.className = 'box';
    b.style.left = l.box.x0 * sw + 'px';
    b.style.top = l.box.y0 * sw + 'px';
    b.style.width = (l.box.x1 - l.box.x0) * sw + 'px';
    b.style.height = (l.box.y1 - l.box.y0) * sw + 'px';
    vis.append(b);
  }

  const pre = document.createElement('pre');
  pre.textContent = lines.map((l) => l.text).join('\n');

  row.append(vis, pre);
  wrap.append(row);
  appEl.append(wrap);
}

run().catch((e) => {
  statEl.textContent = 'ERROR: ' + (e && e.message ? e.message : String(e));
  statEl.className = 'err';
  document.body.dataset.done = 'err';
  console.error(e);
});
