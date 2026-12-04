/*!
 * LabPulse 单试次判别引擎（DCPM / DSP 内核，纯 JS 实现）
 *
 * 对应 MetaBCI `metabci.brainda.algorithms.decomposition.dsp`：
 *   xiang_dsp_kernel  -> fit()   类间/类内散度求空间滤波器（广义特征分解）
 *   xiang_dsp_feature -> _feature()  W^T (X - 全类平均模板)
 *   DSP.transform     -> predict()   与各类模板做 Pearson 相关，取最大
 *
 * 说明：DCPM 原版还带 SSVEP 的多谐波子带（FilterBank），而 ErrP 是 1–15 Hz
 * 的宽带瞬态，谐波分带没有意义；这里只保留 DSP 内核 + 模板相关，也就是那篇
 * ErrP 算法评测里真正起作用的部分。
 *
 * 用法：
 *   const model = LabPulseDCPM.fit({ trials, labels, nComponents: 3 });  // trials: [nTrial][nCh][nSample]
 *   const out = LabPulseDCPM.predict(model, trial);                      // -> {label, scores, margin}
 *
 * 无外部依赖，纯 Float64Array 运算，16 通道 × 800 点毫秒级完成。
 */
(function (global) {
  'use strict';

  const RIDGE = 1e-3;

  // ---------- 矩阵小工具（行主序 Float64Array） ----------
  function zeros(n, m) { return new Float64Array(n * m); }

  function swapRowsVec(A, n, m, i, j) {
    for (let c = 0; c < m; c++) {
      const t = A[i * m + c];
      A[i * m + c] = A[j * m + c];
      A[j * m + c] = t;
    }
  }

  function matmul(A, n, k, B, m) {
    const C = zeros(n, m);
    for (let i = 0; i < n; i++) {
      for (let p = 0; p < k; p++) {
        const a = A[i * k + p];
        if (a === 0) continue;
        const bo = p * m;
        const co = i * m;
        for (let j = 0; j < m; j++) C[co + j] += a * B[bo + j];
      }
    }
    return C;
  }

  function transpose(A, n, m) {
    const T = zeros(m, n);
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) T[j * n + i] = A[i * m + j];
    return T;
  }

  // A = L L^T，L 为下三角；ridge 保证正定（Sw 可能奇异）
  function cholesky(A, n) {
    const L = zeros(n, n);
    let scale = 0;
    for (let i = 0; i < n; i++) scale += Math.abs(A[i * n + i]);
    const ridge = (scale / n) * RIDGE || RIDGE;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        let s = A[i * n + j] + (i === j ? ridge : 0);
        for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
        if (i === j) L[i * n + j] = Math.sqrt(Math.max(s, 1e-12));
        else L[i * n + j] = s / L[j * n + j];
      }
    }
    return L;
  }

  // 解 L X = B（L 下三角），B 为 n×m
  function forwardSolve(L, n, B, m) {
    const X = zeros(n, m);
    for (let c = 0; c < m; c++) {
      for (let i = 0; i < n; i++) {
        let s = B[i * m + c];
        for (let k = 0; k < i; k++) s -= L[i * n + k] * X[k * m + c];
        X[i * m + c] = s / L[i * n + i];
      }
    }
    return X;
  }

  // 解 L^T X = B（L 下三角），B 为 n×m
  function backSolve(L, n, B, m) {
    const X = zeros(n, m);
    for (let c = 0; c < m; c++) {
      for (let i = n - 1; i >= 0; i--) {
        let s = B[i * m + c];
        for (let k = i + 1; k < n; k++) s -= L[k * n + i] * X[k * m + c];
        X[i * m + c] = s / L[i * n + i];
      }
    }
    return X;
  }

  // 对称矩阵 Jacobi 特征分解，返回 {values, vectors(列向量)}
  function jacobiEigen(A0, n, sweeps) {
    const A = new Float64Array(A0);
    const V = zeros(n, n);
    for (let i = 0; i < n; i++) V[i * n + i] = 1;
    const maxSweeps = sweeps || 60;
    for (let s = 0; s < maxSweeps; s++) {
      let off = 0;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += A[i * n + j] * A[i * n + j];
      if (off < 1e-18) break;
      for (let p = 0; p < n; p++) {
        for (let q = p + 1; q < n; q++) {
          const apq = A[p * n + q];
          if (Math.abs(apq) < 1e-15) continue;
          const app = A[p * n + p];
          const aqq = A[q * n + q];
          const theta = (aqq - app) / (2 * apq);
          const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
          const c = 1 / Math.sqrt(t * t + 1);
          const sn = t * c;
          for (let i = 0; i < n; i++) {
            const aip = A[i * n + p];
            const aiq = A[i * n + q];
            A[i * n + p] = c * aip - sn * aiq;
            A[i * n + q] = sn * aip + c * aiq;
          }
          for (let i = 0; i < n; i++) {
            const api = A[p * n + i];
            const aqi = A[q * n + i];
            A[p * n + i] = c * api - sn * aqi;
            A[q * n + i] = sn * api + c * aqi;
          }
          for (let i = 0; i < n; i++) {
            const vip = V[i * n + p];
            const viq = V[i * n + q];
            V[i * n + p] = c * vip - sn * viq;
            V[i * n + q] = sn * vip + c * viq;
          }
        }
      }
    }
    const values = new Float64Array(n);
    for (let i = 0; i < n; i++) values[i] = A[i * n + i];
    return { values, vectors: V };
  }

  // ---------- 数据准备 ----------
  function centerTrial(trial) {
    const nCh = trial.length;
    const L = trial[0].length;
    const mean = new Float64Array(nCh);
    for (let c = 0; c < nCh; c++) {
      let s = 0;
      for (let t = 0; t < L; t++) s += trial[c][t];
      mean[c] = s / L;
    }
    const out = trial.map((row, c) => Float64Array.from(row, (v) => v - mean[c]));
    return out;
  }

  // 把若干试次堆成 (nCh × L) 的平均模板
  function meanTemplate(trials, nCh, L) {
    const M = zeros(nCh, L);
    for (const tr of trials) for (let c = 0; c < nCh; c++) for (let t = 0; t < L; t++) M[c * L + t] += tr[c][t];
    for (let i = 0; i < nCh * L; i++) M[i] /= trials.length;
    return M;
  }

  // 单试次的 X X^T（nCh × nCh）
  function scatterXX(trial, nCh, L) {
    const S = zeros(nCh, nCh);
    for (let a = 0; a < nCh; a++) {
      const ra = trial[a];
      for (let b = a; b < nCh; b++) {
        const rb = trial[b];
        let s = 0;
        for (let t = 0; t < L; t++) s += ra[t] * rb[t];
        S[a * nCh + b] = s;
        S[b * nCh + a] = s;
      }
    }
    return S;
  }

  // ---------- 训练 ----------
  function fit(opts) {
    const trials = (opts.trials || []).map(centerTrial);
    const labels = opts.labels || [];
    if (!trials.length || trials.length !== labels.length) throw new Error('trials 与 labels 数量必须一致');
    const nCh = trials[0].length;
    const L = trials[0][0].length;
    const classes = Array.from(new Set(labels)).sort();
    if (classes.length < 2) throw new Error('至少需要两个类别才能训练');
    if (trials.length < classes.length * 3) throw new Error('每个类别至少要 3 个试次，否则只会过拟合');

    const M = meanTemplate(trials, nCh, L);            // 全类平均，充当共模模板
    const Ms = [];                                       // 各类平均模板
    const Ss = [];
    const nC = [];
    classes.forEach((cls) => {
      const group = trials.filter((_, i) => labels[i] === cls);
      const Mc = meanTemplate(group, nCh, L);
      let S = zeros(nCh, nCh);
      for (const tr of group) {
        const XX = scatterXX(tr, nCh, L);
        for (let i = 0; i < nCh * nCh; i++) S[i] += XX[i];
      }
      // 减去 n_c * Mc Mc^T
      Ms.push(Mc);
      Ss.push(S);
      nC.push(group.length);
    });

    // Sw = Σ(XX_c - n_c Mc Mc^T)
    const Sw = zeros(nCh, nCh);
    for (let k = 0; k < classes.length; k++) {
      const Mc = Ms[k];
      const nc = nC[k];
      for (let a = 0; a < nCh; a++) {
        for (let b = 0; b < nCh; b++) {
          let mm = 0;
          for (let t = 0; t < L; t++) mm += Mc[a * L + t] * Mc[b * L + t];
          Sw[a * nCh + b] += Ss[k][a * nCh + b] - nc * mm;
        }
      }
    }

    // Sb = Σ n_c (Mc - M)(Mc - M)^T
    const Sb = zeros(nCh, nCh);
    for (let k = 0; k < classes.length; k++) {
      const Mc = Ms[k];
      const nc = nC[k];
      for (let a = 0; a < nCh; a++) {
        for (let b = 0; b < nCh; b++) {
          let mm = 0;
          for (let t = 0; t < L; t++) mm += (Mc[a * L + t] - M[a * L + t]) * (Mc[b * L + t] - M[b * L + t]);
          Sb[a * nCh + b] += nc * mm;
        }
      }
    }

    // 广义特征分解：Sb w = λ Sw w  ->  Sw = L L^T, C = L^-1 Sb L^-T
    const Lc = cholesky(Sw, nCh);
    const Y = forwardSolve(Lc, nCh, Sb, nCh);
    const YT = transpose(Y, nCh, nCh);
    const D = forwardSolve(Lc, nCh, YT, nCh);
    const C = transpose(D, nCh, nCh);
    const eig = jacobiEigen(symmetrize(C, nCh), nCh);
    const idx = Array.from({ length: nCh }, (_, i) => i).sort((a, b) => eig.values[b] - eig.values[a]);
    const vals = idx.map((i) => eig.values[i]);
    const V = zeros(nCh, nCh);
    for (let c = 0; c < nCh; c++) for (let r = 0; r < nCh; r++) V[r * nCh + c] = eig.vectors[r * nCh + idx[c]];
    const W = backSolve(Lc, nCh, V, nCh);   // W = L^-T V
    const k = Math.min(Math.max(1, Math.round(opts.nComponents || 3)), nCh);

    // 类模板：W^T (X_c - M)，只取判别力最强的 k 个滤波器
    const templates = classes.map((cls) => {
      const group = trials.filter((_, i) => labels[i] === cls);
      const feats = group.map((tr) => project(W, M, tr, nCh, L, k));
      const tpl = new Float64Array(feats[0].length);
      for (const f of feats) for (let i = 0; i < tpl.length; i++) tpl[i] += f[i];
      for (let i = 0; i < tpl.length; i++) tpl[i] /= feats.length;
      return tpl;
    });

    return {
      classes,
      nCh,
      L,
      k,
      W,
      M,
      templates,
      eigenvalues: vals,
    };
  }

  function symmetrize(A, n) {
    const out = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      for (let j = i; j < n; j++) {
        const v = (A[i * n + j] + A[j * n + i]) / 2;
        out[i * n + j] = v;
        out[j * n + i] = v;
      }
    }
    return out;
  }

  // W^T (X - M)，只取前 k 个滤波器，返回长度 k*L 的向量
  function project(W, M, trial, nCh, L, k) {
    const kk = Math.min(k || nCh, nCh);
    const out = new Float64Array(kk * L);
    for (let f = 0; f < kk; f++) {
      for (let t = 0; t < L; t++) {
        let s = 0;
        for (let c = 0; c < nCh; c++) s += W[c * nCh + f] * (trial[c][t] - M[c * L + t]);
        out[f * L + t] = s;
      }
    }
    return out;
  }

  function pearson(a, b) {
    let ma = 0, mb = 0;
    for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
    ma /= a.length; mb /= b.length;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < a.length; i++) {
      const x = a[i] - ma, y = b[i] - mb;
      num += x * y; da += x * x; db += y * y;
    }
    return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
  }

  function predict(model, trial) {
    const { W, M, templates, classes, nCh, L, k } = model;
    const feat = project(W, M, centerTrial(trial), nCh, L, k);
    const scores = templates.map((tpl) => pearson(feat, tpl));
    let best = 0;
    for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
    const sorted = scores.slice().sort((a, b) => b - a);
    return {
      label: classes[best],
      scores: classes.map((c, i) => ({ label: c, score: scores[i] })),
      margin: sorted.length > 1 ? sorted[0] - sorted[1] : 0,
    };
  }

  global.LabPulseDCPM = { fit, predict, _internal: { jacobiEigen, cholesky, pearson } };
})(typeof window !== 'undefined' ? window : globalThis);
