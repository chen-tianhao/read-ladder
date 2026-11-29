import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL_ARG = process.argv[2] || 'http://127.0.0.1:5199/sandbox/ocr/index.html?page=0';
const TIMEOUT = Number(process.argv[3] || 300000);
const PORT = 9333;
const profile = mkdtempSync(path.join(tmpdir(), 'ocr-cdp-'));

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  '--no-first-run',
  '--disable-extensions',
  '--window-size=1400,1200',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  URL_ARG,
], { stdio: ['ignore', 'ignore', 'pipe'] });

let stderr = '';
chrome.stderr.on('data', (d) => (stderr += d.toString()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(300);
  }
  throw new Error('no devtools target');
}

const target = await getTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = (e) => rej(new Error('ws error'));
});

let msgId = 0;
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
    const args = (m.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ');
    logs.push(`[${m.params.type}] ${args}`);
  }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    logs.push(`[exception] ${d.text} ${d.exception?.description || ''}`);
  }
  if (m.method === 'Log.entryAdded') {
    logs.push(`[log:${m.params.entry.level}] ${m.params.entry.text}`);
  }
};

function send(method, params = {}) {
  const id = ++msgId;
  return new Promise((res, rej) => {
    pending.set(id, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error(method + ' timeout')); } }, 60000);
  });
}

await send('Runtime.enable');
await send('Log.enable');

const started = Date.now();
let lastStat = '';
let done = null;

while (Date.now() - started < TIMEOUT) {
  try {
    const r = await send('Runtime.evaluate', {
      expression: `({done: document.body.dataset.done || '', stat: (document.getElementById('stat')||{}).textContent || '', out: (document.getElementById('app')||{}).innerText || ''})`,
      returnByValue: true,
    });
    const v = r.result?.value || {};
    if (v.stat && v.stat !== lastStat) {
      lastStat = v.stat;
      console.log('· ' + v.stat.replace(/\n/g, ' | ').slice(0, 200));
    }
    if (v.done) {
      done = v;
      break;
    }
  } catch (e) {
    logs.push('[poll] ' + e.message);
  }
  await sleep(1500);
}

if (!done) {
  console.error('TIMEOUT after ' + ((Date.now() - started) / 1000).toFixed(0) + 's');
} else {
  console.log('=== DONE in ' + ((Date.now() - started) / 1000).toFixed(1) + 's ===');
  console.log(done.stat);
  console.log('\n--- text ---\n' + done.out);
}

if (logs.length) {
  console.log('\n--- console ---');
  console.log(logs.slice(-40).join('\n'));
}
if (stderr.trim()) {
  console.log('\n--- chrome stderr ---\n' + stderr.split('\n').filter((l) => !l.includes('DevTools')).slice(0, 15).join('\n'));
}

try { ws.close(); } catch {}
chrome.kill();
process.exit(done ? 0 : 1);
