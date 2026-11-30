/**
 * 快照：把 GameController 实例整理成一份「人能读、哈希稳定」的 JSON。
 *
 * 设计约束（违反任何一条，P0 的门禁就不成立）：
 *   1. 这个函数会被 toString() 后注入页面执行，所以**不能引用任何外部变量**。
 *   2. 只读 inst 上的字段，不调用任何会改变游戏状态的方法。
 *   3. 数值统一 round 到 2~3 位小数：浮点末位抖动不该让哈希变红。
 *   4. 缺字段不在这里抛错（P0 第 3 步会把它升级成硬失败），先收集到 _missing 里。
 */

export function readSnapshot(inst) {
  // ⚠ 常量必须写在函数体内：这个函数会被 toString() 注入页面，
  //   注入后它就和本文件的作用域断开了，任何外部变量都会变成 undefined。
  const SCREEN_H = 1334;   // 一屏 = 游戏世界高度，用来把世界坐标 y 换算成「第几屏」
  const missing = [];
  // 取一个字段，缺了就记一笔（但不吞掉错误——记录路径，让上层能报出来）
  const get = (obj, key, path) => {
    const v = obj == null ? undefined : obj[key];
    if (v === undefined) missing.push(path);
    return v;
  };
  // 浮点归一：两位小数。非数字原样返回，避免把 null 变成 0
  const r2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : v);
  const r3 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v);

  const st = get(inst, 'state', 'state') || {};
  const p = get(inst, 'player', 'player') || {};

  // ---- 阶段：游戏里没有现成的 phase 字符串，只能从三个布尔推导 ----
  // state.started = 点过「开始」；state.gameOver = 已结算；两个面板只在菜单/结算页能开
  const started = !!get(st, 'started', 'state.started');
  const gameOver = !!get(st, 'gameOver', 'state.gameOver');
  let phase = 'menu';
  if (started) phase = gameOver ? 'result' : 'playing';
  const paused = !!(get(st, 'rankOpen', 'state.rankOpen') || get(st, 'shopOpen', 'state.shopOpen'));

  // ---- 道具：items 里放的**就是活着的道具**（死的那一条当场 splice 掉）----
  const rawItems = get(inst, 'items', 'items');
  const items = (Array.isArray(rawItems) ? rawItems : []).map((it) => {
    const o = {
      type: it.type,
      // branch 类没有 x（位置由 side + len 决定），这里显式写 null：
      // 用 undefined 会被 JSON.stringify 丢掉，字段忽有忽无会让哈希不稳定
      x: it.x === undefined ? null : r2(it.x),
      y: r2(it.y),
      r: it.r === undefined ? null : r2(it.r),
    };
    if (it.side !== undefined) o.side = it.side;
    if (it.len !== undefined) o.len = r2(it.len);
    if (it.topple !== undefined) o.topple = r2(it.topple);
    if (it.flying) o.flying = true;
    return o;
  });

  const waterY = get(inst, 'waterY', 'waterY');
  const playerY = r2(get(p, 'y', 'player.y'));

  return {
    // 时间：clockTime 是局内累计秒数（时间类字段，哈希时会排除）
    t: r3(get(inst, 'clockTime', 'clockTime')),
    phase,
    paused,
    seed: globalThis.__qaSeed ?? null,

    // 相机与进度
    camY: r2(get(inst, 'camY', 'camY')),
    // 第几屏：用 maxH（累计爬到多高，px）除以**设计屏高 1334**。
    // 不用 player.y：那是屏内坐标（0~H），推不出深度；也不用 inst.H，
    // 因为 H 随窗口大小变，进了哈希就会让「换个窗口大小哈希就不同」。
    screen: typeof get(st, 'maxH', 'state.maxH') === 'number'
      ? Math.floor(get(st, 'maxH', 'state.maxH') / SCREEN_H) + 1
      : null,
    score: r2(get(st, 'score', 'state.score')),
    maxH: r2(get(st, 'maxH', 'state.maxH')),
    bestScore: r2(get(st, 'bestScore', 'state.bestScore')),

    // 经济：coins/diamonds 是**本局**，total* 是跨局总账
    coins: get(st, 'coins', 'state.coins'),
    diamonds: get(st, 'diamonds', 'state.diamonds'),
    totalCoins: get(st, 'totalCoins', 'state.totalCoins'),
    totalDiamonds: get(st, 'totalDiamonds', 'state.totalDiamonds'),

    // 蓄力
    charge: {
      charging: !!get(inst, 'charging', 'charging'),
      t: r3(get(inst, 'chargeT', 'chargeT')),
      // chargeSeg 是「正在踩的那张蹦床」对象，不是数字。
      // 直接序列化会把一整棵 Cocos 节点树塞进 JSON（还能踩到循环引用），所以只留布尔。
      onTrampoline: !!get(inst, 'chargeSeg', 'chargeSeg'),
      dist: r2(get(inst, 'chargeDist', 'chargeDist')),
    },

    // 角色
    player: {
      x: r2(get(p, 'x', 'player.x')),
      y: playerY,
      vx: r2(get(p, 'vx', 'player.vx')),
      vy: r2(get(p, 'vy', 'player.vy')),
      rot: r2(get(p, 'rot', 'player.rot')),
      facing: get(p, 'facing', 'player.facing'),
      rising: !!get(p, 'rising', 'player.rising'),
      invincible: r3(get(p, 'invincible', 'player.invincible')),
    },

    // 幽灵与雾
    fog: {
      active: (get(inst, 'fogT', 'fogT') || 0) > 0,
      t: r2(get(inst, 'fogT', 'fogT')),
      pop: r2(get(inst, 'fogPop', 'fogPop')),
    },

    // 水：源码判死条件是 `player.y + r > waterY`，说明**世界 y 向下增长**。
    //   所以 gap = waterY - player.y：正数 = 水面在人下方（安全），到 0 及以下就是被淹。
    water: {
      y: r2(waterY),
      gap: typeof waterY === 'number' && typeof playerY === 'number' ? r2(waterY - playerY) : null,
    },

    items,
    itemCount: items.length,

    // 木笼：cageHits 0~3（3=已碎）
    cage: { on: !!get(inst, 'cageState', 'cageState'), hits: get(inst, 'cageHits', 'cageHits') },

    // 藤蔓：不是道具，自己一份状态
    vine: {
      exists: get(inst, 'vineTrap', 'vineTrap') !== null,
      bound: !!get(inst, 'vineBound', 'vineBound'),
      bindT: r2(get(inst, 'vineBindT', 'vineBindT')),
    },

    // 滑翔伞 / 药水（内部还叫 rocket，见源码注释）
    glide: {
      planeFly: r2(get(inst, 'planeFly', 'planeFly')),
      rocketFly: r2(get(inst, 'rocketFly', 'rocketFly')),
      energy: r2(get(inst, 'energy', 'energy')),
    },
    power: {
      magnet: r2(get(inst, 'magnetT', 'magnetT')),
      potion: r2(get(inst, 'potionT', 'potionT')),
    },

    // 存档：只读脏标记和序号，不读 localStorage
    save: { dirty: !!get(inst, 'saveDirty', 'saveDirty'), seq: get(inst, 'saveSeq', 'saveSeq') },

    // 缺字段清单（P0 第 3 步会把它变成硬失败）
    _missing: missing,
  };
}

