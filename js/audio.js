/* ==========================================================================
 * audio.js —— 音效引擎：
 *   · 优先播放原版 mp3（splatter/boom/throw/start/over/menu，loader 预载）
 *   · 单个 mp3 缺失/播放失败 → 自动回退 Web Audio 实时合成，静默不报错
 *   · M 键静音（同时作用于 mp3 与合成音）
 * 同时定义全局配置 FN.config（供各模块共享的调参中心）。
 * ======================================================================== */
(function () {
  'use strict';
  window.FN = window.FN || {};

  /* ---------------- 全局配置（调参中心） ---------------- */
  FN.config = {
    // 刀光
    bladeEmaAlpha: 0.5,       // EMA 平滑系数（越大越跟手，越小越稳）
    bladeMaxTrail: 10,        // 刀光轨迹最多保留的点数（约 8~12）
    bladeTrailLife: 0.12,     // 轨迹点存活时间（秒），手停时刀光快速淡出
    swipeSpeedThreshold: 1200,// 挥砍速度阈值（px/秒），超过才算切割
    swingEndGap: 0.25,        // 挥砍结束判定的间隔（秒），用于结算 Combo
    handLostTimeout: 0.45,    // 手丢失宽限期（秒）：超过才清除刀光（期间速度外推）
    extrapolateMaxFrames: 5,  // 丢帧速度外推的最大帧数
    calibrationTime: 1.0,     // 开局校准：举手保持时长（秒）

    // 手势推理
    inferInterval: 2,         // 基础分帧推理间隔（每 N 帧推理一次）

    // 物理
    gravityScale: 1.6,        // 重力 = 画布高度 × 该系数（px/s²）
    dtClamp: 1 / 30,          // dt 上限，防止切后台后跳变

    // 难度曲线
    baseSpawnRate: 1.0,       // 前 10 秒的生成频率（个/秒）
    maxSpawnRate: 2.5,        // 生成频率上限（个/秒）
    maxOnScreen: 8,           // 同屏水果上限
    bombProbStart: 0.05,      // 炸弹初始概率
    bombProbMax: 0.18,        // 炸弹概率上限

    // 打击感
    hitStopTime: 0.06,        // 切中顿帧时长（秒，50~80ms）
    comboMinHits: 3,          // 触发 Combo 的最少命中数

    // 自适应降级
    fpsDegradeThreshold: 45,  // FPS 低于该值触发降级

    // 摄像头背景遮罩
    bgDimDefault: 0.35,       // 默认遮罩浓度
    bgDimMax: 0.7             // 遮罩浓度上限
  };

  /* ---------------- Web Audio 合成器（兜底） ---------------- */
  function AudioEngine() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.musicTimer = null;   // 合成背景乐定时器
    this.musicAudio = null;   // mp3 背景乐实例
    this.musicStep = 0;
  }

  /** 确保 AudioContext 已创建并恢复（浏览器自动播放策略要求用户交互后启动） */
  AudioEngine.prototype.ensure = function () {
    try {
      if (!this.ctx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 1;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return true;
    } catch (e) {
      return false; // 静默降级：音频不可用时游戏照常运行
    }
  };

  /** 生成一段白噪声 Buffer（切水声/爆炸声的原料） */
  AudioEngine.prototype._noiseBuffer = function (duration) {
    var sr = this.ctx.sampleRate;
    var buf = this.ctx.createBuffer(1, Math.ceil(sr * duration), sr);
    var data = buf.getChannelData(0);
    for (var i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  };

  /** 简单合成音工具：正弦短音 */
  AudioEngine.prototype._blip = function (freq, dur, vol, type, slideTo) {
    if (!this.ensure() || this.muted) return;
    try {
      var t = this.ctx.currentTime;
      var osc = this.ctx.createOscillator();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, t);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      var g = this.ctx.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(g); g.connect(this.master);
      osc.start(t); osc.stop(t + dur + 0.02);
    } catch (e) { /* 静默 */ }
  };

  /** 合成：切水果声（mp3 缺失时兜底） */
  AudioEngine.prototype.playSlice = function () {
    if (!this.ensure() || this.muted) return;
    try {
      var t = this.ctx.currentTime;
      var src = this.ctx.createBufferSource();
      src.buffer = this._noiseBuffer(0.18);
      var bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(3800, t);
      bp.frequency.exponentialRampToValueAtTime(900, t + 0.16);
      bp.Q.value = 1.2;
      var g = this.ctx.createGain();
      g.gain.setValueAtTime(0.55, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      src.connect(bp); bp.connect(g); g.connect(this.master);
      src.start(t); src.stop(t + 0.2);
    } catch (e) { /* 静默 */ }
  };

  /** 合成：爆炸声（兜底） */
  AudioEngine.prototype.playExplosion = function () {
    if (!this.ensure() || this.muted) return;
    try {
      var t = this.ctx.currentTime;
      var src = this.ctx.createBufferSource();
      src.buffer = this._noiseBuffer(0.9);
      var lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1200, t);
      lp.frequency.exponentialRampToValueAtTime(60, t + 0.8);
      var g = this.ctx.createGain();
      g.gain.setValueAtTime(0.9, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
      src.connect(lp); lp.connect(g); g.connect(this.master);
      src.start(t); src.stop(t + 0.95);
      this._blip(160, 0.75, 0.7, 'sine', 28);
    } catch (e) { /* 静默 */ }
  };

  /** 合成：Combo 提示音（三连上行琶音） */
  AudioEngine.prototype.playCombo = function () {
    if (!this.ensure() || this.muted) return;
    var self = this;
    [660, 880, 1174].forEach(function (f, i) {
      setTimeout(function () { self._blip(f, 0.22, 0.3, 'triangle'); }, i * 70);
    });
  };

  /** 合成：漏水果提示音 */
  AudioEngine.prototype.playMiss = function () {
    this._blip(220, 0.3, 0.35, 'sine', 90);
  };

  /** 合成：抛出 whoosh（throw.mp3 兜底） */
  AudioEngine.prototype._synthThrow = function () {
    if (!this.ensure() || this.muted) return;
    try {
      var t = this.ctx.currentTime;
      var src = this.ctx.createBufferSource();
      src.buffer = this._noiseBuffer(0.22);
      var bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(500, t);
      bp.frequency.exponentialRampToValueAtTime(2400, t + 0.2);
      var g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.22, t + 0.06);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      src.connect(bp); bp.connect(g); g.connect(this.master);
      src.start(t); src.stop(t + 0.24);
    } catch (e) { /* 静默 */ }
  };

  /* ---------------- 原版 mp3 播放（带合成兜底） ---------------- */

  /** 各音效的合成兜底函数映射 */
  var FALLBACK = {
    splatter: 'playSlice',
    boom: 'playExplosion',
    throw: '_synthThrow',
    start: function () { this._blip(523, 0.12, 0.3, 'triangle'); this._blip(784, 0.2, 0.3, 'triangle'); },
    over: function () { this._blip(392, 0.5, 0.3, 'sine', 130); }
  };

  /**
   * 播放指定音效：优先原版 mp3（克隆节点实现重叠播放），
   * 缺失或播放失败自动回退合成音，绝不抛错。
   */
  AudioEngine.prototype.playSound = function (key) {
    if (this.muted) return;
    var tpl = FN.assets && FN.assets.sounds ? FN.assets.sounds[key] : null;
    if (tpl) {
      try {
        var a = tpl.cloneNode();
        a.volume = 0.9;
        var p = a.play();
        if (p && p.catch) p.catch(function () { /* 自动播放限制下静默 */ });
        return;
      } catch (e) { /* 落到兜底 */ }
    }
    var fb = FALLBACK[key];
    if (!fb) return;
    if (typeof fb === 'string') this[fb]();
    else fb.call(this);
  };

  /**
   * 背景音乐：优先 menu.mp3 循环；缺失则回退五声音阶合成琶音。
   */
  AudioEngine.prototype.startMusic = function () {
    var self = this;
    var tpl = FN.assets && FN.assets.sounds ? FN.assets.sounds.menu : null;
    if (tpl) {
      try {
        if (!this.musicAudio) {
          this.musicAudio = tpl.cloneNode();
          this.musicAudio.loop = true;
          this.musicAudio.volume = this.muted ? 0 : 0.35;
        }
        var p = this.musicAudio.play();
        if (p && p.catch) p.catch(function () { /* 下次用户交互后 ensure 时再试 */ });
        return;
      } catch (e) { /* 回退合成 */ }
    }
    // 合成兜底
    if (!this.ensure() || this.musicTimer) return;
    var scale = [261.6, 293.7, 329.6, 392.0, 440.0, 523.3];
    try {
      this.musicTimer = setInterval(function () {
        if (self.muted || !self.ctx) return;
        try {
          var step = self.musicStep++;
          var idx = (step * 2 + (step % 5 === 0 ? 3 : 0)) % scale.length;
          self._blip(scale[idx] * (step % 8 >= 6 ? 2 : 1), 0.3, 0.045, 'sine');
        } catch (e) { /* 静默 */ }
      }, 320);
    } catch (e) { /* 静默 */ }
  };

  AudioEngine.prototype.stopMusic = function () {
    if (this.musicTimer) { clearInterval(this.musicTimer); this.musicTimer = null; }
    if (this.musicAudio) { try { this.musicAudio.pause(); } catch (e) { /* 静默 */ } }
  };

  /** 静音切换（M 键），返回当前是否静音 */
  AudioEngine.prototype.toggleMute = function () {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 1;
    if (this.musicAudio) this.musicAudio.volume = this.muted ? 0 : 0.35;
    return this.muted;
  };

  FN.audio = new AudioEngine();
})();
