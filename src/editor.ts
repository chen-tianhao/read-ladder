/**
 * 自定义内容编辑器
 * ---------------------------------------------------------------------------
 * 两个入口共用一份数据：
 *   粘贴文本 → 按空行切块
 *   上传照片 → OCR → 版面推断 → 块列表校对
 *
 * 校对界面是「块卡片」而不是富文本：每块一个独立 textarea，
 * 中文输入法、撤销、粘贴都走浏览器原生行为，不需要额外适配。
 */

import { assetUrl, dropUnused, preloadAssets } from './assets';
import {
  blockText,
  docText,
  fromPlainText,
  imageIds,
  imageIdsOf,
  type Block,
  type CustomDoc,
} from './blocks';
import { recognizeFiles, type FlowProgress } from './ocr/flow';
import { ImageDecodeError, ImageTooLargeError } from './ocr/preprocess';
import type { State } from './store';

export interface EditorCtx {
  state: State;
  save: () => void;
  onChange: () => void;
  toast: (msg: string) => void;
  tr: (key: string, vars?: Record<string, string | number>) => string;
}

export interface EditorHandle {
  open: () => void;
}

const MAX_FILES = 5;
const MAX_BYTES = 10 * 1024 * 1024;
const HEIC = /\.hei[cf]$/i;

const byId = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`#${id} not found`);
  return node as T;
};

