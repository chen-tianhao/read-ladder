import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9337;
const profile = mkdtempSync(path.join(tmpdir(), 'rl-lay-'));
const PAGE = process.argv[2] || 'Page_1.jpg';

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function target() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const p = list.find((t) => t.type === 'page');
      if (p) return p;
    } catch {}
    await sleep(300);
  }
  throw new Error('no target');
}

const t = await target();
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = () => rej(new Error('ws'));
});

let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
};
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:5173/' });
await sleep(2500);

const r = await send('Runtime.evaluate', {
  expression: `
(async () => {
  const { OcrEngine } = await import('/src/ocr/engine.ts');
  const { prepareImage } = await import('/src/ocr/preprocess.ts');
  const { layoutPage, findFigures } = await import('/src/ocr/layout.ts');
  const engine = await OcrEngine.create(() => {});
  const blob = await (await fetch('../images/${PAGE}')).blob();
  const file = new File([blob], 'p.jpg', { type: 'image/jpeg' });
  const prepared = await prepareImage(file);
  const page = await engine.recognize(prepared.canvas, () => {});
  const figures = findFigures(page.lines, prepared.canvas);
  const nodes = layoutPage(page.lines, prepared.canvas);
  return JSON.stringify({
    w: prepared.canvas.width,
    h: prepared.canvas.height,
    lineCount: page.lines.length,
    figures,
    lines: page.lines.map(l => ({
      x0: Math.round(l.box.x0), y0: Math.round(l.box.y0),
      x1: Math.round(l.box.x1), y1: Math.round(l.box.y1),
      h: Math.round(l.box.y1 - l.box.y0),
      c: +l.conf.toFixed(2),
      t: l.text.slice(0, 46)
    })),
    nodes: nodes.map(n => n.type === 'text'
      ? { t: 'text', head: n.heading, conf: +n.conf.toFixed(2), s: n.text.slice(0, 70) }
      : n.type === 'table'
        ? { t: 'table', rows: n.rows.length, s: JSON.stringify(n.rows[0]).slice(0, 60) }
        : { t: 'figure', box: n.box, cap: n.caption.slice(0, 40) })
  });
})()
`,
  awaitPromise: true,
  returnByValue: true,
});

if (r.exceptionDetails) {
  console.log('EXC', JSON.stringify(r.exceptionDetails).slice(0, 600));
} else {
  const data = JSON.parse(r.result.value);
  writeFileSync('sandbox/out/layout.json', JSON.stringify(data, null, 1));
  console.log('canvas', data.w, 'x', data.h, 'lines', data.lineCount, 'figures', data.figures.length);
  console.log('figure boxes', JSON.stringify(data.figures));
  console.log('nodes', data.nodes.length);
  for (const n of data.nodes) console.log(JSON.stringify(n));
}

ws.close();
chrome.kill();
process.exit(0);
