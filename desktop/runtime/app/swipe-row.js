(() => {
  'use strict';

  const DRAG_THRESHOLD = 7;
  const VELOCITY_WINDOW = 100;
  const MAX_OVERSHOOT = 14;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const rubber = (extra, distance, resistance) =>
    (extra * distance * resistance) / (distance + resistance * extra);

  function velocityOf(samples, now) {
    const last = samples[samples.length - 1];
    if (now - last.time > VELOCITY_WINDOW) return 0;
    const first = samples.find((sample) => last.time - sample.time <= VELOCITY_WINDOW);
    return ((last.reveal - first.reveal) / Math.max(1, last.time - first.time)) * 1000;
  }

  function create(root, options = {}) {
    const surface = root.querySelector('.swipe-row__surface');
    const rail = root.querySelector('.swipe-row__rail');
    const actions = Array.from(rail?.querySelectorAll('.swipe-row__action') || []);
    const commitAction = rail?.querySelector('[data-swipe-commit]');
    if (!surface) return null;

    const buttonWidth = Math.max(56, Number(options.actionWidth) || 88);
    const actionWidth = buttonWidth * Math.max(1, actions.length);
    const resistance = clamp(options.resistance ?? 0.55, 0.05, 1);
    const commitAt = clamp(options.commitAt ?? 0.6, 0.2, 1);
    const fullSwipe = options.fullSwipe !== false;
    const announce = options.announce || (() => {});
    const events = new AbortController();
    const listenerOptions = { signal: events.signal };

    let width = root.clientWidth || 360;
    let exposed = 0;
    let open = false;
    let grip = null;
    let phase = 'idle';
    let suppressClick = false;
    let settleFrame = 0;
    let clickTimer = 0;
    let collapseTimer = 0;
    let commitTimer = 0;

    const observer = 'ResizeObserver' in window ? new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) width = entry.contentRect.width;
    }) : null;
    observer?.observe(root);
    root.style.setProperty('--swipe-action-width', buttonWidth + 'px');

    function commitPoint() {
      return Math.max(commitAt * width, actionWidth * 1.5);
    }

    function canCommit() {
      return fullSwipe && Boolean(commitAction) && commitPoint() <= width;
    }

    function revealFor(raw) {
      if (raw <= actionWidth) return Math.max(0, raw);
      if (!canCommit()) return actionWidth + rubber(raw - actionWidth, MAX_OVERSHOOT, resistance);
      const limit = commitPoint();
      const knee = actionWidth + (limit - actionWidth) / resistance;
      return raw <= knee
        ? actionWidth + resistance * (raw - actionWidth)
        : limit + rubber(raw - knee, width, resistance);
    }

    function paint(value) {
      exposed = clamp(value, 0, width);
      root.style.setProperty('--swipe-reveal', exposed.toFixed(2) + 'px');
      root.style.setProperty('--swipe-progress', clamp(exposed / actionWidth, 0, 1).toFixed(3));
    }

    function stopSettling() {
      window.cancelAnimationFrame(settleFrame);
      settleFrame = 0;
    }

    function animateTo(target, duration) {
      stopSettling();
      const start = exposed;
      if (motion.matches || Math.abs(target - start) < 0.5) {
        paint(target);
        return;
      }
      const started = performance.now();
      function frame(now) {
        const progress = clamp((now - started) / duration, 0, 1);
        const eased = 1 - (1 - progress) ** 3;
        paint(start + (target - start) * eased);
        settleFrame = progress < 1 ? window.requestAnimationFrame(frame) : 0;
      }
      settleFrame = window.requestAnimationFrame(frame);
    }

    function setOpen(next) {
      if (!next && rail?.contains(document.activeElement)) surface.focus({ preventScroll: true });
      open = next;
      root.classList.toggle('is-open', next);
      if (actions.length) {
        surface.setAttribute('aria-expanded', String(next));
        for (const action of actions) action.tabIndex = next ? 0 : -1;
        rail.inert = !next;
      }
    }

    function settleTo(target, velocity = 0) {
      const distance = Math.abs(target - exposed);
      const duration = clamp(165 + distance * 0.95 - Math.abs(velocity) * 0.04, 145, 245);
      setOpen(target > 0);
      animateTo(target, duration);
    }

    function setPhase(next) {
      phase = next;
      if (next === 'idle') root.removeAttribute('data-phase');
      else root.dataset.phase = next;
    }

    function reset() {
      window.clearTimeout(collapseTimer);
      window.clearTimeout(commitTimer);
      setPhase('idle');
      settleTo(0);
    }

    function finishCommit() {
      if (phase !== 'committing' && phase !== 'collapsing') return;
      setPhase('done');
      options.onCommit?.(root);
    }

    function requestCommit() {
      if (!commitAction || phase !== 'idle') return;
      if (options.onBeforeCommit?.() === false) {
        settleTo(0);
        return;
      }

      setPhase('committing');
      setOpen(false);
      announce('正在删除');
      animateTo(width, 180);
      collapseTimer = window.setTimeout(() => setPhase('collapsing'), motion.matches ? 0 : 180);
      commitTimer = window.setTimeout(finishCommit, motion.matches ? 20 : 380);
    }

    function closeNow() {
      settleTo(0);
      announce('已收起');
    }

    function onMove(event) {
      const gesture = grip;
      if (!gesture || gesture.id !== event.pointerId) return;
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;

      if (!gesture.axis) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_THRESHOLD) return;
        gesture.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
        if (gesture.axis === 'x') {
          stopSettling();
          gesture.start = exposed;
          root.setAttribute('data-dragging', '');
          try { surface.setPointerCapture(event.pointerId); } catch {}
        }
      }
      if (gesture.axis !== 'x') return;

      paint(revealFor(gesture.start - dx));
      gesture.samples.push({ time: performance.now(), reveal: exposed });
      if (gesture.samples.length > 10) gesture.samples.shift();
    }

    function detachPointer() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    }

    function onUp(event) {
      const gesture = grip;
      if (!gesture || gesture.id !== event.pointerId) return;
      grip = null;
      detachPointer();
      if (!gesture.axis) return;
      suppressClick = true;
      window.clearTimeout(clickTimer);
      clickTimer = window.setTimeout(() => { suppressClick = false; }, 0);
      if (gesture.axis !== 'x') return;

      root.removeAttribute('data-dragging');
      try { surface.releasePointerCapture(event.pointerId); } catch {}
      if (event.type === 'pointercancel') {
        settleTo(open ? actionWidth : 0);
        return;
      }

      if (canCommit() && exposed >= commitPoint()) {
        requestCommit();
        return;
      }
      const velocity = velocityOf(gesture.samples, performance.now());
      const projected = exposed + clamp(velocity * 0.065, -actionWidth * 0.26, actionWidth * 0.26);
      settleTo(projected >= actionWidth / 2 ? actionWidth : 0, velocity);
    }

    function onDown(event) {
      if (!actions.length || phase !== 'idle' || grip || (event.pointerType === 'mouse' && event.button !== 0)) return;
      grip = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        axis: null,
        start: exposed,
        samples: [{ time: performance.now(), reveal: exposed }],
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    }

    surface.addEventListener('pointerdown', onDown, listenerOptions);
    surface.addEventListener('click', (event) => {
      if (suppressClick) {
        event.preventDefault();
        suppressClick = false;
        return;
      }
      if (phase !== 'idle') return;
      if (open) closeNow();
      else options.onOpen?.(event);
    }, listenerOptions);

    commitAction?.addEventListener('click', requestCommit, listenerOptions);

    root.addEventListener('keydown', (event) => {
      if (phase !== 'idle') return;
      if (open && (event.key === 'ArrowRight' || event.key === 'Escape')) {
        event.preventDefault();
        closeNow();
        return;
      }
      if (event.target !== surface) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (open) closeNow();
        else options.onOpen?.(event);
      } else if (event.key === 'ArrowLeft' && actions.length) {
        event.preventDefault();
        settleTo(actionWidth);
        actions[0].focus({ preventScroll: true });
        announce('已显示复盘操作，右滑或按 Escape 收起');
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && open) {
        event.preventDefault();
        requestCommit();
      }
    }, listenerOptions);

    root.addEventListener('focusout', (event) => {
      if (open && !grip && !root.contains(event.relatedTarget)) settleTo(0);
    }, listenerOptions);

    paint(0);
    setOpen(false);

    return {
      destroy() {
        events.abort();
        observer?.disconnect();
        stopSettling();
        window.clearTimeout(clickTimer);
        window.clearTimeout(collapseTimer);
        window.clearTimeout(commitTimer);
        detachPointer();
        // A confirmed deletion still runs if the library refresh replaces this row.
        finishCommit();
      },
      reset,
    };
  }

  window.SwipeRow = { create };
})();
