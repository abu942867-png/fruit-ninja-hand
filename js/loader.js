/* ==========================================================================
 * loader.js —— 统一资源加载器（带进度条）
 *   · 加载 assets/ 下全部图片与音效，全部 settle 后才允许进入菜单；
 *   · 单个资源失败 → 该槽位置 null，游戏层自动降级到 Emoji/合成音效，
 *     绝不黑屏卡死（Promise 永不 reject）。
 * ======================================================================== */
(function () {
  'use strict';
  window.FN = window.FN || {};

  /* 图片清单：键 → 路径 */
  var IMAGES = {
    // 水果整图与两个半图（原版素材；boom 无半图——炸弹被切即游戏结束）
    'fruit/apple':    'assets/fruit/apple.png',
    'fruit/apple-1':  'assets/fruit/apple-1.png',
    'fruit/apple-2':  'assets/fruit/apple-2.png',
    'fruit/banana':   'assets/fruit/banana.png',
    'fruit/banana-1': 'assets/fruit/banana-1.png',
    'fruit/banana-2': 'assets/fruit/banana-2.png',
    'fruit/basaha':   'assets/fruit/basaha.png',
    'fruit/basaha-1': 'assets/fruit/basaha-1.png',
    'fruit/basaha-2': 'assets/fruit/basaha-2.png',
    'fruit/peach':    'assets/fruit/peach.png',
    'fruit/peach-1':  'assets/fruit/peach-1.png',
    'fruit/peach-2':  'assets/fruit/peach-2.png',
    'fruit/sandia':   'assets/fruit/sandia.png',
    'fruit/sandia-1': 'assets/fruit/sandia-1.png',
    'fruit/sandia-2': 'assets/fruit/sandia-2.png',
    'fruit/boom':     'assets/fruit/boom.png',
    // UI 素材
    'ui/background':  'assets/images/background.jpg',
    'ui/logo':        'assets/images/logo.png',
    'ui/game-over':   'assets/images/game-over.png',
    'ui/lose':        'assets/images/lose.png',
    'ui/score':       'assets/images/score.png',
    'ui/flash':       'assets/images/flash.png',
    'ui/smoke':       'assets/images/smoke.png',
    'ui/shadow':      'assets/images/shadow.png',
    'ui/home-mask':   'assets/images/home-mask.png'
  };

  /* 音效清单 */
  var SOUNDS = {
    splatter: 'assets/sound/splatter.mp3', // 切水果
    boom:     'assets/sound/boom.mp3',     // 爆炸
    throw:    'assets/sound/throw.mp3',    // 抛出
    start:    'assets/sound/start.mp3',    // 开局
    over:     'assets/sound/over.mp3',     // 结束
    menu:     'assets/sound/menu.mp3'      // 背景乐
  };

  FN.assets = { images: {}, sounds: {} };

  /** 加载单张图片；失败 resolve(null)。onload 后尽量 decode 确保可绘制 */
  function loadImage(src) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        if (img.decode) {
          img.decode().then(function () { resolve(img); }, function () { resolve(img); });
        } else {
          resolve(img);
        }
      };
      img.onerror = function () { resolve(null); };
      img.src = src;
    });
  }

  /** 预加载单个音效；可播放/失败/超时都会 settle */
  function loadSound(src) {
    return new Promise(function (resolve) {
      var a = new Audio();
      var done = false;
      function finish(val) {
        if (done) return;
        done = true;
        resolve(val);
      }
      a.preload = 'auto';
      a.addEventListener('canplaythrough', function () { finish(a); }, { once: true });
      a.addEventListener('error', function () { finish(null); }, { once: true });
      setTimeout(function () { finish(a.readyState >= 2 ? a : null); }, 6000);
      a.src = src;
    });
  }

  /**
   * 加载全部资源。
   * onProgress(ratio 0~1) 每个资源 settle 时回调一次。
   * 返回 Promise（永远 resolve），结果写入 FN.assets。
   */
  FN.loader = {
    load: function (onProgress) {
      var tasks = [];
      var total = 0, settled = 0;

      Object.keys(IMAGES).forEach(function (key) {
        total++;
        tasks.push(loadImage(IMAGES[key]).then(function (img) {
          FN.assets.images[key] = img;
          settled++;
          if (onProgress) onProgress(settled / total);
        }));
      });

      Object.keys(SOUNDS).forEach(function (key) {
        total++;
        tasks.push(loadSound(SOUNDS[key]).then(function (audio) {
          FN.assets.sounds[key] = audio;
          settled++;
          if (onProgress) onProgress(settled / total);
        }));
      });

      return Promise.all(tasks).then(function () {
        var imgOk = 0, sndOk = 0;
        Object.keys(FN.assets.images).forEach(function (k) { if (FN.assets.images[k]) imgOk++; });
        Object.keys(FN.assets.sounds).forEach(function (k) { if (FN.assets.sounds[k]) sndOk++; });
        console.log('[loader] 图片 ' + imgOk + '/' + Object.keys(IMAGES).length +
                    '，音效 ' + sndOk + '/' + Object.keys(SOUNDS).length);
      });
    }
  };
})();
