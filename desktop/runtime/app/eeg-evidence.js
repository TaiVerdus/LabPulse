'use strict';

/**
 * LabPulse 脑电特征证据：从原始波形里把「为什么判成疑点」的那一段提出来
 *
 * 只做可解释的形态特征，不假装知道模型内部：
 *   1. 按疑点时刻切一个单试次 epoch（前 0.5 s 基线 + 后 1.5 s 响应）
 *   2. 1–15 Hz 零相位滤波（去漂移与工频，保留 P300/ErrP 这类慢成分）
 *   3. 减去刺激前基线，挑「响应最强通道」
 *   4. 报告峰值幅度、潜伏期、基线噪声 z 值、相对全段同长窗口的分位
 *   5. 顺带给出 θ/α/β 三个频带在窗口内相对基线的能量比
 *
 * 对外：{ analyze, draw }
 */
(function (global) {
  const PRE_S = 0.5;      // 刺激前基线长度
  const POST_S = 1.5;     // 刺激后响应长度
  const BASE_START = -0.40;
  const BASE_END = -0.05;

  // ---------- 数值工具 ----------

  function mean(arr, i0, i1) {
    let s = 0;
    let n = 0;
    for (let i = i0; i < i1; i++) { s += arr[i]; n++; }
    return n ? s / n : 0;
  }

  function sd(arr, i0, i1, m) {
    let s = 0;
    let n = 0;
    for (let i = i0; i < i1; i++) { const d = arr[i] - m; s += d * d; n++; }
    return n > 1 ? Math.sqrt(s / (n - 1)) : 0;
  }

  // RBJ cookbook 二阶节
  function lowpass(fs, fc, q) {
    const w = 2 * Math.PI * fc / fs;
    const alpha = Math.sin(w) / (2 * q);
    const cs = Math.cos(w);
    const b0 = (1 - cs) / 2, b1 = 1 - cs, b2 = (1 - cs) / 2;
    const a0 = 1 + alpha, a1 = -2 * cs, a2 = 1 - alpha;
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }

  function highpass(fs, fc, q) {
    const w = 2 * Math.PI * fc / fs;
    const alpha = Math.sin(w) / (2 * q);
    const cs = Math.cos(w);
    const b0 = (1 + cs) / 2, b1 = -(1 + cs), b2 = (1 + cs) / 2;
    const a0 = 1 + alpha, a1 = -2 * cs, a2 = 1 - alpha;
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }

  function runOnce(sig, c, reverse) {
    const out = new Float32Array(sig.length);
    const n = sig.length;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let k = 0; k < n; k++) {
      const i = reverse ? n - 1 - k : k;
      const x = sig[i];
      const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      out[i] = y;
      x2 = x1; x1 = x;
      y2 = y1; y1 = y;
    }
    return out;
  }

  // 正反各滤一次 ≈ 零相位，避免峰值位置被相位延迟带偏
  function zeroPhase(sig, coeffs) {
    let s = runOnce(sig, coeffs, false);
    s = runOnce(s, coeffs, true);
    return s;
  }

  function bandpass(sig, fs, lo, hi) {
    let s = zeroPhase(sig, highpass(fs, lo, 0.707));
    s = zeroPhase(s, lowpass(fs, hi, 0.707));
    return s;
  }

  function rms(arr, i0, i1, offset) {
    let s = 0;
    let n = 0;
    for (let i = i0; i < i1; i++) { const d = arr[i] - (offset || 0); s += d * d; n++; }
    return n ? Math.sqrt(s / n) : 0;
  }

  function percentileOf(value, samples) {
    if (!samples.length) return null;
    let below = 0;
    for (const v of samples) if (v < value) below++;
    return (below / samples.length) * 100;
  }

  // ---------- 分析 ----------

  async function analyze(eeg, finding, opts = {}) {
    if (!eeg || !finding) return null;
    const offset = Number(opts.offset) || 0;
    const duration = Number(eeg.duration_s) || 0;

    const onsetRaw = Number(finding.eeg_time_s);
    const hasMarker = Number.isFinite(onsetRaw);
    const fStart = Number(finding.t_start_s) + offset;
    const fEndRaw = Number(finding.t_end_s);
    const fEnd = Number.isFinite(fEndRaw) ? fEndRaw + offset : fStart + 3;

    const onset = hasMarker
      ? onsetRaw
      : (Number.isFinite(fStart) ? fStart : 0);

    const featureT0 = hasMarker ? onset + 0.10 : Math.max(0, fStart);
    const featureT1 = hasMarker ? onset + 0.90 : Math.max(featureT0 + 0.2, fEnd);

    const epochT0 = Math.max(0, onset - PRE_S);
    const epochT1 = Math.min(duration, onset + POST_S);
    if (!(epochT1 - epochT0 > 0.4)) return null;

    // 通道选择：优先用户当前显示的，最多 8 个，避免长文件反复取数
    const candidates = (Array.isArray(opts.channels) && opts.channels.length
      ? opts.channels
      : (eeg.channels || []).map((_, i) => i)).slice(0, 8);

    let win;
    try {
      win = await eeg.readWindow(epochT0, epochT1, candidates);
    } catch { return null; }

    const dt = win.dt;
    const series = (win.series || []).filter((s) => s && s.data && s.data.length);
    if (!series.length) return null;

    const epochStart = win.t0;
    const n = series[0].data.length;
    const baseI0 = Math.max(0, Math.round((onset + BASE_START - epochStart) / dt));
    const baseI1 = Math.max(baseI0 + 2, Math.round((onset + BASE_END - epochStart) / dt));
    const featI0 = Math.max(0, Math.round((featureT0 - epochStart) / dt));
    const featI1 = Math.min(n - 1, Math.round((featureT1 - epochStart) / dt));

    let best = null;
    for (const s of series) {
      const raw = s.data;
      const filtered = bandpass(raw, 1 / dt, 1, 15);
      const bMean = mean(filtered, baseI0, baseI1);
      const bSd = Math.max(0.05, sd(filtered, baseI0, baseI1, bMean));
      let peak = 0;
      let peakI = featI0;
      for (let i = featI0; i <= featI1; i++) {
        const v = filtered[i] - bMean;
        if (Math.abs(v) > Math.abs(peak)) { peak = v; peakI = i; }
      }
      const z = peak / bSd;
      if (!best || Math.abs(z) > Math.abs(best.z)) {
        best = { series: s, filtered, bMean, bSd, peak, peakI, z };
      };
    }
    if (!best) return null;
    if (Math.abs(best.z) < 0.8) {
      // 响应太弱：仍给出曲线，但明确说「没抓到明显特征」，不硬编故事
      best.weak = true;
    }

    // 双相结构：ErrP 的典型形态是「早期负向 + 后段正向」，分开取两段极值
    const earlyI0 = Math.max(0, Math.round((onset + 0.05 - epochStart) / dt));
    const earlyI1 = Math.max(earlyI0 + 1, Math.round((onset + 0.35 - epochStart) / dt));
    const lateI0 = earlyI1;
    const lateI1 = Math.min(n - 1, Math.round((onset + 0.90 - epochStart) / dt));
    let early = { amp: 0, i: earlyI0 };
    for (let i = earlyI0; i <= earlyI1; i++) {
      const v = best.filtered[i] - best.bMean;
      if (v < early.amp) early = { amp: v, i };
    }
    let late = { amp: 0, i: lateI0 };
    for (let i = lateI0; i <= lateI1; i++) {
      const v = best.filtered[i] - best.bMean;
      if (v > late.amp) late = { amp: v, i };
    }

    const unit = best.series.unit || (eeg.channelUnits && eeg.channelUnits[best.series.index]) || 'µV';
    const peakT = epochStart + best.peakI * dt;
    const latencyMs = Math.round((peakT - onset) * 1000);

    // 全段分位：同长度滑动窗里的峰值分布（文件太长则跳过，避免读整段）
    let percentile = null;
    let population = 0;
    if (duration <= 180) {
      try {
        const whole = await eeg.readWindow(0, duration, [best.series.index]);
        const w = whole.series && whole.series[0];
        if (w && w.data && w.data.length) {
          const filt = bandpass(w.data, 1 / dt, 1, 15);
          const wLen = Math.max(8, Math.round((featureT1 - featureT0) / dt));
          const step = Math.max(4, Math.round(0.25 / dt));
          const samples = [];
          for (let i = 0; i + wLen < filt.length; i += step) {
            let m = 0;
            for (let k = i; k < i + wLen; k++) m += filt[k];
            m /= wLen;
            let pk = 0;
            for (let k = i; k < i + wLen; k++) {
              const v = filt[k] - m;
              if (Math.abs(v) > Math.abs(pk)) pk = v;
            }
            samples.push(Math.abs(pk));
          }
          percentile = percentileOf(Math.abs(best.peak), samples);
          population = samples.length;
        }
      } catch { /* 分位算不出来不影响主结论 */ }
    }

    // 频带能量：窗口内 vs 刺激前基线
    const bands = [
      { key: 'theta', name: 'θ 4–8', lo: 4, hi: 8 },
      { key: 'alpha', name: 'α 8–13', lo: 8, hi: 13 },
      { key: 'beta', name: 'β 13–30', lo: 13, hi: Math.min(30, (1 / dt) / 2.2) },
    ].map((b) => {
      const sig = bandpass(best.series.data, 1 / dt, b.lo, b.hi);
      const inWin = rms(sig, featI0, featI1);
      const base = Math.max(1e-6, rms(sig, baseI0, baseI1));
      return { key: b.key, name: b.name, ratio: inWin / base, inWindow: inWin, baseline: base };
    });

    const factor = /mv/i.test(unit) ? 1000 : 1; // 统一显示成 µV
    const scale = factor === 1 ? 1 : factor;

    return {
      channel: best.series.label || `CH${best.series.index}`,
      channelIndex: best.series.index,
      unit: 'µV',
      onset,
      hasMarker,
      epoch: {
        t0: epochStart,
        dt,
        n,
        signal: best.filtered,
        baselineMean: best.bMean,
        scale,
      },
      feature: { t0: featureT0, t1: featureT1 },
      baseline: { t0: onset + BASE_START, t1: onset + BASE_END, sd: best.bSd * scale },
      peak: {
        t: peakT,
        amp: best.peak * scale,
        z: best.z,
        latencyMs,
        sign: best.peak >= 0 ? '+' : '−',
      },
      components: {
        early: { t: epochStart + early.i * dt, amp: early.amp * scale, latencyMs: Math.round((epochStart + early.i * dt - onset) * 1000) },
        late: { t: epochStart + late.i * dt, amp: late.amp * scale, latencyMs: Math.round((epochStart + late.i * dt - onset) * 1000) },
        bipolar: early.amp < 0 && late.amp > 0 && Math.abs(early.amp) > 2 * best.bSd && late.amp > 2 * best.bSd,
      },
      percentile,
      population,
      weak: !!best.weak,
      bands: bands.map((b) => ({ ...b, ratio: b.ratio })),
      basis: hasMarker ? 'marker' : 'finding_window',
    };
  }

  // ---------- 绘制 ----------

  const COLORS = { line: '#7ab8ff', peak: '#ffc46b', band: 'rgba(94, 200, 255, 0.14)', base: 'rgba(148, 163, 184, 0.10)' };

  function draw(canvas, ev, opts = {}) {
    if (!canvas || !ev) return;
    const dpr = Math.min(2.5, global.devicePixelRatio || 1);
    const cssW = Math.max(240, canvas.clientWidth || 900);
    const cssH = Math.max(110, canvas.clientHeight || 170);
    if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const { epoch, feature, baseline, peak } = ev;
    const padL = 56;
    const padR = 16;
    const padT = 14;
    const padB = 28;
    const plotW = cssW - padL - padR;
    const plotH = cssH - padT - padB;

    const t0 = epoch.t0;
    const t1 = t0 + (epoch.n - 1) * epoch.dt;
    const xOf = (t) => padL + ((t - t0) / Math.max(1e-6, t1 - t0)) * plotW;

    let maxAbs = 1e-6;
    for (let i = 0; i < epoch.n; i++) {
      const v = Math.abs(epoch.signal[i] - epoch.baselineMean) * epoch.scale;
      if (v > maxAbs) maxAbs = v;
    }
    const yMax = Math.max(maxAbs * 1.18, (baseline.sd || 1) * 3, 0.5);
    const yOf = (v) => padT + plotH / 2 - (v / yMax) * (plotH / 2 - 6);

    // 基线区
    ctx.fillStyle = COLORS.base;
    ctx.fillRect(xOf(baseline.t0), padT, xOf(baseline.t1) - xOf(baseline.t0), plotH);

    // 特征窗
    ctx.fillStyle = COLORS.band;
    ctx.fillRect(xOf(feature.t0), padT, xOf(feature.t1) - xOf(feature.t0), plotH);
    ctx.strokeStyle = 'rgba(110, 210, 255, 0.55)';
    ctx.setLineDash([4, 4]);
    [feature.t0, feature.t1].forEach((t) => {
      const x = xOf(t);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    });
    ctx.setLineDash([]);

    // 刺激时刻
    const xOn = xOf(ev.onset);
    ctx.strokeStyle = 'rgba(255, 196, 120, 0.85)';
    ctx.beginPath();
    ctx.moveTo(xOn, padT);
    ctx.lineTo(xOn, padT + plotH);
    ctx.stroke();

    // 基线噪声带：±σ 与 ±2σ，用来一眼看出峰有没有「出带」
    const sdUv = Math.abs(baseline.sd || 0);
    if (sdUv > 0) {
      ctx.fillStyle = 'rgba(126, 178, 255, 0.10)';
      ctx.fillRect(padL, yOf(2 * sdUv), plotW, Math.max(0, yOf(-2 * sdUv) - yOf(2 * sdUv)));
      ctx.strokeStyle = 'rgba(126, 178, 255, 0.34)';
      ctx.setLineDash([2, 4]);
      [2 * sdUv, -2 * sdUv].forEach((v) => {
        ctx.beginPath();
        ctx.moveTo(padL, yOf(v));
        ctx.lineTo(padL + plotW, yOf(v));
        ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(150, 186, 230, 0.72)';
      ctx.font = '9.5px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(`±2σ ${sdUv.toFixed(1)} ${ev.unit}`, padL + plotW - 4, yOf(2 * sdUv) - 3);
      ctx.textAlign = 'left';
    }

    // 零线
    ctx.strokeStyle = 'rgba(126, 178, 255, 0.16)';
    ctx.beginPath();
    ctx.moveTo(padL, yOf(0));
    ctx.lineTo(padL + plotW, yOf(0));
    ctx.stroke();

    // 波形
    ctx.strokeStyle = COLORS.line;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    let started = false;
    const stride = Math.max(1, Math.floor(epoch.n / plotW / 2));
    for (let i = 0; i < epoch.n; i += stride) {
      const t = t0 + i * epoch.dt;
      const v = (epoch.signal[i] - epoch.baselineMean) * epoch.scale;
      const x = xOf(t);
      const y = yOf(v);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // 峰值点
    const px = xOf(peak.t);
    const py = yOf(peak.amp);
    ctx.fillStyle = COLORS.peak;
    ctx.beginPath();
    ctx.arc(px, py, 3.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 196, 120, 0.55)';
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px, yOf(0));
    ctx.stroke();

    const labelRight = px > padL + plotW * 0.6;
    ctx.fillStyle = 'rgba(255, 214, 160, 0.95)';
    ctx.font = '11px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
    ctx.textAlign = labelRight ? 'right' : 'left';
    ctx.fillText(`${ev.peak.sign}${Math.abs(peak.amp).toFixed(1)} ${ev.unit}`, px + (labelRight ? -8 : 8), py - 8);

    // 双相分量：早期负向 / 后段正向（与主峰重合就不再重复标）
    if (ev.components && sdUv > 0) {
      const list = [
        { c: ev.components.early, color: 'rgba(255, 138, 128, 0.95)', name: '早期', glyph: '−' },
        { c: ev.components.late, color: 'rgba(120, 230, 200, 0.95)', name: '后段', glyph: '+' },
      ];
      list.forEach(({ c, color, name }) => {
        if (Math.abs(c.amp) < 2 * sdUv) return;
        if (Math.abs(c.t - peak.t) < 0.04) return;
        const x = xOf(c.t);
        const y = yOf(c.amp);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.font = '9.5px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
        ctx.textAlign = x > padL + plotW * 0.62 ? 'right' : 'left';
        ctx.fillText(`${name} ${c.amp >= 0 ? '+' : '−'}${Math.abs(c.amp).toFixed(1)}`, x + (x > padL + plotW * 0.62 ? -6 : 6), y + (c.amp >= 0 ? -5 : 12));
        ctx.textAlign = 'left';
      });
    }

    // 轴与刻度
    ctx.fillStyle = 'rgba(170, 198, 232, 0.7)';
    ctx.font = '10px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    const step = (t1 - t0) > 2.2 ? 0.5 : 0.25;
    for (let t = Math.ceil(t0 / step) * step; t <= t1 + 1e-9; t += step) {
      const x = xOf(t);
      const rel = t - ev.onset;
      ctx.fillText(rel === 0 ? '0 s' : `${rel > 0 ? '+' : ''}${rel.toFixed(2)}`, x, cssH - 9);
    }
    ctx.textAlign = 'left';
    ctx.fillText(`${yMax.toFixed(1)}`, 8, padT + 10);
    ctx.fillText('0', 34, yOf(0) + 3);
    ctx.fillText(`−${yMax.toFixed(1)}`, 8, padT + plotH);
    ctx.fillText(ev.unit, 6, padT - 4);

    // 通道名
    ctx.fillStyle = 'rgba(214, 232, 255, 0.92)';
    ctx.font = '11px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
    ctx.fillText(ev.channel, 8, cssH - 9);
  }

  global.LabPulseEvidence = { analyze, draw, _internal: { bandpass, lowpass, highpass, percentileOf } };
})(typeof window !== 'undefined' ? window : globalThis);
