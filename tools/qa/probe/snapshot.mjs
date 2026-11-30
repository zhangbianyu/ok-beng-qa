/**
 * P0 第 1 步：把游戏状态抓成一份结构化快照。
 *
 * 做三件事：
 *   1. 起静态服务 + headless Chrome，打开构建产物
 *   2. 通过 System.import('cc') 找到 GameController 实例
 *   3. 用 lib/snapshot.js 的 readSnapshot 读出状态，打印成 JSON
 *
 * 用法：
 *   node tools/qa/probe/snapshot.mjs                          # 只抓菜单页
 *   node tools/qa/probe/snapshot.mjs --start                   # 抓菜单页 + 点开始后再抓一帧
 *   node tools/qa/probe/snapshot.mjs "D:/other/build" --start
 */

import fs from 'node:fs';
import path from 'node:path';
import { startServer, openGame, waitUntil } from '../lib/browser.mjs';
import { makeSnapshotExpr } from '../lib/snapshot.js';

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const positional = argv.filter((a) => !a.startsWith('--'));
const ROOT = path.resolve(positional[0] || 'D:/game/okbeng/build/web-mobile-001');
const PORT = Number(process.env.QA_PORT || 7460);
const CDP_PORT = Number(process.env.QA_CDP_PORT || 9333);
const DO_START = flags.has('--start');

/** 数一数快照里有多少个「叶子」字段（嵌套对象/数组都摊平），用来对 ≥30 的门槛 */
function countLeaves(v, acc = { n: 0 }) {
  if (v === null || typeof v !== 'object') { acc.n++; return acc.n; }
  if (Array.isArray(v)) { v.forEach((x) => countLeaves(x, acc)); return acc.n; }
  for (const [k, x] of Object.entries(v)) {
    if (k.startsWith('_')) continue;          // _missing / _view 不算业务字段
    countLeaves(x, acc);
  }
  return acc.n;
}

/**
 * demo 坐标（左上原点）→ 屏幕 CSS 像素（左上原点）。
 * 这三行是整个点击系统的地基，写错的表现是「点了没反应」，不会报错。
 * 依据是游戏自己的 uiToDemo()：x = uiX + (W-vsW)/2，y = (H+vsH)/2 - uiY，这里求逆。
 */
const DEMO_TO_CSS = `(dm) => {
  const cc = globalThis.__qaCC, inst = globalThis.__qaInst;
  const vs = cc.view.getVisibleSize();
  const r = cc.game.canvas.getBoundingClientRect();
  const scale = Math.min(r.width / vs.width, r.height / vs.height);   // SHOW_ALL
  const offX = (r.width - vs.width * scale) / 2;
  const offY = (r.height - vs.height * scale) / 2;
  const uiX = dm.x - (inst.W - vs.width) / 2;
  const uiY = (inst.H + vs.height) / 2 - dm.y;
  return { x: r.left + offX + uiX * scale, y: r.top + offY + (vs.height - uiY) * scale };
}`;

let server, page;

try {
  if (!fs.existsSync(path.join(ROOT, 'index.html'))) throw new Error(`${ROOT} 下没有 index.html，不是 web 产物`);
  server = await startServer(ROOT, PORT);
  console.log(`[1/5] 静态服务  http://127.0.0.1:${PORT}  →  ${ROOT}`);

  page = await openGame({ url: `http://127.0.0.1:${PORT}/index.html`, cdpPort: CDP_PORT });
  console.log(`[2/5] Chrome    ${page.version.Browser}`);
  console.log(`[3/5] 已打开游戏，等场景与实例…`);

  // 页面里可能有瞬时的 error（场景还在加载），轮询到拿到快照为止
  const snap = await waitUntil(
    async () => {
      const v = await page.evaluate(makeSnapshotExpr());
      return v && !v.error ? v : null;
    },
    { timeout: 30000, interval: 300, label: '场景 + GameController 实例' }
  );
  const s1 = snap.value;
  console.log(`[4/5] 快照（${s1.phase}）  ${snap.ms}ms`);

  const report = (s) => {
    // items 单独报数量：否则 100 多个道具会把「≥30 字段」这条门槛冲成无意义的数字
    const { items, ...rest } = s;
    console.log(`      阶段      ${s.phase}${s.paused ? '（面板打开=暂停）' : ''}`);
    console.log(`      本局金币  ${s.coins}   钻石 ${s.diamonds}   分数 ${s.score}   第 ${s.screen} 屏`);
    console.log(`      水面y     ${s.water.y}   人到水面 ${s.water.gap}${s.water.gap > 0 ? '（安全）' : '（已淹）'}`);
    console.log(`      雾        ${s.fog.active ? '在' : '无'} (t=${s.fog.t})`);
    console.log(`      蓄力      ${s.charge.charging ? '在蓄' : '无'} t=${s.charge.t} 踩床=${s.charge.onTrampoline}`);
    console.log(`      道具      ${s.itemCount} 个`);
    console.log(`      字段      ${countLeaves(rest)} 个叶子（门槛 ≥30，不含 items）`);
    if (s._missing?.length) console.log(`      ⚠️ 缺字段  ${s._missing.join(', ')}`);
  };
  report(s1);

  // ---------- 可选：点「开始」再抓一帧 ----------
  if (DO_START) {
    const startBtn = await page.evaluate(`(() => globalThis.__qaInst.startBtn)()`);
    const center = { x: startBtn.x + startBtn.w / 2, y: startBtn.y + startBtn.h / 2 };
    const css = await page.evaluate(`(${DEMO_TO_CSS})(${JSON.stringify(center)})`);
    console.log(`\n[5/5] 点「开始」  demo(${Math.round(center.x)},${Math.round(center.y)}) → css(${Math.round(css.x)},${Math.round(css.y)})`);
    await page.tap(css.x, css.y);

    // 等「阶段真的变了」，不靠固定 sleep
    const w = await waitUntil(
      async () => {
        const s = await page.evaluate(makeSnapshotExpr());
        return s && s.phase === 'playing' ? s : null;
      },
      { timeout: 5000, interval: 100, label: "phase 从 menu 变成 playing" }
    );
    // 再等一小段局内时间，让道具和相机有东西可看
    const s2 = (await waitUntil(
      async () => {
        const s = await page.evaluate(makeSnapshotExpr());
        return s && s.t > 0.6 ? s : null;
      },
      { timeout: 8000, interval: 100, label: '局内时间 t > 0.6s' }
    )).value;

    console.log(`      phase 切换耗时 ${w.ms}ms，t=${s2.t}s`);
    report(s2);

    const outDir = path.join(import.meta.dirname, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    const f = path.join(outDir, `snapshot-${path.basename(ROOT)}.json`);
    fs.writeFileSync(f, JSON.stringify({ at: new Date().toISOString(), menu: s1, playing: s2 }, null, 2));
    console.log(`\n      完整 JSON → ${f}`);
    console.log(`\n  playing 快照（前 60 行）：`);
    console.log(JSON.stringify(s2, null, 2).split('\n').slice(0, 60).join('\n'));
  } else {
    console.log(`\n  ${JSON.stringify(s1, null, 2).split('\n').slice(0, 40).join('\n')}`);
  }

  if (s1._missing?.length) process.exitCode = 1;
} catch (e) {
  console.error('\n❌ 抓快照失败：', e.message);
  process.exitCode = 1;
} finally {
  if (page) await page.close();
  if (server) server.close();
}
