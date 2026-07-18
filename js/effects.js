/* ==========================================================================
 * effects.js —— 视觉特效：果汁粒子 / 屏幕果汁残留 / Combo 文字 /
 *               切中闪光(flash.png) / 爆炸烟雾(smoke.png) / 震屏 / 红闪
 * 粒子使用对象池避免 GC 抖动；果汁残留在低分辨率离屏 Canvas 上渐隐。
 * ======================================================================== */
(function () {
  'use strict';
  window.FN = window.FN || {};

  var MAX_PARTICLES = 400; // 粒子上限，超出丢弃最旧的

  function Effects() {
    this.particles = [];
    this.texts = [];          // 飘字：{x,y,vy,text,color,life,maxLife,size}
    this.flashes = [];        // 切中闪光：{x,y,angle,life,maxLife}
    this.smokes = [];         // 爆炸烟雾：{x,y,vx,vy,rot,rotSpeed,scale,life,maxLife}
    this.stainCanvas = null;  // 果汁残留离屏画布（0.5 倍分辨率省性能）
    this.stainCtx = null;
    this.stainsEnabled = true;// 降级时可关闭
    this.particleScale = 1;   // 降级时粒子数量缩放
    this.shakeTime = 0;       // 震屏剩余时间
    this.shakeDur = 0;
    this.shakeMag = 0;
    this.flashAlpha = 0;      // 红屏闪烁
    this.flashColor = '255,40,40';
    this.w = 0; this.h = 0;
  }

  Effects.prototype.init = function (w, h) {
    this.w = w; this.h = h;
    this.stainCanvas = document.createElement('canvas');
    this.resize(w, h);
  };

  /** 窗口尺寸变化时重建残留画布（内容清空单帧内会被新果汁覆盖，可接受） */
  Effects.prototype.resize = function (w, h) {
    this.w = w; this.h = h;
    if (!this.stainCanvas) this.stainCanvas = document.createElement('canvas');
    this.stainCanvas.width = Math.max(1, Math.floor(w * 0.5));
    this.stainCanvas.height = Math.max(1, Math.floor(h * 0.5));
    this.stainCtx = this.stainCanvas.getContext('2d');
  };

  Effects.prototype.clear = function () {
    this.particles.length = 0;
    this.texts.length = 0;
    this.flashes.length = 0;
    this.smokes.length = 0;
    this.shakeTime = 0;
    this.flashAlpha = 0;
    if (this.stainCtx) {
      this.stainCtx.clearRect(0, 0, this.stainCanvas.width, this.stainCanvas.height);
    }
  };

  /** 生成一个粒子（对象池语义：超上限则移除最旧） */
  Effects.prototype._addParticle = function (p) {
    if (this.particles.length >= MAX_PARTICLES) this.particles.shift();
    this.particles.push(p);
  };

  /** 果汁飞溅：以切点为中心呈扇形喷出 */
  Effects.prototype.spawnJuice = function (x, y, color, baseCount, dirAngle) {
    var count = Math.max(4, Math.round(baseCount * this.particleScale));
    for (var i = 0; i < count; i++) {
      // 沿挥砍方向 ±75° 扇形喷溅，更有打击方向感
      var spread = (Math.random() - 0.5) * (Math.PI * 150 / 180);
      var ang = (dirAngle != null ? dirAngle : Math.random() * Math.PI * 2) + spread;
      var sp = 120 + Math.random() * 420;
      this._addParticle({
        x: x, y: y,
        vx: Math.cos(ang) * sp,
        vy: Math.sin(ang) * sp - 80,
        life: 0, maxLife: 0.5 + Math.random() * 0.5,
        size: 2.5 + Math.random() * 4.5,
        color: color, gravity: 1400
      });
    }
  };

  /** 炸弹引信火花：细小橙黄颗粒向上飘 */
  Effects.prototype.spawnSpark = function (x, y) {
    if (Math.random() > 0.6 * this.particleScale) return;
    this._addParticle({
      x: x + (Math.random() - 0.5) * 6,
      y: y,
      vx: (Math.random() - 0.5) * 60,
      vy: -40 - Math.random() * 60,
      life: 0, maxLife: 0.25 + Math.random() * 0.2,
      size: 1.5 + Math.random() * 2,
      color: Math.random() < 0.5 ? '#ffd76a' : '#ff9a3c',
      gravity: -100 // 火花略微上飘
    });
  };

  /** 切中闪光：flash.png 沿挥砍角短暂显现（加色混合） */
  Effects.prototype.addFlash = function (x, y, angle) {
    this.flashes.push({ x: x, y: y, angle: angle || 0, life: 0, maxLife: 0.25 });
  };

  /** 果汁残留：在低分辨率离屏画布上盖一枚渐隐"果汁印" */
  Effects.prototype.splat = function (x, y, color) {
    if (!this.stainsEnabled || !this.stainCtx) return;
    var ctx = this.stainCtx;
    var sx = x * 0.5, sy = y * 0.5; // 0.5 倍分辨率坐标换算
    var r = 18 + Math.random() * 26;
    var grad = ctx.createRadialGradient(sx, sy, 2, sx, sy, r);
    grad.addColorStop(0, color);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.globalAlpha = 0.32;
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
    // 周围再甩几滴小斑点
    for (var i = 0; i < 4; i++) {
      var a = Math.random() * Math.PI * 2;
      var d = r * (0.6 + Math.random() * 0.9);
      ctx.beginPath();
      ctx.arc(sx + Math.cos(a) * d, sy + Math.sin(a) * d, 2 + Math.random() * 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  /** 飘字（Combo / 得分提示） */
  Effects.prototype.addText = function (x, y, text, color, size) {
    this.texts.push({
      x: x, y: y, vy: -90,
      text: text, color: color || '#fff',
      life: 0, maxLife: 1.0, size: size || 34
    });
  };

  /** 震屏：dur 秒、幅度 mag 像素 */
  Effects.prototype.startShake = function (dur, mag) {
    this.shakeDur = dur;
    this.shakeTime = dur;
    this.shakeMag = mag;
  };

  /** 红屏闪烁 */
  Effects.prototype.flash = function (alpha, color) {
    this.flashAlpha = Math.max(this.flashAlpha, alpha);
    if (color) this.flashColor = color;
  };

  /** 爆炸总效果：烟雾贴片 + 火花粒子 + 强震屏 + 红闪 */
  Effects.prototype.explode = function (x, y) {
    var i;
    // 烟雾：smoke.png 多贴片缓慢上飘、放大、消散
    var smokeCount = Math.round(8 * this.particleScale);
    for (i = 0; i < smokeCount; i++) {
      this.smokes.push({
        x: x + (Math.random() - 0.5) * 70,
        y: y + (Math.random() - 0.5) * 50,
        vx: (Math.random() - 0.5) * 90,
        vy: -50 - Math.random() * 90,
        rot: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 2,
        scale: 0.8 + Math.random() * 1.4,
        life: 0, maxLife: 0.9 + Math.random() * 0.6
      });
    }
    // 火花/碎屑粒子
    var count = Math.round(60 * this.particleScale);
    for (i = 0; i < count; i++) {
      var ang = Math.random() * Math.PI * 2;
      var sp = 150 + Math.random() * 650;
      this._addParticle({
        x: x, y: y,
        vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp,
        life: 0, maxLife: 0.6 + Math.random() * 0.7,
        size: 3 + Math.random() * 6,
        color: ['#ff5a3c', '#ffb03c', '#ffe14d', '#555', '#222'][i % 5],
        gravity: 500
      });
    }
    this.startShake(0.6, 26);
    this.flash(0.55, '255,30,30');
  };

  /** 当前震屏偏移量（幅度随剩余时间衰减） */
  Effects.prototype.getShakeOffset = function () {
    if (this.shakeTime <= 0) return { x: 0, y: 0 };
    var k = this.shakeMag * (this.shakeTime / this.shakeDur);
    return { x: (Math.random() - 0.5) * 2 * k, y: (Math.random() - 0.5) * 2 * k };
  };

  Effects.prototype.update = function (dt) {
    var i;
    // 粒子：重力 + 寿命
    for (i = this.particles.length - 1; i >= 0; i--) {
      var p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) { this.particles.splice(i, 1); continue; }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    // 飘字：上浮渐隐
    for (i = this.texts.length - 1; i >= 0; i--) {
      var t = this.texts[i];
      t.life += dt;
      t.y += t.vy * dt;
      t.vy *= 0.96;
      if (t.life >= t.maxLife) this.texts.splice(i, 1);
    }
    // 切中闪光
    for (i = this.flashes.length - 1; i >= 0; i--) {
      var f = this.flashes[i];
      f.life += dt;
      if (f.life >= f.maxLife) this.flashes.splice(i, 1);
    }
    // 烟雾
    for (i = this.smokes.length - 1; i >= 0; i--) {
      var s = this.smokes[i];
      s.life += dt;
      if (s.life >= s.maxLife) { this.smokes.splice(i, 1); continue; }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.rot += s.rotSpeed * dt;
      s.scale += dt * 1.2;
    }
    // 震屏与红闪衰减
    if (this.shakeTime > 0) this.shakeTime -= dt;
    if (this.flashAlpha > 0) this.flashAlpha = Math.max(0, this.flashAlpha - dt * 1.6);
    // 果汁残留整体渐隐：destination-out 轻刷一层，约 4 秒消退
    if (this.stainCtx) {
      this.stainCtx.save();
      this.stainCtx.globalCompositeOperation = 'destination-out';
      this.stainCtx.globalAlpha = Math.min(1, dt * 0.28);
      this.stainCtx.fillRect(0, 0, this.stainCanvas.width, this.stainCanvas.height);
      this.stainCtx.restore();
    }
  };

  /** 果汁残留层（画在水果之下、背景之上） */
  Effects.prototype.drawStains = function (ctx) {
    if (!this.stainsEnabled || !this.stainCanvas) return;
    ctx.drawImage(this.stainCanvas, 0, 0, this.w, this.h);
  };

  /** 粒子 + 烟雾 + 闪光 + 飘字 + 红闪（画在最上层） */
  Effects.prototype.draw = function (ctx) {
    var i, k;
    var smokeImg = FN.assets && FN.assets.images ? FN.assets.images['ui/smoke'] : null;
    var flashImg = FN.assets && FN.assets.images ? FN.assets.images['ui/flash'] : null;

    // 烟雾贴片
    if (smokeImg) {
      for (i = 0; i < this.smokes.length; i++) {
        var s = this.smokes[i];
        k = 1 - s.life / s.maxLife;
        var sz = 90 * s.scale;
        ctx.save();
        ctx.globalAlpha = 0.55 * k;
        ctx.translate(s.x, s.y);
        ctx.rotate(s.rot);
        ctx.drawImage(smokeImg, -sz / 2, -sz / 2, sz, sz);
        ctx.restore();
      }
    }

    // 粒子
    for (i = 0; i < this.particles.length; i++) {
      var p = this.particles[i];
      k = 1 - p.life / p.maxLife;
      ctx.globalAlpha = k;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.5 + k * 0.5), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 切中闪光（加色混合，沿挥砍角）
    if (flashImg) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (i = 0; i < this.flashes.length; i++) {
        var fl = this.flashes[i];
        k = 1 - fl.life / fl.maxLife;
        var fs = 130 * (1.15 - k * 0.15);
        ctx.save();
        ctx.globalAlpha = k;
        ctx.translate(fl.x, fl.y);
        ctx.rotate(fl.angle);
        ctx.drawImage(flashImg, -fs / 2, -fs / 2, fs, fs);
        ctx.restore();
      }
      ctx.restore();
    }

    // 飘字
    for (i = 0; i < this.texts.length; i++) {
      var t = this.texts[i];
      k = 1 - t.life / t.maxLife;
      var pop = t.life < 0.15 ? 0.6 + (t.life / 0.15) * 0.4 : 1; // 弹出缩放
      ctx.save();
      ctx.globalAlpha = Math.min(1, k * 2);
      ctx.font = '900 ' + Math.round(t.size * pop) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.strokeText(t.text, t.x, t.y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
      ctx.restore();
    }

    if (this.flashAlpha > 0) {
      ctx.fillStyle = 'rgba(' + this.flashColor + ',' + this.flashAlpha.toFixed(3) + ')';
      ctx.fillRect(0, 0, this.w, this.h);
    }
  };

  FN.effects = new Effects();
})();
