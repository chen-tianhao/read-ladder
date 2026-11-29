import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9338;
const profile = mkdtempSync(path.join(tmpdir(), 'rl-perf-'));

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
  const mod = await import('/src/ocr/preprocess.ts');
  const blob = await (await fetch('../images/Page_1.jpg')).blob();
  const out = [];

  for (const scale of [1, 2]) {
    const bitmap = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bitmap.width * scale;
    c.height = bitmap.height * scale;
    const ctx = c.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, c.width, c.height);
    const big = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.9));
    bitmap.close();

    const t0 = performance.now();
    const prepared = await mod.prepareImage(big);
    const dt = performance.now() - t0;
    out.push({ scale, px: c.width + 'x' + c.height, kb: Math.round(big.size/1024), ms: Math.round(dt), out: prepared.canvas.width + 'x' + prepared.canvas.height });
  }
  return JSON.stringify(out);
})()
`,
  awaitPromise: true,
  returnByValue: true,
});

if (r.exceptionDetails) console.log('EXC', JSON.stringify(r.exceptionDetails).slice(0, 600));
else console.log(r.result.value);

ws.close();
chrome.kill();
process.exit(0);
