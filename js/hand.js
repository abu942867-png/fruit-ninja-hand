/* ==========================================================================
 * hand.js —— 手势识别引擎（三级降级链）
 *   1) MediaPipe Tasks Vision HandLandmarker（GPU delegate）
 *   2) 同上（CPU delegate）
 *   3) 旧版 @mediapipe/hands（兜底）
 *   全部失败 → onFail，main.js 进入鼠标模式
 *
 * 其他职责：
 *   · 摄像头质量阶梯（1280×720@30 → 640×480 → 默认），getSettings 实际值供调试
 *   · 逐帧 detectForVideo 推理（仅 FPS 降级时 main 才把 inferInterval 调到 2/3）
 *   · 暗光预处理：小画布采样平均亮度，过暗则 γ≈1.4 提亮后再送推理
 *   · 多级取点：#8 食指尖 → #12 中指尖 → #9 掌心（出画自动降级）
 *   · 双手：numHands:2，按归一化坐标映射（走共享 FN.viewfit，与背景视频一致）
 * ======================================================================== */
(function () {
  'use strict';
  window.FN = window.FN || {};

  /* Tasks Vision 资源地址：本地 vendor 优先（固定版本 0.10.35，完全自给自足），
   * 本地加载/初始化失败回退 CDN（同版本），模型最终来源为官方
   * storage.googleapis.com（本地文件即下载自该源，见 vendor/ 目录）。 */
  var TV_VERSION = '0.10.35';
  var TV_LOCAL = {
    bundle: 'vendor/tasks-vision/vision_bundle.mjs',
    wasm: 'vendor/tasks-vision/wasm',
    model: 'vendor/hand_landmarker.task'
  };
  var TV_CDN = {
    bundle: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + TV_VERSION + '/vision_bundle.mjs',
    wasm: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + TV_VERSION + '/wasm',
    model: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'
  };

  var DARK_LUMA_THRESHOLD = 70; // 平均亮度低于该值判定为暗光
  var DARK_GAMMA = 1.4;         // 暗光增强伽马值

  var Hand = {
    engine: 'none',        // 'gpu' | 'cpu' | 'legacy' | 'none'
    ready: false,
    detected: false,
    running: false,
    lastDetectTime: 0,
    hands: [],             // 最新检测（供预览窗画骨架：归一化 landmarks）
    darkEnhanced: false,   // 当前是否在做暗光增强
    inferInterval: 1,      // 推理间隔（1=逐帧；FPS 降级时 2/3，由 main 调整）

    debugInfo: { inferMs: 0, camW: 0, camH: 0, camFps: 0 },

    _video: null,
    _stream: null,
    _landmarker: null,
    _legacyHands: null,
    _legacySending: false,
    _frame: 0,
    _onFrame: null,
    _getSize: null,
    _sampleCanvas: null,
    _procCanvas: null,
    _gammaLUT: null,

    /**
     * 启动手势识别。
     * opts = { video, getSize, onFrame(detections, t), onReady(engine), onFail(err) }
     * detections: [{ lms(归一化21点), tip:{x,y}(画布像素), bboxArea(0~1), edge(bool) }]
     */
    start: function (opts) {
      var self = this;
      this._video = opts.video;
      this._getSize = opts.getSize;
      this._onFrame = opts.onFrame;

      if (!window.isSecureContext) { opts.onFail(new Error('insecure-context')); return; }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        opts.onFail(new Error('no-getUserMedia')); return;
      }

      this._openCamera()
        .then(function () { return self._initEngine(); })
        .then(function () {
          self.ready = true;
          self.running = true;
          opts.onReady(self.engine);
          self._loop();
        })
        .catch(function (err) { opts.onFail(err); });
    },

    /* ---------------- 摄像头：质量阶梯 ---------------- */
    _openCamera: function () {
      var self = this;
      var trials = [
        { video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, min: 24 }, facingMode: 'user' }, audio: false },
        { video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30, min: 24 }, facingMode: 'user' }, audio: false },
        { video: true, audio: false }
      ];
      var chain = Promise.reject();
      trials.forEach(function (c) {
        chain = chain.catch(function () { return navigator.mediaDevices.getUserMedia(c); });
      });
      return chain.then(function (stream) {
        self._stream = stream;
        self._video.srcObject = stream;
        return self._video.play().then(function () {
          try {
            var track = stream.getVideoTracks()[0];
            var s = track.getSettings ? track.getSettings() : {};
            self.debugInfo.camW = s.width || self._video.videoWidth || 0;
            self.debugInfo.camH = s.height || self._video.videoHeight || 0;
            self.debugInfo.camFps = Math.round(s.frameRate || 0);
          } catch (e) { /* 调试信息缺失不致命 */ }
        });
      });
    },

    /* ---------------- 三级降级链 ---------------- */
    _initEngine: function () {
      var self = this;
      // 1→2) Tasks Vision HandLandmarker：本地 vendor 优先，CDN 兜底（各试 GPU/CPU）
      return this._tryTasksVision(TV_LOCAL)
        .catch(function () { return self._tryTasksVision(TV_CDN); })
        .catch(function () {
          // 3) 旧版 @mediapipe/hands 兜底
          return self._initLegacy();
        });
    },

    /** 用指定资源源初始化 HandLandmarker；成功置 engine 并 resolve */
    _tryTasksVision: function (src) {
      var self = this;
      return import(src.bundle).then(function (vision) {
        return vision.FilesetResolver.forVisionTasks(src.wasm).then(function (fileset) {
          var chain = Promise.reject();
          ['GPU', 'CPU'].forEach(function (delegate) {
            chain = chain.catch(function () {
              return vision.HandLandmarker.createFromOptions(fileset, {
                baseOptions: { modelAssetPath: src.model, delegate: delegate },
                runningMode: 'VIDEO',
                numHands: 2,
                minHandDetectionConfidence: 0.3,
                minHandPresenceConfidence: 0.3,
                minTrackingConfidence: 0.3
              }).then(function (lm) {
                self._landmarker = lm;
                self.engine = delegate === 'GPU' ? 'gpu' : 'cpu';
              });
            });
          });
          return chain;
        });
      });
    },

    _initLegacy: function () {
      var self = this;
      if (typeof Hands === 'undefined') return Promise.reject(new Error('no-engine'));
      try {
        this._legacyHands = new Hands({
          locateFile: function (file) {
            return 'https://cdn.jsdelivr.net/npm/@mediapipe/hands/' + file;
          }
        });
        this._legacyHands.setOptions({
          maxNumHands: 2,
          modelComplexity: 0,
          minDetectionConfidence: 0.3,
          minTrackingConfidence: 0.3
        });
        this._legacyHands.onResults(function (res) { self._onLegacyResults(res); });
        this.engine = 'legacy';
        return Promise.resolve();
      } catch (e) {
        return Promise.reject(e);
      }
    },

    /* ---------------- 主循环：逐帧推理 ---------------- */
    _loop: function () {
      var self = this;
      function tick() {
        if (!self.running) return;
        self._frame++;
        var doInfer = (self._frame % self.inferInterval === 0);
        if (doInfer && self._video.readyState >= 2) {
          if (self.engine === 'legacy') {
            // 旧版为异步 send，未返回时跳过避免堆积
            if (!self._legacySending) {
              self._legacySending = true;
              try {
                var p = self._legacyHands.send({ image: self._preprocess(self._video) });
                if (p && p.then) p.then(done, done); else done();
              } catch (e) { done(); }
            }
          } else if (self._landmarker) {
            var t0 = performance.now();
            try {
              var input = self._preprocess(self._video);
              var res = self._landmarker.detectForVideo(input, t0);
              self._handleResults(res.landmarks, t0 / 1000);
            } catch (e) { /* 单帧失败不致命 */ }
            self.debugInfo.inferMs = Math.round(performance.now() - t0);
          }
        }
        requestAnimationFrame(tick);
      }
      function done() { self._legacySending = false; }
      requestAnimationFrame(tick);
    },

    /* ---------------- 暗光预处理 ----------------
     * 先把帧缩到小画布采样平均亮度；低于阈值则把整帧按 γ≈1.4 提亮
     * 后送推理（保持原宽高比，避免坐标映射失真）。
     * ------------------------------------------------------------- */
    _preprocess: function (video) {
      var vw = video.videoWidth || 640, vh = video.videoHeight || 480;
      if (!this._sampleCanvas) {
        this._sampleCanvas = document.createElement('canvas');
        this._sampleCanvas.width = 48; this._sampleCanvas.height = 27;
      }
      var sctx = this._sampleCanvas.getContext('2d', { willReadFrequently: true });
      sctx.drawImage(video, 0, 0, 48, 27);
      var luma = 255;
      try {
        var d = sctx.getImageData(0, 0, 48, 27).data;
        var sum = 0;
        for (var i = 0; i < d.length; i += 4) {
          sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        }
        luma = sum / (d.length / 4);
      } catch (e) { return video; }

      if (luma >= DARK_LUMA_THRESHOLD) { this.darkEnhanced = false; return video; }
      this.darkEnhanced = true;

      // 伽马提亮（查表法）：out = 255·(in/255)^(1/γ)
      if (!this._gammaLUT) {
        this._gammaLUT = new Uint8ClampedArray(256);
        for (var v = 0; v < 256; v++) {
          this._gammaLUT[v] = 255 * Math.pow(v / 255, 1 / DARK_GAMMA);
        }
      }
      var pw = 480, ph = Math.round(480 * vh / vw); // 保持宽高比
      if (!this._procCanvas) this._procCanvas = document.createElement('canvas');
      this._procCanvas.width = pw; this._procCanvas.height = ph;
      var pctx = this._procCanvas.getContext('2d', { willReadFrequently: true });
      pctx.drawImage(video, 0, 0, pw, ph);
      try {
        var img = pctx.getImageData(0, 0, pw, ph);
        var dd = img.data, lut = this._gammaLUT;
        for (var j = 0; j < dd.length; j += 4) {
          dd[j] = lut[dd[j]]; dd[j + 1] = lut[dd[j + 1]]; dd[j + 2] = lut[dd[j + 2]];
        }
        pctx.putImageData(img, 0, 0);
      } catch (e) { return video; }
      return this._procCanvas;
    },

    /* ---------------- 结果处理（Tasks Vision） ---------------- */
    _handleResults: function (landmarksArr, now) {
      var dets = [];
      if (landmarksArr && landmarksArr.length) {
        for (var i = 0; i < landmarksArr.length; i++) {
          dets.push(this._buildDet(landmarksArr[i]));
        }
      }
      this.hands = dets;
      this.detected = dets.length > 0;
      if (this.detected) this.lastDetectTime = now;
      if (this._onFrame) this._onFrame(dets, now);
    },

    _onLegacyResults: function (res) {
      var now = performance.now() / 1000;
      var arr = (res && res.multiHandLandmarks) || [];
      this._handleResults(arr, now);
    },

    /**
     * 构造单个检测结果：
     * · 多级取点 #8 → #12 → #9（谁还在画面内用谁，握拳时掌心也能切）
     * · 归一化坐标走共享 FN.viewfit 映射到画布像素（与背景视频严格一致）
     * · 包围盒面积（占画面比例）与是否贴边缘（丢失原因分析用）
     */
    _buildDet: function (lms) {
      var s = this._getSize();
      var vw = this._video.videoWidth || 640, vh = this._video.videoHeight || 480;
      var cover = FN.viewfit.computeCover(vw, vh, s.w, s.h);

      var tipLm = lms[8];
      var cand = [8, 12, 9];
      for (var i = 0; i < cand.length; i++) {
        var lm = lms[cand[i]];
        if (lm.x > 0.02 && lm.x < 0.98 && lm.y > 0.02 && lm.y < 0.98) { tipLm = lm; break; }
      }
      var tip = FN.viewfit.mapMirrored(tipLm.x, tipLm.y, cover);

      var minX = 1, minY = 1, maxX = 0, maxY = 0;
      for (var j = 0; j < lms.length; j++) {
        if (lms[j].x < minX) minX = lms[j].x;
        if (lms[j].x > maxX) maxX = lms[j].x;
        if (lms[j].y < minY) minY = lms[j].y;
        if (lms[j].y > maxY) maxY = lms[j].y;
      }
      var bboxArea = Math.max(0, (maxX - minX) * (maxY - minY));
      var edge = tip.x < s.w * 0.04 || tip.x > s.w * 0.96 ||
                 tip.y < s.h * 0.04 || tip.y > s.h * 0.96;
      return { lms: lms, tip: tip, bboxArea: bboxArea, edge: edge };
    },

    stop: function () {
      this.running = false;
      if (this._stream) {
        this._stream.getTracks().forEach(function (t) { t.stop(); });
        this._stream = null;
      }
      this.ready = false;
    }
  };

  FN.hand = Hand;
})();
