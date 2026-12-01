(() => {
  'use strict';

  const TRASH = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">'
    + '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'
    + '<path d="M4.6 7h14.8"/><path d="M9.6 7V5.3a1 1 0 0 1 1-1h2.8a1 1 0 0 1 1 1V7"/>'
    + '<path d="m6.7 7 .9 12a1.4 1.4 0 0 0 1.4 1.3h6a1.4 1.4 0 0 0 1.4-1.3l.9-12"/>'
    + '<path d="M10.3 10.8v5.6M13.7 10.8v5.6"/></g></svg>';

  const TITLE_VERSION = /[（(]\s*v?(\d+(?:\.\d+)*)\s*版?\s*[）)]\s*$/i;

  /** 标题使用规程名，版本放在下方的资料行。 */
  function titleOf(review) {
    const raw = String(review.protocol_title || review.id || '未命名复盘');
    const cleaned = raw
      .replace(/^\s*LabPulse\s*[·\-—:]?\s*/i, '')
      .replace(TITLE_VERSION, '')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned || String(review.id || '未命名复盘');
  }

  function dateOnly(value) {
    return String(value || '').match(/^\d{4}-\d{2}-\d{2}(?=$|[T ])/i)?.[0] || '';
  }

  function mount(container, { onOpen, onShare, onDelete, getProgress, filterButtons = [] } = {}) {
    if (!container) return null;
    container.innerHTML = '<ul class="review-list"></ul>';
    const list = container.querySelector('.review-list');

    let handles = [];
    let folds = [];
    let renderedState = '';
    let allReviews = [];
    let activeReviewId = null;
    let pendingOnly = false;

    function destroyRows() {
      handles.forEach((handle) => handle && handle.destroy && handle.destroy());
      handles = [];
      folds.forEach((fold) => fold && fold.destroy && fold.destroy());
      folds = [];
    }

    function confirmDelete(row) {
      return window.confirm(
        '删除复盘「' + row.title + '」？\n\n'
        + '会移除 reviews/' + row.id + ' 下的全部文件，无法恢复。'
      );
    }

    async function runDelete(row, root) {
      if (!onDelete) return;
      try {
        await onDelete(row.id);
      } catch (err) {
        root.removeAttribute('data-phase');
        const handle = handles.find((h) => h && h.root === root);
        if (handle && handle.reset) handle.reset();
        window.alert('删除失败：' + (err && err.message ? err.message : '未知错误'));
      }
    }

    function buildRow(row) {
      const item = document.createElement('li');
      item.className = 'swipe-row review-row';
      item.dataset.id = row.id;

      const clip = document.createElement('div');
      clip.className = 'swipe-row__clip';

      const rail = document.createElement('div');
      rail.className = 'swipe-row__rail';
      rail.id = 'review-actions-' + row.id;
      rail.inert = true;

      if (onShare) {
        const share = document.createElement('button');
        share.type = 'button';
        share.className = 'swipe-row__action swipe-row__action--share';
        share.tabIndex = -1;
        share.setAttribute('aria-label', '分享复盘「' + row.title + '」');
        share.setAttribute('aria-haspopup', 'dialog');
        share.innerHTML = '<span class="swipe-row__glyph">分享</span>';
        share.addEventListener('click', () => {
          handle?.reset();
          onShare(row);
        });
        rail.append(share);
      }
      if (onDelete) {
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'swipe-row__action';
        action.dataset.swipeCommit = '';
        action.tabIndex = -1;
        action.setAttribute('aria-label', '删除复盘「' + row.title + '」');
        action.innerHTML = '<span class="swipe-row__glyph">' + TRASH + '<span>删除</span></span>';
        rail.append(action);
      }

      const surface = document.createElement('div');
      surface.className = 'swipe-row__surface';
      surface.setAttribute('role', 'button');
      surface.tabIndex = 0;
      if (rail.childElementCount) {
        surface.setAttribute('aria-keyshortcuts', 'ArrowLeft');
        surface.setAttribute('aria-controls', rail.id);
      }

      const details = document.createElement('div');
      details.className = 'review-row__details';
      const title = document.createElement('span');
      title.className = 'review-row__title';
      title.title = row.title;
      details.append(title);

      const meta = document.createElement('div');
      meta.className = 'review-row__meta';
      const reviewDate = row.experimentDate || row.createdDate;
      if (reviewDate) {
        const date = document.createElement('time');
        date.dateTime = reviewDate;
        date.textContent = (row.experimentDate ? '实验 ' : '复盘 ') + reviewDate;
        meta.append(date);
      }
      if (row.version) {
        const version = document.createElement('span');
        version.textContent = '版本 ' + row.version;
        meta.append(version);
      }
      if (meta.childElementCount) details.append(meta);
      surface.append(details);

      const progress = document.createElement('div');
      progress.className = 'review-row__progress';
      const label = document.createElement('span');
      const verified = row.verified;
      label.textContent = row.error ? '结果无法读取' : row.total ? `已核验 ${verified} / ${row.total}` : '无疑点';
      progress.append(label);
      if (row.total && !row.error) {
        const bar = document.createElement('progress');
        bar.max = row.total;
        bar.value = verified;
        bar.setAttribute('aria-hidden', 'true');
        progress.append(bar);
      }
      surface.setAttribute('aria-label', ['打开核验：' + row.title, ...Array.from(meta.children, item => item.textContent), label.textContent].join('，'));
      surface.append(progress);

      const fold = window.FoldText ? window.FoldText.create(title, {
        text: row.title,
        splitBy: 'char',
        hinge: 'top',
        foldStyle: 'paper',
        duration: 0.62,
        stagger: 0.035,
        foldAngle: 96,
        ease: 'power3.out',
        creaseShading: 0.45,
        trigger: 'mount',
        hoverRefold: true,
        refoldRadius: 150,
        refoldAngle: 42,
        fontWeight: 700
      }) : null;

      if (fold) folds.push(fold);
      else title.textContent = row.title;
      clip.append(surface, rail);
      item.append(clip);

      const live = document.createElement('span');
      live.className = 'swipe-row__sr';
      live.setAttribute('aria-live', 'polite');
      item.append(live);

      const handle = window.SwipeRow && window.SwipeRow.create(item, {
        actionWidth: 80,
        fullSwipe: false,
        onOpen() {
          if (onOpen) onOpen(row.id);
        },
        onBeforeCommit() {
          return confirmDelete(row);
        },
        onCommit(root) {
          runDelete(row, root);
        },
        announce(text) {
          live.textContent = text;
        }
      });

      if (handle) {
        handle.root = item;
        handles.push(handle);
      }
      return item;
    }

    function render(reviews, activeId) {
      allReviews = Array.isArray(reviews) ? reviews : [];
      activeReviewId = activeId;
      const rows = allReviews.map((review) => ({
        id: review.id,
        title: titleOf(review),
        createdAt: String(review.created_at || review.id || ''),
        createdDate: dateOnly(review.created_at),
        experimentDate: dateOnly(review.experiment_date),
        version: String(review.protocol_version || '').trim() || String(review.protocol_title || '').match(TITLE_VERSION)?.[1] || '',
        error: Boolean(review.error),
        total: Math.max(0, Number(review.total) || 0)
      }));
      rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      for (const row of rows) row.verified = Math.min(row.total, Math.max(0, Number(getProgress?.(row.id)) || 0));
      const visible = pendingOnly ? rows.filter((row) => !row.error && row.verified < row.total) : rows;
      const nextState = JSON.stringify([pendingOnly, activeId, visible]);
      if (renderedState === nextState) return;
      renderedState = nextState;

      destroyRows();
      list.replaceChildren();
      if (!visible.length) {
        const empty = document.createElement('li');
        empty.className = 'review-list__empty';
        empty.textContent = pendingOnly ? '暂无待核验的复盘' : '复盘库暂无记录';
        list.append(empty);
        return;
      }

      for (const row of visible) {
        const item = buildRow(row);
        if (row.id === activeId) item.setAttribute('aria-current', 'true');
        if (row.error) item.classList.add('is-error');
        list.append(item);
      }
    }

    for (const button of filterButtons) {
      button.addEventListener('click', () => {
        const next = button.dataset.reviewFilter === 'pending';
        if (next === pendingOnly) return;
        pendingOnly = next;
        for (const filter of filterButtons) filter.setAttribute('aria-pressed', String(filter === button));
        render(allReviews, activeReviewId);
      });
    }

    return { render };
  }

  window.LabPulseReviewLibrary = { mount };
})();
