/* ==========================================================================
 * main.js —— 入口：资源加载、画布/DPR/resize、游戏状态机、摄像头真人背景、
 *             双手刀光追踪（速度外推）、开局校准、常驻预览窗、
 *             丢失原因提示、HUD、调试层、FPS 自适应降级
 * ======================================================================== */
(function () {
  'use strict';

  var canvas, ctx;
  var W = 0, H = 0, DPR = 1;
  var bgGradient = null;

  var world = new FN.game.World();
  // 双手各一条刀光：主手青色(190)、副手品红(310)；鼠标模式只用主手
  var blades = [new FN.blade.Blade(190), new FN.blade.Blade(310)];

  var STATE = { MENU: 'menu', PLAYING: 'playing', OVER: 'over' };
  var state = STATE.MENU;

  var mode = 'mouse'; // 'hand' | 'mouse'
  var best = 0;
  try { best = parseInt(localStorage.getItem('fruitNinjaHandBest') || '0', 10) || 0; } catch (e) { best = 0; }

  var menuMelon = { x: 0, y: 0, r: 80 };
  var restartMelon = { x: 0, y: 0, r: 64 };

  // FPS 监控与自适应降级
  var fpsFrames = 0, fpsTime = 0, fpsValue = 60;
  var lowSec = 0, degradeLevel = 0, degradeNotified = false;

  // 摄像头背景层
  var bgVideo, bgDim;
  var bgEnabled = true;
  var dimAlpha = FN.config.bgDimDefault;

  // 手部追踪槽（双手）：就近匹配 + 丢帧速度外推
  var slots = [newSlot(), newSlot()];
  function newSlot() {
    return { lastTip: null, lastSeen: -10, extraCount: 0, edge: false, bboxArea: 0, lastLostEdge: false };
  }

  // 开局校准
  var calibrated = false, calibProgress = 0, menuTime = 0, calibHinted = false;

  // 丢失原因提示
  var hintCooldown = 0, darkStartTime = -1, darkHintShown = false;

  // 常驻预览窗
  var previewOpen = true;

  // DOM
  var bannerEl, promptEl, debugPanel, debugText, debugCanvas, debugCtx, camVideo;
  var camPreview, camClose, loaderEl, loaderBar, loaderText;
  var bannerTimer = null;
  var debugOn = false;
  var debugTextTimer = 0;

  var last = performance.now();

  /* ---------------- 启动流程：先加载资源，全部 settle 后进菜单 ---------------- */
  function boot() {
    loaderEl = document.getElementById('loader');
    loaderBar = document.getElementById('loader-bar');
    loaderText = document.getElementById('loader-text');
    FN.loader.load(function (ratio) {
      var pct = Math.round(ratio * 100);
      loaderBar.style.width = pct + '%';
      loaderText.textContent = '资源加载中… ' + pct + '%';
    }).then(function () {
      loaderEl.classList.add('fade-out');
      setTimeout(function () { loaderEl.classList.add('hidden'); }, 450);
      init();
    });
  }

  /* ---------------- 初始化 ---------------- */
  function init() {
    canvas = document.getElementById('game-canvas');
    ctx = canvas.getContext('2d');
    bannerEl = document.getElementById('banner');
    promptEl = document.getElementById('camera-prompt');
    debugPanel = document.getElementById('debug-panel');
    debugText = document.getElementById('debug-text');
    debugCanvas = document.getElementById('debug-canvas');
    debugCtx = debugCanvas.getContext('2d');
    camVideo = document.getElementById('cam-video');
    camPreview = document.getElementById('cam-preview');
    camClose = document.getElementById('cam-close');
    bgVideo = document.getElementById('bg-video');
    bgDim = document.getElementById('bg-dim');

    camClose.addEventListener('click', function () {
      previewOpen = false;
      updatePreview();
    });

    resize();
    FN.effects.init(W, H);
    window.addEventListener('resize', resize);

    bindInput();
    startCameraFlow();
    requestAnimationFrame(frame);
  }

  /** 画布适配 devicePixelRatio；resize 时重建画布并保留游戏状态 */
  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

    bgGradient = ctx.createLinearGradient(0, 0, 0, H);
    bgGradient.addColorStop(0, '#101a3a');
    bgGradient.addColorStop(0.6, '#0b1020');
    bgGradient.addColorStop(1, '#160e2a');

    var rs = melonScale();
    menuMelon = { x: W / 2, y: H * 0.5, r: 78 * rs };
    restartMelon = { x: W / 2, y: H * 0.74, r: 60 * rs };

    if (FN.effects.stainCanvas) FN.effects.resize(W, H);
    layoutBgVideo();
  }

  function melonScale() {
    var rs = Math.min(W, H) / 900;
    return Math.max(0.7, Math.min(1.25, rs));
  }

  /* ---------------- 摄像头背景层 ---------------- */
  function layoutBgVideo() {
    if (!bgVideo || !bgVideo.videoWidth) return;
    var cover = FN.viewfit.computeCover(bgVideo.videoWidth, bgVideo.videoHeight, W, H);
    FN.viewfit.applyToVideo(bgVideo, cover);
  }

  /** 摄像头就绪后：同一 stream 接到全屏背景视频（不二次 getUserMedia） */
  function attachBgVideo() {
    if (!FN.hand._stream) return;
    bgVideo.srcObject = FN.hand._stream;
    bgVideo.addEventListener('loadedmetadata', layoutBgVideo);
    var p = bgVideo.play();
    if (p && p.catch) p.catch(function () { /* 静默 */ });
    updateBgVisibility();
  }

  function bgVideoActive() {
    return !!(FN.hand._stream && bgEnabled && mode === 'hand');
  }

  function updateBgVisibility() {
    var active = bgVideoActive();
    bgVideo.classList.toggle('hidden', !active);
    bgDim.classList.toggle('hidden', !active);
    if (active) {
      bgDim.style.background = 'rgba(0,0,0,' + dimAlpha.toFixed(2) + ')';
      if (bgVideo.paused) {
        var p = bgVideo.play();
        if (p && p.catch) p.catch(function () { /* 静默 */ });
      }
    } else {
      if (!bgVideo.paused) bgVideo.pause();
    }
  }

  /* ---------------- 常驻预览窗 ---------------- */
  function updatePreview() {
    var show = !!(FN.hand._stream && previewOpen);
    camPreview.classList.toggle('hidden', !show);
    camPreview.classList.toggle('preview-off', !previewOpen && !!FN.hand._stream);
    camPreview.classList.toggle('detected', FN.hand.detected);
  }

  /** 预览窗骨架绘制（每帧；骨架绿光/灰态由 CSS class 控制） */
  function drawPreviewSkeleton() {
    if (!FN.hand._stream || !previewOpen) return;
    debugCtx.clearRect(0, 0, debugCanvas.width, debugCanvas.height);
    var dw = debugCanvas.width, dh = debugCanvas.height;
    var hands = FN.hand.hands || [];
    var hasConnections = typeof HAND_CONNECTIONS !== 'undefined';
    for (var h = 0; h < hands.length; h++) {
      var lms = hands[h].lms;
      if (!lms) continue;
      if (hasConnections) {
        debugCtx.strokeStyle = 'rgba(80,255,150,0.85)';
        debugCtx.lineWidth = 1.5;
        debugCtx.beginPath();
        for (var i = 0; i < HAND_CONNECTIONS.length; i++) {
          var a = lms[HAND_CONNECTIONS[i][0]], b = lms[HAND_CONNECTIONS[i][1]];
          debugCtx.moveTo(a.x * dw, a.y * dh);
          debugCtx.lineTo(b.x * dw, b.y * dh);
        }
        debugCtx.stroke();
      }
      debugCtx.fillStyle = '#8fffb0';
      for (var j = 0; j < lms.length; j++) {
        debugCtx.beginPath();
        debugCtx.arc(lms[j].x * dw, lms[j].y * dh, 2, 0, Math.PI * 2);
        debugCtx.fill();
      }
      // 刀尖光点（实际取点位置）
      var tip = hands[h].tip;
      // tip 是画布像素 → 换算回预览小窗坐标
      var s = { w: W, h: H };
      var vw = camVideo.videoWidth || 640, vh = camVideo.videoHeight || 480;
      var cover = FN.viewfit.computeCover(vw, vh, s.w, s.h);
      var nx = (tip.x - cover.ox) / cover.dw, ny = (tip.y - cover.oy) / cover.dh;
      debugCtx.fillStyle = h === 0 ? '#00e5ff' : '#ff6ee7';
      debugCtx.beginPath();
      debugCtx.arc(nx * dw, ny * dh, 4, 0, Math.PI * 2);
      debugCtx.fill();
    }
  }

  /* ---------------- 提示条 ---------------- */
  function showBanner(text, ms) {
    bannerEl.textContent = text;
    bannerEl.classList.remove('hidden');
    if (bannerTimer) clearTimeout(bannerTimer);
    if (ms) {
      bannerTimer = setTimeout(function () {
        bannerEl.classList.add('hidden');
      }, ms);
    }
  }

  /* ---------------- 摄像头启动流程（含降级策略） ---------------- */
  function startCameraFlow() {
    if (!window.isSecureContext) {
      enterMouseMode('当前环境非安全上下文（需 localhost 或 HTTPS），已进入鼠标模式');
      return;
    }
    promptEl.classList.remove('hidden');
    FN.hand.start({
      video: camVideo,
      getSize: function () { return { w: W, h: H }; },
      onFrame: onHandFrame,
      onReady: function (engine) {
        promptEl.classList.add('hidden');
        mode = 'hand';
        attachBgVideo();
        updatePreview();
        var label = { gpu: 'GPU 加速', cpu: 'CPU', legacy: '兼容模式' }[engine] || engine;
        showBanner('手势模式已开启（' + label + '）：举手保持 1 秒完成校准', 5000);
      },
      onFail: function () {
        promptEl.classList.add('hidden');
        enterMouseMode('摄像头不可用，已切换鼠标模式（挥动鼠标即可切水果）');
      }
    });
  }

  function enterMouseMode(msg) {
    mode = 'mouse';
    blades[1].clear();
    slots[1] = newSlot();
    updateBgVisibility();
    updatePreview();
    showBanner(msg, 6000);
  }

  /* ---------------- 手部检测帧回调：就近匹配到追踪槽 ---------------- */
  function onHandFrame(dets, now) {
    if (mode !== 'hand') return;
    var used = [false, false];
    for (var di = 0; di < dets.length && di < 2; di++) {
      var det = dets[di];
      // 就近匹配已有槽位（防双手交叉时互换）
      var bestSlot = -1, bestDist = 180;
      for (var s = 0; s < 2; s++) {
        if (used[s] || !slots[s].lastTip) continue;
        var dx = det.tip.x - slots[s].lastTip.x;
        var dy = det.tip.y - slots[s].lastTip.y;
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d < bestDist) { bestDist = d; bestSlot = s; }
      }
      if (bestSlot < 0) {
        for (s = 0; s < 2; s++) {
          if (!used[s] && (!slots[s].lastTip || now - slots[s].lastSeen > 0.3)) { bestSlot = s; break; }
        }
      }
      if (bestSlot < 0) {
        for (s = 0; s < 2; s++) if (!used[s]) { bestSlot = s; break; }
      }
      if (bestSlot < 0) continue;
      used[bestSlot] = true;
      var slot = slots[bestSlot];
      slot.lastTip = det.tip;
      slot.lastSeen = now;
      slot.extraCount = 0;
      slot.edge = det.edge;
      slot.bboxArea = det.bboxArea;
      blades[bestSlot].pushPoint(det.tip.x, det.tip.y, now, false);
    }
  }

  /* ---------------- 输入 ---------------- */
  function bindInput() {
    canvas.addEventListener('pointermove', function (e) {
      if (mode !== 'mouse') return;
      blades[0].pushPoint(e.clientX, e.clientY, performance.now() / 1000, false);
    });

    canvas.addEventListener('pointerdown', function (e) {
      FN.audio.ensure();
      if (mode === 'mouse') blades[0].pushPoint(e.clientX, e.clientY, performance.now() / 1000, false);
      handleClick(e.clientX, e.clientY);
    });

    window.addEventListener('keydown', function (e) {
      FN.audio.ensure();
      var k = e.key.toLowerCase();
      if (k === 'm') {
        var muted = FN.audio.toggleMute();
        showBanner(muted ? '已静音（按 M 恢复）' : '声音已开启', 1500);
      } else if (k === 'd') {
        debugOn = !debugOn;
        debugPanel.classList.toggle('debug-off', !debugOn);
        if (debugOn && FN.hand._stream) { previewOpen = true; updatePreview(); }
      } else if (k === 'p') {
        if (FN.hand._stream) {
          previewOpen = !previewOpen;
          updatePreview();
        }
      } else if (k === 'c') {
        if (mode === 'hand') {
          enterMouseMode('已切换到鼠标模式（按 C 切回手势）');
        } else if (FN.hand.ready) {
          mode = 'hand';
          blades[0].clear();
          updateBgVisibility();
          updatePreview();
          showBanner('已切换到手势模式（按 C 切回鼠标）', 2500);
        } else {
          showBanner('摄像头尚未就绪，暂时只能使用鼠标模式', 2500);
        }
      } else if (k === 'r') {
        if (state === STATE.OVER) startGame();
      } else if (k === 'v') {
        if (!FN.hand._stream) {
          showBanner('摄像头不可用，无背景可切换', 2000);
        } else {
          bgEnabled = !bgEnabled;
          updateBgVisibility();
          showBanner(bgEnabled ? '摄像头背景已开启（按 V 关闭）' : '摄像头背景已关闭，使用原版背景（按 V 开启）', 2500);
        }
      } else if (e.key === '[') {
        dimAlpha = Math.max(0, dimAlpha - 0.05);
        bgDim.style.background = 'rgba(0,0,0,' + dimAlpha.toFixed(2) + ')';
        showBanner('背景遮罩 ' + Math.round(dimAlpha * 100) + '%', 1200);
      } else if (e.key === ']') {
        dimAlpha = Math.min(FN.config.bgDimMax, dimAlpha + 0.05);
        bgDim.style.background = 'rgba(0,0,0,' + dimAlpha.toFixed(2) + ')';
        showBanner('背景遮罩 ' + Math.round(dimAlpha * 100) + '%', 1200);
      }
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && bgVideoActive() && bgVideo.paused) {
        var p = bgVideo.play();
        if (p && p.catch) p.catch(function () { /* 静默 */ });
      }
    });
  }

  /** 点击备用入口：菜单点击直接开始；结束画面点"再来一局"西瓜重开 */
  function handleClick(x, y) {
    if (state === STATE.MENU) {
      if (mode === 'mouse' || calibrated) startGame();
    } else if (state === STATE.OVER) {
      var dx = x - restartMelon.x, dy = y - restartMelon.y;
      if (dx * dx + dy * dy <= restartMelon.r * restartMelon.r * 2.2) startGame();
    }
  }

  function startGame() {
    world.start(W, H);
    FN.effects.clear();
    blades[0].clear(); blades[1].clear();
    state = STATE.PLAYING;
    FN.audio.ensure();
    FN.audio.playSound('start');
    FN.audio.startMusic();
    bannerEl.classList.add('hidden');
  }

  function endGame() {
    state = STATE.OVER;
    FN.audio.playSound('over');
    if (world.score > best) {
      best = world.score;
      try { localStorage.setItem('fruitNinjaHandBest', String(best)); } catch (e) { /* 隐私模式忽略 */ }
    }
  }

  /* ---------------- FPS 监控与自适应降级 ---------------- */
  function fpsTick(realDt) {
    fpsFrames++;
    fpsTime += realDt;
    if (fpsTime >= 1) {
      fpsValue = Math.round(fpsFrames / fpsTime);
      fpsFrames = 0;
      fpsTime = 0;
      if (fpsValue < FN.config.fpsDegradeThreshold) {
        lowSec++;
        if (lowSec >= 2 && degradeLevel < 3) {
          degradeLevel++;
          applyDegrade();
          lowSec = 0;
        }
      } else {
        lowSec = 0;
      }
    }
  }

  /** 降级策略：仅此时才允许跳帧推理 1→2→3、粒子数减少、关闭果汁残渍 */
  function applyDegrade() {
    FN.hand.inferInterval = Math.min(3, 1 + degradeLevel);
    FN.effects.particleScale = [1, 0.6, 0.4, 0.25][degradeLevel];
    FN.effects.stainsEnabled = degradeLevel < 2;
    if (!degradeNotified) {
      degradeNotified = true;
      showBanner('检测到掉帧，已自动降低识别频率与特效以保证流畅', 3500);
    }
  }

  /* ---------------- 主循环 ---------------- */
  function frame(now) {
    requestAnimationFrame(frame);

    var realDt = (now - last) / 1000;
    last = now;
    if (realDt > FN.config.dtClamp) realDt = FN.config.dtClamp;
    if (realDt < 0) realDt = 0;

    fpsTick(realDt);

    var dt = realDt;
    if (world.hitStop > 0) {
      world.hitStop -= realDt;
      dt = 0;
    }

    var nowS = now / 1000;

    updateTracking(nowS, realDt);
    updateCalibration(realDt);
    updateHints(nowS, realDt);

    blades[0].update(nowS);
    blades[1].update(nowS);

    if (state === STATE.PLAYING) {
      world.update(dt, blades);
      if (world.over) endGame();
    } else {
      world.updateIdle(dt);
      handleMenuSlice();
    }

    FN.effects.update(dt);
    draw(nowS);
    drawPreviewSkeleton();
    updateDebug(realDt);
    updatePreview();
  }

  /** 追踪连续性：丢帧期间速度外推（最多 5 帧），宽限 450ms 后清除刀光 */
  function updateTracking(nowS, realDt) {
    for (var s = 0; s < 2; s++) {
      var slot = slots[s];
      var blade = blades[s];
      if (mode !== 'hand') {
        if (s === 1) { blade.clear(); slot.lastTip = null; }
        continue;
      }
      var gap = nowS - slot.lastSeen;
      if (gap > FN.config.handLostTimeout) {
        if (slot.lastTip) slot.lastLostEdge = slot.edge; // 记录丢失时是否贴边缘
        blade.clear();
        slot.lastTip = null;
        slot.extraCount = 0;
        continue;
      }
      // 距离上次检测超过 ~1.5 帧即开始外推（外推点保持切割判定）
      if (gap > 0.045 && slot.lastTip && slot.extraCount < FN.config.extrapolateMaxFrames) {
        var v = blade.avgVelocity(3); // 最后 3 段平均速度
        if (v) {
          var nx = slot.lastTip.x + v.x * realDt;
          var ny = slot.lastTip.y + v.y * realDt;
          blade.pushPoint(nx, ny, nowS, true); // ext=true，刀光渐隐
          slot.lastTip = { x: nx, y: ny };
          slot.extraCount++;
        }
      }
    }
  }

  /** 开局校准：菜单阶段举手保持 1 秒，完成后解锁开始西瓜 */
  function updateCalibration(realDt) {
    if (state !== STATE.MENU) return;
    menuTime += realDt;
    if (mode !== 'hand' || calibrated) return;
    if (FN.hand.detected) {
      calibProgress += realDt;
      if (calibProgress >= FN.config.calibrationTime) {
        calibrated = true;
        showBanner('校准完成！划开西瓜开始游戏', 2500);
      }
    } else {
      calibProgress = 0;
    }
    // 校准失败引导：长时间未完成 → 提示可切鼠标模式
    if (!calibrated && !calibHinted && menuTime > 12) {
      calibHinted = true;
      showBanner('校准遇到困难？可按 C 切换鼠标模式直接开始', 5000);
    }
  }

  /** 玩家可见的引导提示：无手 / 过暗 / 出画 / 太远（带冷却，不刷屏） */
  function updateHints(nowS, realDt) {
    if (hintCooldown > 0) hintCooldown -= realDt;
    if (mode !== 'hand' || !FN.hand.ready) return;

    // 暗光状态跟踪
    if (FN.hand.darkEnhanced) {
      if (darkStartTime < 0) darkStartTime = nowS;
      if (!darkHintShown) {
        darkHintShown = true;
        showBanner('光线较暗，已开启增强', 2500);
      }
    } else {
      darkStartTime = -1;
    }

    var noHand = nowS - FN.hand.lastDetectTime;
    if (noHand > 1.5 && hintCooldown <= 0) {
      hintCooldown = 4;
      var darkLong = darkStartTime > 0 && (nowS - darkStartTime) > 3;
      if (darkLong) showBanner('光线太暗，补点光试试', 3000);
      else if (slots[0].lastLostEdge || slots[1].lastLostEdge) showBanner('手出画了，往画面中间来一点', 3000);
      else showBanner('把手举到摄像头前', 3000);
      return;
    }
    // 手太小（包围盒 < 画面 1.5%）→ 离近一点
    if (noHand < 0.3 && hintCooldown <= 0) {
      var area = Math.max(slots[0].bboxArea, slots[1].bboxArea);
      if (area > 0 && area < 0.015) {
        hintCooldown = 4;
        showBanner('离摄像头近一点', 2500);
      }
    }
  }

  /** 菜单划开西瓜开始 / 结束画面划开"再来一局"西瓜重开（两条刀光都判定） */
  function handleMenuSlice() {
    for (var b = 0; b < 2; b++) {
      if (!blades[b].cutting) continue;
      var seg = blades[b].getSegment();
      if (!seg) continue;
      if (state === STATE.MENU) {
        if (mode === 'hand' && !calibrated) return; // 校准前西瓜未解锁
        if (FN.game.segCircle(seg.x1, seg.y1, seg.x2, seg.y2, menuMelon.x, menuMelon.y, menuMelon.r)) {
          FN.effects.spawnJuice(menuMelon.x, menuMelon.y, '#ff3b5c', 26, seg.angle);
          FN.audio.playSound('splatter');
          startGame();
          return;
        }
      } else if (state === STATE.OVER) {
        if (FN.game.segCircle(seg.x1, seg.y1, seg.x2, seg.y2, restartMelon.x, restartMelon.y, restartMelon.r)) {
          FN.effects.spawnJuice(restartMelon.x, restartMelon.y, '#ff3b5c', 26, seg.angle);
          FN.audio.playSound('splatter');
          startGame();
          return;
        }
      }
    }
  }

  /* ---------------- 绘制 ---------------- */
  function draw(nowS) {
    if (bgVideoActive()) {
      ctx.clearRect(0, 0, W, H);
    } else {
      var bg = FN.assets.images['ui/background'];
      if (bg) {
        var cover = FN.viewfit.computeCover(bg.naturalWidth, bg.naturalHeight, W, H);
        ctx.drawImage(bg, cover.ox, cover.oy, cover.dw, cover.dh);
        ctx.fillStyle = 'rgba(5,10,25,0.35)';
        ctx.fillRect(0, 0, W, H);
      } else {
        ctx.fillStyle = bgGradient;
        ctx.fillRect(0, 0, W, H);
      }
    }

    var shake = FN.effects.getShakeOffset();
    ctx.save();
    ctx.translate(shake.x, shake.y);

    FN.effects.drawStains(ctx);
    if (state !== STATE.MENU) world.draw(ctx);
    FN.effects.draw(ctx);
    blades[0].draw(ctx);
    blades[1].draw(ctx);
    ctx.restore();

    drawHUD();
    if (state === STATE.MENU) drawMenu(nowS);
    else if (state === STATE.OVER) drawOver(nowS);
  }

  /** HUD：分数/最高分、生命、📷+引擎 状态图标 */
  function drawHUD() {
    ctx.save();
    ctx.textBaseline = 'top';

    var scoreIcon = FN.assets.images['ui/score'];
    var textX = 18;
    if (scoreIcon) {
      ctx.drawImage(scoreIcon, 16, 16, 30, 30);
      textX = 54;
    }
    ctx.textAlign = 'left';
    ctx.font = '900 32px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    var scoreText = String(state === STATE.MENU ? 0 : world.score);
    ctx.strokeText(scoreText, textX, 14);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(scoreText, textX, 14);
    ctx.font = '600 15px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.fillText('最高分 ' + best, 20, 54);

    // 生命：剩余 ❤️，失去 → lose.png 红叉
    var loseImg = FN.assets.images['ui/lose'];
    ctx.textAlign = 'right';
    ctx.font = '26px "Segoe UI Emoji",sans-serif';
    for (var i = 0; i < 3; i++) {
      var lx = W - 20 - (2 - i) * 38;
      var alive = state !== STATE.MENU && i < world.lives;
      if (alive) {
        ctx.globalAlpha = 1;
        ctx.fillText('❤️', lx, 16);
      } else if (loseImg) {
        ctx.globalAlpha = 0.95;
        ctx.drawImage(loseImg, lx - 28, 16, 28, 28);
      } else {
        ctx.globalAlpha = 0.22;
        ctx.fillText('❤️', lx, 16);
      }
    }
    ctx.globalAlpha = 1;

    // 📷 状态 + 引擎徽标（🖐GPU / 🖐CPU / 🖐legacy / 🖱）
    ctx.textAlign = 'right';
    ctx.font = '18px "Segoe UI Emoji",sans-serif';
    ctx.globalAlpha = (FN.hand._stream && mode === 'hand') ? 1 : 0.35;
    ctx.fillText('📷', W - 20, 52);
    ctx.globalAlpha = 1;
    var engineBadge = mode === 'mouse' ? '🖱鼠标'
      : ({ gpu: '🖐GPU', cpu: '🖐CPU', legacy: '🖐legacy' }[FN.hand.engine] || '🖱鼠标');
    ctx.font = '600 12px "PingFang SC",sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    var camStatus = !FN.hand._stream ? '🖱鼠标 无摄像头'
      : engineBadge + (mode !== 'hand' ? '（鼠标中）' : bgEnabled ? ' 背景开' : ' 背景关(V)');
    ctx.fillText(camStatus, W - 44, 57);

    // 底部操作提示
    ctx.textAlign = 'left';
    ctx.font = '13px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillText('M 静音 · D 调试 · C 手势/鼠标 · V 背景 · [ ] 遮罩 · P 预览' + (state === STATE.OVER ? ' · R 重开' : ''), 16, H - 26);
    ctx.restore();
  }

  /** 菜单：logo + 校准进度环 + 可划开的原版 sandia 西瓜 */
  function drawMenu(nowS) {
    var m = menuMelon;
    var needCalib = mode === 'hand' && !calibrated;
    var pulse = 1 + Math.sin(nowS * 3) * 0.05;

    ctx.save();
    ctx.textAlign = 'center';

    var logo = FN.assets.images['ui/logo'];
    if (logo) {
      var lw = Math.min(W * 0.52, 420);
      var lh = lw * (logo.naturalHeight / logo.naturalWidth);
      ctx.drawImage(logo, W / 2 - lw / 2, H * 0.06, lw, lh);
    } else {
      ctx.font = '900 ' + Math.round(52 * melonScale()) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.lineWidth = 8;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.strokeText('手势切水果', W / 2, H * 0.2);
      ctx.fillStyle = '#8fffb0';
      ctx.fillText('手势切水果', W / 2, H * 0.2);
    }

    // 西瓜（校准未完成时半透明显示，表示未解锁）
    var assets = FN.fruits.prerender(FN.fruits.TYPES[4]); // sandia
    var dw = assets.w * melonScale() * 1.35 * pulse;
    var dh = assets.h * melonScale() * 1.35 * pulse;
    ctx.globalAlpha = needCalib ? 0.45 : 1;
    ctx.drawImage(assets.full, m.x - dw / 2, m.y - dh / 2, dw, dh);
    ctx.globalAlpha = 1;

    // 脉冲光圈 / 校准进度环
    ctx.beginPath();
    ctx.arc(m.x, m.y, m.r * 1.18 * pulse, 0, Math.PI * 2);
    ctx.strokeStyle = needCalib ? 'rgba(140,140,140,0.3)'
      : 'rgba(140,255,176,' + (0.35 + 0.2 * Math.sin(nowS * 3)).toFixed(3) + ')';
    ctx.lineWidth = 4;
    ctx.stroke();
    if (needCalib) {
      // 校准进度环：举手保持 1 秒走满一圈
      var prog = Math.min(1, calibProgress / FN.config.calibrationTime);
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r * 1.18, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
      ctx.strokeStyle = '#8fffb0';
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.font = '600 ' + Math.round(19 * melonScale()) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillStyle = FN.hand.detected ? '#8fffb0' : 'rgba(255,255,255,0.85)';
      ctx.fillText(FN.hand.detected ? '保持住…' : '举起手保持 1 秒完成校准', W / 2, m.y + m.r + 44);
    } else {
      ctx.font = '600 ' + Math.round(20 * melonScale()) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillText(mode === 'hand' ? '挥动手指，划开西瓜开始！' : '挥动鼠标划开西瓜，或点击任意处开始', W / 2, m.y + m.r + 44);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.font = '15px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('漏 3 个水果或切到炸弹即失败 · 一次挥砍切 3 个以上触发 Combo', W / 2, m.y + m.r + 74);
    ctx.restore();
  }

  /** 结束画面：game-over.png + 分数/最高分 + "再来一局" sandia 西瓜 */
  function drawOver(nowS) {
    ctx.save();
    ctx.fillStyle = 'rgba(5,8,18,0.62)';
    ctx.fillRect(0, 0, W, H);

    ctx.textAlign = 'center';
    var overImg = FN.assets.images['ui/game-over'];
    if (overImg) {
      var ow = Math.min(W * 0.56, 460);
      var oh = ow * (overImg.naturalHeight / overImg.naturalWidth);
      ctx.drawImage(overImg, W / 2 - ow / 2, H * 0.12, ow, oh);
    } else {
      ctx.font = '900 ' + Math.round(46 * melonScale()) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.lineWidth = 7;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.strokeText('游戏结束', W / 2, H * 0.24);
      ctx.fillStyle = '#ff6b6b';
      ctx.fillText('游戏结束', W / 2, H * 0.24);
    }

    ctx.font = '700 30px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = '#fff';
    ctx.fillText('本局得分 ' + world.score, W / 2, H * 0.44);
    ctx.font = '600 20px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = world.score >= best && world.score > 0 ? '#ffd76a' : 'rgba(255,255,255,0.7)';
    ctx.fillText(world.score >= best && world.score > 0 ? '新纪录！最高 ' + best : '最高分 ' + best, W / 2, H * 0.51);

    var m = restartMelon;
    var pulse = 1 + Math.sin(nowS * 3) * 0.06;
    ctx.beginPath();
    ctx.arc(m.x, m.y, m.r * 1.22 * pulse, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(140,255,176,0.45)';
    ctx.lineWidth = 3;
    ctx.stroke();
    var assets = FN.fruits.prerender(FN.fruits.TYPES[4]);
    var dw = assets.w * melonScale() * 1.05 * pulse;
    var dh = assets.h * melonScale() * 1.05 * pulse;
    ctx.drawImage(assets.full, m.x - dw / 2, m.y - dh / 2, dw, dh);
    ctx.font = '600 17px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText('划开西瓜 或 按 R · 再来一局', m.x, m.y + m.r + 34);
    ctx.restore();
  }

  /* ---------------- 调试层文本（D 切换） ---------------- */
  function updateDebug(realDt) {
    if (!debugOn) return;
    debugTextTimer -= realDt;
    if (debugTextTimer <= 0) {
      debugTextTimer = 0.25;
      var di = FN.hand.debugInfo;
      debugText.textContent =
        'FPS:' + fpsValue +
        ' | 引擎:' + FN.hand.engine +
        ' | 推理:' + (FN.hand.engine === 'legacy' ? 'async' : di.inferMs + 'ms') +
        ' | 摄像头:' + (di.camW || '?') + 'x' + (di.camH || '?') + '@' + (di.camFps || '?') +
        ' | 外推:' + slots[0].extraCount + '/' + slots[1].extraCount +
        ' | 暗光:' + (FN.hand.darkEnhanced ? '增强中' : '正常') +
        ' | 降级:L' + degradeLevel;
    }
  }

  /* ---------------- 启动 ---------------- */
  boot();
})();
