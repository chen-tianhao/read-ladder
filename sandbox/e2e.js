import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PAGE = process.argv[2] || 'http://127.0.0.1:5173/';
const OUT = process.argv[3] || 'sandbox/out/e2e.png';
const PORT = 9341;
const profile = mkdtempSync(path.join(tmpdir(), 'rl-e2e-'));

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--window-size=1280,1500',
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
const logs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
    return;
  }
  if (m.method === 'Runtime.consoleAPICalled') {
    const line = m.params.type + ': ' + (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    if (!line.includes('CleanUnusedInitializers')) {
      logs.push(line);
      if (line.includes('[stage]')) process.stdout.write('    ' + line + '\n');
    }
  }
  if (m.method === 'Network.loadingFailed') {
    logs.push('NETFAIL: ' + m.params.errorText + ' type=' + m.params.type);
  }
  if (m.method === 'Network.responseReceived') {
    const r = m.params.response;
    if (r.status >= 400) logs.push('HTTP ' + r.status + ' ' + r.url.slice(-70));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    logs.push('EXC: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  }
};

const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, (m) => (m.error ? rej(new Error(method + ' ' + m.error.message)) : res(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });

const evalJs = async (expression, awaitPromise = true) => {
  const r = await send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: true,
  });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result?.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false });

await send('Page.navigate', { url: PAGE });
await sleep(2800);

// 清掉上次的存档，从干净状态开始
await evalJs(`localStorage.removeItem('read-ladder:v1'); 'cleared'`);
await send('Page.navigate', { url: PAGE });
await sleep(2600);

console.log('open dialog');
await evalJs(`document.getElementById('btn-paste').click(); 'ok'`);
await sleep(500);

console.log('switch to photo tab');
await evalJs(`
  document.querySelector('.tab[data-tab="photo"]').click();
  'ok'
`);

console.log('attach files');
const attached = await evalJs(`
(async () => {
  const names = ['Page_1.jpg','Page_2.jpg'];
  const dt = new DataTransfer();
  for (const n of names) {
    const blob = await (await fetch('../images/' + n)).blob();
    dt.items.add(new File([blob], n, { type: 'image/jpeg' }));
  }
  const input = document.getElementById('ocr-files');
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
  return document.querySelectorAll('#ocr-thumbs li').length;
})()
`);
console.log('thumbs:', attached);
await sleep(600);

console.log('start recognition');
await evalJs(`document.getElementById('paste-apply').click(); 'ok'`);

const started = Date.now();
let opened = false;
while (Date.now() - started < 300000) {
  await sleep(1500);
  const st = await evalJs(
    `({ open: document.getElementById('editor-dialog').open, status: (document.getElementById('ocr-status-text')||{}).textContent || '' })`,
    false,
  );
  if (st.status) process.stdout.write('  ' + st.status + '\n');
  if (st.open) {
    opened = true;
    break;
  }
  const closed = await evalJs(`!document.getElementById('paste-dialog').open && !document.getElementById('editor-dialog').open`, false);
  if (closed) break;
}

console.log('editor open:', opened, 'elapsed', ((Date.now() - started) / 1000).toFixed(1) + 's');

if (opened) {
  const info = await evalJs(`
    (() => {
      const items = [...document.querySelectorAll('.ed-item')];
      return {
        count: items.length,
        kinds: items.map(el => el.querySelector('.tag')?.textContent || ''),
        low: document.querySelectorAll('.ed-item.is-low').length,
        imgs: document.querySelectorAll('.ed-item img').length,
        tables: items.filter(el => el.querySelector('textarea') && el.textContent.includes('|')).length,
        sample: items.slice(0,4).map(el => (el.querySelector('textarea')?.value || el.querySelector('img')?.alt || '').slice(0,60))
      };
    })()
  `);
  console.log(JSON.stringify(info, null, 1));

  await sleep(500);
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log('shot -> ' + OUT);

  // 完成 → 回到阅读页
  console.log('apply draft');
  await evalJs(`document.getElementById('ed-done').click(); 'ok'`);
  await sleep(1200);
  const after = await evalJs(`
    (() => ({
      title: document.getElementById('doc-title')?.textContent,
      meta: document.getElementById('doc-meta')?.textContent,
      chunks: document.querySelectorAll('#reader .chunk').length,
      figs: document.querySelectorAll('#reader .doc-fig').length,
      headings: document.querySelectorAll('#reader .doc-heading').length,
      tables: document.querySelectorAll('#reader .doc-table').length
    }))()
  `);
  console.log('after apply:', JSON.stringify(after));

  const blocks = await evalJs(`
    (() => {
      const st = JSON.parse(localStorage.getItem('read-ladder:v1') || '{}');
      const b = (st.customDoc?.blocks || []);
      return JSON.stringify(b.slice(0, 8).map(x => x.kind === 'table'
        ? { k: 'table', rows: x.rows.length, first: x.rows[0] }
        : x.kind === 'image' ? { k: 'image', w: x.w, h: x.h }
        : { k: x.kind, lv: x.level, s: x.text.slice(0, 60) }), null, 1);
    })()
  `);
  console.log('first blocks:', blocks);

  const shot2 = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(OUT.replace('.png', '-doc.png'), Buffer.from(shot2.data, 'base64'));
  console.log('shot -> ' + OUT.replace('.png', '-doc.png'));

  await send('Page.navigate', { url: PAGE });
  await sleep(2600);
  const afterReload = await evalJs(`
    (() => ({
      title: document.getElementById('doc-title')?.textContent,
      figs: document.querySelectorAll('#reader .doc-fig').length,
      imgs: [...document.querySelectorAll('#reader .doc-fig img')].filter(i => i.complete && i.naturalWidth > 0).length,
      chunks: document.querySelectorAll('#reader .chunk').length
    }))()
  `);
  console.log('after reload:', JSON.stringify(afterReload));

  const pdf = await send('Page.printToPDF', {
    printBackground: true,
    preferCSSPageSize: true,
    marginTop: 0,
    marginBottom: 0,
  });
  writeFileSync('sandbox/out/export.pdf', Buffer.from(pdf.data, 'base64'));
  console.log('pdf bytes', Buffer.from(pdf.data, 'base64').length);
}

if (logs.length) console.log('--- console ---\n' + logs.slice(-20).join('\n'));

ws.close();
chrome.kill();
process.exit(0);
