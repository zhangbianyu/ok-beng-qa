"""P0 探测：验证一份 web-mobile 构建产物是否「可驱动」。

做四件事，全部在游戏外部完成，不改游戏一行代码：
    1. 起一个静态服务指向构建目录（Cocos 产物必须走 http，不能 file://）
    2. 用 Playwright 拉起本机 Chrome，headless 打开它
    3. 通过 System.import('cc') 拿引擎，再按类名取到 GameController 实例
    4. 打印实例上的字段清单，证明「私有字段在运行时读得到」

用法：
    python tools/qa/probe/probe.py
    python tools/qa/probe/probe.py "D:/game/okbeng/build/web-mobile-001"
    set PROBE_URL=file:///D:/game/okbeng/build/web-mobile-001/index.html  # 验证 file:// 会失败

依赖：pip install playwright（浏览器复用本机 Chrome，不用 playwright install chromium）
"""

import functools
import http.server
import json
import os
import sys
import threading
import time
from datetime import datetime
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else r"D:\game\okbeng\build\web-mobile-001").resolve()
OUT_DIR = HERE / "out"
PORT = int(os.environ.get("PROBE_PORT", 7456))
PROBE_URL = os.environ.get("PROBE_URL", "")

# 服务端 MIME：.wasm 类型错了 WebAssembly 会静默失败
EXTRA_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".wasm": "application/wasm",
    ".bin": "application/octet-stream",
    ".png": "image/png",
    ".mp3": "audio/mpeg",
    ".ttf": "font/ttf",
}


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    """只服务目录内容，不往终端刷每请求日志。"""

    def guess_type(self, path):
        ext = os.path.splitext(str(path))[1].lower()
        return EXTRA_TYPES.get(ext) or super().guess_type(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


def start_server(root: Path):
    class QuietServer(http.server.ThreadingHTTPServer):
        daemon_threads = True
        allow_reuse_address = True

        def handle_error(self, request, client_address):
            # 浏览器会主动掐断部分请求（预加载、范围请求），BrokenPipe 是正常的，不要刷栈
            exc = sys.exc_info()[1]
            if isinstance(exc, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)):
                return
            super().handle_error(request, client_address)

    handler = functools.partial(QuietHandler, directory=str(root))
    httpd = QuietServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


# 在页面里执行：取引擎 → 找组件实例 → 读出字段
JS_PROBE = """
(async () => {
  const out = { ok: false };
  if (typeof System === 'undefined') {
    return { ...out, error: '页面上没有 System（不是 SystemJS 产物？）' };
  }

  let cc;
  try { cc = await System.import('cc'); }
  catch (e) { return { ...out, error: 'System.import("cc") 失败: ' + e }; }

  // scene 可能还没加载完，最多等 15 秒
  for (let i = 0; i < 60 && !cc.director.getScene(); i++) {
    await new Promise(r => setTimeout(r, 250));
  }
  const scene = cc.director.getScene();
  out.scene = scene ? (scene.name || scene._name || '(未命名)') : null;
  out.directorInited = !!scene;

  const Cls = cc.js.getClassByName('GameController');
  out.classFound = !!Cls;
  if (!Cls) return out;

  // 广度优先找挂着这个组件的节点
  let inst = null;
  const stack = scene ? [scene] : [];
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
  const probeFields = ['coins','coinStr','fogT','fogPop','state','needRestart','chargeT',
                       'charging','debugFocus','waterY','energy','items','planeFly'];
  out.values = {};
  for (const k of probeFields) {
    if (!(k in inst)) continue;
    const v = inst[k];
    out.values[k] = (v !== null && typeof v === 'object')
      ? (Array.isArray(v) ? 'Array(' + v.length + ')' : 'Object{' + Object.keys(v).length + '}')
      : String(v).slice(0, 30);
  }
  out.ok = true;
  return out;
})()
"""


