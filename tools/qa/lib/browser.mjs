/**
 * 浏览器底座：静态服务 + Chrome 启动 + 极简 CDP 客户端。
 *
 * 为什么不用 Playwright：
 *   P0 阶段要求 `npm install` 之前就能跑，所以只用 Node 内置模块
 *   （http / child_process / WebSocket —— WebSocket 从 Node 22 起是全局的）。
 *   P1 会换成 Playwright，但那时这层 API 保持不变，上层脚本不用改。
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 静态服务（Cocos 产物必须走 http，file:// 下 SystemJS 读不到 import map）----------
export function startServer(root, port) {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split('?')[0]);
    let file = path.join(root, urlPath === '/' ? 'index.html' : urlPath);
    if (!file.startsWith(root)) {           // 防目录穿越
      res.writeHead(403).end('forbidden');
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        // 关掉缓存：否则改了产物还在读旧的，最隐蔽的一类错误
        'Cache-Control': 'no-store',
      });
      res.end(buf);
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

// ---------- 极简 CDP 客户端 ----------
export class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else {
        this.handlers.forEach((h) => h(msg));
      }
    };
  }
  on(fn) { this.handlers.push(fn); }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时: ${method}`));
        }
      }, 30000);
    });
  }
}

async function getJson(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch { /* Chrome 还没起来 */ }
    await sleep(250);
  }
  throw new Error(`拿不到 ${url}`);
}

/**
 * 打开游戏页面。返回 { cdp, sessionId, consoleLines, evaluate, tap, close }。
 * 调用方只需 finally { await page.close() }。
 */
export async function openGame({
  url,
  cdpPort = 9333,
  chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  width = 720,
  height = 1280,
} = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'okbeng-qa-'));
  const chrome = spawn(chromePath, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--mute-audio',
    // headless 没有真实 GPU，用 SwiftShader 软件渲染，否则 WebGL2 上下文创建失败
    '--enable-unsafe-swiftshader',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    `--window-size=${width},${height}`,
    'about:blank',
  ], { stdio: 'ignore' });

  const version = await getJson(`http://127.0.0.1:${cdpPort}/json/version`);
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'));
  });
  const cdp = new CDP(ws);

  const consoleLines = [];
  cdp.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled') {
      consoleLines.push(`[${msg.params.type}] ` + msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      consoleLines.push(`[exception] ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
    }
  });

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.navigate', { url }, sessionId);

  // 在页面里执行一段 JS，返回它的值（对象会被结构化克隆回来）
  const evaluate = async (expression, { awaitPromise = true } = {}) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sessionId);
    if (r.exceptionDetails) {
      throw new Error('页面内异常: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result?.value;
  };

  // 单点触摸（CDP 的 Input 域，事件是 trusted 的，Cocos 会当成真手指）
  const tap = async (x, y) => {
    const pt = [{ x: Math.round(x), y: Math.round(y), radiusX: 1, radiusY: 1, force: 1, id: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt }, sessionId);
    await sleep(40);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], }, sessionId);
  };

  const close = async () => {
    try { chrome.kill(); } catch { /* 已退出 */ }
    try { ws.close(); } catch { /* ignore */ }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* 被占用就算了 */ }
  };

  return { cdp, sessionId, consoleLines, evaluate, tap, close, version };
}

/**
 * 轮询直到条件成立。**这就是 waitUntil 的雏形**：
 * 比固定 sleep 可靠——条件满足立刻返回，条件不满足最多等到超时并说清等的是什么。
 */
export async function waitUntil(check, { timeout = 15000, interval = 100, label = '条件' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await check();
    if (last) return { ok: true, ms: Date.now() - t0, value: last };
    await sleep(interval);
  }
  throw new Error(`等待超时（${timeout}ms）：${label}`);
}
