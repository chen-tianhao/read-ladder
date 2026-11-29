import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9336;
const profile = mkdtempSync(path.join(tmpdir(), 'rl-dbg-'));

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
  const file = new File([blob], 'p.jpg', { type: 'image/jpeg' });
  const prepared = await mod.prepareImage(file);
  return JSON.stringify({
    w: prepared.canvas.width,
    h: prepared.canvas.height,
    data: prepared.canvas.toDataURL('image/jpeg', 0.85)
  });
})()
`,
  awaitPromise: true,
  returnByValue: true,
});

if (r.exceptionDetails) {
  console.log('EXC', JSON.stringify(r.exceptionDetails).slice(0, 500));
} else {
  const parsed = JSON.parse(r.result.value);
  console.log('size', parsed.w, 'x', parsed.h);
  writeFileSync('sandbox/out/prepared.jpg', Buffer.from(parsed.data.split(',')[1], 'base64'));
  console.log('saved sandbox/out/prepared.jpg');
}

ws.close();
chrome.kill();
process.exit(0);