def main():
    if not (ROOT / "index.html").exists():
        print(f"[x] {ROOT} 下没有 index.html，不是 web 产物")
        return 1

    httpd = None
    if PROBE_URL:
        print(f"[1/4] 跳过静态服务，直接打开  {PROBE_URL}")
    else:
        httpd = start_server(ROOT)
        print(f"[1/4] 静态服务  http://127.0.0.1:{PORT}  →  {ROOT}")

    # 从产物里的 settings.json 读引擎版本与 debug 开关，比在页面里翻 API 可靠
    try:
        st = json.loads((ROOT / "src/settings.json").read_text(encoding="utf-8"))
        print(f"      产物声明  CocosEngine={st.get('CocosEngine')}  "
              f"debug={st.get('engine', {}).get('debug')}  "
              f"platform={st.get('engine', {}).get('platform')}")
    except Exception:
        print("      [!] 读不到 src/settings.json")

    console_lines = []

    with sync_playwright() as p:
        # channel="chrome" 直接用本机已装的 Chrome，省掉下载一份 Chromium
        browser = p.chromium.launch(
            channel="chrome",
            headless=True,
            args=[
                "--enable-unsafe-swiftshader",  # headless 无 GPU，用软件渲染跑 WebGL2
                "--use-gl=angle",
                "--use-angle=swiftshader",
            ],
        )
        page = browser.new_page(viewport={"width": 720, "height": 1280})

        page.on("console", lambda m: console_lines.append(f"[{m.type}] {m.text}"))
        page.on("pageerror", lambda e: console_lines.append(f"[exception] {e}"))

        print(f"[2/4] Chrome 已启动  {browser.version}")
        url = PROBE_URL or f"http://127.0.0.1:{PORT}/index.html"
        page.goto(url, wait_until="domcontentloaded")
        print("[3/4] 已打开游戏页面，等待引擎启动…")

        result = None
        for _ in range(30):
            try:
                value = page.evaluate(JS_PROBE)
            except Exception as e:
                value = {"error": f"evaluate 失败: {e}"}
            if value and value.get("directorInited"):
                result = value
                if value.get("instanceFound"):
                    break
            time.sleep(1)

        print("[4/4] 探测结果\n")
        if not result:
            print("  [x] 引擎 30 秒内没起来")
        elif result.get("error"):
            print(f"  [x] {result['error']}")
        else:
            print(f"  场景          {result.get('scene')}")
            print(f"  类名可见      {'[ok] GameController' if result.get('classFound') else '[x] 找不到（大概率被混淆了）'}")
            print(f"  实例可取      {'[ok]' if result.get('instanceFound') else '[x]'}")
            if result.get("instanceFound"):
                print(f"  可读字段数    {result.get('fieldCount')}")
                print("  关键字段值：")
                for k, v in (result.get("values") or {}).items():
                    print(f"     {k:<12} = {v}")
                names = result.get("fieldNames") or []
                print(f"\n  字段清单（前 40 个 / 共 {len(names)}）：")
                print("     " + ", ".join(names[:40]))

        # Math.random 能否被外部替换 —— 决定种子化要不要改游戏
        rnd = page.evaluate("""() => {
            const orig = Math.random;
            let writable = false;
            try { Math.random = () => 0.5; writable = Math.random() === 0.5; } catch (e) {}
            Math.random = orig;
            return { writable };
        }""")
        print(f"\n  Math.random 可替换  {'[ok] 可（外部种子化成立）' if rnd.get('writable') else '[x] 不可'}")

        OUT_DIR.mkdir(parents=True, exist_ok=True)
        shot = OUT_DIR / f"shot-{ROOT.name}.png"
        page.screenshot(path=str(shot))
        print(f"  截图                {shot}")

        (OUT_DIR / f"probe-{ROOT.name}.json").write_text(
            json.dumps(
                {"target": str(ROOT), "at": datetime.now().isoformat(timespec="seconds"),
                 "result": result, "console": console_lines[:50]},
                ensure_ascii=False, indent=2,
            ),
            encoding="utf-8",
        )

        if console_lines:
            print("\n  控制台（前 15 条）：")
            for line in console_lines[:15]:
                print("     " + line[:200].replace("\n", " "))

        browser.close()

    if httpd:
        httpd.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
