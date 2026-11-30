"""零依赖静态服务：给构建产物起一个 http 地址。

为什么不能直接双击 index.html：
    Cocos 的产物走 SystemJS，它用 fetch 去读 src/import-map.json 和各个模块；
    浏览器在 file:// 下禁止 fetch（origin 为 null），import map 读不到，
    'cc' 这个裸模块名就没法解析，引擎压根不启动 —— 表现就是一块灰屏。

用法：
    python tools/qa/serve.py
    python tools/qa/serve.py "D:/game/okbeng/build/web-mobile-001" 7456
"""

import http.server
import os
import sys

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else r"D:\game\okbeng\build\web-mobile-001")
PORT = int(sys.argv[2] if len(sys.argv) > 2 else os.environ.get("PORT", 7456))

# 显式指定，不依赖 Windows 注册表里的 MIME 映射。
# .wasm 类型错了 WebAssembly 会静默失败，.js 类型错了会被当成下载。
EXTRA_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".wasm": "application/wasm",
    ".bin": "application/octet-stream",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".ttf": "font/ttf",
    ".fnt": "text/plain",
    ".txt": "text/plain; charset=utf-8",
}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def guess_type(self, path):
        ext = os.path.splitext(str(path))[1].lower()
        if ext in EXTRA_TYPES:
            return EXTRA_TYPES[ext]
        return super().guess_type(path)

    def end_headers(self):
        # 关掉缓存：每次打开都是最新产物，避免测到旧文件
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        # 默认每请求打一行，跑游戏会有几百行噪音，只留错误
        if not str(args[1] if len(args) > 1 else "").startswith("2"):
            super().log_message(fmt, *args)


def main():
    if not os.path.exists(os.path.join(ROOT, "index.html")):
        print(f"[x] {ROOT} 下没有 index.html，不像是一个 web 构建产物")
        sys.exit(1)

    with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler) as httpd:
        print(f"服务已启动  http://127.0.0.1:{PORT}")
        print(f"根目录      {ROOT}")
        print("按 Ctrl+C 停止")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n已停止")


if __name__ == "__main__":
    main()
