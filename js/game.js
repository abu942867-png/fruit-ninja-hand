/* ==========================================================================
 * game.js —— 游戏世界：主循环更新、难度曲线、生成器、线段-圆切割判定、
 *             计分 / 生命 / Combo 结算 / 炸弹与游戏结束流程
 * 所有物理均使用 dt（秒），与帧率解耦；dt 已在 main.js clamp 到 1/30。
 * ======================================================================== */
(function () {
  'use strict';
  window.FN = window.FN || {};

  /**
   * 线段-圆相交检测（核心碰撞算法）：
   * 把圆心投影到线段上，投影参数 t 截断到 [0,1] 得到线段上离圆心最近的点，
   * 最近距离 ≤ r 则相交。O(1)，每帧对每个水果执行一次。
   */
  function segCircle(x1, y1, x2, y2, cx, cy, r) {
    var dx = x2 - x1, dy = y2 - y1;
    var len2 = dx * dx + dy * dy;
    var t = len2 > 0 ? ((cx - x1) * dx + (cy - y1) * dy) / len2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    var px = x1 + dx * t, py = y1 + dy * t; // 线段上离圆心最近的点
    var ddx = cx - px, ddy = cy - py;
    return ddx * ddx + ddy * ddy <= r * r;
  }

  function GameWorld() {
    this.reset();
  }

  GameWorld.prototype.reset = function () {
    this.fruits = [];       // 空中整果
    this.halves = [];       // 切半飞出的残块
    this.score = 0;
    this.lives = 3;
    this.elapsed = 0;       // 本局已进行时间（秒）
    this.spawnTimer = 0.8;  // 距下次生成
    this.swingHits = 0;     // 本次挥砍累计命中数
    this.swingIdle = 0;     // 挥砍停止时长（用于结算 Combo）
    this.lastHitX = 0; this.lastHitY = 0;
    this.hitStop = 0;       // 顿帧剩余时间（main.js 消费）
    this.over = false;      // 游戏彻底结束（可切到结算画面）
    this.dying = false;     // 切中炸弹后的"临终"演出阶段
    this.deathTimer = 0;
    this.W = 800; this.H = 600;
    this.gravity = 1000;
  };

  GameWorld.prototype.start = function (W, H) {
    this.reset();
    this.W = W; this.H = H;
    // 重力随画布高度缩放：分辨率再高抛物线手感也一致
    this.gravity = H * FN.config.gravityScale;
  };

  /**
   * 难度曲线：
   * · 生成频率：前 10 秒 1 个/秒，之后线性爬升，封顶 2.5 个/秒；
   * · 同屏上限：3 个起步，逐步到 8 个；
   * · 炸弹概率：5% 起步，约 2.5 分钟后渐升到 18%；
   * · 多果同抛：15 秒后解锁双抛，35 秒后 2~4 个扇形抛出。
   */
  GameWorld.prototype.difficulty = function () {
    var t = this.elapsed, cfg = FN.config;
    var rate = t < 10 ? cfg.baseSpawnRate
      : Math.min(cfg.maxSpawnRate, cfg.baseSpawnRate + (t - 10) * 0.03);
    var maxOn = Math.min(cfg.maxOnScreen, 3 + Math.floor(t / 12));
    var bombProb = Math.min(cfg.bombProbMax, cfg.bombProbStart + t * 0.0009);
    var multi = 1;
    if (t >= 35) {
      var r = Math.random();
      multi = r < 0.40 ? 1 : r < 0.75 ? 2 : r < 0.93 ? 3 : 4;
    } else if (t >= 15) {
      multi = Math.random() < 0.3 ? 2 : 1;
    }
    return { rate: rate, maxOn: maxOn, bombProb: bombProb, multi: multi };
  };

  GameWorld.prototype.update = function (dt, blades) {
    if (this.over) return;

    // 切中炸弹后的临终演出：停生成、停判定，物理继续，计时结束
    if (this.dying) {
      this.deathTimer -= dt;
      this._updateBodies(dt);
      if (this.deathTimer <= 0) this.over = true;
      return;
    }

    this.elapsed += dt;
    var d = this.difficulty();

    // ---- 生成器：频率随难度曲线，间隔加随机抖动 ----
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = (0.55 + Math.random() * 0.5) / d.rate;
      if (this.fruits.length < d.maxOn) {
        this._spawnEvent(d);
        FN.audio.playSound('throw'); // 抛出音效（原版 throw.mp3，缺失自动合成兜底）
      }
    }

    // ---- 切割判定：每条刀光（双手/鼠标）独立判定 ----
    var anyCutting = false;
    for (var b = 0; b < blades.length; b++) {
      if (blades[b].cutting) {
        anyCutting = true;
        var seg = blades[b].getSegment();
        if (seg) this._trySlice(seg);
      }
    }

    // ---- Combo 结算：速度低于阈值或间隔超 ~250ms 视为挥砍结束 ----
    if (anyCutting) {
      this.swingIdle = 0;
    } else {
      this.swingIdle += dt;
      if (this.swingIdle > FN.config.swingEndGap && this.swingHits > 0) {
        this._settleCombo();
      }
    }

    this._updateBodies(dt);
  };

  /** 菜单/结算画面下只更新残块物理，不生成不判定 */
  GameWorld.prototype.updateIdle = function (dt) {
    this._updateBodies(dt);
  };

  /** 物理推进：整果、残块、漏切检测、炸弹引信火花 */
  GameWorld.prototype._updateBodies = function (dt) {
    var i, f;
    for (i = this.fruits.length - 1; i >= 0; i--) {
      f = this.fruits[i];
      f.update(dt, this.gravity);
      // 炸弹引信持续冒火花
      if (f.isBomb) FN.effects.spawnSpark(f.x, f.y - f.r * 0.85);
      // 完整水果落出屏幕底部 → 漏切（炸弹不算）
      if (f.y - f.r > this.H + 20 && f.vy > 0) {
        this.fruits.splice(i, 1);
        if (!f.isBomb && !this.dying) this._miss(f);
      }
    }
    for (i = this.halves.length - 1; i >= 0; i--) {
      var h = this.halves[i];
      h.update(dt, this.gravity);
      if (h.isOff(this.H)) this.halves.splice(i, 1);
    }
  };

  /** 漏切惩罚：失去 1 条命，3 条命耗尽游戏结束 */
  GameWorld.prototype._miss = function (f) {
    this.lives--;
    FN.effects.flash(0.16, '255,60,60');
    FN.effects.addText(f.x, this.H - 60, 'MISS', '#ff6b6b', 28);
    FN.audio.playMiss();
    if (this.lives <= 0) this.over = true;
  };

  /** 挥砍线段 vs 每个水果的圆形碰撞体 */
  GameWorld.prototype._trySlice = function (seg) {
    for (var i = this.fruits.length - 1; i >= 0; i--) {
      var f = this.fruits[i];
      if (segCircle(seg.x1, seg.y1, seg.x2, seg.y2, f.x, f.y, f.r)) {
        if (f.isBomb) {
          this._hitBomb(f, i);
          return; // 爆炸后本帧不再处理其他切割
        }
        this._sliceFruit(f, i, seg);
      }
    }
  };

  /** 切开水果：计分、果汁、残渍、切半、顿帧、累计 Combo */
  GameWorld.prototype._sliceFruit = function (f, idx, seg) {
    this.fruits.splice(idx, 1);
    this.score += f.type.score;
    this.swingHits++;
    this.lastHitX = f.x; this.lastHitY = f.y;
    // 果汁飞溅（沿挥砍方向扇形喷出）+ 屏幕残留 + 切中闪光 + 得分飘字
    FN.effects.spawnJuice(f.x, f.y, f.type.juice, 18, seg.angle);
    FN.effects.splat(f.x, f.y, f.type.juice);
    FN.effects.addFlash(f.x, f.y, seg.angle);
    FN.effects.addText(f.x, f.y - f.r - 8, '+' + f.type.score, '#ffffff', 24);
    FN.audio.playSound('splatter'); // 原版切水声，缺失自动合成兜底
    // 切半：两半沿切口法线分离飞出
    var halves = FN.fruits.sliceFruit(f, seg.angle);
    this.halves.push(halves[0], halves[1]);
    // hit-stop：顿帧增强打击感（由 main.js 把时间缩放为 0）
    this.hitStop = FN.config.hitStopTime;
  };

  /** 切中炸弹：爆炸 + 震屏 + 红闪，进入临终演出后游戏结束 */
  GameWorld.prototype._hitBomb = function (f, idx) {
    this.fruits.splice(idx, 1);
    this.lives = 0;
    this.dying = true;
    this.deathTimer = 1.2;
    FN.effects.explode(f.x, f.y);
    FN.audio.playSound('boom'); // 原版爆炸声，缺失自动合成兜底
  };

  /** 挥砍结束结算 Combo：≥3 个触发额外加分与特效文字 */
  GameWorld.prototype._settleCombo = function () {
    var hits = this.swingHits;
    this.swingHits = 0;
    this.swingIdle = 0;
    if (hits >= FN.config.comboMinHits) {
      var bonus = hits * 2;
      this.score += bonus;
      FN.effects.addText(this.lastHitX, this.lastHitY - 60,
        'Combo x' + hits + '! +' + bonus, '#ffd76a', 46);
      FN.audio.playCombo();
    }
  };

  /** 一次生成事件：1~4 个水果扇形抛出，可能混入 1 个炸弹 */
  GameWorld.prototype._spawnEvent = function (d) {
    var n = d.multi;
    var bombFirst = Math.random() < d.bombProb;
    var x0 = this.W * (0.18 + Math.random() * 0.64); // 扇形抛出原点
    for (var k = 0; k < n; k++) {
      var type = (k === 0 && bombFirst) ? FN.fruits.BOMB : FN.fruits.randomType();
      this.fruits.push(this._throwOne(type, x0, k, n));
    }
  };

  /**
   * 抛物线抛出：从屏幕底部以随机初速度、角度抛起，
   * 顶点高度取屏幕的 55%~90%，水平速度指向场内随机落点。
   */
  GameWorld.prototype._throwOne = function (type, x0, k, n) {
    // 半径标定：原版按 640×480 设计，按屏幕短边等比放大，限制范围防极端
    var rs = Math.min(this.W, this.H) / 750;
    rs = Math.max(0.85, Math.min(2.0, rs));
    var r = type.radius * rs;
    var g = this.gravity;
    var y0 = this.H + r + 10;
    var peakH = this.H * (0.55 + Math.random() * 0.35);
    var vy = -Math.sqrt(2 * g * peakH);  // 由顶点高度反推竖直初速度
    var tUp = -vy / g;
    var targetX = this.W * (0.2 + Math.random() * 0.6);
    var vx = (targetX - x0) / (tUp * 1.7) + (Math.random() - 0.5) * 120;
    // 扇形抛出：同批水果横向散开
    var x = x0 + (k - (n - 1) / 2) * 30 + (Math.random() - 0.5) * 30;
    vx += (k - (n - 1) / 2) * 60;
    return new FN.fruits.Fruit(type, x, y0, vx, vy, rs);
  };

  GameWorld.prototype.draw = function (ctx) {
    var i;
    for (i = 0; i < this.halves.length; i++) this.halves[i].draw(ctx);
    for (i = 0; i < this.fruits.length; i++) this.fruits[i].draw(ctx);
  };

  FN.game = { World: GameWorld, segCircle: segCircle };
})();
