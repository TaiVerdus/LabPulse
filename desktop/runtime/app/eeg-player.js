'use strict';

/**
 * LabPulse EEG 播放器：把 eeg.js 的「取窗 + 绘制」算法装成一个可播放的引擎
 *
 * - 时间轴：光标 cursor 表示「播放头」，窗口固定为 [cursor - span, cursor]，
 *   播放时窗口随光标右移，视觉上就是波形向左滚动（纸带走纸的效果）。
 * - 只调用 LabPulseEEG.draw / eeg.readWindow，不复制任何绘制或解析逻辑，
 *   因此 CSV / TSV / OpenBCI TXT / EDF / BDF 全部自动支持。
 * - 重绘按 fps 节流（默认 30），慢机器上自动降帧，不会卡住界面。
 * - requestAnimationFrame 缺失时（Node 测试 / 老环境）自动退回 setTimeout。
 *
 * 对外暴露：window.LabPulseEEGPlayer.create(options)
 */
(function (global) {
  const DEFAULTS = {
    span: 8,        // 显示窗口长度（秒）
    speed: 1,       // 播放倍速
    fps: 30,        // 目标重绘帧率
    loop: true,     // 播到结尾是否回卷
    preroll: true,  // 从 0 开始时先垫满一个窗口，避免只画半屏
  };

  function nowMs() {
    return (global.performance && global.performance.now)
      ? global.performance.now()
      : Date.now();
  }

  function raf(fn) {
    if (typeof global.requestAnimationFrame === 'function') {
      return global.requestAnimationFrame(fn);
    }
    return global.setTimeout(() => fn(nowMs()), 1000 / 30);
  }

  function cancelRaf(id) {
    if (typeof global.cancelAnimationFrame === 'function') {
      global.cancelAnimationFrame(id);
      return;
    }
    global.clearTimeout(id);
  }

  function create(options) {
    const opts = Object.assign({}, DEFAULTS, options || {});
    const canvas = opts.canvas;
    const eeg = opts.eeg;
    if (!canvas || !eeg) throw new Error('LabPulseEEGPlayer.create 需要 canvas 与 eeg 数据');

    const duration = Math.max(0, Number(eeg.duration_s) || 0);
    const span0 = Math.max(0.5, Math.min(Number(opts.span) || DEFAULTS.span, Math.max(0.5, duration || DEFAULTS.span)));

    const api0 = global.LabPulseEEG;
    if (!api0 || typeof api0.draw !== 'function') {
      throw new Error('缺少 LabPulseEEG（eeg.js 未加载）');
    }

    const state = {
      cursor: Math.min(duration, Number.isFinite(opts.t0) ? Number(opts.t0) : span0),
      span: span0,
      speed: Number(opts.speed) || 1,
      loop: opts.loop !== false,
      playing: false,
      channels: Array.isArray(opts.channels) ? opts.channels.slice() : (eeg.channels || []).map((_, i) => i),
      markers: Array.isArray(opts.markers) ? opts.markers.slice() : [],
      highlight: opts.highlight || null,
      rafId: null,
      drawing: false,
      queued: false,
      lastFrameMs: 0,
      lastDrawMs: 0,
      destroyed: false,
    };

    function windowOf(cursor) {
      const t1 = Math.max(0, Math.min(duration, cursor));
      const t0 = Math.max(0, t1 - state.span);
      return { t0, t1 };
    }

    function fireTick() {
      const { t0, t1 } = windowOf(state.cursor);
      if (typeof opts.onTick === 'function') {
        opts.onTick({ cursor: state.cursor, t0, t1, span: state.span, playing: state.playing, duration });
      }
    }

    function doDraw() {
      if (state.destroyed) return;
      if (state.drawing) { state.queued = true; return; }
      const { t0, t1 } = windowOf(state.cursor);
      if (!(t1 - t0 > 0.001)) return;
      state.drawing = true;
      state.lastDrawMs = nowMs();
      Promise.resolve(api0.draw(canvas, eeg, {
        t0,
        t1,
        channelIndexes: state.channels,
        highlight: state.highlight,
        markers: state.markers,
      })).catch(() => {}).then(() => {
        state.drawing = false;
        if (state.queued && !state.destroyed) {
          state.queued = false;
          // 有排队的绘制请求时，下一帧再画，避免同帧内互相覆盖
          if (state.playing) schedule();
        }
      });
    }

    function schedule() {
      if (state.destroyed || state.rafId !== null) return;
      state.rafId = raf(step);
    }

    function step() {
      state.rafId = null;
      if (state.destroyed) return;

      const t = nowMs();
      const dtMs = state.lastFrameMs ? Math.min(1000, t - state.lastFrameMs) : 0;
      state.lastFrameMs = t;

      if (state.playing && dtMs > 0) {
        state.cursor += (dtMs / 1000) * state.speed;
        if (state.cursor >= duration) {
          if (state.loop && duration > 0) {
            state.cursor = Math.min(duration, state.span);
          } else {
            state.cursor = duration;
            pause();
            fireTick();
            if (typeof opts.onEnd === 'function') opts.onEnd();
            return;
          }
        }
      }

      const minGap = 1000 / Math.max(1, Number(opts.fps) || 30);
      if (t - state.lastDrawMs >= minGap || !state.playing) {
        doDraw();
        fireTick();
      }
      if (state.playing) schedule();
    }

    function play() {
      if (state.destroyed || state.playing) return;
      if (duration > 0 && state.cursor >= duration - 1e-6) {
        state.cursor = Math.min(duration, state.span); // 播完再点播放 = 从头开始
      }
      state.playing = true;
      state.lastFrameMs = nowMs();
      if (typeof opts.onState === 'function') opts.onState(true);
      doDraw();
      fireTick();
      schedule();
    }

    function pause() {
      if (state.destroyed) return;
      const was = state.playing;
      state.playing = false;
      if (state.rafId !== null) { cancelRaf(state.rafId); state.rafId = null; }
      if (was && typeof opts.onState === 'function') opts.onState(false);
      if (was) fireTick();
    }

    function toggle() {
      if (state.playing) pause();
      else play();
      return state.playing;
    }

    function seek(seconds, options2) {
      const target = Math.max(0, Math.min(duration, Number(seconds) || 0));
      state.cursor = target;
      if (!state.playing || (options2 && options2.force)) {
        doDraw();
        fireTick();
      }
    }

    function seekWindowCenter(seconds) {
      seek((Number(seconds) || 0) + state.span / 2);
    }

    function setSpan(seconds) {
      state.span = Math.max(0.5, Math.min(Number(seconds) || DEFAULTS.span, Math.max(0.5, duration || DEFAULTS.span)));
      doDraw();
      fireTick();
    }

    function setSpeed(value) {
      const v = Number(value);
      if (Number.isFinite(v) && v > 0) state.speed = v;
      return state.speed;
    }

    function setChannels(indexes) {
      state.channels = Array.isArray(indexes) ? indexes.slice() : [];
      return state.channels;
    }

    function setMarkers(markers) {
      state.markers = Array.isArray(markers) ? markers.slice() : [];
      return state.markers;
    }

    function setHighlight(highlight) {
      state.highlight = highlight || null;
    }

    function destroy() {
      state.destroyed = true;
      state.playing = false;
      if (state.rafId !== null) { cancelRaf(state.rafId); state.rafId = null; }
    }

    return {
      play,
      pause,
      toggle,
      seek,
      setSpan,
      setSpeed,
      setChannels,
      setMarkers,
      setHighlight,
      redraw: doDraw,
      destroy,
      get playing() { return state.playing; },
      get cursor() { return state.cursor; },
      get duration() { return duration; },
      get span() { return state.span; },
      get speed() { return state.speed; },
    };
  }

  global.LabPulseEEGPlayer = { create };
})(typeof window !== 'undefined' ? window : globalThis);
