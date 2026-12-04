/* FoldText —— React Bits FoldText 的原生移植：GSAP timeline/ticker → 共享 rAF 循环。 */
(() => {
  'use strict';

  const HINGES = {
    top: { origin: '50% 0%', axis: 'rotateX', sign: -1 },
    bottom: { origin: '50% 100%', axis: 'rotateX', sign: 1 },
    left: { origin: '0% 50%', axis: 'rotateY', sign: 1 },
    right: { origin: '100% 50%', axis: 'rotateY', sign: -1 }
  };

  const SLATS = {
    rotateX: {
      origins: ['50% 25%', '50% 75%'],
      clips: ['inset(-40% -20% 50% -20%)', 'inset(50% -20% -40% -20%)']
    },
    rotateY: {
      origins: ['25% 50%', '75% 50%'],
      clips: ['inset(-40% 50% -40% -20%)', 'inset(-40% -20% -40% 50%)']
    }
  };

  const FOLD_STYLES = ['paper', 'blinds', 'flip'];
  const SLAT_DELAY = 0.24;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  /* GSAP 的 powerN 对应 quad/cubic/quart/quint。 */
  const EASES = {
    linear: (p) => p,
    none: (p) => p,
    'sine.out': (p) => Math.sin((p * Math.PI) / 2),
    'sine.in': (p) => 1 - Math.cos((p * Math.PI) / 2),
    'power1.out': (p) => 1 - (1 - p) ** 2,
    'power1.in': (p) => p ** 2,
    'power2.out': (p) => 1 - (1 - p) ** 3,
    'power2.in': (p) => p ** 3,
    'power3.out': (p) => 1 - (1 - p) ** 4,
    'power3.in': (p) => p ** 4,
    'power4.out': (p) => 1 - (1 - p) ** 5,
    'power4.in': (p) => p ** 5,
    'expo.out': (p) => (p === 1 ? 1 : 1 - 2 ** (-10 * p)),
    'back.out': (p) => {
      const c = 1.70158;
      return 1 + (c + 1) * (p - 1) ** 3 + c * (p - 1) ** 2;
    }
  };

  function easeOf(name, fallback) {
    const key = String(name || '').trim();
    return EASES[key] || EASES[fallback] || EASES.linear;
  }

  /* ---------- 共享帧循环 ---------- */

  const running = new Set();
  let frameId = 0;
  let lastStamp = 0;
  let heartbeat = 0;
  let heartbeatStamp = 0;

  function pump(stamp) {
    frameId = 0;
    const dt = lastStamp ? Math.min(stamp - lastStamp, 64) : 16;
    lastStamp = stamp;
    heartbeatStamp = stamp;
    for (const instance of Array.from(running)) instance.tick(stamp, dt);
    if (running.size) {
      frameId = requestAnimationFrame(pump);
    } else {
      lastStamp = 0;
      stopHeartbeat();
    }
  }

  /* 无帧环境（后台标签、headless、virtual-time）下 rAF 不推进，用定时器兜底。 */
  function stopHeartbeat() {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = 0;
    }
  }

  function startHeartbeat() {
    if (heartbeat) return;
    heartbeat = setInterval(() => {
      if (!running.size) {
        stopHeartbeat();
        lastStamp = 0;
        return;
      }
      if (performance.now() - heartbeatStamp > 120) pump(performance.now());
    }, 60);
  }

  function wake(instance) {
    running.add(instance);
    if (!frameId) frameId = requestAnimationFrame(pump);
    startHeartbeat();
  }

  function sleep(instance) {
    running.delete(instance);
  }

  /* ---------- 共享指针状态（hoverRefold 用） ---------- */

  const pointer = { x: 0, y: 0, inside: false };
  const refolders = new Set();
  let pointerBound = false;

  function bindPointer() {
    if (pointerBound) return;
    pointerBound = true;
    window.addEventListener('pointermove', (event) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.inside = true;
      refolders.forEach((instance) => instance.aim());
    }, { passive: true });
    window.addEventListener('scroll', () => {
      if (pointer.inside) refolders.forEach((instance) => instance.aim());
    }, { passive: true, capture: true });
    document.documentElement.addEventListener('pointerleave', () => {
      pointer.inside = false;
      refolders.forEach((instance) => instance.aim());
    });
  }

  /* ---------- 拆分与错帧 ---------- */

  function delayOf(index, total, step, from) {
    if (!step || total <= 1) return 0;
    let order = index;
    if (from === 'end') order = total - 1 - index;
    else if (from === 'center') order = Math.abs(index - (total - 1) / 2);
    else if (from === 'edges') order = (total - 1) / 2 - Math.abs(index - (total - 1) / 2);
    else if (from === 'random') order = (index * 7 + 3) % total;
    return Math.max(0, order) * step;
  }

  function build(options, startsFolded, reduced) {
    const sr = document.createElement('span');
    sr.className = 'fold-text-sr-only';
    sr.textContent = options.text;

    const visual = document.createElement('span');
    visual.className = 'fold-text-visual';
    visual.setAttribute('aria-hidden', 'true');

    const makePiece = (content, isLine) => {
      const segment = document.createElement('span');
      segment.className = 'fold-text-segment';
      if (isLine) segment.dataset.foldSplit = 'line';

      const piece = document.createElement('span');
      piece.className = 'fold-text-piece';
      piece.dataset.foldHinge = options.hinge;
      piece.dataset.foldStyle = options.foldStyle;

      if (options.foldStyle === 'blinds') {
        const front = document.createElement('span');
        front.className = 'fold-text-slat';
        front.dataset.foldText = content;
        front.textContent = content;

        const back = document.createElement('span');
        back.className = 'fold-text-slat';
        back.dataset.foldSlat = 'b';
        back.dataset.foldText = content;
        back.textContent = content;

        piece.append(front, back);
      } else {
        piece.dataset.foldText = content;
        piece.textContent = content;
      }

      if (startsFolded && !reduced) piece.style.opacity = '0';

      segment.append(piece);
      return segment;
    };

    if (options.splitBy === 'line') {
      options.text.split('\n').forEach((line) => visual.append(makePiece(line || '\u00A0', true)));
    } else {
      options.text.split(/(\s+)/).forEach((part) => {
        if (!part) return;

        if (/^\s+$/.test(part)) {
          part.split('\n').forEach((spaces, index) => {
            if (index > 0) visual.append(document.createElement('br'));
            if (spaces) visual.append(document.createTextNode(spaces));
          });
          return;
        }

        if (options.splitBy === 'word') {
          visual.append(makePiece(part, false));
          return;
        }

        const word = document.createElement('span');
        word.className = 'fold-text-word';
        Array.from(part).forEach((char) => word.append(makePiece(char, false)));
        visual.append(word);
      });
    }

    return { sr, visual };
  }

  /* ---------- 实例 ---------- */

  function create(root, rawOptions) {
    if (!root) return null;

    const source = rawOptions || {};
    const options = {
      text: String(source.text == null ? root.textContent.trim() : source.text),
      splitBy: source.splitBy === 'word' || source.splitBy === 'line' ? source.splitBy : 'char',
      hinge: HINGES[source.hinge] ? source.hinge : 'top',
      foldStyle: FOLD_STYLES.indexOf(source.foldStyle) >= 0 ? source.foldStyle : 'paper',
      duration: Math.max(0.05, Number(source.duration) || 0.65),
      stagger: Math.max(0, Number(source.stagger) || 0),
      staggerFrom: source.staggerFrom || 'start',
      foldAngle: clamp(Number(source.foldAngle) || 92, 0, 180),
      ease: source.ease || 'power3.out',
      creaseShading: clamp(source.creaseShading == null ? 0.55 : Number(source.creaseShading) || 0, 0, 1),
      trigger: ['mount', 'loop', 'hover', 'scroll'].indexOf(source.trigger) >= 0 ? source.trigger : 'mount',
      loopDelay: Math.max(0, source.loopDelay == null ? 1.4 : Number(source.loopDelay) || 0),
      hoverRefold: Boolean(source.hoverRefold),
      refoldRadius: Math.max(1, Number(source.refoldRadius) || 140),
      refoldAngle: clamp(source.refoldAngle == null ? 45 : Number(source.refoldAngle) || 0, 0, 180)
    };

    const reduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const startsFolded = options.trigger !== 'hover';
    const hingeConfig = HINGES[options.hinge];
    const slats = SLATS[hingeConfig.axis];

    root.classList.add('fold-text');
    if (source.className) {
      String(source.className).split(/\s+/).filter(Boolean).forEach((name) => root.classList.add(name));
    }
    if (source.fontSize != null) {
      root.style.setProperty('--fold-text-font-size', typeof source.fontSize === 'number' ? source.fontSize + 'px' : String(source.fontSize));
    }
    if (source.fontWeight != null) root.style.setProperty('--fold-text-font-weight', String(source.fontWeight));
    if (source.color != null) root.style.setProperty('--fold-text-color', String(source.color));
    root.style.setProperty('--fold-perspective', Math.max(120, Number(source.perspective) || 700) + 'px');

    const built = build(options, startsFolded, reduced);
    root.replaceChildren(built.sr, built.visual);

    const axis = hingeConfig.axis;
    const sign = hingeConfig.sign;
    const angle = reduced ? 0 : options.foldStyle === 'flip' ? 180 : options.foldAngle;
    const crease = reduced ? 0 : options.creaseShading;
    const refold = options.hoverRefold && !reduced ? options.refoldAngle : 0;
    const lift = options.foldStyle === 'flip' && !reduced ? 0.45 : 0;
    const unfoldEase = easeOf(reduced ? 'power1.out' : options.ease, 'power3.out');
    const foldEase = easeOf(reduced ? 'power1.in' : 'power2.in', 'power2.in');
    const unfoldDuration = reduced ? Math.min(options.duration, 0.22) : options.duration;
    const loopMode = options.trigger === 'loop';

    const elements = Array.from(built.visual.querySelectorAll('.fold-text-piece'));

    const pieces = elements.map((element) => {
      const parts = options.foldStyle === 'blinds' ? Array.from(element.children) : [element];
      if (options.foldStyle === 'blinds') {
        element.style.opacity = '1';
        parts.forEach((part, index) => {
          part.style.transformOrigin = slats.origins[index % slats.origins.length];
          if (index > 0) part.style.clipPath = slats.clips[index % slats.clips.length];
        });
      } else {
        element.style.transformOrigin = options.foldStyle === 'flip' ? '50% 50%' : hingeConfig.origin;
        element.style.backfaceVisibility = options.foldStyle === 'flip' ? 'visible' : '';
      }
      return { element, parts, t: startsFolded ? 0 : 1, f: 0, r: 0, aim: 0, delay: 0 };
    });

    pieces.forEach((piece, index) => {
      piece.delay = delayOf(index, pieces.length, options.stagger, options.staggerFrom);
    });

    const shade = (progress, tilt) => String(crease * clamp(1 - progress + tilt / 90, 0, 1));

    function render() {
      for (let i = 0; i < pieces.length; i += 1) {
        const piece = pieces[i];
        const tilt = piece.r * refold;

        if (options.foldStyle === 'blinds') {
          let resting = tilt < 0.05;
          for (let s = 0; s < piece.parts.length; s += 1) {
            const part = piece.parts[s];
            const offset = s * SLAT_DELAY;
            const open = unfoldEase(clamp((piece.t - offset) / (1 - SLAT_DELAY), 0, 1));
            const close = foldEase(clamp((piece.f - offset) / (1 - SLAT_DELAY), 0, 1));
            const progress = open * (1 - close);
            if (Math.abs(1 - progress) > 0.002) resting = false;
            part.style.transform = axis + '(' + (sign * ((1 - progress) * angle + tilt)) + 'deg)';
            part.style.opacity = String(clamp(progress, 0, 1));
            part.style.setProperty('--fold-crease', shade(progress, tilt));
          }
          if (piece.parts[0]) piece.parts[0].style.clipPath = resting ? 'none' : slats.clips[0];
          if (piece.parts[1]) piece.parts[1].style.visibility = resting ? 'hidden' : 'visible';
          continue;
        }

        const progress = unfoldEase(piece.t) * (1 - foldEase(piece.f));
        const rise = lift * Math.sin(Math.PI * clamp(progress, 0, 1));
        const turn = axis + '(' + (sign * ((1 - progress) * angle + tilt)) + 'deg)';
        piece.element.style.transform = rise > 0.001 ? 'translateZ(' + rise + 'em) ' + turn : turn;
        piece.element.style.opacity = String(clamp(progress, 0, 1));
        piece.element.style.setProperty('--fold-crease', shade(progress, tilt));
      }
    }

    let state = 'idle';          // idle | unfold | wait | fold | restart
    let unfoldAt = 0;
    let foldAt = 0;
    let waitUntil = 0;

    function tick(stamp, dt) {
      const seconds = dt / 1000;
      let alive = false;

      if (state === 'unfold') {
        const elapsed = (stamp - unfoldAt) / 1000;
        let done = true;
        for (let i = 0; i < pieces.length; i += 1) {
          const piece = pieces[i];
          const local = clamp((elapsed - piece.delay) / unfoldDuration, 0, 1);
          piece.t = local;
          if (local < 1) done = false;
        }
        alive = true;
        if (done) {
          if (loopMode) {
            state = 'wait';
            waitUntil = stamp + options.loopDelay * 1000;
          } else {
            state = 'idle';
            alive = false;
          }
        }
      } else if (state === 'wait') {
        alive = true;
        if (stamp >= waitUntil) {
          state = 'fold';
          foldAt = stamp;
        }
      } else if (state === 'fold') {
        const elapsed = (stamp - foldAt) / 1000;
        const foldDuration = unfoldDuration * 0.75;
        let done = true;
        for (let i = 0; i < pieces.length; i += 1) {
          const piece = pieces[i];
          const local = clamp((elapsed - piece.delay) / foldDuration, 0, 1);
          piece.f = local;
          if (local < 1) done = false;
        }
        alive = true;
        if (done) {
          state = 'restart';
          waitUntil = stamp + 350;
        }
      } else if (state === 'restart') {
        alive = true;
        if (stamp >= waitUntil) {
          pieces.forEach((piece) => { piece.t = 0; piece.f = 0; });
          state = 'unfold';
          unfoldAt = stamp;
        }
      }

      if (refold > 0) {
        for (let i = 0; i < pieces.length; i += 1) {
          const piece = pieces[i];
          if (piece.r !== piece.aim) {
            const rate = piece.aim > piece.r ? 14 : 6;
            piece.r += (piece.aim - piece.r) * (1 - Math.exp(-rate * seconds));
            if (Math.abs(piece.aim - piece.r) < 0.001) piece.r = piece.aim;
            alive = true;
          }
        }
      }

      render();
      if (!alive) sleep(api);
    }

    let centers = null;
    let measured = null;

    function measure(box) {
      centers = pieces.map((piece) => {
        const rect = piece.element.parentElement.getBoundingClientRect();
        return { x: rect.left - box.left + rect.width / 2, y: rect.top - box.top + rect.height / 2 };
      });
      measured = { w: box.width, h: box.height };
    }

    function aim() {
      if (!refold) return;
      const box = root.getBoundingClientRect();
      if (!box.width || !box.height) return;

      const radius = options.refoldRadius;
      const near = pointer.inside
        && pointer.x > box.left - radius
        && pointer.x < box.right + radius
        && pointer.y > box.top - radius
        && pointer.y < box.bottom + radius;

      if (near && (!centers || Math.abs(box.width - measured.w) + Math.abs(box.height - measured.h) > 1)) {
        measure(box);
      }

      let changed = false;
      for (let i = 0; i < pieces.length; i += 1) {
        const piece = pieces[i];
        let value = 0;
        if (near && centers) {
          const center = centers[i];
          const distance = Math.hypot(
            box.left + center.x - pointer.x,
            box.top + center.y - pointer.y
          ) / radius;
          if (distance < 1) value = 1 - distance * distance * (3 - 2 * distance);
        }
        if (value !== piece.aim) {
          piece.aim = value;
          changed = true;
        }
      }

      if (changed) wake(api);
    }

    function play() {
      if (!pieces.length) return;
      if (reduced) {
        pieces.forEach((piece) => { piece.t = 1; piece.f = 0; });
        render();
        return;
      }
      pieces.forEach((piece) => { piece.t = 0; piece.f = 0; });
      state = 'unfold';
      unfoldAt = performance.now();
      wake(api);

      /* 兜底：拿不到帧时（后台标签、节流环境）也不能让文字一直隐形。 */
      clearTimeout(fallbackTimer);
      if (!loopMode) {
        let lastDelay = 0;
        pieces.forEach((piece) => { lastDelay = Math.max(lastDelay, piece.delay); });
        fallbackTimer = setTimeout(() => {
          if (state !== 'unfold') return;
          pieces.forEach((piece) => { piece.t = 1; piece.f = 0; });
          state = 'idle';
          render();
          sleep(api);
        }, (unfoldDuration + lastDelay + 0.3) * 1000);
      }
    }

    let fallbackTimer = 0;

    const api = { root, replay: play, destroy, aim, tick, render, refresh: () => { centers = null; } };

    function destroy() {
      clearTimeout(fallbackTimer);
      sleep(api);
      refolders.delete(api);
      if (observer) observer.disconnect();
      root.removeEventListener('mouseenter', play);
      root.classList.remove('fold-text');
      root.removeAttribute('style');
      root.replaceChildren();
    }

    let observer = null;

    if (refold) {
      bindPointer();
      refolders.add(api);
      observer = typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => { centers = null; })
        : null;
      if (observer) observer.observe(root);
    }

    if (options.trigger === 'mount' || loopMode) {
      play();
    } else if (options.trigger === 'hover') {
      render();
      root.addEventListener('mouseenter', play);
    } else if (options.trigger === 'scroll') {
      render();
      if (typeof IntersectionObserver === 'function') {
        const gate = new IntersectionObserver((entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            gate.disconnect();
            play();
          }
        }, { threshold: 0.15 });
        gate.observe(root);
        observer = observer || gate;
        const outerDestroy = destroy;
        api.destroy = () => { gate.disconnect(); outerDestroy(); };
      } else {
        play();
      }
    }

    return api;
  }

  window.FoldText = { create };
})();