/**
 * 生成「注入页面执行」的整段表达式。
 * 与 readSnapshot 分开写：定位实例属于 Node 侧的胶水，快照本身保持纯函数。
 */
export function makeSnapshotExpr() {
  return `(async () => {
    if (typeof System === 'undefined') return { error: '页面上没有 System（不是 SystemJS 产物？）' };
    let cc;
    try { cc = await System.import('cc'); }
    catch (e) { return { error: 'System.import("cc") 失败: ' + e }; }

    // 等场景加载完（最多 15 秒）。这是等待条件，不是 sleep。
    for (let i = 0; i < 150 && !cc.director.getScene(); i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    const scene = cc.director.getScene();
    if (!scene) return { error: '场景 15 秒内没加载出来' };
    const Cls = cc.js.getClassByName('GameController');
    if (!Cls) return { error: '找不到类 GameController（产物被混淆了？）' };

    // 广度优先找挂着这个组件的节点
    let inst = null;
    const stack = [scene];
    while (stack.length && !inst) {
      const node = stack.pop();
      inst = node.getComponent(Cls) || null;
      if (!inst) node.children.forEach(c => stack.push(c));
    }
    if (!inst) return { error: '场景里没有 GameController 实例' };

    // 暴露给后续注入用（同一页面里多次取快照不必重新找）
    globalThis.__qaInst = inst;
    globalThis.__qaCC = cc;

    const snap = (${readSnapshot.toString()})(inst);
    snap._view = {
      W: inst.W, H: inst.H,
      vsW: cc.view.getVisibleSize().width,
      vsH: cc.view.getVisibleSize().height,
      dpr: globalThis.devicePixelRatio,
    };
    return snap;
  })()`;
}
