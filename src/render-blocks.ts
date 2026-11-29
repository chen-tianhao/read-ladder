/**
 * 块渲染
 * ---------------------------------------------------------------------------
 * 把 Block 序列铺成 DOM。文本类块各自送进 segmentDocument 切块，因此图片与
 * 标题天然成为切块边界，不会跨图合并意群。
 *
 * 朗读索引（data-i）只在参与朗读的文本块之间连续递增，图片块不占号。
 */

import { assetUrl } from './assets';
import type { Block } from './blocks';
import {
  chunkLang,
  segmentDocument,
  type Chunk,
  type Lang,
  type Level,
  type Segmented,
} from './segment';

export type RubyFn = (host: HTMLElement, text: string) => void;

export interface RenderCtx {
  level: Level;
  /** 非空表示当前文档适合注音，且词库已就绪 */
  ruby: RubyFn | null;
  /** 每切出一个色块回调一次，用于填充朗读数据 */
  pushChunk: (text: string, lang: Lang) => void;
}

function placeChunks(
  parent: HTMLElement,
  chunks: Chunk[],
  lang: Lang,
  ctx: RenderCtx,
  start: number,
): number {
  let index = start;
  const useRuby = ctx.ruby !== null && lang === 'zh';

  for (const c of chunks) {
    if (c.lead) parent.append(document.createTextNode(c.lead));

    const unit = document.createElement('span');
    unit.className = 'unit';
    unit.dataset.i = String(index);

    const span = document.createElement('span');
    span.className = `chunk c${index % 5}`;
    if (useRuby && ctx.ruby) ctx.ruby(span, c.text);
    else span.textContent = c.text;
    unit.append(span);

    if (c.trail) {
      const trail = document.createElement('span');
      trail.className = 'trail';
      trail.textContent = c.trail;
      unit.append(trail);
    }

    parent.append(unit);

    // 英文区块之间塞一个真实空格，复制出来的文本才不会粘在一起
    if (lang === 'en') parent.append(document.createTextNode(' '));

    ctx.pushChunk(c.text + c.trail, chunkLang(c));
    index++;
  }

  return index;
}

function placeParagraph(
  parent: HTMLElement,
  seg: Segmented,
  ctx: RenderCtx,
  start: number,
): number {
  let index = start;
  for (const para of seg.paras) {
    index = placeChunks(parent, para.chunks, seg.lang, ctx, index);
  }
  return index;
}

function makeFigure(block: Extract<Block, { kind: 'image' }>): HTMLElement {
  const fig = document.createElement('figure');
  fig.className = 'doc-fig';

  const src = assetUrl(block.assetId);
  if (!src) {
    const missing = document.createElement('div');
    missing.className = 'doc-fig-missing';
    missing.textContent = block.alt || '';
    fig.append(missing);
    return fig;
  }

  const img = document.createElement('img');
  img.src = src;
  img.alt = block.alt;
  img.decoding = 'sync';
  img.loading = 'eager';
  if (block.w > 0 && block.h > 0) {
    img.width = block.w;
    img.height = block.h;
  }
  fig.append(img);
  return fig;
}

/** 渲染整篇文档，返回切出的色块总数 */
export function renderBlocks(host: HTMLElement, blocks: Block[], ctx: RenderCtx): number {
  const frag = document.createDocumentFragment();
  let index = 0;

  for (const block of blocks) {
    if (block.kind === 'heading') {
      const h = document.createElement('h3');
      h.className = `doc-heading lv${block.level}`;
      const seg = segmentDocument(block.text, ctx.level);
      index = placeParagraph(h, seg, ctx, index);
      frag.append(h);
      continue;
    }

    if (block.kind === 'text') {
      const seg = segmentDocument(block.text, ctx.level);
      if (!seg.paras.length) continue;
      for (const para of seg.paras) {
        const p = document.createElement('p');
        p.className = block.captionOf ? 'para is-caption' : 'para';
        index = placeChunks(p, para.chunks, seg.lang, ctx, index);
        frag.append(p);
      }
      continue;
    }

    if (block.kind === 'table') {
      const wrap = document.createElement('div');
      wrap.className = 'doc-table';
      const cols = Math.max(1, ...block.rows.map((r) => r.length));
      wrap.style.setProperty('--cols', String(cols));

      block.rows.forEach((row, r) => {
        const tr = document.createElement('div');
        tr.className = r === 0 ? 'trow thead' : 'trow';
        for (let c = 0; c < cols; c++) {
          const cell = document.createElement('div');
          cell.className = 'tcell';
          const text = (row[c] ?? '').trim();
          if (text) {
            const seg = segmentDocument(text, ctx.level);
            index = placeParagraph(cell, seg, ctx, index);
          }
          tr.append(cell);
        }
        wrap.append(tr);
      });

      if (wrap.childElementCount) frag.append(wrap);
      continue;
    }

    frag.append(makeFigure(block));
  }

  host.replaceChildren(frag);
  return index;
}
