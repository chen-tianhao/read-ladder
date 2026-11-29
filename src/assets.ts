/**
 * 插图素材
 * ---------------------------------------------------------------------------
 * 裁切出的插图以 Blob 存进 IndexedDB，localStorage 只保留块结构和 assetId。
 * 浏览器禁用 IndexedDB（隐私模式）时退化为会话内内存，刷新即失，调用方需提示。
 *
 * 渲染取用的是 objectURL，需在 render 之前 preload，否则图片来不及解码，
 * 打印出的 PDF 会是空白。
 */

const DB_NAME = 'read-ladder-assets';
const STORE = 'images';
const VERSION = 1;

let dbPromise: Promise<IDBDatabase | null> | null = null;
const urlCache = new Map<string, string>();
const memoryFallback = new Map<string, Blob>();

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, VERSION);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

/** 写入成功返回 true；返回 false 表示已退化为内存存储 */
export async function putAsset(id: string, blob: Blob): Promise<boolean> {
  memoryFallback.set(id, blob);
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(blob, id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function getAsset(id: string): Promise<Blob | null> {
  const cached = memoryFallback.get(id);
  if (cached) return cached;
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => resolve((req.result as Blob | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** 把用到的素材转成 objectURL 并缓存，render 时同步取用 */
export async function preloadAssets(ids: string[]): Promise<void> {
  const missing = ids.filter((id) => id && !urlCache.has(id));
  await Promise.all(
    missing.map(async (id) => {
      const blob = await getAsset(id);
      if (blob) urlCache.set(id, URL.createObjectURL(blob));
    }),
  );
}

export function assetUrl(id: string): string | undefined {
  return urlCache.get(id);
}

/** 换文档时清掉不再引用的素材，避免 IndexedDB 越积越多 */
export async function dropUnused(keep: string[]): Promise<void> {
  const keepSet = new Set(keep);
  for (const [id, url] of [...urlCache]) {
    if (!keepSet.has(id)) {
      URL.revokeObjectURL(url);
      urlCache.delete(id);
    }
  }
  for (const id of [...memoryFallback.keys()]) {
    if (!keepSet.has(id)) memoryFallback.delete(id);
  }

  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const req = store.getAllKeys();
    req.onsuccess = () => {
      for (const key of req.result) {
        if (typeof key === 'string' && !keepSet.has(key)) store.delete(key);
      }
    };
  } catch {
    /* 清理失败不影响主流程 */
  }
}
