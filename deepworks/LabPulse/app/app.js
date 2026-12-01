'use strict';

/**
 * LabPulse 前端交互
 * - 从本地服务读取 reviews/ 下会话产出的 findings.json
 * - 视频跳转使用视频时间；脑电取窗使用对齐后的脑电时间
 * - 脑电缺失 / 未对齐时说明原因，视频与报告仍可用
 */
(function () {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const maxEegChannels = window.LabPulseEEG?.maxWindowChannels ?? 16;
  const draftMediaId = '__draft__';
  const reviewIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

  const els = {
    sessionSelect: $('#sessionSelect'),
    reloadBtn: $('#reloadBtn'),
    findingsImport: $('#findingsImport'),
    statusBar: $('#statusbar'),
    statusDot: $('#statusDot'),
    statusText: $('#statusText'),
    statusHint: $('#statusHint'),
    video: $('#video'),
    videoStage: $('#videoStage'),
    dropHint: $('#dropHint'),
    videoFile: $('#videoFile'),
    videoName: $('#videoName'),
    videoTime: $('#videoTime'),
    videoMeta: $('#videoMeta'),
    videoStatePill: $('#videoStatePill'),
    videoNote: $('#videoNote'),
    eegMeta: $('#eegMeta'),
    eegStatePill: $('#eegStatePill'),
    eegCanvas: $('#eegCanvas'),
    eegEmpty: $('#eegEmpty'),
    eegNotice: $('#eegNotice'),
    eegWindowLabel: $('#eegWindowLabel'),
    eegFile: $('#eegFile'),
    channelChips: $('#channelChips'),
    findingsList: $('#findingsList'),
    findingsMeta: $('#findingsMeta'),
    onboarding: $('#onboarding'),
    expandStackBtn: $('#expandStackBtn'),
    reviewExport: $('#reviewExport'),
    exportFindingsBtn: $('#exportFindingsBtn'),
    exportReportLink: $('#exportReportLink'),
    reviewShare: $('#reviewShare'),
    reviewShareName: $('#reviewShareName'),
    reviewShareStatus: $('#reviewShareStatus'),
    shareBundleBtn: $('#shareBundleBtn'),
    shareFindingsBtn: $('#shareFindingsBtn'),
    shareReportLink: $('#shareReportLink'),
    toast: $('#toast'),
  };

  const state = {
    apiOk: false,
    reviews: [],
    reviewsDir: '',
    activeId: null,
    activeSource: null, // 'server' | 'import' | 'draft'
    payload: null,
    activeFindingId: null,
    video: { url: null, objectUrl: null, name: '', available: false, note: '' },
    eeg: {
      data: null,
      url: null,
      loading: false,
      selected: [],
      status: 'idle',
      reason: '',
      offset_s: 0,
      alignment: null,
      markers: [],
      autoLink: true,
      standalone: null,
    },
    lastWindow: null,
    importedFindings: null,
    view: null,
    reviewRequest: 0,
  };

  // ---------- 工具 ----------

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function tc(sec, precise) {
    if (!Number.isFinite(+sec)) return '--:--';
    return window.LabPulseEEG ? window.LabPulseEEG.formatClock(+sec, precise !== false) : `${(+sec).toFixed(1)}s`;
  }

  let toastTimer = null;
  function toast(msg, bad) {
    els.toast.textContent = msg;
    els.toast.classList.toggle('bad', Boolean(bad));
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3200);
  }

  function setPill(el, text, kind) {
    el.textContent = text;
    el.className = `pill${kind ? ' ' + kind : ''}`;
  }

  function setStatus(kind, text, hint) {
    els.statusBar.hidden = false;
    els.statusDot.className = `dot ${kind}`;
    els.statusText.textContent = text;
    els.statusHint.textContent = hint || '';
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function findingRange(f) {
    const a = Number(f.t_start_s);
    const b = Number.isFinite(+f.t_end_s) ? Number(f.t_end_s) : (Number.isFinite(a) ? a + 3 : NaN);
    return { a, b };
  }

  // ---------- 会话列表 ----------

  async function fetchReviews({ keepOnFailure = false } = {}) {
    try {
      const res = await fetch('/api/reviews', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.apiOk = true;
      state.reviews = Array.isArray(data.reviews) ? data.reviews : [];
      state.reviewsDir = data.reviews_dir || '';
      return true;
    } catch {
      state.apiOk = false;
      if (!keepOnFailure) state.reviews = [];
      return false;
    }
  }

  function renderSessionSelect() {
    refreshLibrary();
    const sel = els.sessionSelect;
    clearNode(sel);
    const showDraft = hasDraftMedia() || state.activeSource === 'draft';
    if (!state.reviews.length && !state.importedFindings && !showDraft) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '尚无复盘结果';
      sel.appendChild(opt);
      sel.disabled = true;
      return;
    }
    sel.disabled = false;

    if (showDraft) {
      const opt = document.createElement('option');
      opt.value = draftMediaId;
      opt.textContent = '本次素材 · 预览';
      sel.appendChild(opt);
    }

    if (state.importedFindings) {
      const opt = document.createElement('option');
      opt.value = '__imported__';
      opt.textContent = `本地导入 · ${state.importedFindings.protocol?.title || '未命名复盘'}`;
      sel.appendChild(opt);
    }

    state.reviews.forEach((r) => {
      const opt = document.createElement('option');
      opt.value = r.id;
      const title = r.protocol_title || r.id;
      const flag = r.error ? '（读取失败）' : ` · ${r.total} 条疑点`;
      opt.textContent = `${title}${flag}`;
      sel.appendChild(opt);
    });

    if (state.activeId) {
      sel.value = state.activeSource === 'import' ? '__imported__' : state.activeId;
    } else if (state.reviews.length) {
      sel.value = state.reviews[0].id;
    }
  }

  async function refreshAll(autoOpen, { rescan = false } = {}) {
    els.reloadBtn.classList.add('spin');
    const ok = await fetchReviews();
    els.reloadBtn.classList.remove('spin');
    renderSessionSelect();

    if (!ok) {
      setStatus('bad', '无法连接本地服务', '请确认 node labpulse\\server.js 正在运行');
      showOnboarding(true);
      return;
    }

    if (state.activeSource === 'server' && state.activeId && state.reviews.some((r) => r.id === state.activeId)) {
      await openServerSession(state.activeId, { keepScroll: true, automatic: true });
    } else if (state.activeSource === 'import' && state.importedFindings) {
      applyImportedFindings(state.importedFindings, { silent: true });
    } else if (state.activeSource === 'draft') {
      await openCompletedDraftReview(rescan);
      return;
    } else if (state.reviews.length) {
      if (autoOpen !== false) await openServerSession(state.reviews[0].id, { automatic: true });
    } else {
      state.reviewRequest++;
      state.payload = null;
      resetVideo();
      resetEEG();
      state.activeId = null;
      state.activeSource = null;
      state.activeFindingId = null;
      renderFindings();
      showOnboarding(true);
      setStatus(
        'pending',
        '待导入：还没有复盘结果',
        '准备规程与录像后，在 DeepWorks 会话里运行 labpulse-review Skill'
      );
      els.findingsMeta.textContent = '等待复盘结果';
      els.videoMeta.textContent = '未导入';
      setPill(els.videoStatePill, '待导入', '');
    }
  }

  // ---------- 打开服务器会话 ----------

  async function openServerSession(id, opts = {}) {
    if (!opts.automatic) {
      dock.preferDraft = false;
      dock.followReview = false;
    }
    const request = ++state.reviewRequest;
    try {
      const res = await fetch(`/api/reviews/${encodeURIComponent(id)}`, { cache: 'no-store' });
      const data = await res.json();
      if (request !== state.reviewRequest) return false;
      if (!res.ok || !data.ok) {
        toast(data.error || '读取复盘结果失败', true);
        return false;
      }

      state.activeSource = 'server';
      state.activeId = id;
      state.payload = data;
      state.activeFindingId = null;
      resetVideo();
      resetEEG();

      const findings = Array.isArray(data.findings.findings) ? data.findings.findings : [];
      const meta = data.summary || {};
      const submitted = submittedMediaForReview(id, data.findings);
      const recordedVideo = data.findings.video?.file;
      const uploadedVideo = uploadMediaUrl(submitted.video);

      if (data.media?.video_available) {
        const submittedName = sameMediaPath(recordedVideo, submitted.video?.path) ? submitted.video.name : '';
        setVideoFromUrl(data.media.video_url, submittedName || mediaFilename(recordedVideo) || `${id} / 录像`);
      } else if (uploadedVideo && (!recordedVideo || sameMediaPath(recordedVideo, submitted.video.path))) {
        setVideoFromUrl(uploadedVideo, submitted.video.name || mediaFilename(submitted.video.path), '本次提交的录像');
      } else {
        state.video.available = false;
        state.video.note = '本次复盘记录的录像文件不可用（可能被移动或删除）。请到「素材」选择对应录像后继续回看。';
        showVideoNote(state.video.note);
        els.videoName.textContent = '录像不可用';
        els.dropHint.classList.remove('hidden');
        els.video.classList.add('hidden');
        setPill(els.videoStatePill, '录像缺失', 'warn');
        els.videoMeta.textContent = data.findings.video?.file ? shortPath(data.findings.video.file) : '未记录路径';
      }

      setupEEGFromFindings(data.findings, data.media, submitted.eeg);

      renderFindings();
      showOnboarding(false);
      renderSessionSelect();
      els.statusBar.hidden = true;

      els.findingsMeta.textContent = findings.length
        ? `${findings.length} 条疑点 · ${meta.insufficient || 0} 条证据不足`
        : '本次复盘未记录疑点';

      if (!opts.keepScroll) els.findingsList.scrollTop = 0;
      return true;
    } catch (err) {
      if (request === state.reviewRequest) toast(`读取复盘结果失败：${err.message}`, true);
      return false;
    }
  }

  function shortPath(p) {
    const s = String(p).replace(/\\/g, '/');
    return s.length > 46 ? '…' + s.slice(-44) : s;
  }

  // ---------- 导入 findings.json ----------

  async function importFindingsFile(file) {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!data || !Array.isArray(data.findings)) {
        throw new Error('不是有效的 findings.json：缺少 findings 数组');
      }
      state.importedFindings = data;
      applyImportedFindings(data);
      toast('已导入 findings.json；如记录中的录像不可访问，请手动选择本地录像');
    } catch (err) {
      toast(`导入失败：${err.message}`, true);
    }
  }

  function applyImportedFindings(data, opts = {}) {
    dock.preferDraft = false;
    dock.followReview = false;
    state.reviewRequest++;
    state.activeSource = 'import';
    state.activeId = '__imported__';
    state.payload = {
      ok: true,
      summary: {
        total: data.findings.length,
        insufficient: data.findings.filter((x) => x.evidence_status === 'insufficient').length,
      },
      findings: data,
      media: { video_available: false, eeg_available: false, report_available: false },
    };
    state.activeFindingId = null;
    resetVideo();
    resetEEG();
    state.video.note = '本地导入模式：请在「素材」中为当前复盘选择对应的录像文件。';
    showVideoNote(state.video.note);
    els.videoName.textContent = '请选择本地录像';
    els.dropHint.classList.remove('hidden');
    els.video.classList.add('hidden');
    setPill(els.videoStatePill, '待选择录像', 'warn');
    els.videoMeta.textContent = data.video?.file ? shortPath(data.video.file) : '未记录路径';

    setupEEGFromFindings(data, { eeg_available: false });
    renderFindings();
    showOnboarding(false);
    renderSessionSelect();
    if (!opts.silent) {
      setStatus('warn', `已导入「${data.protocol?.title || '本地复盘'}」 · ${data.findings.length} 条疑点`, '请选择对应录像文件');
      els.findingsMeta.textContent = `${data.findings.length} 条疑点 · ${state.payload.summary.insufficient} 条证据不足`;
    }
  }

  // ---------- 视频 ----------

  function resetVideo() {
    if (state.video.objectUrl) URL.revokeObjectURL(state.video.objectUrl);
    state.video = { url: null, objectUrl: null, name: '', available: false, note: '' };
    els.video.removeAttribute('src');
    els.video.load();
    els.videoNote.classList.add('hidden');
    els.videoTime.textContent = '00:00.0';
    els.video.classList.add('hidden');
    els.dropHint.classList.remove('hidden');
  }

  function showVideoNote(text) {
    els.videoNote.textContent = text;
    els.videoNote.classList.remove('hidden');
  }

  function setVideoFromUrl(url, name, detail = '已从复盘结果载入') {
    state.video.url = url;
    state.video.name = name;
    state.video.available = true;
    els.video.src = url;
    els.video.classList.remove('hidden');
    els.dropHint.classList.add('hidden');
    els.videoNote.classList.add('hidden');
    els.videoName.textContent = name;
    els.videoMeta.textContent = detail;
    setPill(els.videoStatePill, '已载入', 'ok');
  }

  function setVideoFromFile(file) {
    if (state.video.objectUrl) URL.revokeObjectURL(state.video.objectUrl);
    const url = URL.createObjectURL(file);
    state.video = { url, objectUrl: url, name: file.name, available: true, note: '' };
    els.video.src = url;
    els.video.classList.remove('hidden');
    els.dropHint.classList.add('hidden');
    els.videoNote.classList.add('hidden');
    els.videoName.textContent = file.name;
    els.videoMeta.textContent = `本地文件 · ${(file.size / 1048576).toFixed(1)} MB`;
    const active = stack.cards[stack.index];
    if (active) ensureStackVideo(active, stack.findings[stack.index]);
    setPill(els.videoStatePill, '本地载入', 'ok');
    els.statusBar.hidden = true;
  }

  let pendingSeek = null;
  function seekQuiet(sec) {
    if (!els.video.src) return;
    const target = Math.max(0, Number(sec) || 0);
    pendingSeek = target;
    const apply = () => {
      if (pendingSeek === null || Math.abs(pendingSeek - target) > 1e-6) return;
      pendingSeek = null;
      try {
        els.video.currentTime = target;
      } catch {
        /* 元数据未就绪时忽略 */
      }
    };
    if (els.video.readyState >= 1) apply();
    else els.video.addEventListener('loadedmetadata', apply, { once: true });
  }

  // ---------- 脑电 ----------

  function resetEEG() {
    state.eeg = {
      data: null,
      url: null,
      loading: false,
      selected: [],
      status: 'idle',
      reason: '',
      offset_s: 0,
      alignment: null,
      markers: [],
      autoLink: true,
      standalone: null,
    };
    state.lastWindow = null;
    els.eegCanvas.parentElement.style.removeProperty('--eeg-channel-count');
    els.channelChips.innerHTML = '';
    els.eegWindowLabel.textContent = '窗口：—';
    els.eegEmpty.classList.remove('hidden');
    els.eegNotice.classList.add('hidden');
    setPill(els.eegStatePill, '未提供', '');
    els.eegMeta.textContent = '同次实验、已对齐时可用';
    const ctx = els.eegCanvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, els.eegCanvas.width, els.eegCanvas.height);
  }

  function resolveEEGAlignment(eeg) {
    if (eeg.status && eeg.status !== 'ok') return null;
    const seconds = (value) => {
      if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    };
    const explicit = seconds(eeg.offset_s) ?? seconds(eeg.video_to_eeg?.offset_s);
    if (eeg.status === 'ok' && explicit !== null) return { offset: explicit };

    const offsets = (Array.isArray(eeg.markers) ? eeg.markers : []).flatMap((marker) => {
      const video = seconds(marker?.video_time_s);
      const brain = seconds(marker?.eeg_time_s);
      return video !== null && brain !== null && video >= 0 && brain >= 0 ? [brain - video] : [];
    }).sort((a, b) => a - b);
    // Match the default tolerance used by the DeepWorks EEG probe.
    if (!offsets.length || offsets.at(-1) - offsets[0] > 0.05 + 1e-9) return null;
    return { offset: offsets[Math.floor(offsets.length / 2)] };
  }

  function setupEEGFromFindings(findings, media, submitted) {
    const eeg = findings?.eeg || {};
    const recordedUrl = media?.eeg_available ? media.eeg_url : null;
    const submittedUrl = uploadMediaUrl(submitted);
    const matchesSubmitted = sameMediaPath(eeg.file, submitted?.path);
    const aligned = resolveEEGAlignment(eeg);
    const status = aligned ? 'ok' : eeg.status === 'ok' ? 'misaligned' : eeg.status || 'missing';
    const url = recordedUrl || (matchesSubmitted || !eeg.file ? submittedUrl : null);
    state.eeg.offset_s = aligned?.offset ?? 0;
    state.eeg.markers = Array.isArray(eeg.markers) ? eeg.markers : [];
    state.eeg.autoLink = Boolean(aligned && (!url || recordedUrl || matchesSubmitted));
    state.eeg.standalone = eeg.standalone_marker || null;

    if (url && ['ok', 'misaligned', 'missing'].includes(status)) {
      const file = eeg.file || submitted?.path;
      const displayName = recordedUrl ? mediaFilename(file) : submitted?.name || mediaFilename(file);
      loadEegFromUrl(url, { ...eeg, file, displayName });
      return;
    }

    if (status !== 'ok') {
      state.eeg.status = status;
      state.eeg.reason = eeg.reason || defaultEegReason(status);
      showEegNotice(state.eeg.reason);
      setPill(els.eegStatePill, eegPillText(status), status === 'missing' ? '' : 'warn');
      els.eegMeta.textContent = '';
      els.eegEmpty.classList.toggle('hidden', status !== 'missing' || Boolean(eeg.file || media?.eeg_available));
      return;
    }

    state.eeg.status = 'missing';
    state.eeg.reason = '复盘记录中的脑电文件路径不可访问。可在「素材」补选对应文件预览。';
    showEegNotice(state.eeg.reason);
    setPill(els.eegStatePill, '文件不可用', 'warn');
    els.eegEmpty.classList.add('hidden');
  }

  function loadEegFromUrl(url, eegMeta) {
    state.eeg.status = 'loading';
    setPill(els.eegStatePill, '读取中…', 'warn');
    els.eegMeta.textContent = eegMeta.displayName || '正在读取脑电数据…';
    els.eegEmpty.classList.add('hidden');
    els.eegNotice.classList.add('hidden');

    return loadEEG(() => window.LabPulseEEG.loadFromUrl(url, { filename: eegMeta.file, sfreqHint: eegMeta.sfreq_hz }), eegMeta);
  }

  function loadUploadedEEG(upload) {
    state.eeg.autoLink = false;
    return loadEegFromUrl(uploadMediaUrl(upload), { file: upload.path, displayName: upload.name || mediaFilename(upload.path) });
  }

  function defaultEegReason(status) {
    if (status === 'missing') return '本次复盘没有提供同一次实验的脑电文件。视频疑点与核查报告仍然完整可用。';
    if (status === 'misaligned') return '脑电对齐误差未测：视频与 EEG 偏移未确定，已暂停自动联动；如文件可读，将单独显示 Marker 2 附近波形。';
    if (status === 'unreadable') return '脑电文件无法解析或质量不足。视频与报告仍然可用。';
    return '脑电状态未知。视频与报告仍然可用。';
  }

  function eegPillText(status) {
    return { ok: '可用', missing: '未提供', misaligned: '未对齐', unreadable: '不可读', loading: '读取中…', error: '读取失败' }[status] || '未知';
  }

  function showEegNotice(text) {
    els.eegNotice.textContent = text;
    els.eegNotice.classList.remove('hidden');
  }

  async function loadEEG(loader, eegMeta) {
    const eeg = state.eeg;
    const request = eeg.request = (eeg.request || 0) + 1;
    try {
      const data = await loader();
      if (eeg !== state.eeg || request !== eeg.request) return;
      state.eeg.data = data;
      state.eeg.loading = false;
      state.eeg.status = 'ok';
      state.eeg.reason = '';
      state.eeg.url = eegMeta ? eegMeta.file : null;

      const fileMarkers = Array.isArray(data.markers) ? data.markers : [];
      if (!(state.eeg.markers || []).length && fileMarkers.length) {
        state.eeg.markers = fileMarkers
          .map((m) => ({ label: m.label || 'Marker', eeg_time_s: Number(m.time_s) }))
          .filter((m) => Number.isFinite(m.eeg_time_s));
      }

      const declared = Array.isArray(eegMeta?.channels) ? eegMeta.channels : [];
      const all = data.channels || [];
      const preferred = [...new Set(declared.map((name) => all.indexOf(name)).filter((i) => i >= 0))];
      const channels = preferred.length ? preferred : all.map((_, i) => i);
      state.eeg.selected = channels.slice(0, maxEegChannels);

      renderChannelChips();
      els.eegEmpty.classList.add('hidden');
      els.eegNotice.classList.add('hidden');
      const description = `${data.format.toUpperCase()} · ${data.channels.length} 通道 · ${Math.round(data.sfreq)} Hz · ${tc(data.duration_s, false)}`;
      els.eegMeta.textContent = eegMeta?.displayName ? `${eegMeta.displayName} · ${description}` : description;
      if (data.format === 'openbci' && fileMarkers.length) {
        els.eegMeta.textContent += ` · 文件内 Marker ${fileMarkers.length}`;
      }
      if (state.eeg.autoLink !== false) {
        setPill(els.eegStatePill, '可用', 'ok');
        if (state.activeFindingId) {
          const f = (state.payload?.findings?.findings || []).find((x) => x.id === state.activeFindingId);
          if (f) drawEEGForFinding(f);
        } else {
          drawOverview();
        }
      } else {
        setPill(els.eegStatePill, '独立波形', 'warn');
        showEegNotice('脑电未确认与录像对齐，当前独立查看。');
        drawStandaloneMarkerWindow();
      }
      drawActiveStackEEG();
    } catch (err) {
      if (eeg !== state.eeg || request !== eeg.request) return;
      state.eeg.loading = false;
      state.eeg.status = 'error';
      state.eeg.reason = `脑电读取失败：${err.message}`;
      setPill(els.eegStatePill, '读取失败', 'bad');
      els.eegMeta.textContent = eegMeta?.displayName || '';
      els.eegEmpty.classList.add('hidden');
      showEegNotice(state.eeg.reason);
      drawActiveStackEEG();
    }
  }

  function renderChannelChips() {
    els.eegCanvas.parentElement.style.setProperty('--eeg-channel-count', String(state.eeg.selected.length));
    els.channelChips.innerHTML = '';
    const data = state.eeg.data;
    if (!data) return;
    data.channels.forEach((label, idx) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `chip${state.eeg.selected.includes(idx) ? ' active' : ''}`;
      chip.textContent = label;
      chip.setAttribute('aria-pressed', String(state.eeg.selected.includes(idx)));
      chip.title = `显示/隐藏 ${label}`;
      chip.addEventListener('click', () => {
        const set = new Set(state.eeg.selected);
        if (set.has(idx)) set.delete(idx);
        else {
          if (set.size >= maxEegChannels) {
            toast(`最多同时显示 ${maxEegChannels} 个通道`);
            return;
          }
          set.add(idx);
        }
        state.eeg.selected = Array.from(set).sort((a, b) => a - b);
        const focused = document.activeElement === chip;
        renderChannelChips();
        if (focused) els.channelChips.children[idx]?.focus({ preventScroll: true });
        if (state.lastWindow) {
          state.lastWindow.channelIndexes = state.eeg.selected.slice();
          window.LabPulseEEG.draw(els.eegCanvas, state.eeg.data, state.lastWindow);
        }
        drawActiveStackEEG();
      });
      els.channelChips.appendChild(chip);
    });
  }

  function drawOverview() {
    const data = state.eeg.data;
    if (!data) return;
    const start = Math.max(0, Math.min(5, data.duration_s - 10));
    const end = Math.min(data.duration_s, start + 10);
    state.lastWindow = {
      t0: start,
      t1: end,
      channelIndexes: state.eeg.selected.slice(),
      highlight: null,
      markers: state.eeg.markers.map((m) => ({ time_s: +m.eeg_time_s, label: m.label })),
    };
    window.LabPulseEEG.draw(els.eegCanvas, data, state.lastWindow);
    els.eegWindowLabel.textContent = `窗口：${tc(start)} – ${tc(end)}`;
  }

  function drawEEGForFinding(f) {
    const data = state.eeg.data;
    if (!data) return;
    const win = eegWindowFor(f);
    if (!win) return;
    const { a, b } = findingRange(f);
    state.lastWindow = {
      t0: win.t0,
      t1: win.t1,
      channelIndexes: state.eeg.selected.slice(),
      highlight: win.highlight,
      markers: state.eeg.markers.map((m) => ({ time_s: +m.eeg_time_s, label: m.label })),
    };
    window.LabPulseEEG.draw(els.eegCanvas, data, state.lastWindow);
    els.eegWindowLabel.textContent = `脑电取窗：${tc(win.eegStart)} – ${tc(win.eegEnd)}（视频 ${tc(a)} – ${tc(b)}）`;
  }

  function drawStandaloneMarkerWindow() {
    const data = state.eeg.data;
    if (!data) return;
    const standalone = state.eeg.standalone || {};
    let marker = null;
    if (Number.isFinite(+standalone.eeg_time_s)) {
      marker = { label: standalone.label || 'Marker 2', time_s: +standalone.eeg_time_s };
    } else {
      const markers = (state.eeg.markers || [])
        .map((m) => ({ label: m.label || 'Marker', time_s: +m.eeg_time_s }))
        .filter((m) => Number.isFinite(m.time_s));
      marker = markers.find((m) => /marker\s*2/i.test(m.label)) || markers[1] || markers[0] || null;
    }
    if (!marker) {
      drawOverview();
      showEegNotice('未找到可用的时间标记，当前独立显示脑电概览。');
      return;
    }
    const start = Number.isFinite(+standalone.t_start_s) ? +standalone.t_start_s : marker.time_s - 2.5;
    const end = Number.isFinite(+standalone.t_end_s) ? +standalone.t_end_s : marker.time_s + 2.5;
    const t0 = Math.max(0, Math.min(data.duration_s - 1, start));
    const t1 = Math.min(data.duration_s, Math.max(t0 + 1, end));
    state.lastWindow = {
      t0,
      t1,
      channelIndexes: state.eeg.selected.slice(),
      highlight: null,
      markers: [{ time_s: marker.time_s, label: marker.label }],
    };
    window.LabPulseEEG.draw(els.eegCanvas, data, state.lastWindow);
    els.eegWindowLabel.textContent = `${marker.label} 附近：${tc(t0)} – ${tc(t1)}（仅单独查看，未自动联动）`;
  }

  // ---------- 疑点渲染 ----------

  function showOnboarding(show) {
    els.onboarding.classList.toggle('hidden', !show);
    if (!show) return;
    const draft = state.activeSource === 'draft';
    const title = $('h4', els.onboarding);
    const guidance = $('p', els.onboarding);
    if (draft) {
      title.textContent = dock.followReview ? '等待 DeepWorks 复盘结果' : '本次素材预览';
      guidance.textContent = dock.followReview
        ? '可先预览本次素材。DeepWorks 保存报告后，网页会自动打开本次复盘。'
        : '当前显示本次素材。可重新扫描并打开对应的复盘结果。';
    } else {
      title.textContent = '还没有复盘结果';
      guidance.textContent = '有实验录像时，可以到素材页导入后生成复盘。已有结果也可以在素材页打开。';
    }
    const next = $('.verify-empty-actions a', els.onboarding);
    next.href = draft ? '#deepworks' : '#materials';
    next.textContent = draft ? '前往 DeepWorks' : '前往素材';
    $('#verifyTemplateLink').hidden = draft;
    $('#verifyRescanBtn').hidden = !draft;
  }

  // ---------- 疑点卡片栈 ----------

  const stack = {
    findings: [],
    cards: [],
    index: 0,
    stage: null,
    counter: null,
    dots: null,
    animating: false,
  };

  let stackFullscreen = false;

  function setStackFullscreen(on) {
    const shell = document.querySelector('.stack-shell');
    if (on && !shell) return;
    const wasFull = stackFullscreen;
    stackFullscreen = Boolean(on);
    if (shell) {
      shell.classList.toggle('is-fullscreen', stackFullscreen);
      if (stackFullscreen && !wasFull) {
        // 移出面板堆叠上下文，避免面板/祖先的 isolation 压住遮罩
        stack.home = shell.parentElement || els.findingsList;
        document.body.appendChild(shell);
        const card = stack.cards[stack.index];
        const scroll = card ? card.querySelector('.sc-scroll') : null;
        if (scroll) scroll.scrollTop = 0;
      } else if (!stackFullscreen && wasFull) {
        (stack.home || els.findingsList).appendChild(shell);
      }
    }
    document.body.classList.toggle('stack-fullscreen-open', stackFullscreen);
    els.expandStackBtn.setAttribute('aria-pressed', String(stackFullscreen));
    const focusTarget = stackFullscreen ? stack.stage : els.expandStackBtn;
    if (focusTarget) focusTarget.focus({ preventScroll: true });
    if (wasFull !== stackFullscreen) window.requestAnimationFrame(drawActiveStackEEG);
  }

  function bindStackFullscreen() {
    if (!els.expandStackBtn) return;
    els.expandStackBtn.addEventListener('click', () => setStackFullscreen(!stackFullscreen));
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && stackFullscreen) {
        event.preventDefault();
        setStackFullscreen(false);
      }
    });
    document.addEventListener('click', (event) => {
      if (!stackFullscreen) return;
      const shell = document.querySelector('.stack-shell');
      if (!shell || shell.contains(event.target) || els.expandStackBtn.contains(event.target)) return;
      setStackFullscreen(false);
    });
  }

  function renderReviewExport(payload) {
    els.reviewExport.open = false;
    els.reviewExport.hidden = !Array.isArray(payload?.findings?.findings);
    setReportLink(els.exportReportLink, payload?.media?.report_url);
  }

  function setReportLink(link, reportUrl) {
    link.hidden = !reportUrl;
    if (reportUrl) link.href = reportUrl;
    else link.removeAttribute('href');
  }

  function downloadBlob(file, filename) {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function serializeFindings(findings) {
    return JSON.stringify(findings, null, 2) + '\n';
  }

  function downloadReviewFindings(findings) {
    if (!Array.isArray(findings?.findings)) return;
    downloadBlob(new Blob([serializeFindings(findings)], { type: 'application/json' }), 'findings.json');
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  // Store the small text files directly in a ZIP, with a CRC and a directory record for each.
  function createReviewZip(files) {
    const contents = [];
    const directory = [];
    const encoder = new TextEncoder();
    let offset = 0;
    let directorySize = 0;
    for (const [name, bytes] of files) {
      const filename = encoder.encode(name);
      const localHeader = new Uint8Array(30);
      const local = new DataView(localHeader.buffer);
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(12, 0x0021, true); // Earliest valid DOS date (1980-01-01).
      local.setUint32(14, crc32(bytes), true);
      local.setUint32(18, bytes.length, true);
      local.setUint32(22, bytes.length, true);
      local.setUint16(26, filename.length, true);

      const directoryHeader = new Uint8Array(46);
      const entry = new DataView(directoryHeader.buffer);
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      directoryHeader.set(localHeader.subarray(4, 28), 6); // Shared fields through the filename length.
      entry.setUint32(42, offset, true);
      contents.push(localHeader, filename, bytes);
      directory.push(directoryHeader, filename);
      offset += localHeader.length + filename.length + bytes.length;
      directorySize += directoryHeader.length + filename.length;
    }
    const footer = new DataView(new ArrayBuffer(22));
    if (offset + directorySize + footer.byteLength > 0xffffffff) throw new Error('分享包文件过大');
    footer.setUint32(0, 0x06054b50, true);
    footer.setUint16(8, files.length, true);
    footer.setUint16(10, files.length, true);
    footer.setUint32(12, directorySize, true);
    footer.setUint32(16, offset, true);
    return new Blob([...contents, ...directory, footer.buffer], { type: 'application/zip' });
  }

  function reviewBundleFilename(findings, row) {
    const date = [findings.experiment_date, findings.session_date, findings.created_at, row.id]
      .map((value) => String(value ?? '').match(/^\d{4}-\d{2}-\d{2}(?=$|[T _])/i)?.[0])
      .find(Boolean) || '日期未记录';
    const title = Array.from(String(findings.protocol?.title || row.title)
      .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '-').trim()).slice(0, 55).join('')
      .replace(/[. ]+$/, '') || '复盘';
    return `${date}_${title}.zip`;
  }

  const missingShareReportNote = '这场复盘暂无核查报告，分享包只含复盘结果。';
  let libraryShare = null;
  async function openReviewShare(row) {
    if (els.reviewShare.open) return;
    libraryShare?.controller.abort();
    const request = { id: row.id, controller: new AbortController(), findings: null };
    libraryShare = request;
    els.reviewShareName.textContent = row.title;
    els.reviewShareStatus.textContent = '正在读取本场复盘…';
    els.shareBundleBtn.disabled = true;
    els.shareFindingsBtn.disabled = true;
    setReportLink(els.shareReportLink, null);
    els.reviewShare.showModal();
    try {
      const response = await fetch(`/api/reviews/${encodeURIComponent(row.id)}`, {
        cache: 'no-store',
        signal: request.controller.signal,
      });
      if (!response.ok) throw new Error('复盘结果不可用');
      const { findings, media } = await response.json();
      if (!Array.isArray(findings?.findings)) throw new Error('复盘结果不可用');
      if (libraryShare !== request || !els.reviewShare.open) return;
      request.findings = findings;
      request.reportUrl = media?.report_url;
      request.filename = reviewBundleFilename(findings, row);
      els.shareBundleBtn.disabled = false;
      els.shareFindingsBtn.disabled = false;
      setReportLink(els.shareReportLink, request.reportUrl);
      els.reviewShareStatus.textContent = request.reportUrl ? '' : missingShareReportNote;
    } catch {
      if (libraryShare === request && els.reviewShare.open) {
        els.reviewShareStatus.textContent = '读取复盘失败，请关闭后重试。';
      }
    }
  }

  async function downloadReviewBundle() {
    const request = libraryShare;
    if (!request?.findings) return;
    els.shareBundleBtn.disabled = true;
    els.reviewShareStatus.textContent = '正在生成分享包…';
    try {
      const files = [['findings.json', new TextEncoder().encode(serializeFindings(request.findings))]];
      if (request.reportUrl) {
        const report = await fetch(request.reportUrl, { cache: 'no-store', signal: request.controller.signal });
        if (!report.ok) throw new Error('无法读取核查报告');
        files.push(['report.md', new Uint8Array(await report.arrayBuffer())]);
      }
      if (libraryShare !== request || !els.reviewShare.open) return;
      downloadBlob(createReviewZip(files), request.filename);
      els.reviewShareStatus.textContent = request.reportUrl ? '' : missingShareReportNote;
    } catch {
      if (libraryShare === request && els.reviewShare.open) {
        els.reviewShareStatus.textContent = '分享包生成失败，请重试。';
      }
    } finally {
      if (libraryShare === request && els.reviewShare.open) els.shareBundleBtn.disabled = false;
    }
  }

  function renderFindings() {
    if (stackFullscreen) setStackFullscreen(false);
    const list = els.findingsList;
    list.innerHTML = '';
    stack.findings = [];
    stack.cards = [];
    stack.stage = null;
    stack.animating = false;
    renderProtocol();

    const payload = state.payload;
    renderReviewExport(payload);
    if (!payload) {
      els.expandStackBtn.classList.add('hidden');
      if (stackFullscreen) setStackFullscreen(false);
      showOnboarding(true);
      return;
    }
    showOnboarding(false);

    const findings = Array.isArray(payload.findings?.findings) ? payload.findings.findings : [];
    els.expandStackBtn.classList.toggle('hidden', !findings.length);
    if (!findings.length) {
      if (stackFullscreen) setStackFullscreen(false);
      const empty = document.createElement('div');
      empty.className = 'onboarding';
      empty.innerHTML = `
        <div class="onboarding-head">
          <h4>本次复盘没有记录到疑点</h4>
        </div>`;
      list.appendChild(empty);
      return;
    }

    buildStack(findings);
  }

  function findingSource(f) {
    const raw = String((f && f.source) || '').toLowerCase();
    return raw === 'eeg' || raw === 'errp' ? 'eeg' : 'video';
  }

  function buildStack(findings) {
    stack.findings = findings;
    stack.cards = [];
    const activeIndex = findings.findIndex((f) => f && f.id === state.activeFindingId);
    stack.index = activeIndex >= 0 ? activeIndex : 0;
    if (!state.activeFindingId) state.activeFindingId = findings[0].id;

    const shell = document.createElement('div');
    shell.className = 'stack-shell';
    if (stackFullscreen) shell.classList.add('is-fullscreen');
    shell.innerHTML = `
      <div class="stack-head">
        <span class="stack-count" aria-live="polite"></span>
        <span class="stack-sources"></span>
        <div class="stack-nav">
          <button type="button" class="stack-arrow" data-stack="prev" aria-label="上一张疑点">←</button>
          <div class="stack-dots" role="tablist" aria-label="疑点进度"></div>
          <button type="button" class="stack-arrow" data-stack="next" aria-label="下一张疑点">→</button>
        </div>
        <button type="button" class="stack-close" data-stack="close" aria-label="退出全屏" title="退出全屏（Esc）">
          <svg viewBox="0 0 24 24" width="14" height="14"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
        </button>
      </div>
      <div class="stack-stage" role="group" aria-roledescription="疑点卡片栈" aria-label="疑点卡片，可用左右方向键翻页" tabindex="0"></div>`;
    els.findingsList.appendChild(shell);

    stack.stage = $('.stack-stage', shell);
    stack.counter = $('.stack-count', shell);
    stack.dots = $('.stack-dots', shell);

    const sourceCounts = { video: 0, eeg: 0 };
    findings.forEach((f) => { sourceCounts[findingSource(f)] += 1; });
    const sourcesEl = $('.stack-sources', shell);
    if (sourcesEl) {
      sourcesEl.textContent = `视频 ${sourceCounts.video} · 脑电 ${sourceCounts.eeg}`;
      sourcesEl.title = '疑点来源：视频画面 / 脑电文件';
    }

    findings.forEach((f, i) => {
      const card = createStackCard(f, i, findings.length);
      stack.cards.push(card);
      stack.stage.appendChild(card);

      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'stack-dot';
      dot.setAttribute('role', 'tab');
      dot.setAttribute('aria-label', `第 ${i + 1} 条疑点（${findingSource(f) === 'eeg' ? '脑电' : '视频'}）`);
      dot.addEventListener('click', () => jumpToFinding(i));
      stack.dots.appendChild(dot);
    });

    $('[data-stack="prev"]', shell).addEventListener('click', () => goToFinding(-1));
    $('[data-stack="next"]', shell).addEventListener('click', () => goToFinding(1));
    $('[data-stack="close"]', shell).addEventListener('click', () => setStackFullscreen(false));
    bindStackGestures();
    layoutStack(false);
    activateFinding(findings[stack.index], stack.cards[stack.index]);
  }

  function createStackCard(f, index, total) {
    const { a, b } = findingRange(f);
    const stepId = f.protocol_step || '';
    const stepTitle = f.step_title || f.protocol_step_title || '';
    const insufficient = f.evidence_status === 'insufficient';
    const source = findingSource(f);
    const sourceLabel = source === 'eeg' ? '脑电疑点' : '视频疑点';
    const id = f.id || `F${index + 1}`;
    const steps = state.payload?.findings?.protocol?.steps;
    const step = Array.isArray(steps) && steps.find((item) => (item?.id || item?.step) === stepId);
    const renderAnalysisFields = (fields) => fields
      .filter(([, value]) => typeof value === 'string' && value.trim())
      .map(([label, value]) => `<div class="field"><dt class="field-label">${label}</dt><dd class="field-value">${esc(value)}</dd></div>`)
      .join('');
    const analysisSummary = renderAnalysisFields([
      [source === 'eeg' ? '脑电依据' : '画面依据', f.visual_evidence],
      ['核查建议', f.review_advice || f.suggestion],
    ]);
    const analysisDetails = renderAnalysisFields([
      ['规程要求', step?.requirement],
      ['验收点', step?.acceptance],
      ['偏差分析', f.error_analysis || f.analysis],
    ]);

    const card = document.createElement('article');
    card.className = 'stack-card';
    card.dataset.id = id;
    card.innerHTML = `
      <div class="sc-scroll">
        <header class="sc-head">
          <span class="sc-index">${String(index + 1).padStart(2, '0')}<span>/${String(total).padStart(2, '0')}</span></span>
          <span class="card-time">${tc(a)} – ${tc(b)}</span>
          <span class="sc-source ${source}" title="疑点来源：${source === 'eeg' ? '脑电文件' : '视频画面'}">${sourceLabel}</span>
          <span class="evidence-badge${insufficient ? ' insufficient' : ''}">${insufficient ? '证据不足' : '画面清晰'}</span>
        </header>
        <h4 class="sc-title">${esc(f.title || f.action || '值得回看的片段')}</h4>
        <p class="sc-step">${esc(stepId || '步骤未标注')}${stepTitle ? ' · ' + esc(stepTitle) : ''}</p>

        <div class="sc-media">
          <div class="sc-video">
            <video muted playsinline preload="metadata" aria-label="疑点录像片段"></video>
            <div class="sc-loupe" aria-hidden="true"><canvas></canvas></div>
            <button type="button" class="sc-play" aria-label="播放该疑点片段">播放片段</button>
            <button type="button" class="sc-mute" aria-label="打开声音" hidden>声音</button>
            <span class="sc-video-tag">${tc(a)} – ${tc(b)}</span>
            <span class="sc-video-note">录像未导入，可在「素材」选择</span>
          </div>
          <div class="sc-eeg">
            <canvas aria-label="该疑点对应的脑电窗口"></canvas>
            <div class="sc-eeg-empty404" aria-hidden="true"><b><labpulse-fuzzy-text data-fuzz-range="18"><span>404</span></labpulse-fuzzy-text></b></div>
            <span class="sc-eeg-tag">脑电窗口</span>
            <span class="sc-eeg-note"></span>
          </div>
        </div>

        <div class="sc-body">
          <section class="sc-analysis">
            <h5>疑点分析</h5>
            ${analysisSummary ? `<dl>${analysisSummary}</dl>` : ''}
            ${analysisDetails ? `
              <details class="sc-analysis-details">
                <summary>展开规程与分析详情</summary>
                <dl>${analysisDetails}</dl>
              </details>` : ''}
            ${!analysisSummary && !analysisDetails ? '<p>本条疑点未附分析。</p>' : ''}
          </section>
          <div class="sc-verify"></div>
        </div>
      </div>`;

    card.querySelector('.sc-verify').appendChild(verificationForm(id, f));

    const video = card.querySelector('.sc-video video');
    video.addEventListener('loadedmetadata', () => {
      try {
        video.currentTime = a;
      } catch {
        /* 元数据未就绪时忽略 */
      }
    });
    video.addEventListener('timeupdate', () => {
      if (!video.paused && video.currentTime >= b - 0.05) {
        video.pause();
        try {
          video.currentTime = a;
        } catch {
          /* ignore */
        }
      }
    });
    video.addEventListener('pause', () => card.querySelector('.sc-video').classList.remove('is-playing'));
    video.addEventListener('play', () => card.querySelector('.sc-video').classList.add('is-playing'));
    card.querySelector('.sc-play').addEventListener('click', (event) => {
      event.stopPropagation();
      toggleStackClip(card, f);
    });
    card.querySelector('.sc-mute').addEventListener('click', (event) => {
      event.stopPropagation();
      video.muted = !video.muted;
      event.currentTarget.textContent = video.muted ? '声音' : '静音';
      event.currentTarget.setAttribute('aria-label', video.muted ? '打开声音' : '静音');
    });
    card.querySelector('.verification-form').addEventListener('click', (event) => event.stopPropagation());
    attachVideoLoupe(card.querySelector('.sc-video'));

    return card;
  }

  function attachVideoLoupe(wrap) {
    if (!wrap) return;
    const video = wrap.querySelector('video');
    const loupe = wrap.querySelector('.sc-loupe');
    if (!video || !loupe || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const canvas = loupe.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    const ZOOM = 2.4;
    let size = 112;
    let dpr = 1;
    let hovering = false;
    let last = null;
    let frame = 0;

    const contentRect = () => {
      const rect = video.getBoundingClientRect();
      const nw = video.videoWidth;
      const nh = video.videoHeight;
      if (!nw || !nh || !rect.width || !rect.height) return null;
      const scale = Math.min(rect.width / nw, rect.height / nh);
      const width = nw * scale;
      const height = nh * scale;
      return {
        left: rect.left + (rect.width - width) / 2,
        top: rect.top + (rect.height - height) / 2,
        width, height, scale,
      };
    };

    const measure = () => {
      const rect = wrap.getBoundingClientRect();
      size = Math.round(Math.max(76.8, Math.min(160, rect.width * 0.192, rect.height * 0.688)));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      loupe.style.width = `${size}px`;
      loupe.style.height = `${size}px`;
    };

    const draw = (x, y) => {
      if (!hovering) return;
      const content = contentRect();
      if (!content || video.readyState < 2) {
        loupe.classList.remove('is-on');
        return;
      }
      if (x < content.left || x > content.left + content.width
        || y < content.top || y > content.top + content.height) {
        loupe.classList.remove('is-on');
        return;
      }
      const px = (x - content.left) / content.scale;
      const py = (y - content.top) / content.scale;
      const span = Math.min(size / ZOOM / content.scale, video.videoWidth, video.videoHeight);
      const sx = Math.min(Math.max(0, px - span / 2), Math.max(0, video.videoWidth - span));
      const sy = Math.min(Math.max(0, py - span / 2), Math.max(0, video.videoHeight - span));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(video, sx, sy, span, span, 0, 0, size, size);
      const wrapRect = wrap.getBoundingClientRect();
      const left = Math.min(Math.max(0, x - wrapRect.left - size / 2), Math.max(0, wrapRect.width - size));
      const top = Math.min(Math.max(0, y - wrapRect.top - size / 2), Math.max(0, wrapRect.height - size));
      loupe.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
      loupe.classList.add('is-on');
    };

    const tick = () => {
      if (!hovering) return;
      if (last && !video.paused) draw(last.x, last.y);
      frame = window.requestAnimationFrame(tick);
    };

    wrap.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'touch') return;
      hovering = true;
      last = { x: event.clientX, y: event.clientY };
      measure();
      draw(event.clientX, event.clientY);
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(tick);
    });
    wrap.addEventListener('pointermove', (event) => {
      if (!hovering) return;
      last = { x: event.clientX, y: event.clientY };
      draw(event.clientX, event.clientY);
    });
    const stop = () => {
      hovering = false;
      last = null;
      loupe.classList.remove('is-on');
      window.cancelAnimationFrame(frame);
    };
    wrap.addEventListener('pointerleave', stop);
    wrap.addEventListener('pointercancel', stop);
    if (window.ResizeObserver) {
      const observer = new ResizeObserver(() => {
        if (hovering) measure();
      });
      observer.observe(wrap);
    }
    wrap.querySelectorAll('.sc-play, .sc-mute').forEach((button) => {
      button.addEventListener('pointerenter', () => loupe.classList.remove('is-on'));
    });
  }

  function toggleStackClip(card, f) {
    const wrap = card.querySelector('.sc-video');
    const video = wrap.querySelector('video');
    if (!state.video.available || !video.src) {
      toast('录像未导入：请到「素材」选择对应的实验录像');
      return;
    }
    const { a, b } = findingRange(f);
    if (video.paused) {
      if (video.currentTime < a - 0.3 || video.currentTime > b - 0.2) {
        try {
          video.currentTime = a;
        } catch {
          /* ignore */
        }
      }
      const played = video.play();
      if (played && typeof played.catch === 'function') played.catch(() => {});
    } else {
      video.pause();
    }
  }

  function pauseStackVideos(keep) {
    stack.cards.forEach((card) => {
      if (card === keep) return;
      const video = card.querySelector('video');
      if (video && !video.paused) video.pause();
    });
  }

  function ensureStackVideo(card, f) {
    const wrap = card.querySelector('.sc-video');
    if (!wrap) return;
    const video = wrap.querySelector('video');
    const muteBtn = wrap.querySelector('.sc-mute');
    const { a } = findingRange(f);
    if (!state.video.available) {
      wrap.classList.add('is-missing');
      muteBtn.hidden = true;
      return;
    }
    wrap.classList.remove('is-missing');
    muteBtn.hidden = false;
    const applyAspect = () => {
      if (!video.videoWidth || !video.videoHeight) return;
      const ar = Math.round((video.videoWidth / video.videoHeight) * 1000) / 1000;
      card.style.setProperty('--video-ar', String(ar));
    };
    applyAspect();
    video.addEventListener('loadedmetadata', applyAspect, { once: true });
    if (video.getAttribute('src') !== state.video.url) {
      video.src = state.video.url;
      if (video.readyState >= 1) {
        try {
          video.currentTime = a;
        } catch {
          /* ignore */
        }
      }
    }
  }

  function layoutStack(animate) {
    if (!stack.stage) return;
    const n = stack.cards.length;
    stack.cards.forEach((card, i) => {
      const depth = (i - stack.index + n) % n;
      const visible = depth <= 2;
      card.classList.toggle('no-anim', !animate);
      card.style.zIndex = String(90 - depth);
      card.style.transform = visible
        ? `translateY(${depth * 18}px) scale(${1 - depth * 0.05})`
        : 'translateY(30px) scale(0.88)';
      card.style.opacity = visible ? String(1 - depth * 0.3) : '0';
      card.style.pointerEvents = depth === 0 ? 'auto' : 'none';
      card.classList.toggle('is-top', depth === 0);
      card.inert = depth !== 0;
      card.setAttribute('aria-hidden', depth === 0 ? 'false' : 'true');
    });
    updateStackChrome();
    if (animate) {
      window.requestAnimationFrame(() => {
        stack.cards.forEach((card) => card.classList.remove('no-anim'));
      });
    } else {
      // 首帧禁用过渡，避免入场时卡片从右下角飞入
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          stack.cards.forEach((card) => card.classList.remove('no-anim'));
        });
      });
    }
  }

  function updateStackChrome() {
    const n = stack.cards.length;
    if (!n) return;
    if (stack.counter) {
      stack.counter.textContent = `${String(stack.index + 1).padStart(2, '0')} / ${String(n).padStart(2, '0')}`;
    }
    if (stack.dots) {
      Array.from(stack.dots.children).forEach((dot, i) => {
        dot.classList.toggle('is-active', i === stack.index);
        dot.setAttribute('aria-selected', String(i === stack.index));
      });
    }
  }

  function goToFinding(delta) {
    const n = stack.cards.length;
    if (stack.animating || n < 2) return;
    const from = stack.cards[stack.index];
    stack.animating = true;
    from.classList.add(delta > 0 ? 'leaving-left' : 'leaving-right');
    window.setTimeout(() => {
      if (stack.cards[stack.index] !== from) return;
      from.classList.remove('leaving-left', 'leaving-right');
      if (from.contains(document.activeElement)) stack.stage.focus({ preventScroll: true });
      stack.index = (stack.index + delta + n) % n;
      layoutStack(true);
      activateFinding(stack.findings[stack.index], stack.cards[stack.index]);
      stack.animating = false;
    }, 240);
  }

  function jumpToFinding(i) {
    const n = stack.cards.length;
    if (stack.animating || !n) return;
    const next = ((i % n) + n) % n;
    if (next === stack.index) return;
    stack.index = next;
    layoutStack(true);
    activateFinding(stack.findings[next], stack.cards[next]);
  }

  function bindStackGestures() {
    const stage = stack.stage;
    if (!stage) return;
    let drag = null;

    stage.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('button, video, select, input, textarea, label, a, summary')) return;
      const card = stack.cards[stack.index];
      if (!card || !card.contains(event.target)) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, active: false, card };
    });

    stage.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.active) {
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        drag.active = true;
        if (stage.setPointerCapture) {
          try {
            stage.setPointerCapture(drag.id);
          } catch {
            /* ignore */
          }
        }
        drag.card.classList.add('is-dragging');
        const selection = window.getSelection ? window.getSelection() : null;
        if (selection && selection.removeAllRanges) selection.removeAllRanges();
      }
      drag.dx = dx;
      drag.card.style.transform = `translateX(${dx}px) rotate(${dx * 0.02}deg)`;
    });

    const endDrag = (event) => {
      if (!drag || (event && event.pointerId !== drag.id)) return;
      const { card, dx, active } = drag;
      drag = null;
      card.classList.remove('is-dragging');
      card.style.transform = '';
      if (!active) return;
      layoutStack(false);
      if (event.type !== 'pointercancel' && Math.abs(dx) > 84) goToFinding(dx < 0 ? 1 : -1);
    };

    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    stage.addEventListener('keydown', (event) => {
      if (event.target.closest('button, input, textarea, select, summary, a, video')) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        goToFinding(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goToFinding(-1);
      }
    });

    if ('ResizeObserver' in window) {
      let frame = 0;
      const observer = new ResizeObserver(() => {
        window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(drawActiveStackEEG);
      });
      observer.observe(stage);
    }
  }

  function activateFinding(f, card) {
    if (!f || !card) return;
    state.activeFindingId = card.dataset.id;
    stack.cards.forEach((c) => c.classList.toggle('is-active', c === card));
    pauseStackVideos(card);
    ensureStackVideo(card, f);
    drawStackEEG(card, f);
    const scroll = card.querySelector('.sc-scroll');
    if (scroll) scroll.scrollTop = 0;
    els.video.pause();
    seekQuiet(findingRange(f).a);
    if (state.eeg.autoLink !== false) drawEEGForFinding(f);
    renderProtocol();
  }

  function eegWindowFor(f) {
    const data = state.eeg.data;
    if (!data) return null;
    const { a, b } = findingRange(f);
    if (!Number.isFinite(a)) return null;
    const offset = state.eeg.offset_s || 0;
    const eegStart = a + offset;
    const eegEnd = (Number.isFinite(b) ? b : a + 3) + offset;
    const span = Math.max(0.6, eegEnd - eegStart);
    const pad = Math.min(6, Math.max(0.8, span * 0.55));
    const t0 = Math.max(0, Math.min(data.duration_s - 1, eegStart - pad));
    const t1 = Math.min(data.duration_s, Math.max(t0 + 1, eegEnd + pad));
    return { t0, t1, highlight: [eegStart, eegEnd], eegStart, eegEnd };
  }

  function drawActiveStackEEG() {
    const finding = stack.findings[stack.index];
    if (finding) drawStackEEG(stack.cards[stack.index], finding);
  }

  function drawStackEEG(card, f) {
    const wrap = card ? card.querySelector('.sc-eeg') : null;
    if (!wrap) return;
    const canvas = wrap.querySelector(':scope > canvas');
    const note = wrap.querySelector('.sc-eeg-note');
    const win = eegWindowFor(f);
    const ready = state.eeg.status === 'ok' && state.eeg.autoLink !== false && win;
    wrap.classList.toggle('is-empty', !ready);
    wrap.classList.toggle('has-no-eeg', !ready && !els.eegEmpty.classList.contains('hidden'));
    if (!ready) {
      const { status, autoLink, data } = state.eeg;
      if (status === 'loading') note.textContent = '脑电读取中';
      else if (status === 'error' || status === 'unreadable') note.textContent = '脑电读取失败';
      else if (autoLink === false && data) note.textContent = '脑电已载入，可在脑电波形区独立查看';
      else if (status === 'misaligned') note.textContent = '脑电未与录像对齐';
      else note.textContent = '暂无脑电';
      return;
    }
    note.textContent = '';
    const channels = state.eeg.selected;
    wrap.style.setProperty('--eeg-channel-count', String(channels.length));
    window.LabPulseEEG.draw(canvas, state.eeg.data, {
      t0: win.t0,
      t1: win.t1,
      channelIndexes: channels,
      highlight: win.highlight,
      markers: [],
    });
  }

  // ---------- 事件绑定 ----------

  function bindEvents() {
    const closeExport = () => {
      els.reviewExport.open = false;
      $('summary', els.reviewExport).focus({ preventScroll: true });
    };
    els.exportFindingsBtn.addEventListener('click', () => {
      downloadReviewFindings(state.payload?.findings);
      closeExport();
    });
    els.exportReportLink.addEventListener('click', closeExport);
    els.reviewExport.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !els.reviewExport.open) return;
      event.preventDefault();
      closeExport();
    });
    document.addEventListener('click', (event) => {
      if (els.reviewExport.open && !els.reviewExport.contains(event.target)) els.reviewExport.open = false;
    });

    els.shareBundleBtn.addEventListener('click', downloadReviewBundle);
    els.shareFindingsBtn.addEventListener('click', () => downloadReviewFindings(libraryShare?.findings));
    els.reviewShare.addEventListener('close', () => {
      if (els.reviewShare.open || !libraryShare) return;
      const { id, controller } = libraryShare;
      libraryShare = null;
      controller.abort();
      const active = document.activeElement;
      if (state.view !== 'library' || (active !== document.body && !els.reviewShare.contains(active))) return;
      $(`#reviewLibrary [data-id="${CSS.escape(id)}"] .swipe-row__surface`)?.focus({ preventScroll: true });
    });

    els.sessionSelect.addEventListener('change', async () => {
      const value = els.sessionSelect.value;
      if (!value) return;
      if (value === draftMediaId) {
        openDraftMedia({ followReview: false });
        return;
      }
      if (value === '__imported__' && state.importedFindings) {
        applyImportedFindings(state.importedFindings);
        return;
      }
      await openServerSession(value);
    });

    els.reloadBtn.addEventListener('click', async () => {
      libraryMetadata.clear();
      await refreshAll(true, { rescan: true });
      if (state.view === 'library') loadLibraryMetadata();
    });
    $('#verifyRescanBtn').addEventListener('click', () => els.reloadBtn.click());

    els.findingsImport.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (file) {
        setPickerName('findings', file.name, 'file');
        await importFindingsFile(file);
      }
      e.target.value = '';
    });

    els.videoFile.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) {
        setPickerName('videoLocal', file.name, 'file');
        setVideoFromFile(file);
      }
      e.target.value = '';
    });

    document.getElementById('videoDir')?.addEventListener('change', (e) => {
      const { matches } = pickFromDirectory(e.target.files, LOCAL_VIDEO_EXT);
      e.target.value = '';
      if (!matches.length) {
        toast('文件夹内没有可用的视频文件（mp4 / webm / mov）', true);
        return;
      }
      setPickerName('videoLocal', matches[0].name, 'file');
      setVideoFromFile(matches[0]);
    });

    // 拖拽录像
    ['dragenter', 'dragover'].forEach((ev) =>
      els.videoStage.addEventListener(ev, (e) => {
        e.preventDefault();
        els.videoStage.classList.add('dragover');
        els.dropHint.classList.add('dragover');
      })
    );
    ['dragleave', 'drop'].forEach((ev) =>
      els.videoStage.addEventListener(ev, (e) => {
        e.preventDefault();
        els.videoStage.classList.remove('dragover');
        els.dropHint.classList.remove('dragover');
      })
    );
    els.videoStage.addEventListener('drop', (e) => {
      const file = Array.from(e.dataTransfer?.files || []).find((f) => f.type.startsWith('video/') || /\.(mp4|webm|mov|m4v|mkv)$/i.test(f.name));
      if (file) setVideoFromFile(file);
      else toast('请拖入视频文件（mp4 / webm / mov）', true);
    });

    els.video.addEventListener('timeupdate', () => {
      els.videoTime.textContent = tc(els.video.currentTime, true);
    });
    els.video.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(els.video.duration)) {
        els.videoMeta.textContent = `时长 ${tc(els.video.duration, false)} · ${state.video.name || ''}`;
      }
    });
    els.video.addEventListener('error', () => {
      if (!state.video.url || !els.video.error) return;
      setPill(els.videoStatePill, '无法播放', 'bad');
      showVideoNote(els.video.error.code === 4
        ? '浏览器无法播放这份录像。可在素材页换用 H.264 编码的 MP4。'
        : '读取这份录像失败。请检查文件是否仍可访问。');
    });

    const openEegFile = async (file) => {
      if (!file) return;
      const eegMeta = state.payload?.findings?.eeg || {};
      state.eeg.status = 'loading';
      if (eegMeta.status !== 'ok') state.eeg.autoLink = false;
      setPill(els.eegStatePill, '读取中…', 'warn');
      els.eegNotice.classList.add('hidden');
      els.eegEmpty.classList.add('hidden');
      drawActiveStackEEG();
      await loadEEG(() => window.LabPulseEEG.loadFromFile(file, { sfreqHint: eegMeta.sfreq_hz }), eegMeta);
    };

    els.eegFile.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      setPickerName('eegLocal', file.name, 'file');
      openEegFile(file);
    });

    document.getElementById('eegDir')?.addEventListener('change', (e) => {
      const { matches } = pickFromDirectory(e.target.files, LOCAL_EEG_EXT);
      e.target.value = '';
      if (!matches.length) {
        toast('文件夹内没有可用的脑电文件（edf / bdf / csv / tsv / txt）', true);
        return;
      }
      setPickerName('eegLocal', matches[0].name, 'file');
      openEegFile(matches[0]);
    });

    const redraw = () => {
      if (state.eeg.data && state.lastWindow) {
        state.lastWindow.channelIndexes = state.eeg.selected.slice();
        window.LabPulseEEG.draw(els.eegCanvas, state.eeg.data, state.lastWindow);
      }
    };
    if ('ResizeObserver' in window) {
      new ResizeObserver(redraw).observe(els.eegCanvas.parentElement);
    } else {
      window.addEventListener('resize', redraw);
    }
  }

  // ---------- DeepWorks 联动坞 ----------

  const dock = { uploads: {}, activeId: null, polling: false, loadedId: null, promptEdited: false, preferDraft: true, followReview: true };
  const mediaKinds = ['video', 'eeg'];
  const promptMediaLabels = { video: '主视频', eeg: '同次脑电' };
  const reviewSkillCommand = '/labpulse-review';
  const promptProtocolPlaceholder = '<填写知识库规程名称和版本>';
  const promptProtocolPattern = /^[ \t]*[@＠]+[ \t]*([^\n]*)(?:\n|$)/m;

  function dockEls() {
    ensureEditablePreview();
    return {
      dock: $('#dwDock'),
      protocol: $('#dwProtocol'),
      sessionId: $('#dwSessionId'),
      extra: $('#dwExtra'),
      preview: $('#dwPreview'),
      promptReset: $('#dwPromptReset'),
      copyBtn: $('#dwCopyBtn'),
      refreshBtn: $('#dwRefreshBtn'),
      status: $('#dwStatus'),
      loadBtn: $('#dwLoadBtn'),
    };
  }

  // 旧版页面把预览渲染成 <pre>（只读）。这里就地升级为 textarea，
  // 避免浏览器缓存旧 DOM 时提示词无法编辑。
  let previewUpgraded = false;
  function ensureEditablePreview() {
    const node = $('#dwPreview');
    if (!node || node.tagName === 'TEXTAREA') {
      if (node) {
        node.readOnly = false;
        node.disabled = false;
      }
      previewUpgraded = true;
      return;
    }
    if (previewUpgraded) return;
    previewUpgraded = true;
    const ta = document.createElement('textarea');
    ta.id = node.id;
    ta.className = node.className;
    ta.rows = 12;
    ta.spellcheck = false;
    ta.setAttribute('aria-labelledby', node.getAttribute('aria-labelledby') || 'dwPreviewHeading');
    ta.value = node.textContent || '';
    node.replaceWith(ta);
    // 旧元素上的监听随之失效，重新接上编辑态标记
    ta.addEventListener('input', () => {
      dock.promptEdited = true;
      const reset = $('#dwPromptReset');
      if (reset) reset.hidden = false;
    });
    ta.addEventListener('beforeinput', () => {
      dock.promptEdited = true;
      const reset = $('#dwPromptReset');
      if (reset) reset.hidden = false;
    });
  }

  function storageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* 隐私模式或配额不足时忽略 */
    }
  }

  function defaultSessionId() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_review`;
  }

  function promptMediaLine(kind) {
    const upload = dock.uploads[kind];
    const label = promptMediaLabels[kind];
    if (upload?.path) return `${label}：${upload.path}`;
    if (kind === 'eeg') return '';
    const placeholder = upload?.pending ? '<实验录像上传中>' : '<请在素材页上传实验录像>';
    return `${label}：${placeholder}`;
  }

  function mediaFilename(path) {
    return String(path || '').split(/[\\/]/).pop();
  }

  function uploadMediaUrl(upload) {
    const name = mediaFilename(upload?.path);
    return name ? `/api/incoming/files/${encodeURIComponent(name)}` : null;
  }

  function sameMediaPath(a, b) {
    const normalize = (value) => value.replace(/\\/g, '/').toLowerCase();
    return typeof a === 'string' && Boolean(a) && typeof b === 'string' && normalize(a) === normalize(b);
  }

  function copySubmissionMedia(prompt) {
    const lines = prompt.split(/\r?\n/).map((line) => line.trim());
    const media = {};
    for (const kind of mediaKinds) {
      const upload = dock.uploads[kind];
      if (upload?.path && lines.includes(promptMediaLine(kind))) {
        media[kind] = { path: upload.path, name: upload.name };
      }
    }
    return media;
  }

  function submittedMediaForReview(id, findings) {
    let media = {};
    try {
      media = JSON.parse(storageGet('labpulse.dock.submission.' + id)) || {};
    } catch {
      // Older sessions may only have files recorded in their findings.
    }
    if (sameMediaPath(findings?.video?.file, dock.uploads.video?.path)) {
      return { video: media.video || dock.uploads.video, eeg: media.eeg || dock.uploads.eeg };
    }
    return media;
  }

  function hasDraftMedia() {
    return mediaKinds.some((kind) => Boolean(dock.uploads[kind]));
  }

  function uploadStatus(upload) {
    if (upload?.pending) return '上传中…';
    if (upload?.failed) return '上传失败';
    return upload?.path ? '已上传' : '未上传';
  }

  function renderDockMedia(kind) {
    const upload = dock.uploads[kind];
    const node = kind === 'video' ? $('#dwCurrentVideo') : $('#dwCurrentEeg');
    const status = uploadStatus(upload);
    node.textContent = upload?.name ? `${upload.name} · ${status}`
      : kind === 'eeg' && status === '未上传' ? '未上传（可选）' : status;
    node.title = upload?.name || '';
  }

  function renderDraftMedia(kind) {
    const upload = dock.uploads[kind];
    const url = uploadMediaUrl(upload);
    if (kind === 'video') {
      resetVideo();
      els.videoName.textContent = upload?.name || '未导入';
      els.videoMeta.textContent = '本次素材';
      if (url) setVideoFromUrl(url, upload.name || mediaFilename(upload.path), '本次提交的录像');
      else setPill(els.videoStatePill, uploadStatus(upload), upload ? 'warn' : '');
      return;
    }

    resetEEG();
    if (url) {
      loadUploadedEEG(upload);
    } else if (upload?.pending || upload?.failed) {
      els.eegEmpty.classList.add('hidden');
      els.eegMeta.textContent = upload.name || '';
      setPill(els.eegStatePill, uploadStatus(upload), 'warn');
      if (upload.failed) showEegNotice('可在「素材」重新选择脑电文件。');
    }
  }

  function openDraftMedia({ followReview = true } = {}) {
    dock.preferDraft = false;
    dock.followReview = followReview;
    if (state.activeSource === 'draft') {
      if (!followReview) state.reviewRequest++;
      showOnboarding(true);
      return;
    }
    state.reviewRequest++;
    state.activeSource = 'draft';
    state.activeId = draftMediaId;
    state.payload = null;
    state.activeFindingId = null;
    renderFindings();
    els.findingsMeta.textContent = '本次素材预览';
    els.statusBar.hidden = true;
    for (const kind of mediaKinds) renderDraftMedia(kind);
    renderSessionSelect();
  }

  function syncUploadedMedia(kind) {
    syncPromptMedia(kind);
    renderDockMedia(kind);
    if (state.activeSource === 'draft') renderDraftMedia(kind);
    if (state.view === 'verify' && dock.preferDraft && hasDraftMedia()) openDraftMedia();
    else renderSessionSelect();
  }

  function startDraftSelection() {
    dock.preferDraft = true;
    dock.followReview = true;
    if (!dock.activeId) return;
    const d = dockEls();
    if (!dock.promptEdited && d.sessionId.value.trim() === dock.activeId) d.sessionId.value = uniqueReviewId();
    dock.activeId = null;
    dock.loadedId = null;
    storageSet('labpulse.activeReview', '');
    d.loadBtn.hidden = true;
    $('#dwReportLink').hidden = true;
    d.status.textContent = '素材已更换，请复制更新后的提示词。';
  }

  function protocolNameForPrompt(value) {
    return value.trim().replace(/^[@＠]+[ \t]*/, '');
  }

  function buildPromptHeader(protocol) {
    return `@${protocol || promptProtocolPlaceholder}\n${reviewSkillCommand}`;
  }

  const eegAlignmentInstructions = [
    '脑电与录像对齐',
    '1. 读取脑电中的 Marker、事件通道或 EDF/BDF 注释。若有时间标记表，也一并使用。为每个可确认的 Marker 在录像中找到同一事件的时间码，例如同步脉冲、能看见的按键动作或能听见的同步提示音。以录像起点和脑电记录起点分别作为各自的 0 秒。',
    '2. 对每对事件计算 offset_s = eeg_time_s - video_time_s。后续按「脑电时间 = 录像时间 + offset_s」取窗。存在多个可靠配对时，用 eeg_probe.py 的 --markers 校验偏移是否一致，再取中位数。只有一个配对时，注明这是单点对齐。',
    '3. 对齐后，在 findings.json 中填写 eeg.file、eeg.status="ok"、eeg.offset_s、eeg.alignment.method="event_marker"、eeg.alignment.note 及 eeg.markers（label、video_time_s、eeg_time_s）。报告注明配对依据和偏移。疑点时间码仍使用录像内时间。',
    '4. 找不到共同事件或偏移不一致时，将 eeg.status 记为 "misaligned"，写明原因并继续视频复盘。脑电文件无法读取时记为 "unreadable" 并说明原因。',
  ].join('\n');

  function buildPrompt() {
    const d = dockEls();
    const protocol = protocolNameForPrompt(d.protocol.value);
    const sid = d.sessionId.value.trim() || defaultSessionId();
    const extra = d.extra.value.trim();
    const root = (state.reviewsDir || 'LabPulse/reviews').replace(/\\/g, '/').replace(/\/+$/, '');
    const outDir = `${root}/${sid}/`;

    const lines = [
      buildPromptHeader(protocol),
      '',
      '请依据上面引用的知识库规程，使用该技能复盘本次实验。',
      '',
      ...['video', 'eeg'].map(promptMediaLine).filter(Boolean),
      `本次编号：${sid}`,
      `输出目录：${outDir}`,
      '',
      '复盘要求',
      '1. 先粗看建立时间线，再对照规程逐步核对；对规程中的关键动作（取样、移液、开盖/揭膜、加样、混匀、计时、标记、读数等），先放慢回看或按 0.1–0.2 秒抽帧复核，再下结论。',
      '2. 规程涉及的容器与标签、液面、刻度、颜色或形态变化等看不清时，标为「证据不足」，不要推测。',
      '3. 每条疑点写清：视频时间码、规程要求、画面依据、偏差分析、核查建议。',
      '4. 报告中注明引用的知识库规程文件名。',
      '5. 完成后告诉我复盘编号，以及先在 LabPulse 里看哪一条。',
      ...(dock.uploads.eeg?.path ? ['', eegAlignmentInstructions] : []),
    ];
    if (extra) lines.push('', `补充：${extra}`);
    return lines.join('\n');
  }

  function renderPrompt(force = false) {
    const d = dockEls();
    if (!force && dock.promptEdited) {
      d.promptReset.hidden = false;
      return;
    }
    d.preview.value = buildPrompt();
    dock.promptEdited = false;
    d.promptReset.hidden = true;
  }

  function syncPromptMedia(kind) {
    if (!dock.promptEdited) {
      renderPrompt();
      return;
    }

    const { preview } = dockEls();
    const line = promptMediaLine(kind);
    if (kind === 'eeg') {
      const block = '\n\n' + eegAlignmentInstructions;
      const start = preview.value.indexOf(block);
      if (line && !preview.value.includes('脑电与录像对齐\n')) {
        const end = preview.value.length;
        preview.setRangeText(block, end, end, 'preserve');
      } else if (!line && start !== -1) {
        preview.setRangeText('', start, start + block.length, 'preserve');
      }
    }
    const label = promptMediaLabels[kind];
    const existing = new RegExp(`^${label}[：:][^\\n]*(\\n|$)`, 'm').exec(preview.value);
    if (existing) {
      const replacement = line ? line + existing[1] : '';
      if (replacement !== existing[0]) {
        preview.setRangeText(replacement, existing.index, existing.index + existing[0].length, 'preserve');
      }
      return;
    }
    if (!line) return;

    const sessionLine = preview.value.search(/^本次编号[：:]/m);
    if (sessionLine >= 0) {
      preview.setRangeText(line + '\n', sessionLine, sessionLine, 'preserve');
    } else {
      const end = preview.value.length;
      const separator = end && !preview.value.endsWith('\n') ? '\n' : '';
      preview.setRangeText(separator + line, end, end, 'preserve');
    }
  }

  function syncEditedPromptHeader(preview, protocol) {
    const body = preview.value.replace(promptProtocolPattern, '').split('\n');
    const skillLine = body.findIndex((line) => line.trim() === reviewSkillCommand);
    if (skillLine !== -1) body.splice(skillLine, 1);
    const prompt = [buildPromptHeader(protocol), body.join('\n').trimStart()].filter(Boolean).join('\n\n');
    if (preview.value !== prompt) preview.value = prompt;
  }

  function syncDockFromContext() {
    const d = dockEls();
    const payload = state.payload;
    const protocol = storageGet('labpulse.dock.protocol') || payload?.findings?.protocol?.title || payload?.protocol?.title;
    if (protocol && !d.protocol.value.trim()) {
      d.protocol.value = protocol;
      if (dock.promptEdited) syncEditedPromptHeader(d.preview, protocolNameForPrompt(protocol));
    }

    if (!d.sessionId.value.trim()) {
      d.sessionId.value = dock.activeId || uniqueReviewId();
    }
    renderPrompt();
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 回退到 execCommand */
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  function initProtocolDraft() {
    const form = $('#protocolDraftForm');
    const feedback = $('#protocolDraftFeedback');
    const output = $('#protocolDraftOutput');
    const preview = $('#protocolDraftPreview');

    $('#protocolDraftGuideLink').addEventListener('click', () => {
      $('#dwKnowledgeGuide').open = true;
    });

    form.addEventListener('input', (event) => {
      if (event.target === preview) return;
      output.hidden = true;
      feedback.textContent = '';
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const values = new FormData(form);
      const experiment = values.get('experiment').trim();
      const steps = values.get('steps').trim();
      const checks = values.get('checks').trim();
      if (!experiment || !steps) {
        feedback.textContent = '请填写实验名称和已知操作步骤。';
        return;
      }
      const prompt = [
        '请根据下面的资料和我的后续回答，生成一份供 LabPulse 录像复盘使用的标准化实验操作规程。',
        `实验名称：${experiment}`,
        '',
        '已知的操作步骤与要求：',
        steps,
        ...(checks ? ['', '需要重点核对的内容：', checks] : []),
        '',
        '第一阶段：Grill Me（追问并确认）',
        '第一轮只问问题，暂不生成规程。根据材料找出会影响执行或录像核验的缺口和矛盾，每轮问 1–3 个最关键的问题，等我回答后再继续。',
        '按实验顺序核实各步的动作和先后关系、涉及的用量和单位、时长或操作条件，以及录像里可以看到的验收依据。已明确的内容无需重复问，前后不一致时请我确认。',
        '关键信息问清后，先用简短清单复述你确认的步骤和验收点，等我明确同意后再进入第二阶段。',
        '',
        '第二阶段：输出标准化规程',
        '将定稿保存为独立的 Markdown（.md）文件，供导入 DeepWorks 本地知识库。文件包含实验名称、规程版本和步骤表，步骤依次编号 S1、S2……。',
        '表头使用：步骤号｜步骤名称｜操作要求｜预期结果 / 验收点。验收点写成可从录像核对的动作、标记或读数。',
        '只使用已提供或确认的信息。明确保留的未决项标为「待确认」并单列，禁止补造数据或操作条件。',
      ].join('\n');

      preview.value = prompt;
      output.hidden = false;
      const copied = await copyText(prompt);
      if (output.hidden || preview.value !== prompt) return;
      feedback.textContent = copied
        ? '已复制，可以粘贴到 DeepWorks。'
        : '请手动复制下方提示词到 DeepWorks。';
    });
  }

  function uniqueReviewId() {
    return `${defaultSessionId()}-${crypto.randomUUID().slice(0, 8)}`;
  }

  function completedReviewForDraft() {
    const completed = state.reviews.filter((review) => review.report_available && !review.error);
    if (dock.activeId) return completed.find((review) => review.id === dock.activeId);
    const { video, eeg } = dock.uploads;
    if (!video?.path || eeg?.pending || eeg?.failed) return null;
    return completed.find((review) => (
      (sameMediaPath(review.video_file, video.path) || sameMediaPath(review.video_source_file, video.path)) &&
      (eeg?.path ? sameMediaPath(review.eeg_file, eeg.path) : !review.eeg_file)
    ));
  }

  async function openCompletedDraftReview(rescan = false) {
    if (state.view !== 'verify' || state.activeSource !== 'draft' || (!dock.followReview && !rescan)) return;
    const review = completedReviewForDraft();
    if (review) await openServerSession(review.id, { keepScroll: true, automatic: true });
  }

  let scanningReviewResults = false;
  async function refreshVisibleReviewResults() {
    if (scanningReviewResults) return;
    scanningReviewResults = true;
    const before = JSON.stringify(state.reviews);
    try {
      if (!await fetchReviews({ keepOnFailure: true })) return;
      if (JSON.stringify(state.reviews) !== before) renderSessionSelect();
      if (state.view === 'library') loadLibraryMetadata();
      await openCompletedDraftReview();
    } finally {
      scanningReviewResults = false;
    }
  }

  async function dockRefresh() {
    if (!dock.activeId || dock.polling) return;
    const d = dockEls();
    const id = dock.activeId;
    const report = $('#dwReportLink');
    dock.polling = true;
    try {
      const res = await fetch(`/api/reviews/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (id !== dock.activeId) return;
      if (res.status === 404 || res.status === 422) {
        d.status.textContent = '等待在 DeepWorks 发送任务及生成报告。';
        return;
      }
      if (!res.ok) throw new Error('无法读取复盘状态');
      const data = await res.json();
      if (id !== dock.activeId || (data.findings?.session_id && data.findings.session_id !== id)) return;
      if (!data.media?.report_available) {
        d.status.textContent = '已收到复盘发现，正在等待报告落盘。';
        return;
      }
      report.href = data.media.report_url;
      report.hidden = false;
      d.status.textContent = `复盘完成 · ${data.findings.findings?.length || 0} 条待确认片段`;
      d.loadBtn.hidden = false;
      if (dock.loadedId !== id) {
        await fetchReviews();
        renderSessionSelect();
        if (dock.activeId === id) dock.loadedId = id;
      }
    } catch {
      if (dock.activeId === id) d.status.textContent = '暂时无法读取服务，稍后自动重试。';
    } finally {
      dock.polling = false;
    }
  }

  const PICKER_EXT = {
    video: ['.mp4', '.mov', '.webm'],
    eeg: ['.txt', '.csv', '.tsv', '.edf', '.bdf'],
  };

  // 本地补选不经过上传接口，格式可以放宽到浏览器能解码的容器
  const LOCAL_VIDEO_EXT = ['.mp4', '.mov', '.webm', '.m4v', '.mkv'];
  const LOCAL_EEG_EXT = ['.edf', '.bdf', '.csv', '.tsv', '.txt'];

  function dockHintFor(kind) {
    return kind === 'video' ? $('#dwVideoStatus') : $('#dwEegStatus');
  }

  function setPickerName(kind, text, state) {
    const el = document.querySelector(`[data-name-for="${kind}"]`);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-empty', state === 'empty');
    el.classList.toggle('is-warn', state === 'warn');
    el.title = text;
  }

  // 上传结果只存在内存里，刷新就丢；存到本地，刷新后提示词里的路径还在。
  const UPLOADS_KEY = 'labpulse.dock.uploads';

  function persistUploads() {
    const slim = {};
    for (const [kind, rec] of Object.entries(dock.uploads)) {
      if (rec?.path) slim[kind] = { path: rec.path, name: rec.name || '' };
    }
    storageSet(UPLOADS_KEY, JSON.stringify(slim));
  }

  function applyUploadRecord(kind, rec) {
    if (!rec?.path) return;
    setPickerName(kind, rec.name || '已上传的文件', 'file');
    const hint = dockHintFor(kind);
    if (hint) hint.textContent = `${rec.name || '文件'} · 已上传`;
  }

  function restoreUploads() {
    let parsed = null;
    try {
      parsed = JSON.parse(storageGet(UPLOADS_KEY) || 'null');
    } catch {
      parsed = null;
    }
    if (!parsed || typeof parsed !== 'object') return;
    for (const kind of mediaKinds) {
      const rec = parsed[kind];
      if (!rec || typeof rec.path !== 'string' || !rec.path) continue;
      dock.uploads[kind] = { path: rec.path, name: String(rec.name || ''), pending: false };
    }
    const d = dockEls();
    for (const kind of mediaKinds) {
      applyUploadRecord(kind, dock.uploads[kind]);
      renderDockMedia(kind);
    }
    if (dock.uploads.video?.path && d.status) d.status.textContent = '已恢复本次素材，路径已带入提示词。';
  }

  // 浏览器没有主录像记录时，从本机上传目录恢复最近的素材。
  async function adoptRecentUploads() {
    if (dock.uploads.video) return;
    const rememberedEeg = dock.uploads.eeg;
    let data = null;
    try {
      const res = await fetch('/api/incoming', { cache: 'no-store' });
      if (!res.ok) return;
      data = await res.json();
    } catch {
      return;
    }
    if (!data || typeof data !== 'object' || dock.uploads.video || dock.uploads.eeg !== rememberedEeg) return;
    let changed = false;
    for (const kind of mediaKinds) {
      const rec = data[kind];
      if (!rec || typeof rec.path !== 'string' || !rec.path || dock.uploads[kind]) continue;
      const upload = { path: rec.path, name: rec.name || '', pending: false };
      dock.uploads[kind] = upload;
      applyUploadRecord(kind, upload);
      syncUploadedMedia(kind);
      changed = true;
    }
    if (!changed) return;
    const d = dockEls();
    if (dock.uploads.video?.path && d.status) d.status.textContent = '已带入最近上传的素材路径。';
    persistUploads();
  }

  // 文件夹模式：按扩展名筛出目标文件；多个候选时取最近修改的那个，
  // 因为一次实验往往只产出一份主录像，其余是缓存或分段。
  function pickFromDirectory(fileList, exts) {
    const all = Array.from(fileList || []);
    const matches = all
      .filter((file) => {
        const name = file.name.toLowerCase();
        return exts.some((ext) => name.endsWith(ext));
      })
      .sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
    return { all, matches };
  }

  async function uploadDockFile(kind, file, note) {
    const d = dockEls();
    const hint = dockHintFor(kind);
    if (!file) return;
    startDraftSelection();
    dock.uploads[kind]?.controller?.abort();
    const record = { path: '', pending: true, name: file.name, note: note || '', controller: new AbortController() };
    dock.uploads[kind] = record;
    setPickerName(kind, file.name, 'file');
    hint.textContent = `正在上传 ${file.name}…`;
    syncUploadedMedia(kind);
    try {
      const res = await fetch(`/api/incoming/${kind}?name=${encodeURIComponent(file.name)}`, {
        method: 'POST', headers: { 'X-LabPulse-Upload': '1' }, body: file, signal: record.controller.signal,
      });
      const data = await res.json();
      if (!res.ok || !data.file) throw new Error(data.error || '上传失败');
      if (dock.uploads[kind] !== record) return;
      record.path = data.file;
      hint.textContent = record.note
        ? `${file.name} · 已上传（${record.note}）`
        : `${file.name} · 已上传`;
      if (dock.uploads.video?.path) d.status.textContent = '本次素材路径已带入提示词。';
      persistUploads();
    } catch (err) {
      if (dock.uploads[kind] === record) {
        record.failed = true;
        hint.textContent = err.message;
        setPickerName(kind, file.name, 'warn');
      }
    } finally {
      record.pending = false;
      if (dock.uploads[kind] === record) syncUploadedMedia(kind);
    }
  }

  function initDock() {
    const d = dockEls();
    if (!d.dock) return;
    dock.activeId = storageGet('labpulse.activeReview');
    restoreUploads();
    adoptRecentUploads();
    document.querySelectorAll('[data-pick-for]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.dataset.pickFor);
        if (target) target.click();
      });
    });

    $('#dwVideoFile').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      uploadDockFile('video', file);
    });
    $('#dwEegFile').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      uploadDockFile('eeg', file);
    });
    initProtocolDraft();

    [['dwVideoDir', 'video'], ['dwEegDir', 'eeg']].forEach(([id, kind]) => {
      const dirInput = document.getElementById(id);
      if (!dirInput) return;
      dirInput.addEventListener('change', (e) => {
        const { all, matches } = pickFromDirectory(e.target.files, PICKER_EXT[kind]);
        e.target.value = '';
        if (!matches.length) {
          startDraftSelection();
          dock.uploads[kind]?.controller?.abort();
          dock.uploads[kind] = { path: '', pending: false, failed: true };
          setPickerName(kind, `文件夹内没有可用的${kind === 'video' ? '录像' : '脑电'}文件`, 'warn');
          dockHintFor(kind).textContent = `已扫描 ${all.length} 个文件`;
          persistUploads();
          syncUploadedMedia(kind);
          return;
        }
        const note = matches.length > 1
          ? `文件夹内 ${matches.length} 个候选中取最新修改的`
          : '来自文件夹';
        uploadDockFile(kind, matches[0], note);
      });
    });
    d.protocol.addEventListener('change', () => storageSet('labpulse.dock.protocol', d.protocol.value.trim()));
    ['input', 'change'].forEach((ev) => {
      d.dock.addEventListener(ev, (e) => {
        if (!e.target.matches('input, textarea')) return;
        if (e.target === d.protocol && dock.promptEdited) {
          syncEditedPromptHeader(d.preview, protocolNameForPrompt(d.protocol.value));
          return;
        }
        if (e.target === d.sessionId) storageSet('labpulse.dock.sessionId', d.sessionId.value.trim());
        renderPrompt();
      });
    });

    ['input', 'beforeinput', 'compositionstart'].forEach((ev) => {
      d.preview.addEventListener(ev, () => {
        dock.promptEdited = true;
        d.promptReset.hidden = false;
      });
    });
    d.preview.readOnly = false;
    d.preview.disabled = false;
    d.promptReset.addEventListener('click', () => {
      renderPrompt(true);
      d.preview.focus();
    });

    d.refreshBtn.addEventListener('click', dockRefresh);
    d.loadBtn.addEventListener('click', async () => {
      if (dock.activeId && await openServerSession(dock.activeId)) navigate('verify');
    });

    d.copyBtn.addEventListener('click', async () => {
      if (Object.values(dock.uploads).some((file) => file.pending)) {
        toast('素材正在上传，请完成后再复制提示词', true);
        return;
      }
      const edited = dock.promptEdited ? d.preview.value.trim() : '';
      if (!edited && (!dock.uploads.video?.path || Object.values(dock.uploads).some((file) => file.failed))) {
        toast('请在素材页完成录像和已选文件的上传', true);
        return;
      }
      const editedProtocol = edited.match(promptProtocolPattern)?.[1].trim();
      const protocol = editedProtocol && editedProtocol !== promptProtocolPlaceholder
        ? editedProtocol
        : protocolNameForPrompt(d.protocol.value);
      if (!protocol) {
        toast('请填写知识库中的规程名称', true);
        return;
      }
      if (edited) {
        syncEditedPromptHeader(d.preview, protocol);
      } else {
        const requested = d.sessionId.value.trim();
        if (requested && !reviewIdPattern.test(requested)) {
          toast('编号请使用字母、数字、点、连字符或下划线', true);
          return;
        }
        if (!requested || state.reviews.some((review) => review.id === requested)) {
          d.sessionId.value = uniqueReviewId();
        }
        renderPrompt();
      }
      const text = d.preview.value.trim();
      const copiedId = /^本次编号[：:]\s*([A-Za-z0-9][A-Za-z0-9._-]{0,80})\s*$/m.exec(text)?.[1];
      const submittedId = copiedId || d.sessionId.value.trim() || uniqueReviewId();
      const submitted = copySubmissionMedia(text);
      if (!await copyText(text)) {
        toast('复制失败，请手动选中预览里的提示词复制', true);
        return;
      }
      toast('已复制。在 DeepWorks 用 @ 选知识库，用 / 选 labpulse-review');
      dock.activeId = submittedId;
      dock.followReview = true;
      d.sessionId.value = submittedId;
      storageSet('labpulse.dock.submission.' + submittedId, JSON.stringify(submitted));
      storageSet('labpulse.activeReview', dock.activeId);
      $('#dwReportLink').hidden = true;
      d.loadBtn.hidden = true;
      dockRefresh();
    });

    syncDockFromContext();
    window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (state.view === 'deepworks') dockRefresh();
      if (state.view === 'library' || (state.view === 'verify' && state.activeSource === 'draft' && dock.followReview)) {
        refreshVisibleReviewResults();
      }
    }, 3000);
  }

  // ---------- Dock 工作区 ----------

  const views = ['home', 'materials', 'deepworks', 'verify', 'library'];
  // 工作区滑页：旧页向左（或向右）滑出，新页从反侧同速滑入。
  const PAGE_TURN_MS = 480;
  const pageTurnMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const turnVarNames = ['--turn-top', '--turn-left', '--turn-width', '--turn-height'];
  let turnCleanup = null;

  // 翻页后文字入场：逐字浮起、由虚转实、经过强调色再回到本色（Text Morph 式）。
  // 只在动画期间拆成 span，结束后立即还原为纯文本，避免影响选中、复制与读屏。
  const MORPH_CHAR_MS = 620;
  const MORPH_STAGGER_MS = 38;

  function resetMorphText(el) {
    if (!el || !('morphSource' in el.dataset)) return;
    window.clearTimeout(Number(el.dataset.morphTimer || 0));
    el.textContent = el.dataset.morphSource;
    delete el.dataset.morphSource;
    delete el.dataset.morphTimer;
    el.classList.remove('is-morphing');
  }

  function morphIn(el, delay = 0) {
    if (!el || pageTurnMotion.matches) return;
    const text = (el.dataset.morphSource ?? el.textContent ?? '').trim();
    if (!text) return;
    resetMorphText(el);
    el.dataset.morphSource = text;
    el.classList.add('is-morphing');

    const chars = Array.from(text);
    const frag = document.createDocumentFragment();
    chars.forEach((ch, i) => {
      const span = document.createElement('span');
      span.className = 'morph-char';
      span.style.setProperty('--i', String(i));
      span.style.setProperty('--morph-delay', delay + 'ms');
      span.textContent = ch === ' ' ? '\u00a0' : ch;
      frag.append(span);
    });
    el.replaceChildren(frag);

    const total = delay + (chars.length - 1) * MORPH_STAGGER_MS + MORPH_CHAR_MS + 80;
    el.dataset.morphTimer = String(window.setTimeout(() => resetMorphText(el), total));
  }
  const verificationLabels = {
    error: '确认有误',
    clear: '未发现错误',
    insufficient: '证据不足',
  };
  let reviewLibrary;
  const libraryMetadata = new Map();

  function navigate(view) {
    if (location.hash === '#' + view) showWorkspace(view);
    else location.hash = view;
  }

  function showWorkspace(name) {
    const view = views.includes(name) ? name : 'home';
    if (state.view === view) return;
    const from = state.view;
    if (from === 'verify') {
      els.reviewExport.open = false;
      els.video.pause();
      pauseStackVideos();
    }
    if (from === 'library' && els.reviewShare.open) els.reviewShare.close();
    state.view = view;

    const sections = $$('.workspace-view');
    const outgoing = from ? sections.find((section) => section.dataset.view === from) : null;
    const incoming = sections.find((section) => section.dataset.view === view);
    // 其它视图先收起；滑页期间旧页与新页需要同时留在屏上。
    sections.forEach((section) => {
      if (section !== incoming && section !== outgoing) section.hidden = true;
    });

    document.body.dataset.page = view;
    const brand = $('#siteBrand');
    const brandHost = view === 'home' ? $('#homeBrand') : $('.topbar');
    if (brand.parentElement !== brandHost) brandHost.prepend(brand);
    window.LabPulseWordmark?.update({ fontSize: view === 'home' ? 106 : 52 });
    $$('[data-dock-target]').forEach((link) => {
      if (link.dataset.dockTarget === view) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    turnToWorkspace(outgoing, incoming, views.indexOf(view) > views.indexOf(from));
    // 新页落位的同时，页头文字逐字浮现。
    if (incoming) {
      const heading = incoming.querySelector('.workspace-heading h2');
      if (heading) {
        const lead = pageTurnMotion.matches ? 0 : 120;
        morphIn(heading, lead);
        morphIn(incoming.querySelector('.workspace-heading p'), lead + 150);
      }
    }
    if (view === 'deepworks') {
      syncDockFromContext();
      dockRefresh();
    }
    if (view === 'library') {
      refreshLibrary();
      refreshVisibleReviewResults();
    }
    if (view === 'verify') requestAnimationFrame(revealCurrentProtocolStep);
    if (view === 'verify' && dock.preferDraft && hasDraftMedia()) openDraftMedia();
    if (view === 'verify' && state.activeSource === 'draft' && dock.followReview) refreshVisibleReviewResults();
    if (view === 'verify' && state.eeg.data && state.lastWindow) {
      requestAnimationFrame(() => {
        if (state.view === 'verify' && state.eeg.data && state.lastWindow) {
          window.LabPulseEEG.draw(els.eegCanvas, state.eeg.data, state.lastWindow);
        }
      });
    }
  }

  // 滑页过渡：把旧页按原位钉成绝对定位，再让两页沿水平方向同速平移。
  // 结束（或被打断）时必须还原内联变量与 class，否则下一轮测量会带偏。
  function turnToWorkspace(outgoing, incoming, forward) {
    if (!incoming) return;
    if (turnCleanup) turnCleanup();
    if (!outgoing || pageTurnMotion.matches) {
      if (outgoing) outgoing.hidden = true;
      incoming.hidden = false;
      return;
    }

    const shell = outgoing.parentElement;
    const shellBox = shell.getBoundingClientRect();
    const box = outgoing.getBoundingClientRect();
    shell.style.setProperty('--turn-min-height', Math.round(box.height) + 'px');
    outgoing.style.setProperty('--turn-top', Math.round(box.top - shellBox.top - shell.clientTop) + 'px');
    outgoing.style.setProperty('--turn-left', Math.round(box.left - shellBox.left - shell.clientLeft) + 'px');
    outgoing.style.setProperty('--turn-width', Math.round(box.width) + 'px');
    outgoing.style.setProperty('--turn-height', Math.round(box.height) + 'px');

    outgoing.classList.add('page-slide--out');
    outgoing.classList.toggle('is-forward', forward);
    outgoing.classList.toggle('is-backward', !forward);
    incoming.hidden = false;

    // 两页移动同样的距离：一屏宽 + 两页中更靠右的起点，保证滑出时互不重叠。
    const inBox = incoming.getBoundingClientRect();
    shell.style.setProperty('--turn-shift', `calc(100vw + ${Math.round(Math.max(box.left, inBox.left))}px)`);
    incoming.classList.add('page-slide--in');
    incoming.classList.toggle('is-forward', forward);
    incoming.classList.toggle('is-backward', !forward);
    shell.classList.add('is-turning');

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      outgoing.hidden = true;
      outgoing.classList.remove('page-slide--out', 'is-forward', 'is-backward');
      incoming.classList.remove('page-slide--in', 'is-forward', 'is-backward');
      shell.classList.remove('is-turning');
      shell.style.removeProperty('--turn-min-height');
      shell.style.removeProperty('--turn-shift');
      turnVarNames.forEach((prop) => outgoing.style.removeProperty(prop));
      if (turnCleanup === finish) turnCleanup = null;
    };
    turnCleanup = finish;

    const onAnimationEnd = (event) => {
      if (event.target !== outgoing) return;
      outgoing.removeEventListener('animationend', onAnimationEnd);
      finish();
    };
    outgoing.addEventListener('animationend', onAnimationEnd);
    window.setTimeout(() => {
      outgoing.removeEventListener('animationend', onAnimationEnd);
      finish();
    }, PAGE_TURN_MS + 140);
  }

  function verificationKey(id = state.activeId) {
    if (id !== '__imported__') return id;
    const review = state.importedFindings;
    return 'import:' + JSON.stringify([review?.session_id, review?.created_at, review?.protocol?.title,
      review?.findings?.map((f) => [f.id, f.t_start_s, f.title])]);
  }

  function readVerification(id) {
    const key = verificationKey(id);
    if (!key) return {};
    try {
      const data = JSON.parse(storageGet('labpulse.verification.' + key) || '{}');
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  }

  function verificationForm(id, finding) {
    const form = document.createElement('fieldset');
    form.className = 'verification-form';
    const saved = readVerification()[id];
    form.innerHTML = `
      <legend>人工核验</legend>
      <div class="verification-choices">
        ${Object.entries(verificationLabels).map(([value, label]) =>
          `<button class="btn verification-choice" type="button" data-verdict="${value}" aria-pressed="${value === saved?.verdict}">${esc(label)}</button>`
        ).join('')}
      </div>
      <div class="verification-actions">
        <span class="verification-saved" role="status"></span>
      </div>`;
    const feedback = $('.verification-saved', form);
    if (Object.hasOwn(verificationLabels, saved?.verdict)) {
      feedback.textContent = '已保存 · ' + verificationLabels[saved.verdict];
    }

    form.addEventListener('click', (event) => {
      const button = event.target.closest('.verification-choice');
      if (!button || stack.animating || !stack.cards[stack.index]?.contains(form)) return;
      const key = verificationKey();
      if (!key) return;

      const verdict = button.dataset.verdict;
      const records = Object.assign(Object.create(null), readVerification());
      const previous = records[id] || {};
      records[id] = { verdict, note: previous.note || '',
        findingTime: finding.t_start_s, findingTitle: finding.title || finding.action || '' };
      const serialized = JSON.stringify(records);
      storageSet('labpulse.verification.' + key, serialized);
      if (storageGet('labpulse.verification.' + key) !== serialized) {
        feedback.textContent = '无法保存，请检查浏览器存储设置';
        return;
      }

      for (const choice of $$('.verification-choice', form)) {
        choice.setAttribute('aria-pressed', String(choice === button));
      }
      feedback.textContent = '已保存 · ' + verificationLabels[verdict];
      if (state.activeId && state.activeId !== '__imported__') {
        fetch(`/api/reviews/${encodeURIComponent(state.activeId)}/verifications`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ finding_id: id, verdict }),
        })
          .then((response) => response.json())
          .then((result) => {
            if (!form.isConnected) return;
            feedback.textContent = result?.ok
              ? `已保存并同步 · ${verificationLabels[verdict]}`
              : `已保存到本机，同步失败：${result?.error || '未知错误'}`;
          })
          .catch(() => {
            if (form.isConnected) feedback.textContent = '已保存到本机，同步失败（网络错误）';
          });
      }
      refreshLibrary();
      if (stack.index < stack.cards.length - 1) goToFinding(1);
    });
    return form;
  }

  function refreshLibrary() {
    const rows = state.reviews.map((review) => {
      const meta = libraryMetadata.get(review.id);
      return meta && meta.createdAt === review.created_at ? { ...review, ...meta.data } : review;
    });
    reviewLibrary?.render(rows, state.activeId);
  }

  async function loadLibraryMetadata() {
    const pending = state.reviews.filter((review) => !review.error &&
      libraryMetadata.get(review.id)?.createdAt !== review.created_at);
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
      while (pending.length) {
        const review = pending.shift();
        const record = { createdAt: review.created_at, data: {} };
        if (libraryMetadata.get(review.id)?.createdAt === record.createdAt) continue;
        libraryMetadata.set(review.id, record);
        try {
          const response = await fetch(`/api/reviews/${encodeURIComponent(review.id)}`, { cache: 'no-store' });
          if (!response.ok) throw new Error('Review metadata unavailable');
          const { findings } = await response.json();
          record.data = {
            protocol_version: findings?.protocol?.version || findings?.protocol_version || review.protocol_version,
            experiment_date: findings?.experiment_date || findings?.session_date || review.experiment_date,
          };
        } catch {
          if (libraryMetadata.get(review.id) === record) libraryMetadata.delete(review.id);
        }
      }
    }));
    if (state.view === 'library') refreshLibrary();
  }

  function renderProtocol() {
    const host = $('#verifyProtocolBody');
    const protocol = state.payload?.findings?.protocol;
    const findings = state.payload?.findings?.findings || [];
    const current = findings.find((f, i) => (f.id || `F${i + 1}`) === state.activeFindingId);
    clearNode(host);
    const title = document.createElement('p');
    title.className = 'protocol-title';
    title.textContent = protocol?.title || '当前复盘未提供规程';
    host.append(title);
    if (protocol?.source) {
      const source = document.createElement('p');
      source.className = 'workspace-muted';
      source.textContent = protocol.source;
      host.append(source);
    }
    const steps = Array.isArray(protocol?.steps) ? protocol.steps.filter(Boolean) : [];
    if (!steps.length && protocol) {
      const empty = document.createElement('p');
      empty.className = 'workspace-muted';
      empty.textContent = '复盘文件未包含规程步骤。';
      host.append(empty);
    }
    if (!steps.length) return;
    const list = document.createElement('div');
    list.className = 'protocol-steps';
    for (const step of steps) {
      const row = document.createElement('details');
      row.className = 'protocol-step';
      const id = step.id || step.step;
      const isCurrent = Boolean(current?.protocol_step && current.protocol_step === id);
      row.open = isCurrent;
      row.classList.toggle('is-current', isCurrent);
      const fields = [
        ['操作要求', step.requirement],
        ['验收点', step.acceptance],
      ].filter(([, value]) => value);
      row.innerHTML = `<summary>
        ${id ? `<span class="protocol-step__id">${esc(id)}</span>` : ''}
        <span class="protocol-step__title">${esc(step.title || '操作步骤')}</span>
        ${isCurrent ? '<span class="protocol-step__current">当前疑点</span>' : ''}
      </summary>${fields.length ? `<dl>${fields.map(([label, value]) =>
        `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>` : ''}`;
      list.append(row);
    }
    host.append(list);
    requestAnimationFrame(revealCurrentProtocolStep);
  }

  function revealCurrentProtocolStep() {
    const list = $('#verifyProtocolBody .protocol-steps');
    const current = list?.querySelector('.is-current');
    if (!current || list.scrollHeight <= list.clientHeight || !list.clientHeight) return;
    const visible = list.getBoundingClientRect();
    const row = current.getBoundingClientRect();
    if (row.top < visible.top || row.bottom > visible.bottom) {
      list.scrollTop += row.top - visible.top;
    }
  }

  function initWorkspace() {
    reviewLibrary = window.LabPulseReviewLibrary.mount($('#reviewLibrary'), {
      filterButtons: $$('[data-review-filter]'),
      onOpen: async (id) => {
        dock.preferDraft = false;
        if ((state.activeSource === 'server' && state.activeId === id) || await openServerSession(id)) {
          navigate('verify');
        }
      },
      onShare: openReviewShare,
      onDelete: async (id) => {
        const response = await fetch(`/api/reviews/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (!response.ok) {
          let reason = `HTTP ${response.status}`;
          try {
            const data = await response.json();
            if (data && data.error) reason = data.error;
          } catch {}
          throw new Error(reason);
        }
        const wasActive = state.activeSource === 'server' && state.activeId === id;
        if (wasActive) {
          state.reviewRequest++;
          state.payload = null;
          state.activeId = null;
          state.activeSource = null;
          state.activeFindingId = null;
          resetVideo();
          resetEEG();
          renderFindings();
          showOnboarding(true);
        }
        toast('已删除复盘 ' + id);
        await refreshAll(false);
        if (!state.activeId && state.reviews.length) {
          await openServerSession(state.reviews[0].id, { keepScroll: true });
        }
      },
      getProgress: (id) => Object.values(readVerification(id))
        .filter((record) => Object.hasOwn(verificationLabels, record?.verdict)).length,
    });
    const nav = $('.workspace-dock');
    const items = $$('[data-dock-target]', nav);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const reset = () => items.forEach((item) => item.style.removeProperty('--dock-scale'));
    nav.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch' || reduced.matches) return;
      for (const item of items) {
        const box = item.getBoundingClientRect();
        const distance = Math.abs(box.x + box.width / 2 - event.clientX);
        const weight = Math.cos(Math.min(1, distance / 128) * Math.PI / 2) ** 2;
        item.style.setProperty('--dock-scale', (1 + 0.36 * weight).toFixed(3));
      }
    });
    nav.addEventListener('pointerleave', reset);
    reduced.addEventListener('change', reset);
    nav.addEventListener('keydown', (event) => {
      const index = items.indexOf(event.target);
      if (index < 0) return;
      const jump = { ArrowLeft: (index + items.length - 1) % items.length,
        ArrowRight: (index + 1) % items.length, Home: 0, End: items.length - 1 };
      if (!Object.hasOwn(jump, event.key)) return;
      event.preventDefault();
      items[jump[event.key]].focus();
    });
    nav.addEventListener('click', (event) => {
      const item = event.target.closest('[data-dock-target]');
      if (!item || reduced.matches) return;
      item.animate([{ translate: '0 0' }, { translate: '0 -7px' }, { translate: '0 0' }],
        { duration: 260, easing: 'ease-out' });
    });
    $$('[data-open-existing]').forEach((link) => {
      link.addEventListener('click', () => { $('#materialsExisting').open = true; });
    });
    const sync = () => showWorkspace(location.hash.slice(1));
    const homeStart = $('#homeStart');
    if (homeStart) {
      homeStart.addEventListener('click', () => navigate('materials'));
    }

    const avatarSwitch = $('.avatar-switch');
    if (avatarSwitch) {
      const glide = avatarSwitch.querySelector('.avatar-switch__glide');
      const profile = $('#workspaceAvatar');
      const tabs = Array.from(avatarSwitch.querySelectorAll('[data-avatar]'));
      const layers = [$('#homePortraitA'), $('#homePortraitB')].filter(Boolean);
      let activeLayer = 0;
      const preferenceKey = avatarSwitch.dataset.preferenceKey;
      let currentKey = tabs.find((tab) => tab.getAttribute('aria-pressed') === 'true')?.dataset.avatar || 'llama';
      let requestId = 0;

      const paintGlide = () => {
        const tab = tabs.find((item) => item.getAttribute('aria-pressed') === 'true');
        if (!glide || !tab?.offsetWidth) return;
        glide.style.width = tab.offsetWidth + 'px';
        glide.style.transform = 'translateX(' + tab.offsetLeft + 'px)';
        avatarSwitch.classList.add('is-measured');
      };

      tabs.forEach((tab) => {
        tab.addEventListener('click', async () => {
          const key = tab.dataset.avatar;
          if (layers.length !== 2) return;
          const request = ++requestId;
          if (key === currentKey) return;

          const nextIndex = 1 - activeLayer;
          const next = layers[nextIndex];
          next.src = tab.dataset.avatarSrc;
          try {
            await next.decode();
          } catch {
            return;
          }
          if (request !== requestId) return;

          const previous = layers[activeLayer];
          next.alt = tab.textContent.trim() + ' wearing a gray fabric EEG headband with a blue status light';
          next.classList.add('is-active');
          next.removeAttribute('aria-hidden');
          previous.classList.remove('is-active');
          previous.setAttribute('aria-hidden', 'true');
          activeLayer = nextIndex;
          currentKey = key;
          storageSet(preferenceKey, key);
          profile.src = tab.dataset.profileSrc;
          profile.alt = tab.textContent.trim() + ' avatar';
          window.LabPulseLanyard?.update({ frontImage: tab.dataset.avatarSrc });
          tabs.forEach((item) => item.setAttribute('aria-pressed', String(item === tab)));
          avatarSwitch.classList.add('is-animated');
          paintGlide();
        });
      });

      layers[0]?.decode().then(() => {
        for (const tab of tabs) {
          if (tab.dataset.avatar === currentKey) continue;
          const preload = new Image();
          preload.fetchPriority = 'low';
          preload.src = tab.dataset.avatarSrc;
        }
      }, () => {});

      paintGlide();
      if (typeof ResizeObserver === 'function') new ResizeObserver(paintGlide).observe(avatarSwitch);
      else window.addEventListener('resize', paintGlide);
    }

    // 首页工牌：把当前角色的动物形象贴到 Lanyard 卡片正面（Three.js 延迟加载）。
    const lanyardHost = $('#homeLanyard');
    if (lanyardHost) {
      import('/lanyard.js?v=viewport-canvas')
        .then(({ createLanyard }) => {
          const active = $('.avatar-switch__item[aria-pressed="true"]');
          const lanyard = createLanyard(lanyardHost, {
            frontImage: active?.dataset.avatarSrc || '/home-llama-fabric-eeg.webp',
            imageFit: 'cover',
            cardColor: '#0d1723',
            strapColor: '#101b26',
            size: 0.70,
            strapLength: 0.20,
            cornerRadius: 0.34,
            finish: 'glossy',
            metal: 'silver',
            breeze: 0.16,
            damping: 0.55,
            elasticity: 0.5,
            interactive: true,
            intro: true
          });
          if (!lanyard) return;
          lanyardHost.classList.add('is-ready');
          $('#homePortraitStage')?.classList.add('is-lanyard');
          window.LabPulseLanyard = lanyard;
        })
        .catch((error) => console.warn('[lanyard] init failed', error));
    }
    window.addEventListener('hashchange', sync);
    sync();
  }


  // ---------- 启动 ----------

  async function init() {
    document.body.dataset.labpulseBuild = 'prompt-edit-3';
    const reviewFromLink = new URLSearchParams(location.search).get('review');
    const directReview = reviewIdPattern.test(reviewFromLink || '') ? reviewFromLink : null;
    if (directReview) dock.preferDraft = false;
    bindEvents();
    bindStackFullscreen();
    initDock();
    initWorkspace();
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      if (res.ok) {
        const st = await res.json();
        state.reviewsDir = st.reviews_dir || '';
      }
    } catch {
      /* 状态接口不可用时保持默认 */
    }
    await refreshAll(!directReview);
    if (directReview && await openServerSession(directReview)) navigate('verify');
    renderPrompt();
    if (state.view === 'library') loadLibraryMetadata();
    if (!state.reviews.length && !state.payload && state.activeSource !== 'draft') {
      setStatus('pending', '待导入：还没有复盘结果', '按右侧引导准备规程与录像，然后在 DeepWorks 会话里复盘');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
