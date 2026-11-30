/**
 * 零依赖静态服务：给构建产物起个 http 地址。
 *
 * 为什么不能直接双击 index.html：
 *   Cocos 的产物走 SystemJS，它用 fetch 去读 src/import-map.json 和各个模块；
 *   浏览器在 file:// 下禁止 fetch（origin 为 null），import map 读不到，
 *   'cc' 这个裸模块名就没法解析，引擎压根不启动——表现就是一块灰屏。
 *
 * 用法：
 *   node tools/qa/serve.mjs
 *   node tools/qa/serve.mjs "D:/game/okbeng/build/web-mobile-001" 7456
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.argv[2] || 'D:/game/okbeng/build/web-mobile-001');
const PORT = Number(process.argv[3] || process.env.PORT || 7456);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.ttf': 'font/ttf',
  '.fnt': 'text/plain',
  '.txt': 'text/plain; charset=utf-8',
};

if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
  console.error(`❌ ${ROOT} 下没有 index.html，不像是一个 web 构建产物`);
  process.exit(1);
}

http
  .createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split('?')[0]);
    let file = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);

    // 防目录穿越
    if (!file.startsWith(ROOT)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      file = path.join(file, 'index.html');
    }

    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        // 关掉缓存：每次都是最新产物，避免测到旧文件
        'Cache-Control': 'no-store',
      });
      res.end(buf);
    });
  })
  .listen(PORT, '127.0.0.1', () => {
    console.log(`服务已启动  http://127.0.0.1:${PORT}`);
    console.log(`根目录      ${ROOT}`);
    console.log('按 Ctrl+C 停止');
  });
