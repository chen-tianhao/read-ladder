import { defineConfig, type Plugin } from 'vite';
import { copyFileSync, createReadStream, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * onnxruntime 的 wasm 有 14 MB，不适合进仓库，也不适合 import 成 asset。
 * 构建与开发启动时复制到 public/ort/，运行时按固定文件名请求。
 */
function copyOrtWasm(): Plugin {
  const files = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];
  const dir = fileURLToPath(new URL('./public/ort', import.meta.url));
  const copy = (): void => {
    mkdirSync(dir, { recursive: true });
    for (const name of files) {
      const from = fileURLToPath(
        new URL(`./node_modules/onnxruntime-web/dist/${name}`, import.meta.url),
      );
      if (existsSync(from)) copyFileSync(from, `${dir}/${name}`);
    }
  };
  return {
    name: 'copy-ort-wasm',
    buildStart: copy,
    configureServer(server) {
      copy();
      // Vite 的模块转换会拦截 public 下的 .mjs，这里前置直接返回文件
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        if (!url.startsWith('/ort/')) return next();
        const file = path.join(dir, url.slice('/ort/'.length));
        if (!existsSync(file)) return next();
        res.setHeader(
          'Content-Type',
          file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
        );
        res.setHeader('Cache-Control', 'no-store');
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [copyOrtWasm()],
  build: {
    target: 'es2020',
    assetsInlineLimit: 8192,
    cssMinify: true,
  },
  resolve: {
    alias: {
      // 只取 wasm 后端，且使用外置 wasm（bundle 版会把 wasm 内联成 base64）
      'ort-wasm': fileURLToPath(
        new URL('./node_modules/onnxruntime-web/dist/ort.wasm.min.mjs', import.meta.url),
      ),
    },
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
  },
});
