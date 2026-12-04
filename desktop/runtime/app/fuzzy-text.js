'use strict';

(() => {
  if (!window.customElements || !window.IntersectionObserver) return;

  // FuzzyText uses a cached text bitmap and shifts each horizontal slice independently.
  const BASE_INTENSITY = 0.18;
  const HOVER_INTENSITY = 0.5;
  const FRAME_INTERVAL = 1000 / 60;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const visible = new Set();
  const active = new Map();

  function animate(host) {
    const label = host.querySelector('span');
    const text = label?.textContent.trim();
    if (!text) return;

    const canvas = document.createElement('canvas');
    const source = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const ink = source.getContext('2d');
    if (!ctx || !ink) return;
    canvas.setAttribute('aria-hidden', 'true');

    const range = Number(host.dataset.fuzzRange) || 30;
    let hovered = false;
    let ratio = 1;
    let offsetX = 0;
    let lastFrame = 0;
    let frame = 0;

    function drawSlices() {
      const amplitude = (hovered ? HOVER_INTENSITY : BASE_INTENSITY) * range * ratio;
      const slice = Math.max(1, Math.round(ratio));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (let y = 0; y < source.height; y += slice) {
        const height = Math.min(slice, source.height - y);
        const shift = Math.round((Math.random() - 0.5) * amplitude);
        ctx.drawImage(source, 0, y, source.width, height, offsetX + shift, y, source.width, height);
      }
    }

    function build() {
      const style = getComputedStyle(label);
      const setFont = () => {
        ink.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        if ('letterSpacing' in ink) ink.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
      };
      ratio = Math.min(window.devicePixelRatio || 1, 2);
      ink.setTransform(1, 0, 0, 1, 0, 0);
      setFont();
      const metrics = ink.measureText(text);
      const left = metrics.actualBoundingBoxLeft ?? 0;
      const right = metrics.actualBoundingBoxRight ?? metrics.width;
      const ascent = metrics.actualBoundingBoxAscent ?? parseFloat(style.fontSize);
      const descent = metrics.actualBoundingBoxDescent ?? 0;
      const padding = 3;
      source.width = Math.ceil((Math.max(metrics.width, left + right) + padding * 2) * ratio);
      source.height = Math.ceil((ascent + descent + padding * 2) * ratio);
      ink.setTransform(ratio, 0, 0, ratio, 0, 0);
      setFont();
      ink.fillStyle = style.color;
      const stroke = parseFloat(style.webkitTextStrokeWidth);
      if (stroke > 0) {
        ink.lineWidth = stroke;
        ink.strokeStyle = style.webkitTextStrokeColor;
        ink.strokeText(text, padding + left, padding + ascent);
      }
      ink.fillText(text, padding + left, padding + ascent);

      offsetX = Math.ceil((range * HOVER_INTENSITY / 2 + 2) * ratio);
      canvas.width = source.width + offsetX * 2;
      canvas.height = source.height;
      canvas.style.inlineSize = `${canvas.width / ratio}px`;
      canvas.style.blockSize = `${canvas.height / ratio}px`;
      drawSlices();
    }

    function tick(now) {
      if (now - lastFrame >= FRAME_INTERVAL - 1) {
        drawSlices();
        lastFrame = now;
      }
      frame = requestAnimationFrame(tick);
    }

    const enter = () => { hovered = true; };
    const leave = () => { hovered = false; };
    host.addEventListener('pointerenter', enter);
    host.addEventListener('pointerleave', leave);
    window.addEventListener('resize', build);
    host.append(canvas);
    build();
    host.classList.add('is-fuzzy');
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      host.removeEventListener('pointerenter', enter);
      host.removeEventListener('pointerleave', leave);
      window.removeEventListener('resize', build);
      host.classList.remove('is-fuzzy');
      canvas.remove();
    };
  }

  function sync(host) {
    if (!visible.has(host) || reducedMotion.matches) {
      active.get(host)?.();
      active.delete(host);
      return;
    }
    if (active.has(host)) return;
    const stop = animate(host);
    if (stop) active.set(host, stop);
  }

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && target.isConnected) visible.add(target);
      else visible.delete(target);
      sync(target);
    }
  });
  reducedMotion.addEventListener('change', () => visible.forEach(sync));

  class FuzzyText extends HTMLElement {
    connectedCallback() {
      observer.observe(this);
    }

    disconnectedCallback() {
      observer.unobserve(this);
      visible.delete(this);
      sync(this);
    }
  }

  customElements.define('labpulse-fuzzy-text', FuzzyText);
})();
