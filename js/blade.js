/* ==========================================================================
 * blade.js —— 刀光轨迹：One Euro 自适应平滑、速度阈值挥砍判定、
 *             外推点渲染（透明度递减）、双色相（双手各一条刀光）
 * 数据来源无关：手势模式和鼠标模式都只是往里面 pushPoint(x, y, t)。
 * ======================================================================== */
(function () {
  'use strict';
  window.FN = window.FN || {};

  /* ---------------- One Euro Filter（自适应平滑） ----------------
   * 思路：截止频率随速度自适应 ——
   *   快挥：|dx| 大 → cutoff 高 → alpha 接近 1 → 弱平滑、零延迟；
   *   静止：|dx| 小 → cutoff 低 → alpha 小 → 强平滑、不抖动。
   * alpha = 1 / (1 + τ/dt)，τ = 1/(2π·cutoff)，cutoff = minCutoff + β·|dx|
   * ---------------------------------------------------------------- */
  var ONE_EURO_MIN_CUTOFF = 1.2;  // 静止时的截止频率（Hz），越小越稳
  var ONE_EURO_BETA = 0.025;      // 速度系数（px/s → Hz），越大快挥越跟手

  function OneEuro() {
    this.xPrev = null;
    this.tPrev = 0;
  }
  OneEuro.prototype.reset = function () { this.xPrev = null; };
  OneEuro.prototype.filter = function (x, t) {
    if (this.xPrev === null) {
      this.xPrev = x; this.tPrev = t;
      return x;
    }
    var dt = t - this.tPrev;
    if (dt <= 0) dt = 1e-3;
    var dx = (x - this.xPrev) / dt;                       // 原始速度 px/s
    var cutoff = ONE_EURO_MIN_CUTOFF + ONE_EURO_BETA * Math.abs(dx);
    var tau = 1 / (2 * Math.PI * cutoff);
    var alpha = 1 / (1 + tau / dt);
    var xHat = this.xPrev + alpha * (x - this.xPrev);
    this.xPrev = xHat; this.tPrev = t;
    return xHat;
  };

  /* ---------------- 刀光 ---------------- */
  function Blade(hue) {
    this.hue = hue == null ? 190 : hue; // 刀光色相（默认青，副手可用品红等）
    this.points = [];        // 轨迹点 {x, y, t, ext}，ext=外推点
    this.euroX = new OneEuro();
    this.euroY = new OneEuro();
    this.speed = 0;          // 最近一段的速度（px/秒）
    this.cutting = false;    // 当前是否处于"挥砍"状态
    this.lastPushTime = 0;
  }

  /**
   * 推入一个刀尖采样点（ext=true 表示丢帧期间的速度外推点）。
   * 间隔过长（手丢失后重现/鼠标停顿后继续）→ 重置滤波器与轨迹，
   * 防止新旧位置之间产生一条超长"瞬移线段"造成误切。
   */
  Blade.prototype.pushPoint = function (x, y, t, ext) {
    var cfg = FN.config;
    if (this.euroX.xPrev !== null && (t - this.lastPushTime) > 0.15) {
      this.euroX.reset();
      this.euroY.reset();
      this.points.length = 0;
    }
    var sx = this.euroX.filter(x, t);
    var sy = this.euroY.filter(y, t);
    this.lastPushTime = t;
    this.points.push({ x: sx, y: sy, t: t, ext: !!ext });
    if (this.points.length > cfg.bladeMaxTrail) this.points.shift();
  };

  /**
   * 每帧更新：
   * 1) 移除过期轨迹点 —— 手停止移动时刀光在 ~0.12s 内快速淡出；
   * 2) 计算最近两点的速度（px/秒，按时间差归一化）；
   * 3) 速度超过阈值且采样足够新才算"挥砍中"（防止悬停误切；
   *    外推点也参与判定，保证丢帧期间切割不中断）。
   */
  Blade.prototype.update = function (now) {
    var cfg = FN.config;
    var pts = this.points;
    while (pts.length && now - pts[0].t > cfg.bladeTrailLife) pts.shift();

    this.speed = 0;
    if (pts.length >= 2) {
      var p1 = pts[pts.length - 2], p2 = pts[pts.length - 1];
      var dt = p2.t - p1.t;
      if (dt > 0) {
        var dx = p2.x - p1.x, dy = p2.y - p1.y;
        this.speed = Math.sqrt(dx * dx + dy * dy) / dt; // 速度归一化：px/秒
      }
    }
    // 外推点的新鲜度窗口放宽（外推本身就是为了覆盖丢帧空隙）
    var lastPt = pts[pts.length - 1];
    var freshWindow = lastPt && lastPt.ext ? 0.12 : 0.09;
    var fresh = pts.length > 0 && (now - lastPt.t) < freshWindow;
    this.cutting = fresh && this.speed > cfg.swipeSpeedThreshold;
  };

  /** 取最近一段挥砍线段（含方向角），供切割判定使用 */
  Blade.prototype.getSegment = function () {
    var pts = this.points;
    if (pts.length < 2) return null;
    var p1 = pts[pts.length - 2], p2 = pts[pts.length - 1];
    return {
      x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y,
      speed: this.speed,
      angle: Math.atan2(p2.y - p1.y, p2.x - p1.x) // 挥砍方向角，用于切半方向
    };
  };

  /** 最近 n 段的平均速度（px/秒）——丢帧外推用 */
  Blade.prototype.avgVelocity = function (n) {
    var pts = this.points;
    if (pts.length < 2) return null;
    var count = Math.min(n, pts.length - 1);
    var vx = 0, vy = 0, used = 0;
    for (var i = pts.length - count; i < pts.length; i++) {
      var p1 = pts[i - 1], p2 = pts[i];
      var dt = p2.t - p1.t;
      if (dt > 0) {
        vx += (p2.x - p1.x) / dt;
        vy += (p2.y - p1.y) / dt;
        used++;
      }
    }
    if (!used) return null;
    return { x: vx / used, y: vy / used };
  };

  Blade.prototype.lastPoint = function () {
    return this.points.length ? this.points[this.points.length - 1] : null;
  };

  Blade.prototype.clear = function () {
    this.points.length = 0;
    this.euroX.reset();
    this.euroY.reset();
    this.speed = 0;
    this.cutting = false;
  };

  /** 绘制发光刀光：外层彩色光晕 + 内层亮白刀锋；外推段透明度递减 */
  Blade.prototype.draw = function (ctx) {
    var pts = this.points;
    if (pts.length < 2) return;
    var n = pts.length;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    var i, k, fade, p1, p2;
    var glow = 'hsl(' + this.hue + ',100%,65%)';
    // 光晕层
    for (i = 1; i < n; i++) {
      k = i / (n - 1); // 越靠近刀尖越粗越亮
      p1 = pts[i - 1]; p2 = pts[i];
      fade = p2.ext ? 0.45 : 1; // 外推段渐隐
      ctx.strokeStyle = glow;
      ctx.globalAlpha = 0.28 * k * fade;
      ctx.lineWidth = 4 + k * 22;
      ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
    }
    // 刀锋层
    for (i = 1; i < n; i++) {
      k = i / (n - 1);
      p1 = pts[i - 1]; p2 = pts[i];
      fade = p2.ext ? 0.45 : 1;
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = 0.85 * k * fade;
      ctx.lineWidth = 1.5 + k * 7;
      ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
    }
    ctx.restore();
  };

  FN.blade = { Blade: Blade };
})();
