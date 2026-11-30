/**
 * P0 探测脚本：验证一份 web-mobile 构建产物是否「可驱动」。
 *
 * 做四件事，全部在外部完成，不改游戏一行代码：
 *   1. 起一个静态服务指向构建目录（Cocos 产物必须走 http，不能 file://）
 *   2. 用 Chrome headless + CDP 打开它
 *   3. 通过 System.import('cc') 拿引擎，再按类名取到 GameController 实例
 *   4. 打印实例上的字段清单，证明「私有字段在运行时读得到」
 *
 * 用法：
 *   node tools/qa/probe/probe.mjs "D:/game/okbeng/build/web-mobile-001"
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(process.argv[2] || 'D:/game/okbeng/build/web-mobile-001');
const PORT = Number(process.env.PROBE_PORT || 7456);
const CHROME =
  process.env.CHROME_PATH ||
  'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = Number(process.env.PROBE_CDP_PORT || 9333);

// ---------- 1. 静态服务 ----------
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

function startServer(root) {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split('?')[0]);
    let file = path.join(root, urlPath === '/' ? 'index.html' : urlPath);
    // 防目录穿越
    if (!file.startsWith(root)) {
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
        'Cache-Control': 'no-store',
      });
      res.end(buf);
    });
  });
  return new Promise((resolve) => {
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

// ---------- 2. 极简 CDP 客户端 ----------
class CDP {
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
  on(fn) {
    this.handlers.push(fn);
  }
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
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 30000);
    });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {
      /* Chrome 还没起来 */
    }
    await sleep(250);
  }
  throw new Error(`拿不到 ${url}`);
}

// ---------- 3. 主流程 ----------
const consoleLines = [];
let chrome;
let server;

