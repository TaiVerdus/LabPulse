'use strict';

/**
 * LabPulse EEG：浏览器端脑电读取与波形绘制
 *
 * 支持 EDF / EDF+ / BDF（24-bit）/ CSV(TSV) / OpenBCI raw TXT
 * - EDF/BDF：服务器模式用 HTTP Range 只读需要的记录段；本地文件用 File.slice
 * - CSV / OpenBCI TXT：先解析文本，再按窗口取数
 * - OpenBCI TXT：跳过开头的 % 设备说明，读取 EXG Channel 与 Marker Channel
 * - 波形绘制：多通道纵向堆叠，自动去直流、稳健缩放、按像素降采样
 *
 * 统一约定：对外暴露的时间单位均为「秒」；本模块只处理脑电自身时间轴，
 * 视频↔脑电的换算（offset）由界面层负责。
 */
(function (global) {
  const SAMPLE_BYTES = { edf: 2, bdf: 3 };
  const DRAW_TOKENS = new WeakMap();
  const MAX_TEXT_BYTES = 200 * 1024 * 1024;
  const MAX_WINDOW_CHANNELS = 16;

  // ---------- 基础工具 ----------

  function ascii(bytes, off, len) {
    let s = '';
    for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[off + i] || 0);
    return s;
  }

  function num(bytes, off, len) {
    const v = parseFloat(ascii(bytes, off, len).trim());
    return Number.isFinite(v) ? v : 0;
  }

  function parseIntSafe(bytes, off, len) {
    const v = parseInt(ascii(bytes, off, len).trim(), 10);
    return Number.isFinite(v) ? v : 0;
  }

  function formatClock(sec, precise) {
    if (!Number.isFinite(sec)) return '--:--';
    const neg = sec < 0;
    let s = Math.abs(sec);
    const h = Math.floor(s / 3600);
    s -= h * 3600;
    const m = Math.floor(s / 60);
    s -= m * 60;
    const whole = Math.floor(s);
    const tenth = Math.floor((s - whole) * 10);
    const base = h > 0
      ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}`
      : `${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}`;
    const out = precise ? `${base}.${tenth}` : base;
    return (neg ? '-' : '') + out;
  }

  // ---------- 数据源（HTTP / 本地文件） ----------

  function sourceFromFile(file) {
    return {
      kind: 'file',
      size: async () => file.size,
      async read(start, endInclusive) {
        const slice = file.slice(start, endInclusive + 1);
        return await slice.arrayBuffer();
      },
      async readAll() {
        return await file.arrayBuffer();
      },
    };
  }

  function sourceFromUrl(url) {
    let sizeCache = null;
    let fullCache = null;

    async function ensureSize() {
      if (sizeCache !== null) return sizeCache;
      try {
        const head = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        const len = head.headers.get('content-length');
        if (len) {
          sizeCache = parseInt(len, 10);
          return sizeCache;
        }
      } catch {
        /* HEAD 不可用时退回读取 */
      }
      const buf = await (await fetch(url, { cache: 'no-store' })).arrayBuffer();
      fullCache = buf;
      sizeCache = buf.byteLength;
      return sizeCache;
    }

    return {
      kind: 'url',
      size: ensureSize,
      async read(start, endInclusive) {
        if (fullCache) {
          return fullCache.slice(start, endInclusive + 1);
        }
        const res = await fetch(url, {
          headers: { Range: `bytes=${start}-${endInclusive}` },
          cache: 'no-store',
        });
        if (res.status === 206) {
          return await res.arrayBuffer();
        }
        if (res.status === 200) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > endInclusive - start + 1 && !fullCache) {
            fullCache = buf;
            sizeCache = buf.byteLength;
            return fullCache.slice(start, endInclusive + 1);
          }
          return buf;
        }
        throw new Error(`读取脑电数据失败（HTTP ${res.status}）`);
      },
      async readText() {
        if (fullCache) return new TextDecoder('utf-8').decode(fullCache);
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error(`读取脑电文件失败（HTTP ${res.status}）`);
        return await res.text();
      },
    };
  }

  // ---------- EDF / BDF ----------

  async function parseEdFHeader(source, sampleBytes) {
    const first = new Uint8Array(await source.read(0, 255));
    if (first.length < 256) throw new Error('文件过小，不是有效的 EDF/BDF 文件');

    const isBdf = sampleBytes === SAMPLE_BYTES.bdf;
    if (isBdf) {
      if (first[0] !== 0xff || ascii(first, 1, 7) !== 'BIOSEMI') {
        throw new Error('文件头不是 BDF（BIOSEMI）格式');
      }
    } else if (ascii(first, 0, 8).trim() !== '0') {
      // EDF 版本号通常为 "0"
      const version = ascii(first, 0, 8).trim();
      if (version !== '0') throw new Error(`文件头不是 EDF 格式（version=${version}）`);
    }

    const ns = parseIntSafe(first, 252, 4);
    if (!(ns > 0 && ns <= 512)) throw new Error(`EDF/BDF 信号数异常：${ns}`);

    const headerBytes = parseIntSafe(first, 184, 8) || 256 * (ns + 1);
    const header = new Uint8Array(await source.read(0, headerBytes - 1));
    if (header.length < headerBytes) throw new Error('EDF/BDF 头部不完整');

    const nRecordsRaw = parseIntSafe(header, 236, 8);
    const recordDuration = num(header, 244, 8) || 1;
    const startDate = ascii(header, 168, 8).trim();
    const startTime = ascii(header, 176, 8).trim();

    const channels = [];
    let recordBytes = 0;
    for (let i = 0; i < ns; i++) {
      const off = 256 * (i + 1);
      const label = ascii(header, off, 16).replace(/\0/g, '').trim() || `CH${i + 1}`;
      const physDim = ascii(header, off + 96, 8).replace(/\0/g, '').trim() || 'uV';
      const physMin = num(header, off + 104, 8);
      const physMax = num(header, off + 112, 8);
      const digMin = num(header, off + 120, 8);
      const digMax = num(header, off + 128, 8);
      const samples = parseIntSafe(header, off + 216, 8);
      if (!(samples > 0)) throw new Error(`通道 ${label} 的采样数异常`);
      recordBytes += samples * sampleBytes;
      channels.push({ index: i, label, unit: physDim, physMin, physMax, digMin, digMax, samples });
    }
    if (recordBytes <= 0) throw new Error('EDF/BDF 记录长度异常');

    const size = await source.size();
    const dataBytes = Math.max(0, size - headerBytes);
    const nRecords = nRecordsRaw > 0 ? nRecordsRaw : Math.floor(dataBytes / recordBytes);
    if (!(nRecords > 0)) throw new Error('EDF/BDF 没有可读的数据记录');

    return {
      format: isBdf ? 'bdf' : 'edf',
      sampleBytes,
      headerBytes,
      recordBytes,
      recordDuration,
      nRecords,
      channels,
      startDate,
      startTime,
      duration_s: nRecords * recordDuration,
    };
  }

  function decodeEdFWindow(header, bytes, channelsWanted) {
    const { sampleBytes, recordBytes, channels } = header;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const recordCount = Math.floor(bytes.byteLength / recordBytes);

    const out = channelsWanted.map((idx) => {
      const ch = channels[idx];
      return {
        index: idx,
        label: ch.label,
        unit: ch.unit,
        data: new Float32Array(recordCount * ch.samples),
        written: 0,
      };
    });
    const byIndex = new Map(out.map((o) => [o.index, o]));

    let byteCursor = 0;
    for (let r = 0; r < recordCount; r++) {
      for (let ci = 0; ci < channels.length; ci++) {
        const ch = channels[ci];
        const n = ch.samples;
        const target = byIndex.get(ci);
        const scale =
          ch.digMax !== ch.digMin
            ? (ch.physMax - ch.physMin) / (ch.digMax - ch.digMin)
            : 1;
        if (target) {
          let p = byteCursor;
          for (let k = 0; k < n; k++) {
            let d;
            if (sampleBytes === 2) {
              d = dv.getInt16(p, true);
            } else {
              const b0 = bytes[p];
              const b1 = bytes[p + 1];
              const b2 = bytes[p + 2];
              d = b0 | (b1 << 8) | (b2 << 16);
              if (d & 0x800000) d -= 0x1000000;
            }
            p += sampleBytes;
            target.data[target.written++] = (d - ch.digMin) * scale + ch.physMin;
          }
        }
        byteCursor += n * sampleBytes;
      }
    }

    return out.map((o) => ({
      index: o.index,
      label: o.label,
      unit: o.unit,
      data: o.written === o.data.length ? o.data : o.data.subarray(0, o.written),
    }));
  }

  async function loadEdF(source, sampleBytes, opts = {}) {
    const header = await parseEdFHeader(source, sampleBytes);
    const sfreqs = header.channels.map((c) => c.samples / header.recordDuration);
    const sfreq = opts.sfreqHint || sfreqs[0] || 1;
    const duration = header.duration_s;

    return {
      format: header.format,
      channels: header.channels.map((c) => c.label),
      channelUnits: header.channels.map((c) => c.unit),
      sfreq,
      sfreqs,
      duration_s: duration,
      start_wallclock: parseWallclock(header.startDate, header.startTime),
      header,
      async readWindow(t0, t1, channelIndexes) {
        const start = Math.max(0, Math.min(duration, t0));
        const end = Math.max(start, Math.min(duration, t1));
        const r0 = Math.max(0, Math.floor(start / header.recordDuration));
        const r1 = Math.min(header.nRecords - 1, Math.ceil(end / header.recordDuration) - 1);
        const want = (channelIndexes && channelIndexes.length ? channelIndexes : header.channels.map((_, i) => i))
          .slice(0, MAX_WINDOW_CHANNELS);
        const byteStart = header.headerBytes + r0 * header.recordBytes;
        const byteEnd = header.headerBytes + (r1 + 1) * header.recordBytes - 1;
        const bytes = new Uint8Array(await source.read(byteStart, byteEnd));
        const series = decodeEdFWindow(header, bytes, want);
        const startSec = (byteStart - header.headerBytes) / header.recordBytes * header.recordDuration;
        const samples = header.channels[0].samples || 1;
        const dt = header.recordDuration / samples;
        const n = series[0]?.data.length || 0;
        return {
          t0: startSec,
          dt,
          series,
          window: { t0: startSec, t1: startSec + n * dt },
        };
      },
      dispose() {},
    };
  }

  function parseWallclock(dateStr, timeStr) {
    // EDF 日期 dd.mm.yy
    const dm = /^(\d{2})\.(\d{2})\.(\d{2})$/.exec(dateStr || '');
    const tm = /^(\d{2})\.(\d{2})\.(\d{2})$/.exec(timeStr || '');
    if (!dm || !tm) return null;
    const year = 2000 + parseInt(dm[3], 10);
    return `${year}-${dm[2]}-${dm[1]} ${tm[1]}:${tm[2]}:${tm[3]}`;
  }

  // ---------- CSV / TSV / OpenBCI txt ----------

  function detectDelimiter(line) {
    const counts = [
      [',', (line.match(/,/g) || []).length],
      ['\t', (line.match(/\t/g) || []).length],
      [';', (line.match(/;/g) || []).length],
    ];
    counts.sort((a, b) => b[1] - a[1]);
    return counts[0][1] > 0 ? counts[0][0] : ',';
  }

  function looksLikeOpenBciText(text) {
    const head = String(text || '').slice(0, 8192);
    return /OpenBCI/i.test(head) || /EXG\s*Channel\s*\d+/i.test(head);
  }

  function brainFlowDaisyLayout(text) {
    const lines = text.slice(0, 4096).trimStart().split(/\r?\n/, 4);
    if (lines.length < 3) return null;
    const delimiter = detectDelimiter(lines[0]);
    const samples = lines.slice(0, 3).map((line) => line.trim().split(delimiter));
    const matches = samples.every((cells) => {
      const index = Number(cells[0]);
      const timestamp = Number(cells[30]);
      return cells.length === 32 && /^\d/.test(cells[0]) &&
        Number.isInteger(index) && index >= 0 && index <= 255 &&
        timestamp >= 1e9 && timestamp < 1e10 && Number.isFinite(Number(cells[31]));
    });
    if (!matches) return null;

    // The BrainFlow Cyton + Daisy CSV uses 16 EXG columns and no text header.
    const headers = Array(32).fill('');
    headers[0] = 'Sample Index';
    for (let channel = 0; channel < 16; channel++) headers[channel + 1] = 'EXG Channel ' + channel;
    headers[30] = 'Timestamp';
    headers[31] = 'Marker Channel';
    return { delimiter, headers };
  }

  function parseOpenBciOrBrainFlow(text, opts) {
    const layout = brainFlowDaisyLayout(text);
    return layout || looksLikeOpenBciText(text) ? parseOpenBciText(text, opts, layout) : null;
  }

  /**
   * OpenBCI GUI 原始 TXT：
   *   %OpenBCI Raw EXG Data
   *   %Number of channels = 16
   *   %Sample Rate = 1000 Hz
   *   Sample Index, EXG Channel 0, ..., Timestamp, Marker Channel, Timestamp (Formatted)
   *   33.0, 689.19, ..., 1.794e9, 0.0, 2026-11-08 18:47:54.387
   *
   * 只取 EXG 通道与 Marker Channel；Accel/Analog/Digital 不进入波形。
   * 时间轴优先用 Sample Index / 采样率，避免 Timestamp 的毫秒抖动。
   */
  function parseOpenBciText(text, opts = {}, layout = null) {
    const clean = text.replace(/^\uFEFF/, '');
    const lines = clean.split(/\r?\n/);
    const meta = {};
    let headerIdx = -1;

    for (let i = 0; !layout && i < Math.min(lines.length, 80); i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.startsWith('%')) {
        const m = line.match(/^%\s*([^=]+?)\s*=\s*(.*)$/);
        if (m) meta[m[1].trim()] = m[2].trim();
        continue;
      }
      if (/EXG\s*Channel\s*\d+/i.test(line) && /Marker\s*Channel/i.test(line)) {
        headerIdx = i;
        break;
      }
      if (/EXG\s*Channel\s*0/i.test(line)) {
        headerIdx = i;
        break;
      }
    }
    // 旧版 OpenBCI Autosave（v5 及更早）没有列名行，只有 % 开头的设备说明：
    //   %OpenBCI Raw EEG Data / %Number of channels = 8 / %Sample Rate = 250 Hz
    // 此时按 %Number of channels 推断布局：索引列 + N 个 EEG + 加速度/模拟/其它列 + 时间戳列。
    let legacy = false;
    let dataStart = headerIdx + 1;
    let headers;
    let delim;

    if (layout) {
      delim = layout.delimiter;
      headers = layout.headers;
    } else if (headerIdx >= 0) {
      const headerLine = lines[headerIdx];
      delim = detectDelimiter(headerLine);
      headers = headerLine.split(delim).map((h) => h.trim().replace(/^"|"$/g, ''));
    } else {
      const declared = (() => {
        for (const [key, value] of Object.entries(meta)) {
          if (/number\s*of\s*channels|channels/i.test(key)) {
            const m = /(\d+)/.exec(String(value));
            if (m) return parseInt(m[1], 10);
          }
        }
        return 0;
      })();
      if (!(declared >= 1 && declared <= 64)) return null;
      legacy = true;
      delim = ',';
      dataStart = 0;
      while (dataStart < lines.length && (lines[dataStart].trim().startsWith('%') || !lines[dataStart].trim())) dataStart++;
      const probe = (lines[dataStart] || '').split(delim).map((c) => parseFloat(c));
      headers = Array(probe.length).fill('');
      headers[0] = 'Sample Index';
      for (let i = 0; i < declared && i + 1 < headers.length; i++) headers[i + 1] = 'EXG Channel ' + i;
      // 末尾两列一般是「Unix 时间戳」「格式化时间」，倒数第二列往左找第一个像时间戳的
      for (let i = headers.length - 1; i >= declared + 1; i--) {
        const v = probe[i];
        if (Number.isFinite(v) && v >= 1e9 && v < 1e10) { headers[i] = 'Timestamp'; break; }
      }
    }

    const findHeader = (re) => headers.findIndex((h) => re.test(h));
    let sampleIdx = findHeader(/^Sample\s*Index$/i);
    if (sampleIdx < 0) sampleIdx = findHeader(/^(Sample|Index|#|序号)$/i);
    const timeIdx = findHeader(/^Timestamp$/i);
    const formattedTimeIdx = findHeader(/^Timestamp\s*\(Formatted\)$/i);
    let markerIdx = findHeader(/^Marker\s*Channel$/i);
    if (markerIdx < 0) markerIdx = findHeader(/^Marker$/i);

    const exgCols = [];
    headers.forEach((h, i) => {
      const m = /^EXG\s*Channel\s*(\d+)/i.exec(h) || /^EXG\s*(\d+)/i.exec(h);
      if (m) exgCols.push({ idx: i, no: parseInt(m[1], 10) });
    });
    exgCols.sort((a, b) => a.no - b.no);
    if (!exgCols.length) return null;
    if (exgCols.length > 64) exgCols.length = 64;

    const metaRate = (() => {
      for (const [key, value] of Object.entries(meta)) {
        if (/sample\s*rate/i.test(key)) {
          const m = /([\d.]+)/.exec(String(value));
          if (m) return parseFloat(m[1]);
        }
      }
      return NaN;
    })();

    const exgData = exgCols.map(() => []);
    const sampleVals = [];
    const timeVals = [];
    const markerVals = [];
    let firstWallclock = '';
    let dataRows = 0;
    let sampleMonotonic = true;
    let prevSample = null;

    for (let i = dataStart; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !line.trim()) continue;
      const cells = line.split(delim);
      if (cells.length < 2) continue;

      const vals = exgCols.map((c) => parseFloat(cells[c.idx]));
      if (!vals.some((v) => Number.isFinite(v))) continue;

      exgCols.forEach((c, k) => {
        exgData[k].push(Number.isFinite(vals[k]) ? vals[k] : 0);
      });

      const sv = sampleIdx >= 0 ? parseFloat(cells[sampleIdx]) : NaN;
      const tv = timeIdx >= 0 ? parseFloat(cells[timeIdx]) : NaN;
      if (Number.isFinite(sv)) {
        if (prevSample !== null && sv < prevSample) sampleMonotonic = false;
        prevSample = sv;
        sampleVals.push(sv);
      } else {
        sampleVals.push(dataRows);
      }
      timeVals.push(Number.isFinite(tv) ? tv : NaN);

      if (!firstWallclock && formattedTimeIdx >= 0) {
        const wt = (cells[formattedTimeIdx] || '').trim();
        if (wt) firstWallclock = wt;
      }

      if (markerIdx >= 0) {
        const raw = (cells[markerIdx] || '').trim();
        const mv = parseFloat(raw);
        markerVals.push(Number.isFinite(mv) ? mv : 0);
      } else {
        markerVals.push(0);
      }
      dataRows++;
    }

    if (!dataRows) throw new Error('OpenBCI TXT 没有数据行');

    let sfreq = Number.isFinite(metaRate) && metaRate > 0 ? metaRate : NaN;
    if (!Number.isFinite(sfreq)) {
      const firstTime = timeVals.find((v) => Number.isFinite(v));
      let lastTime = NaN;
      for (let i = timeVals.length - 1; i >= 0; i--) {
        if (Number.isFinite(timeVals[i])) {
          lastTime = timeVals[i];
          break;
        }
      }
      if (Number.isFinite(firstTime) && Number.isFinite(lastTime) && lastTime > firstTime) {
        let span = lastTime - firstTime;
        if (span > 1e6) span /= 1000; // Unix 毫秒
        sfreq = (dataRows - 1) / span;
      }
    }
    if (!(sfreq > 0)) sfreq = opts.sfreqHint || 250;

    const dt = 1 / sfreq;
    const firstSample = sampleVals[0];
    const lastSample = sampleVals[sampleVals.length - 1];
    const useSampleAxis = sampleMonotonic && Number.isFinite(firstSample) && Number.isFinite(lastSample) && lastSample >= firstSample;
    const times = new Float64Array(dataRows);

    if (useSampleAxis) {
      for (let i = 0; i < dataRows; i++) times[i] = (sampleVals[i] - firstSample) / sfreq;
    } else {
      const firstTime = timeVals.find((v) => Number.isFinite(v));
      let scale = 1;
      if (Number.isFinite(firstTime) && Math.abs(firstTime) > 1e11) scale = 1000;
      const base = Number.isFinite(firstTime) ? firstTime / scale : 0;
      for (let i = 0; i < dataRows; i++) {
        const tv = timeVals[i];
        times[i] = Number.isFinite(tv) ? (tv / scale) - base : i * dt;
      }
    }

    const markers = [];
    if (markerIdx >= 0) {
      let prev = 0;
      for (let i = 0; i < dataRows; i++) {
        const v = markerVals[i];
        if (v !== 0 && v !== prev) {
          const label = Number.isInteger(v) ? `Marker ${v}` : `Marker ${v.toFixed(2)}`;
          markers.push({ time_s: +times[i].toFixed(6), label });
        }
        prev = v;
      }
    }

    const duration = Math.max(0, times[dataRows - 1] || 0);
    const channels = exgCols.map((c) => `EXG${c.no}`);

    return {
      format: 'openbci',
      channels,
      channelUnits: channels.map(() => 'µV'),
      sfreq,
      sfreqs: channels.map(() => sfreq),
      duration_s: duration,
      start_wallclock: firstWallclock || null,
      markers,
      meta: {
        board: meta['Board'] || '',
        header_channels: meta['Number of channels'] || '',
        sample_rate: meta['Sample Rate'] || '',
        rows: dataRows,
        marker_count: markers.length,
        time_source: useSampleAxis ? 'sample_index' : 'timestamp',
        layout: legacy ? 'legacy_autosave' : 'header',
      },
      async readWindow(a, b, channelIndexes) {
        const startSec = Math.max(0, Math.min(duration, a));
        const endSec = Math.max(startSec, Math.min(duration, b));
        const i0 = Math.max(0, Math.min(dataRows - 1, Math.floor(startSec / dt)));
        const i1 = Math.min(dataRows - 1, Math.max(i0, Math.ceil(endSec / dt)));
        const want = (channelIndexes && channelIndexes.length ? channelIndexes : channels.map((_, i) => i))
          .filter((i) => i >= 0 && i < channels.length)
          .slice(0, MAX_WINDOW_CHANNELS);
        const startTime = times[i0] || 0;
        return {
          t0: startTime,
          dt,
          series: want.map((idx) => ({
            index: idx,
            label: channels[idx],
            unit: 'µV',
            data: Float32Array.from(exgData[idx].slice(i0, i1 + 1)),
          })),
          window: { t0: startTime, t1: startTime + Math.max(1, i1 - i0 + 1) * dt },
        };
      },
      dispose() {},
    };
  }

  function parseCsvText(text, opts = {}) {
    const clean = text.replace(/^\uFEFF/, '');
    const firstBreak = clean.search(/\r?\n/);
    const headerLine = firstBreak >= 0 ? clean.slice(0, firstBreak) : clean;
    const delim = detectDelimiter(headerLine);

    const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) throw new Error('CSV 没有数据行');

    const headers = lines[0].split(delim).map((h) => h.trim().replace(/^"|"$/g, ''));
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(delim);
      const vals = parts.map((p) => {
        const v = parseFloat(p);
        return Number.isFinite(v) ? v : NaN;
      });
      if (vals.every((v) => Number.isNaN(v))) continue;
      rows.push(vals);
    }
    if (!rows.length) throw new Error('CSV 没有可解析的数值行');

    const width = headers.length;
    const timeIdx = headers.findIndex((h) => {
      const raw = String(h).trim();
      const low = raw.toLowerCase();
      return /^(time|timestamp|t|sec|secs|second|seconds)$/.test(low)
        || /^time[\s_\-]?(s|sec|secs|seconds|ms|\(s\))$/.test(low)
        || /时间|秒/.test(raw);
    });
    const hasTime = timeIdx >= 0;

    let t0 = 0;
    let dt = 1 / (opts.sfreqHint || 250);
    let times = null;
    if (hasTime) {
      times = new Float64Array(rows.length);
      let prev = null;
      const diffs = [];
      for (let i = 0; i < rows.length; i++) {
        const v = rows[i][timeIdx];
        times[i] = Number.isFinite(v) ? v : (prev === null ? 0 : prev + dt);
        if (prev !== null && Number.isFinite(v)) diffs.push(times[i] - prev);
        prev = times[i];
      }
      diffs.sort((a, b) => a - b);
      const median = diffs.length ? diffs[Math.floor(diffs.length / 2)] : dt;
      if (median > 0) dt = median;
      t0 = times[0] || 0;
    }

    const channelIdx = [];
    const markerCols = [];
    const isMarkerHeader = (name) => /^(marker|markers|trigger|event|events|stim|stimulus|status|annotation|标签|标记|事件)/i
      .test(String(name || '').trim());
    for (let c = 0; c < width; c++) {
      if (c === timeIdx) continue;
      const numeric = rows.reduce((n, r) => n + (Number.isFinite(r[c]) ? 1 : 0), 0);
      if (numeric >= Math.max(2, rows.length * 0.5)) {
        // Marker/Trigger 列是事件编码，不是信号；单独抽出来画竖线，避免混进波形
        if (isMarkerHeader(headers[c])) markerCols.push(c);
        else channelIdx.push(c);
      }
    }
    if (!channelIdx.length) throw new Error('CSV 中没有找到数值通道列');

    const series = channelIdx.slice(0, 64).map((c, pos) => {
      const arr = new Float32Array(rows.length);
      for (let i = 0; i < rows.length; i++) arr[i] = Number.isFinite(rows[i][c]) ? rows[i][c] : 0;
      return { index: pos, label: headers[c] || `CH${c}`, unit: '', data: arr };
    });

    const duration = hasTime ? Math.max(0, (times[times.length - 1] || 0) - t0) : rows.length * dt;

    const markers = [];
    if (hasTime && markerCols.length) {
      for (const c of markerCols) {
        let prev = 0;
        for (let i = 0; i < rows.length; i++) {
          const v = rows[i][c];
          if (!Number.isFinite(v) || v === prev) continue;
          if (v !== 0) {
            markers.push({
              time_s: +((times[i] || 0) - t0).toFixed(6),
              label: Number.isInteger(v) ? `Marker ${v}` : `Marker ${v.toFixed(2)}`,
            });
          }
          prev = v;
        }
      }
      markers.sort((a, b) => a.time_s - b.time_s);
    }

    return {
      format: 'csv',
      channels: series.map((s) => s.label),
      channelUnits: series.map(() => ''),
      sfreq: 1 / dt,
      sfreqs: series.map(() => 1 / dt),
      duration_s: duration,
      start_wallclock: null,
      markers,
      async readWindow(a, b, channelIndexes) {
        const want = (channelIndexes && channelIndexes.length ? channelIndexes : series.map((s) => s.index)).slice(0, MAX_WINDOW_CHANNELS);
        const startSec = Math.max(0, Math.min(duration, a));
        const endSec = Math.max(startSec, Math.min(duration, b));
        const i0 = Math.max(0, Math.floor((startSec - (hasTime ? t0 : 0)) / dt));
        const i1 = Math.min(rows.length - 1, Math.ceil((endSec - (hasTime ? t0 : 0)) / dt));
        const startTime = hasTime ? (times[i0] || t0) : i0 * dt;
        return {
          t0: startTime,
          dt,
          series: want.map((idx) => {
            const s = series.find((x) => x.index === idx);
            return { index: idx, label: s.label, unit: '', data: s.data.subarray(i0, i1 + 1) };
          }),
          window: { t0: startTime, t1: startTime + Math.max(1, i1 - i0 + 1) * dt },
        };
      },
      dispose() {},
    };
  }

  // ---------- 统一加载入口 ----------

  async function detectAndLoad(source, opts = {}) {
    // CSV / TSV / OpenBCI txt 先看扩展名或内容
    const ext = (opts.filename || '').toLowerCase();
    if (ext.endsWith('.csv') || ext.endsWith('.tsv') || ext.endsWith('.txt')) {
      const size = await source.size();
      if (size > MAX_TEXT_BYTES) {
        throw new Error(`文本脑电文件过大（${(size / 1048576).toFixed(0)} MB）。请截取本次实验时段，或先转成 EDF/CSV。`);
      }
      const text = source.readText ? await source.readText() : new TextDecoder('utf-8').decode(await source.readAll());
      const openbci = parseOpenBciOrBrainFlow(text, opts);
      if (openbci) return openbci;
      const stripped = text.slice(0, 4096).trim();
      if (/[,;\t]/.test(stripped.split(/\r?\n/)[0] || '')) {
        return parseCsvText(text, opts);
      }
    }

    const head = new Uint8Array(await source.read(0, Math.min(7, (await source.size()) - 1)));
    if (head[0] === 0xff && ascii(head, 1, 7) === 'BIOSEMI') {
      return loadEdF(source, SAMPLE_BYTES.bdf, opts);
    }
    if (ascii(head, 0, 8).trim() === '0') {
      return loadEdF(source, SAMPLE_BYTES.edf, opts);
    }

    // 兜底按文本处理
    const text = source.readText ? await source.readText() : new TextDecoder('utf-8').decode(await source.readAll());
    return parseOpenBciOrBrainFlow(text, opts) || parseCsvText(text, opts);
  }

  async function loadFromFile(file, opts = {}) {
    return detectAndLoad(sourceFromFile(file), { ...opts, filename: file.name });
  }

  async function loadFromUrl(url, opts = {}) {
    return detectAndLoad(sourceFromUrl(url), { ...opts, filename: opts.filename || url });
  }

  // ---------- 绘制 ----------

  function pickTicks(span) {
    const steps = [0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const target = 6;
    for (const s of steps) if (span / s <= target) return s;
    return steps[steps.length - 1];
  }

  function percentileAbs(arr, mean) {
    const sampleRate = Math.max(1, Math.floor(arr.length / 4000));
    const values = [];
    for (let i = 0; i < arr.length; i += sampleRate) values.push(Math.abs(arr[i] - mean));
    if (!values.length) return 1;
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length * 0.99)] || 1;
  }

  const PALETTE = [
    '#63d2ff', '#8f8bff', '#4fe3c1', '#ffb454', '#ff7ab8',
    '#9ad0ff', '#c5a9ff', '#cde879', '#ff9588', '#65e1e6',
    '#9ab4ff', '#ffc88a', '#7cdda3', '#f4a5dd', '#e4df8c', '#93c9e3',
  ];

  function paint(canvas, win, opts) {
    const dpr = Math.min(2.5, global.devicePixelRatio || 1);
    const cssW = Math.max(240, canvas.clientWidth || 640);
    const cssH = Math.max(120, canvas.clientHeight || 280);
    if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const series = win.series || [];
    if (!series.length) {
      ctx.fillStyle = 'rgba(170, 198, 232, 0.85)';
      ctx.font = '12px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      const message = opts.channelIndexes?.length === 0 ? '请选择要显示的脑电通道' : '当前窗口没有脑电通道数据';
      ctx.fillText(message, cssW / 2, cssH / 2);
      ctx.textAlign = 'left';
      return;
    }

    const padL = 62;
    const padR = 14;
    const padT = 14;
    const padB = 28;
    const plotW = Math.max(10, cssW - padL - padR);
    const plotH = Math.max(10, cssH - padT - padB);

    const t0 = win.window.t0;
    const t1 = win.window.t1;
    const span = Math.max(0.001, t1 - t0);
    const xOf = (t) => padL + ((t - t0) / span) * plotW;

    // 网格
    ctx.strokeStyle = 'rgba(126, 178, 255, 0.10)';
    ctx.lineWidth = 1;
    const step = pickTicks(span);
    for (let t = Math.ceil(t0 / step) * step; t <= t1 + 1e-9; t += step) {
      const x = xOf(t);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(126, 178, 255, 0.06)';
    for (let t = Math.ceil(t0 / (step / 5)) * (step / 5); t <= t1 + 1e-9; t += step / 5) {
      if (Math.abs((t / step) - Math.round(t / step)) < 1e-6) continue;
      const x = xOf(t);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }

    const laneH = plotH / series.length;

    // 疑点窗口高亮
    const hl = opts.highlight;
    if (hl && Number.isFinite(hl[0]) && Number.isFinite(hl[1])) {
      const xa = Math.max(padL, xOf(Math.max(hl[0], t0)));
      const xb = Math.min(padL + plotW, xOf(Math.min(hl[1], t1)));
      if (xb > xa) {
        ctx.fillStyle = 'rgba(94, 200, 255, 0.12)';
        ctx.fillRect(xa, padT, xb - xa, plotH);
        ctx.strokeStyle = 'rgba(94, 200, 255, 0.55)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(xa, padT);
        ctx.lineTo(xa, padT + plotH);
        ctx.moveTo(xb, padT);
        ctx.lineTo(xb, padT + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(94, 200, 255, 0.9)';
        ctx.font = '11px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
        ctx.fillText('疑点窗口', xa + 4, padT + 13);
      }
    }

    // 标记线
    (opts.markers || []).forEach((m) => {
      const t = Number(m.time_s);
      if (!Number.isFinite(t) || t < t0 || t > t1) return;
      const x = xOf(t);
      ctx.strokeStyle = 'rgba(255, 180, 84, 0.7)';
      ctx.setLineDash([3, 5]);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      if (m.label) {
        ctx.fillStyle = 'rgba(255, 196, 120, 0.92)';
        ctx.font = '10px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
        ctx.fillText(String(m.label).slice(0, 18), x + 3, padT + plotH - 4);
      }
    });

    // 通道波形
    series.forEach((s, lane) => {
      const top = padT + lane * laneH;
      const center = top + laneH / 2;
      const color = PALETTE[lane % PALETTE.length];

      ctx.strokeStyle = 'rgba(126, 178, 255, 0.08)';
      ctx.beginPath();
      ctx.moveTo(padL, center);
      ctx.lineTo(padL + plotW, center);
      ctx.stroke();

      const data = s.data;
      const n = data.length;
      if (!n) return;

      let sum = 0;
      const stride = Math.max(1, Math.floor(n / 20000));
      let cnt = 0;
      for (let i = 0; i < n; i += stride) {
        sum += data[i];
        cnt++;
      }
      const mean = cnt ? sum / cnt : 0;
      const scale = Math.max(1e-9, percentileAbs(data, mean));

      const cols = Math.max(1, Math.floor(plotW));
      const minArr = new Float32Array(cols).fill(Infinity);
      const maxArr = new Float32Array(cols).fill(-Infinity);
      const total = win.window.t1 - win.window.t0;
      for (let i = 0; i < n; i++) {
        const t = win.t0 + i * win.dt;
        const px = Math.floor(((t - win.window.t0) / total) * cols);
        if (px < 0 || px >= cols) continue;
        const v = data[i];
        if (v < minArr[px]) minArr[px] = v;
        if (v > maxArr[px]) maxArr[px] = v;
      }

      const amp = laneH * 0.36;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.1;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let started = false;
      for (let px = 0; px < cols; px++) {
        if (!Number.isFinite(minArr[px])) continue;
        const x = padL + px;
        const yHi = center - ((maxArr[px] - mean) / scale) * amp;
        const yLo = center - ((minArr[px] - mean) / scale) * amp;
        const y1 = Math.max(top + 2, Math.min(top + laneH - 2, yHi));
        const y2 = Math.max(top + 2, Math.min(top + laneH - 2, yLo));
        if (!started) {
          ctx.moveTo(x, y1);
          started = true;
        } else {
          ctx.lineTo(x, y1);
        }
        if (Math.abs(y2 - y1) > 0.6) ctx.lineTo(x, y2);
      }
      ctx.stroke();

      // 通道标签
      ctx.fillStyle = 'rgba(214, 232, 255, 0.92)';
      ctx.font = '11px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(s.label, padL - 8, center + 4);
      ctx.textAlign = 'left';
    });

    // 时间刻度
    ctx.fillStyle = 'rgba(170, 198, 232, 0.75)';
    ctx.font = '10px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    for (let t = Math.ceil(t0 / step) * step; t <= t1 + 1e-9; t += step) {
      const x = xOf(t);
      ctx.fillText(formatClock(t, span < 20), x, cssH - 9);
    }
    ctx.textAlign = 'left';

    // 左上角时间范围
    ctx.fillStyle = 'rgba(140, 176, 220, 0.75)';
    ctx.font = '10px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
    ctx.fillText(`脑电时间 ${formatClock(t0, true)} – ${formatClock(t1, true)}`, padL, 10);
  }

  async function draw(canvas, eeg, opts) {
    if (!canvas || !eeg) return;
    const token = Symbol('draw');
    DRAW_TOKENS.set(canvas, token);
    const channels = opts.channelIndexes;
    if (channels?.length === 0) {
      paint(canvas, { series: [] }, opts);
      return;
    }

    let win;
    try {
      win = await eeg.readWindow(opts.t0, opts.t1, channels);
    } catch (err) {
      if (DRAW_TOKENS.get(canvas) !== token) return;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const dpr = Math.min(2.5, global.devicePixelRatio || 1);
        canvas.width = Math.floor((canvas.clientWidth || 640) * dpr);
        canvas.height = Math.floor((canvas.clientHeight || 280) * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
        ctx.fillStyle = 'rgba(255, 130, 150, 0.9)';
        ctx.font = '12px ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif';
        ctx.fillText(`脑电读取失败：${err.message}`, 16, 28);
      }
      return;
    }
    if (DRAW_TOKENS.get(canvas) !== token) return; // 已被更新的绘制请求取代
    paint(canvas, win, opts);
  }

  global.LabPulseEEG = {
    loadFromFile,
    loadFromUrl,
    draw,
    maxWindowChannels: MAX_WINDOW_CHANNELS,
    formatClock,
    _internal: { parseCsvText, parseOpenBciText, detectAndLoad, detectDelimiter },
  };
})(typeof window !== 'undefined' ? window : globalThis);
