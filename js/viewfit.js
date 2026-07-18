/* ==========================================================================
 * viewfit.js —— 共享 cover 适配计算（关键：保证两处一致性）
 *   1) 全屏摄像头 <video> 的 CSS 尺寸/定位
 *   2) hand.js 中 landmark → Canvas 像素的坐标映射
 * 两处使用同一函数、同一份 cover 参数，手的视觉位置与刀光位置严格重合；
 * 视频镜像由 CSS scaleX(-1) 完成，映射镜像由 (1-nx) 完成，两者都以画布
 * 中心为对称轴（cover 矩形居中），因此误差为 0。
 * ======================================================================== */
(function () {
  'use strict';
  window.FN = window.FN || {};

  FN.viewfit = {
    /**
     * cover 适配：把 vw×vh 的内容等比放大铺满 cw×ch，居中裁剪。
     * 返回 { scale, dw, dh, ox, oy }：内容显示尺寸与左上角偏移。
     */
    computeCover: function (vw, vh, cw, ch) {
      var scale = Math.max(cw / vw, ch / vh);
      var dw = vw * scale, dh = vh * scale;
      return {
        scale: scale,
        dw: dw, dh: dh,
        ox: (cw - dw) / 2,
        oy: (ch - dh) / 2
      };
    },

    /**
     * 归一化坐标 → Canvas 像素坐标（含水平镜像）。
     * nx/ny 为 MediaPipe landmark 归一化值（未镜像），
     * 镜像：x = 1 - nx，使画面像照镜子一样符合直觉。
     */
    mapMirrored: function (nx, ny, cover) {
      return {
        x: cover.ox + (1 - nx) * cover.dw,
        y: cover.oy + ny * cover.dh
      };
    },

    /** 把 cover 结果应用到 <video> 元素的内联样式（显式 px，与映射严格一致） */
    applyToVideo: function (video, cover) {
      video.style.width = cover.dw + 'px';
      video.style.height = cover.dh + 'px';
      video.style.left = cover.ox + 'px';
      video.style.top = cover.oy + 'px';
    }
  };
})();