try {
  if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
    throw new Error(`${ROOT} 下没有 index.html，不是 web 产物`);
  }
  server = process.env.PROBE_URL ? null : await startServer(ROOT);
  console.log(
    process.env.PROBE_URL
      ? `[1/4] 跳过静态服务，直接打开  ${process.env.PROBE_URL}`
      : `[1/4] 静态服务  http://127.0.0.1:${PORT}  →  ${ROOT}`
  );

  // 直接从产物里的 settings.json 读引擎版本与 debug 开关，比在页面里翻 API 可靠
  try {
    const st = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/settings.json'), 'utf8'));
    console.log(`      产物声明  CocosEngine=${st.CocosEngine}  debug=${st.engine?.debug}  platform=${st.engine?.platform}`);
  } catch {
    console.log('      ⚠️ 读不到 src/settings.json');
  }

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'okbeng-probe-'));
  chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--mute-audio',
      // headless 下没有真实 GPU，用 SwiftShader 软件渲染，否则 WebGL2 上下文创建失败
      '--enable-unsafe-swiftshader',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--window-size=720,1280',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  const version = await getJson(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
  console.log(`[2/4] Chrome 已启动  ${version['Browser']}`);

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'));
  });
  const cdp = new CDP(ws);

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

  // 收集控制台与异常，判断有没有启动失败
  cdp.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args
        .map((a) => a.value ?? a.description ?? a.type)
        .join(' ');
      consoleLines.push(`[${msg.params.type}] ${text}`);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      consoleLines.push(
        `[exception] ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`
      );
    }
  });

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  const targetUrl =
    process.env.PROBE_URL || `http://127.0.0.1:${PORT}/index.html`;
  await cdp.send('Page.navigate', { url: targetUrl }, sessionId);
  console.log(`[3/4] 已打开游戏页面，等待引擎启动…`);

  // ---------- 4. 等引擎起来，读状态 ----------
  const PROBE_EXPR = `(async () => {
    const out = { ok: false };
    if (typeof System === 'undefined') return { ...out, error: '页面上没有 System（不是 SystemJS 产物？）' };

    let cc;
    try { cc = await System.import('cc'); }
    catch (e) { return { ...out, error: 'System.import("cc") 失败: ' + e }; }

    try {
      out.engine = cc.ENGINE_VERSION || cc.settings?.CocosEngine || 'unknown';
    } catch { out.engine = 'unknown'; }
    // scene 还没加载完就等一下（最多 15 秒）
    for (let i = 0; i < 60 && !cc.director.getScene(); i++) {
      await new Promise(r => setTimeout(r, 250));
    }
    const scene = cc.director.getScene();
    out.scene = scene ? scene.name || scene._name || '(未命名)' : null;

    out.directorInited = !!cc.director.getScene();

    const Cls = cc.js.getClassByName('GameController');
    out.classFound = !!Cls;
    if (!Cls) return out;

    // 广度优先找挂了这个组件的节点
    let inst = null;
    const stack = [cc.director.getScene()];
    while (stack.length && !inst) {
      const node = stack.pop();
      inst = node.getComponent(Cls) || null;
      if (!inst) node.children.forEach(c => stack.push(c));
    }
    out.instanceFound = !!inst;
    if (!inst) return out;

    const keys = Object.keys(inst);
    out.fieldCount = keys.length;
    out.fieldNames = keys;

    // 取几个关键字段的运行时值（TS 的 private 在运行时不存在）
    const probeFields = ['coins','coinCount','fogT','fog','screenIdx','screen','phase','gameState','chargeT','charge','debugFocus','paused','isGameOver','items','waterY'];
    out.values = {};
    for (const k of probeFields) {
      if (k in inst) {
        const v = inst[k];
        out.values[k] = typeof v === 'object' && v !== null
          ? (Array.isArray(v) ? 'Array(' + v.length + ')' : 'Object{' + Object.keys(v).length + '}')
          : String(v).slice(0, 30);
      }
    }
    out.ok = true;
    return out;
  })()`;

  let result = null;
  for (let i = 0; i < 30; i++) {
    const r = await cdp.send(
      'Runtime.evaluate',
      { expression: PROBE_EXPR, awaitPromise: true, returnByValue: true },
      sessionId
    );
    const v = r.result?.value;
    if (v && v.directorInited) {
      result = v;
      if (v.instanceFound) break;
    }
    await sleep(1000);
  }

  console.log(`[4/4] 探测结果\n`);
  if (result) {
    const outDir2 = path.join(import.meta.dirname, 'out');
    fs.mkdirSync(outDir2, { recursive: true });
    fs.writeFileSync(
      path.join(outDir2, `probe-${path.basename(ROOT)}.json`),
      JSON.stringify({ target: ROOT, at: new Date().toISOString(), result, console: consoleLines.slice(0, 50) }, null, 2)
    );
  }
  if (!result) {
    console.log('  ❌ 引擎 30 秒内没起来');
  } else if (result.error) {
    console.log(`  ❌ ${result.error}`);
  } else {
    console.log(`  引擎版本      ${result.engine}`);
    console.log(`  场景          ${result.scene || '(未加载)'}`);
    console.log(`  类名可见      ${result.classFound ? '✅ GameController' : '❌ 找不到（大概率被混淆了）'}`);
    console.log(`  实例可取      ${result.instanceFound ? '✅' : '❌'}`);
    if (result.instanceFound) {
      console.log(`  可读字段数    ${result.fieldCount}`);
      console.log(`  关键字段值：`);
      for (const [k, v] of Object.entries(result.values || {})) {
        console.log(`     ${k.padEnd(12)} = ${v}`);
      }
      console.log(`\n  字段清单（前 40 个）：`);
      console.log('     ' + (result.fieldNames || []).slice(0, 40).join(', '));
    }
  }

  // ---------- 附加：随机源可替换性 + 截图 ----------
  const rnd = await cdp.send(
    'Runtime.evaluate',
    {
      expression: `(() => {
        const orig = Math.random;
        let writable = false, pinned = null;
        try {
          Math.random = () => 0.5;
          writable = Math.random() === 0.5;
        } catch (e) { writable = false; }
        Math.random = orig;
        return { writable, backToRandom: Math.random() !== 0.5 };
      })()`,
      returnByValue: true,
    },
    sessionId
  );
  const rv = rnd.result?.value || {};
  console.log(`\n  Math.random 可替换  ${rv.writable ? '✅ 可（外部种子化成立）' : '❌ 不可'}`);

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  const outDir = path.join(import.meta.dirname, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const shotPath = path.join(outDir, `shot-${path.basename(ROOT)}.png`);
  fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
  console.log(`  截图                ${shotPath}`);

  if (consoleLines.length) {
    console.log(`\n  控制台（前 15 条）：`);
    consoleLines.slice(0, 15).forEach((l) => console.log('     ' + l.slice(0, 200)));
  }
} catch (e) {
  console.error('探测失败：', e.message);
  process.exitCode = 1;
} finally {
  if (chrome) chrome.kill();
  if (server) server.close();
}
