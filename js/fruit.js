/* ==========================================================================
 * fruit.js —— 水果/炸弹：原版 PNG 素材渲染（Emoji 兜底）、抛物线物理、切半
 *
 * 标定数据来自原版源码 all.js 的 infos 表：
 *   type: [ imageSrc, width, height, radius, fixAngle, isReverse, juiceColor ]
 * 其中 fixAngle（第 4 个参数）为切半角度修正：原版 -1/-2 半图的切口方向
 * 固定，绘制两半时按「挥砍角 mod 180 + fixAngle」整体旋转，
 * 即可让切缝与挥砍方向严格一致（本文件 sliceFruit 复刻该算法）。
 * ======================================================================== */
(function () {
  'use strict';
  window.FN = window.FN || {};

  /* 水果种类表（半径/角度修正为原版标定值，逐个核对过 PNG 实际尺寸） */
  var FRUIT_TYPES = [
    { key: 'apple',  emoji: '🍎', w: 66,  h: 66, radius: 31, fixAngle: -54,  score: 3, juice: '#c8e925' },
    { key: 'banana', emoji: '🍌', w: 126, h: 50, radius: 43, fixAngle: 90,   score: 2, juice: '#f5e356' },
    { key: 'basaha', emoji: '🍐', w: 68,  h: 72, radius: 32, fixAngle: -135, score: 4, juice: '#c00'    },
    { key: 'peach',  emoji: '🍑', w: 62,  h: 59, radius: 37, fixAngle: -50,  score: 3, juice: '#e6c731' },
    { key: 'sandia', emoji: '🍉', w: 98,  h: 85, radius: 38, fixAngle: -100, score: 5, juice: '#ff3b5c' }
  ];
  var BOMB_TYPE = { key: 'boom', emoji: '💣', w: 66, h: 68, radius: 26, fixAngle: 0, score: 0, juice: '#9aa0a6', isBomb: true };

  function randomType() {
    return FRUIT_TYPES[Math.floor(Math.random() * FRUIT_TYPES.length)];
  }

  /** 计算图片 alpha 质心相对中心的偏移（用于判定半图在切口哪一侧） */
  function alphaCentroid(canvas) {
    try {
      var ctx = canvas.getContext('2d');
      var d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      var sx = 0, sy = 0, n = 0;
      for (var i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 40) {
          var p = i / 4;
          sx += (p % canvas.width);
          sy += Math.floor(p / canvas.width);
          n++;
        }
      }
      if (!n) return { x: 0, y: 0 };
      return { x: sx / n - canvas.width / 2, y: sy / n - canvas.height / 2 };
    } catch (e) {
      return { x: 0, y: 0 };
    }
  }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  /** Emoji 兜底渲染：把 emoji 画进 w×h 的盒子（素材缺失时绝不黑屏） */
  function drawEmojiInto(canvas, emoji, clipLeft, clipRight) {
    var ctx = canvas.getContext('2d');
    ctx.save();
    if (clipLeft) { ctx.beginPath(); ctx.rect(0, 0, canvas.width / 2, canvas.height); ctx.clip(); }
    if (clipRight) { ctx.beginPath(); ctx.rect(canvas.width / 2, 0, canvas.width / 2, canvas.height); ctx.clip(); }
    ctx.font = Math.round(Math.min(canvas.width, canvas.height) * 0.82) + 'px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(emoji, canvas.width / 2, canvas.height / 2 + canvas.height * 0.04);
    ctx.restore();
  }

  /**
   * 构建某个种类的离屏缓存：完整图 + 两个半图（含半图质心）。
   * 有原版 PNG 用 PNG，缺失自动回退 Emoji，接口完全一致。
   */
  function prerender(type) {
    if (type.assets) return type.assets;
    var imgs = (FN.assets && FN.assets.images) || {};
    var fullImg = imgs['fruit/' + type.key];
    var h1Img = imgs['fruit/' + type.key + '-1'];
    var h2Img = imgs['fruit/' + type.key + '-2'];

    var full = makeCanvas(type.w, type.h);
    if (fullImg) full.getContext('2d').drawImage(fullImg, 0, 0, type.w, type.h);
    else drawEmojiInto(full, type.emoji);

    var half1 = null, half2 = null, c1 = null, c2 = null;
    if (!type.isBomb) {
      half1 = makeCanvas(type.w, type.h);
      if (h1Img) half1.getContext('2d').drawImage(h1Img, 0, 0, type.w, type.h);
      else drawEmojiInto(half1, type.emoji, true, false);
      half2 = makeCanvas(type.w, type.h);
      if (h2Img) half2.getContext('2d').drawImage(h2Img, 0, 0, type.w, type.h);
      else drawEmojiInto(half2, type.emoji, false, true);
      c1 = alphaCentroid(half1);
      c2 = alphaCentroid(half2);
    }

    type.assets = { full: full, half1: half1, half2: half2, c1: c1, c2: c2, w: type.w, h: type.h };
    return type.assets;
  }

  /* ---------------- 水果（整果） ---------------- */
  function Fruit(type, x, y, vx, vy, scale) {
    prerender(type);
    this.type = type;
    this.x = x; this.y = y;
    this.vx = vx; this.vy = vy;
    this.scale = scale;
    this.r = type.radius * scale; // 圆形碰撞体半径（原版标定 × 屏幕缩放）
    this.rotation = 0;
    this.rotSpeed = (Math.random() - 0.5) * 2.4; // 飞行中缓慢自旋
    this.isBomb = !!type.isBomb;
  }

  Fruit.prototype.update = function (dt, gravity) {
    this.vy += gravity * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.rotation += this.rotSpeed * dt;
  };

  Fruit.prototype.draw = function (ctx) {
    var a = this.type.assets;
    var dw = a.w * this.scale, dh = a.h * this.scale;
    var shadow = FN.assets.images['ui/shadow'];
    // 半透明投影（原版位置：果体下方约 50px / 原尺寸基准）
    if (shadow) {
      var sw = dw * 1.15, sh = sw * (77 / 106); // 原版 shadow 宽高比 106:77
      ctx.save();
      ctx.globalAlpha = 0.35;
      ctx.drawImage(shadow, this.x - sw / 2, this.y + this.r * 0.85, sw, sh);
      ctx.restore();
    }
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.rotation);
    ctx.drawImage(a.full, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  };

  /* ---------------- 半个水果（切半后飞出） ---------------- */
  function Half(img, x, y, vx, vy, rot, rotSpeed, dw, dh) {
    this.img = img;
    this.x = x; this.y = y;
    this.vx = vx; this.vy = vy;
    this.rotation = rot;
    this.rotSpeed = rotSpeed;
    this.dw = dw; this.dh = dh;
    this.life = 0;
  }

  Half.prototype.update = function (dt, gravity) {
    this.life += dt;
    this.vy += gravity * dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.rotation += this.rotSpeed * dt;
  };

  Half.prototype.isOff = function (H) {
    return this.life > 4 || this.y - Math.max(this.dw, this.dh) > H + 80;
  };

  Half.prototype.draw = function (ctx) {
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.rotation);
    ctx.drawImage(this.img, -this.dw / 2, -this.dh / 2, this.dw, this.dh);
    ctx.restore();
  };

  /**
   * 切半（复刻原版算法）：
   *   drawDeg = (挥砍角° mod 180 + 360 + fixAngle) mod 360
   * 两半图整体旋转 drawDeg，切缝即与挥砍方向平行；
   * 分离方向取切口法线 n = (-sinθ, cosθ)，每半飞向自己所在的一侧
   * （由半图 alpha 质心旋转后的朝向决定，杜绝两半交叉穿过）。
   */
  function sliceFruit(fruit, swipeAngle) {
    var deg = swipeAngle * 180 / Math.PI;
    var drawDeg = ((deg % 180) + 360 + fruit.type.fixAngle) % 360;
    var drawRad = drawDeg * Math.PI / 180;

    var nx = -Math.sin(swipeAngle), ny = Math.cos(swipeAngle); // 切口法线
    var sep = 170 + Math.random() * 90;
    var a = fruit.type.assets;
    var dw = a.w * fruit.scale, dh = a.h * fruit.scale;

    function sideOf(centroid) {
      // 质心随半图一起旋转 drawRad，点乘法线判断在哪一侧
      var cx = centroid.x * Math.cos(drawRad) - centroid.y * Math.sin(drawRad);
      var cy = centroid.x * Math.sin(drawRad) + centroid.y * Math.cos(drawRad);
      var dot = cx * nx + cy * ny;
      return dot >= 0 ? 1 : -1;
    }
    var s1 = sideOf(a.c1), s2 = sideOf(a.c2);
    if (s1 === s2) s2 = -s1; // 质心退化时强制对侧

    return [
      new Half(a.half1, fruit.x, fruit.y,
        fruit.vx + nx * sep * s1, fruit.vy + ny * sep * s1 - 70,
        drawRad, fruit.rotSpeed + 3 + Math.random() * 2, dw, dh),
      new Half(a.half2, fruit.x, fruit.y,
        fruit.vx + nx * sep * s2, fruit.vy + ny * sep * s2 - 70,
        drawRad, fruit.rotSpeed - 3 - Math.random() * 2, dw, dh)
    ];
  }

  FN.fruits = {
    TYPES: FRUIT_TYPES,
    BOMB: BOMB_TYPE,
    randomType: randomType,
    prerender: prerender,
    Fruit: Fruit,
    Half: Half,
    sliceFruit: sliceFruit
  };
})();