export function initEditor(ctx: EditorCtx): EditorHandle {
  const dialog = byId<HTMLDialogElement>('paste-dialog');
  const editorDialog = byId<HTMLDialogElement>('editor-dialog');
  const textarea = byId<HTMLTextAreaElement>('paste-text');
  const applyBtn = byId<HTMLButtonElement>('paste-apply');
  const cancelBtn = byId<HTMLButtonElement>('paste-cancel');
  const fileInput = byId<HTMLInputElement>('ocr-files');
  const thumbs = byId<HTMLUListElement>('ocr-thumbs');
  const statusBox = byId<HTMLDivElement>('ocr-status');
  const statusBar = byId<HTMLElement>('ocr-bar');
  const statusText = byId<HTMLSpanElement>('ocr-status-text');
  const edList = byId<HTMLDivElement>('ed-list');
  const edDone = byId<HTMLButtonElement>('ed-done');
  const edCancel = byId<HTMLButtonElement>('ed-cancel');

  let tab: 'text' | 'photo' = 'text';
  let ocrLang: 'zh' | 'en' = 'zh';
  let files: File[] = [];
  let thumbUrls: string[] = [];
  let busy = false;
  let draft: Block[] = [];
  let lowConf = new Set<number>();

  // ── 面板切换 ──────────────────────────────────────────────────────────────

  function syncTab(): void {
    for (const btn of dialog.querySelectorAll<HTMLButtonElement>('.tab')) {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    for (const pane of dialog.querySelectorAll<HTMLElement>('.pane')) {
      pane.hidden = pane.dataset.pane !== tab;
    }
    applyBtn.textContent =
      tab === 'photo' && files.length ? ctx.tr('ocr.recognize') : ctx.tr('action.apply');
  }

  for (const btn of dialog.querySelectorAll<HTMLButtonElement>('.tab')) {
    btn.addEventListener('click', () => {
      tab = btn.dataset.tab === 'photo' ? 'photo' : 'text';
      syncTab();
    });
  }

  for (const btn of dialog.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
    btn.addEventListener('click', () => {
      ocrLang = btn.dataset.lang === 'en' ? 'en' : 'zh';
      for (const other of dialog.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
        other.classList.toggle('is-active', other === btn);
      }
    });
  }

  // ── 选图 ──────────────────────────────────────────────────────────────────

  function releaseThumbs(): void {
    for (const url of thumbUrls) URL.revokeObjectURL(url);
    thumbUrls = [];
  }

  function renderThumbs(): void {
    releaseThumbs();
    thumbs.replaceChildren();
    files.forEach((file, i) => {
      const li = document.createElement('li');
      const img = document.createElement('img');
      const url = URL.createObjectURL(file);
      thumbUrls.push(url);
      img.src = url;
      img.alt = '';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'thumb-del';
      del.textContent = '×';
      del.setAttribute('aria-label', ctx.tr('ed.remove'));
      del.addEventListener('click', () => {
        files.splice(i, 1);
        renderThumbs();
        syncTab();
      });
      li.append(img, del);
      thumbs.append(li);
    });
    syncTab();
  }

  fileInput.addEventListener('change', () => {
    const picked = [...(fileInput.files ?? [])];
    fileInput.value = '';
    if (!picked.length) return;

    const next = [...files];
    for (const f of picked) {
      if (next.length >= MAX_FILES) {
        ctx.toast(ctx.tr('ocr.tooMany'));
        break;
      }
      if (HEIC.test(f.name) && f.type !== 'image/jpeg') {
        ctx.toast(ctx.tr('ocr.heic'));
        continue;
      }
      if (f.size > MAX_BYTES) {
        ctx.toast(ctx.tr('ocr.tooLarge'));
        continue;
      }
      next.push(f);
    }
    files = next;
    renderThumbs();
  });

  // ── 识别 ──────────────────────────────────────────────────────────────────

  function onProgress(p: FlowProgress): void {
    const label =
      p.stage === 'model' ? ctx.tr('ocr.loading') : ctx.tr(`ocr.stage.${p.stage}`);
    const page = ctx.tr('ocr.page', { n: p.page, m: p.total });
    statusText.textContent = `${page} · ${label}`;
    // 按页累加，跨页时进度条不回退
    const overall = ((p.page - 1) + p.ratio) / Math.max(1, p.total);
    statusBar.style.width = `${Math.round(overall * 100)}%`;
  }

  async function runOcr(): Promise<void> {
    busy = true;
    applyBtn.disabled = true;
    statusBox.hidden = false;
    statusBar.style.width = '0%';
    statusText.textContent = ctx.tr('ocr.loading');

    try {
      const result = await recognizeFiles(files, onProgress);
      if (!result.doc.blocks.length) {
        ctx.toast(ctx.tr('ocr.empty'));
        return;
      }

      lowConf = new Set(result.lowConf);
      draft = result.doc.blocks;
      await preloadAssets(imageIdsOf(draft));

      dialog.close();
      renderEditor();
      editorDialog.showModal();
    } catch (err) {
      if (err instanceof ImageTooLargeError) ctx.toast(ctx.tr('ocr.tooLarge'));
      else if (err instanceof ImageDecodeError) ctx.toast(ctx.tr('ocr.decodeFailed'));
      else ctx.toast(ctx.tr('ocr.failed'));
      console.error(err);
    } finally {
      busy = false;
      applyBtn.disabled = false;
      statusBox.hidden = true;
    }
  }

  // ── 校对 ──────────────────────────────────────────────────────────────────

  function kindLabel(block: Block): string {
    if (block.kind === 'image') return ctx.tr('ed.kind.image');
    if (block.kind === 'table') return ctx.tr('ed.kind.table');
    if (block.kind === 'heading') return ctx.tr('ed.kind.heading');
    return block.captionOf ? ctx.tr('ed.kind.caption') : ctx.tr('ed.kind.text');
  }

  function iconButton(label: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ed-icon';
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.addEventListener('click', onClick);
    return btn;
  }

  function makeItem(block: Block, index: number): HTMLElement {
    const item = document.createElement('div');
    item.className = 'ed-item';
    if (lowConf.has(index)) item.classList.add('is-low');

    const bar = document.createElement('div');
    bar.className = 'ed-bar';

    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = kindLabel(block);
    bar.append(tag);

    const acts = document.createElement('div');
    acts.className = 'ed-acts';
    acts.append(
      iconButton('↑', ctx.tr('ed.up'), () => move(index, -1)),
      iconButton('↓', ctx.tr('ed.down'), () => move(index, 1)),
      iconButton('×', ctx.tr('ed.remove'), () => remove(index)),
    );
    bar.append(acts);
    item.append(bar);

    if (block.kind === 'image') {
      const src = assetUrl(block.assetId);
      const img = document.createElement('img');
      if (src) img.src = src;
      img.alt = block.alt;
      img.loading = 'lazy';
      item.append(img);

      const alt = document.createElement('input');
      alt.type = 'text';
      alt.value = block.alt;
      alt.placeholder = 'alt';
      alt.addEventListener('input', () => {
        block.alt = alt.value;
      });
      item.append(alt);
      return item;
    }

    const ta = document.createElement('textarea');
    ta.spellcheck = false;
    ta.value =
      block.kind === 'table'
        ? block.rows.map((r) => r.join(' | ')).join('\n')
        : block.text;
    ta.rows = block.kind === 'table' ? Math.min(10, block.rows.length + 1) : 2;

    const grow = (): void => {
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(320, ta.scrollHeight + 2)}px`;
    };

    ta.addEventListener('input', () => {
      if (block.kind === 'table') {
        block.rows = ta.value
          .split('\n')
          .map((line) => line.split('|').map((c) => c.trim()))
          .filter((row) => row.some(Boolean));
      } else if (block.kind === 'text' || block.kind === 'heading') {
        block.text = ta.value;
      }
      grow();
    });

    item.append(ta);
    if (block.kind === 'table') {
      const hint = document.createElement('p');
      hint.className = 'hint-sm';
      hint.textContent = ctx.tr('ed.tableHint');
      item.append(hint);
    }
    window.setTimeout(grow, 0);
    return item;
  }

  function renderEditor(): void {
    edList.replaceChildren();
    if (!draft.length) {
      const p = document.createElement('p');
      p.className = 'hint-sm';
      p.textContent = ctx.tr('ed.emptyHint');
      edList.append(p);
      return;
    }
    draft.forEach((block, i) => edList.append(makeItem(block, i)));
  }

  function move(index: number, delta: number): void {
    const to = index + delta;
    if (to < 0 || to >= draft.length) return;
    const [item] = draft.splice(index, 1);
    draft.splice(to, 0, item);
    renderEditor();
  }

  function remove(index: number): void {
    draft.splice(index, 1);
    renderEditor();
  }

  edDone.addEventListener('click', () => {
    const blocks = draft.filter((b) => blockText(b).trim() || b.kind === 'image');
    const doc: CustomDoc | null = blocks.length ? { blocks, createdAt: Date.now() } : null;

    ctx.state.customDoc = doc;
    ctx.state.customText = '';
    if (doc) ctx.state.docId = 'custom';
    ctx.save();

    editorDialog.close();
    void dropUnused(imageIds(doc));
    ctx.onChange();
  });

  edCancel.addEventListener('click', () => {
    editorDialog.close();
    draft = [];
  });

  // ── 打开与提交 ────────────────────────────────────────────────────────────

  function open(): void {
    tab = 'text';
    busy = false;
    files = [];
    ocrLang = ctx.state.uiLang === 'en' ? 'en' : 'zh';

    for (const btn of dialog.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
      btn.classList.toggle('is-active', btn.dataset.lang === ocrLang);
    }

    textarea.value = docText(ctx.state.customDoc);
    thumbs.replaceChildren();
    releaseThumbs();
    statusBox.hidden = true;
    applyBtn.disabled = false;
    syncTab();

    dialog.showModal();
    window.setTimeout(() => textarea.focus(), 60);
  }

  applyBtn.addEventListener('click', () => {
    if (busy) return;

    if (tab === 'photo') {
      if (!files.length) {
        ctx.toast(ctx.tr('ocr.pick'));
        return;
      }
      void runOcr();
      return;
    }

    const text = textarea.value.trim();
    if (!text) {
      ctx.toast(ctx.tr('paste.empty'));
      return;
    }

    ctx.state.customDoc = fromPlainText(text);
    ctx.state.customText = '';
    ctx.state.docId = 'custom';
    ctx.save();
    dialog.close();
    void dropUnused([]);
    ctx.onChange();
  });

  cancelBtn.addEventListener('click', () => dialog.close());

  dialog.addEventListener('close', () => {
    if (!editorDialog.open) releaseThumbs();
  });

  return { open };
}
