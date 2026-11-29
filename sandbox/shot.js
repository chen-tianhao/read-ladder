import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL_ARG = process.argv[2] || 'http://127.0.0.1:5173/';
const SHOT = process.argv[3] || '';
const SCRIPT = process.argv[4] || '';
const WIDTH = Number(process.argv[5] || 1280);
const PORT = 9334;
const profile = mkdtempSync(path.join(tmpdir(), 'rl-shot-'));

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--hide-scrollbars',
    '--window-size=1280,1600',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'ignore'] },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch {}
    await sleep(300);
  }
  throw new Error('no target');
}

const target = await getTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = () => rej(new Error('ws fail'));
});

let id = 0;
const pending = new Map();
const logs = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
    return;
  }
  if (m.method === 'Runtime.consoleAPICalled') {
    logs.push('[' + m.params.type + '] ' + (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  }
};

function send(method, params = {}) {
  const n = ++id;
  return new Promise((res, rej) => {
    pending.set(n, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: WIDTH,
  height: 844,
  deviceScaleFactor: 1,
  mobile: WIDTH < 600,
});

async function goto(url) {
  await send('Page.navigate', { url });
  await sleep(2600);
}

await goto(URL_ARG);

if (SCRIPT) {
  const code = (await import('node:fs')).readFileSync(SCRIPT, 'utf8');
  const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) console.log('eval exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
  else console.log('eval -> ' + JSON.stringify(r.result?.value).slice(0, 600));
  await goto(URL_ARG);
  const r2 = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
  if (r2.exceptionDetails) console.log('eval2 exception: ' + JSON.stringify(r2.exceptionDetails).slice(0, 200));
  await sleep(1400);
}

const info = await send('Runtime.evaluate', {
  expression: `(() => ({
    title: document.getElementById('doc-title')?.textContent || '',
    meta: document.getElementById('doc-meta')?.textContent || '',
    chunks: document.querySelectorAll('.reader .chunk').length,
    figs: document.querySelectorAll('.reader .doc-fig').length,
    headings: [...document.querySelectorAll('.doc-heading')].map(e => e.textContent).slice(0,4),
    tables: document.querySelectorAll('.doc-table').length,
    text: (document.getElementById('reader')?.innerText || '').slice(0, 700)
  }))()`,
  returnByValue: true,
});
console.log(JSON.stringify(info.result.value, null, 1));

if (SHOT) {

  await sleep(400);
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
  console.log('shot -> ' + SHOT);
}

if (logs.length) console.log('--- console ---\n' + logs.slice(-15).join('\n'));

ws.close();
chrome.kill();
process.exit(0);
