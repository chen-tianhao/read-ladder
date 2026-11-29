/**
 * 文档块模型
 * ---------------------------------------------------------------------------
 * 自定义内容不再是一段纯文本，而是一串语义块：标题、段落、表格、插图。
 * 切块引擎仍然只接受字符串，因此每个文本类块单独送进 segmentDocument，
 * 块与块之间天然成为切块边界。
 */

export type Block =
  | { kind: 'heading'; level: 1 | 2; text: string }
  | { kind: 'text'; text: string; captionOf?: string }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'image'; assetId: string; w: number; h: number; alt: string };

export interface CustomDoc {
  blocks: Block[];
  createdAt: number;
}

export type ImageBlock = Extract<Block, { kind: 'image' }>;

/** 表格的一行拼成可朗读的一行文本，列之间用全角空格留出视觉间隔 */
export function tableLine(row: string[]): string {
  return row
    .map((c) => c.trim())
    .filter(Boolean)
    .join('　');
}

export function blockText(block: Block): string {
  switch (block.kind) {
    case 'heading':
    case 'text':
      return block.text;
    case 'table':
      return block.rows.map(tableLine).join('\n');
    case 'image':
      return '';
  }
}

export function docText(doc: CustomDoc | null): string {
  if (!doc) return '';
  return doc.blocks
    .map(blockText)
    .filter(Boolean)
    .join('\n\n');
}

export function isDocEmpty(doc: CustomDoc | null): boolean {
  if (!doc) return true;
  return doc.blocks.every((b) => blockText(b).trim() === '');
}

export function imageBlocks(doc: CustomDoc | null): ImageBlock[] {
  if (!doc) return [];
  return doc.blocks.filter((b): b is ImageBlock => b.kind === 'image');
}

export function imageIdsOf(blocks: Block[]): string[] {
  return blocks.filter((b): b is ImageBlock => b.kind === 'image').map((b) => b.assetId);
}

export function imageIds(doc: CustomDoc | null): string[] {
  return imageIdsOf(doc?.blocks ?? []);
}

/** 把旧版纯文本迁移成块：空行分段 */
export function fromPlainText(text: string): CustomDoc {
  const blocks: Block[] = text
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => ({ kind: 'text', text: s }));
  return { blocks, createdAt: Date.now() };
}

let seq = 0;

/** 素材 id 只需在本地唯一，不必全局唯一 */
export function newAssetId(): string {
  seq += 1;
  return `img-${Date.now().toString(36)}-${seq}`;
}

/** 打印页眉用的短标题：取第一个标题或首段的前 12 个字 */
export function docHeadline(doc: CustomDoc | null): string {
  if (!doc) return '';
  for (const b of doc.blocks) {
    if (b.kind === 'heading') return b.text.slice(0, 20);
  }
  for (const b of doc.blocks) {
    const t = blockText(b).replace(/\s+/g, ' ').trim();
    if (t) return t.slice(0, 16);
  }
  return '';
}
