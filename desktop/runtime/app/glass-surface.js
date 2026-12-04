'use strict';

/**
 * GlassSurface —— React Bits 组件（JavaScript + CSS 变体）的框架无关移植版。
 *
 * 原组件通过 SVG 位移滤镜（feImage + feDisplacementMap + RGB 通道错位）让面板边缘
 * 出现玻璃折射，并在不支持 backdrop-filter: url() 的浏览器里退回模糊玻璃。
 * LabPulse 是零依赖原生页面，所以这里只保留与矩形/圆角面板相关的那条路径：
 * 生成圆角矩形位移贴图、注入 filter、按容器尺寸重建，外观层交给 CSS。
 *
 * 用法：
 *   const glass = GlassSurface.enhance(panel, { borderRadius: 18, renderer: 'auto' });
 *   glass.update({ blur: 8 });
 *   glass.destroy();
 *
 * renderer：
 *   'auto'     支持 backdrop-filter 引用 SVG 滤镜时走折射，否则走模糊玻璃。
 *   'svg'      强制注入折射滤镜。
 *   'fallback' 只用 CSS 模糊玻璃（性能最稳，视觉效果与组件在 Safari/Firefox 下一致）。
 */

(function (global) {
  const DEFAULTS = {
    borderRadius: 18,
    borderWidth: 0.07,
    brightness: 50,
    opacity: 0.93,
    blur: 11,
    displace: 0,
    backgroundOpacity: 0.04,
    saturation: 1.15,
    distortionScale: -180,
    redOffset: 0,
    greenOffset: 10,
    blueOffset: 20,
    xChannel: 'R',
    yChannel: 'G',
    mixBlendMode: 'difference',
    renderer: 'auto',
  };

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const XLINK_NS = 'http://www.w3.org/1999/xlink';

  let sequence = 0;
  const makeId = () => `gs${++sequence}${Math.random().toString(36).slice(2, 7)}`;

  const supportsBackdropUrl = () => {
    if (typeof window === 'undefined' || !window.CSS?.supports) return false;
    return (
      window.CSS.supports('backdrop-filter', 'url(#glass-probe)') ||
      window.CSS.supports('-webkit-backdrop-filter', 'url(#glass-probe)')
    );
  };

  /**
   * 生成组件的位移贴图：外圈是红/蓝渐变的圆角矩形，内圈是模糊后的亮度块，
   * feDisplacementMap 用 R/G 通道读取它，得到只有边缘发生偏移的折射。
   */
  const buildMap = (element, options) => {
    const rect = element.getBoundingClientRect();
    const actualWidth = Math.max(1, rect.width || element.offsetWidth || 400);
    const actualHeight = Math.max(1, rect.height || element.offsetHeight || 200);
    const edgeSize = Math.min(actualWidth, actualHeight) * (options.borderWidth * 0.5);
    const uid = options.uid;
    const redGradId = `red-grad-${uid}`;
    const blueGradId = `blue-grad-${uid}`;
    const softId = `soft-${uid}`;

    const content = `
      <svg width="${actualWidth}" height="${actualHeight}" viewBox="0 0 ${actualWidth} ${actualHeight}" xmlns="${SVG_NS}">
        <defs>
          <linearGradient id="${redGradId}" x1="100%" y1="0%" x2="0%" y2="0%">
            <stop offset="0%" stop-color="#0000"/>
            <stop offset="100%" stop-color="red"/>
          </linearGradient>
          <linearGradient id="${blueGradId}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#0000"/>
            <stop offset="100%" stop-color="blue"/>
          </linearGradient>
          <filter id="${softId}" filterUnits="userSpaceOnUse" x="0" y="0" width="${actualWidth}" height="${actualHeight}" color-interpolation-filters="sRGB">
            <feGaussianBlur stdDeviation="${options.blur}" />
          </filter>
        </defs>
        <rect x="0" y="0" width="${actualWidth}" height="${actualHeight}" fill="black"></rect>
        <rect x="0" y="0" width="${actualWidth}" height="${actualHeight}" rx="${options.borderRadius}" fill="url(#${redGradId})" />
        <rect x="0" y="0" width="${actualWidth}" height="${actualHeight}" rx="${options.borderRadius}" fill="url(#${blueGradId})" style="mix-blend-mode: ${options.mixBlendMode}" />
        <rect x="${edgeSize}" y="${edgeSize}" width="${actualWidth - edgeSize * 2}" height="${actualHeight - edgeSize * 2}" rx="${options.borderRadius}" fill="hsl(0 0% ${options.brightness}% / ${options.opacity})" filter="url(#${softId})" />
      </svg>
    `;

    return `data:image/svg+xml,${encodeURIComponent(content)}`;
  };

  const injectFilter = (options) => {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'glass-surface__filter');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = `
      <defs>
        <filter id="${options.filterId}" color-interpolation-filters="sRGB" x="0%" y="0%" width="100%" height="100%">
          <feImage x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="map" />

          <feDisplacementMap in="SourceGraphic" in2="map" result="dispRed"
            scale="${options.distortionScale + options.redOffset}"
            xChannelSelector="${options.xChannel}" yChannelSelector="${options.yChannel}" />
          <feColorMatrix in="dispRed" type="matrix"
            values="1 0 0 0 0
                    0 0 0 0 0
                    0 0 0 0 0
                    0 0 0 1 0" result="red" />

          <feDisplacementMap in="SourceGraphic" in2="map" result="dispGreen"
            scale="${options.distortionScale + options.greenOffset}"
            xChannelSelector="${options.xChannel}" yChannelSelector="${options.yChannel}" />
          <feColorMatrix in="dispGreen" type="matrix"
            values="0 0 0 0 0
                    0 1 0 0 0
                    0 0 0 0 0
                    0 0 0 1 0" result="green" />

          <feDisplacementMap in="SourceGraphic" in2="map" result="dispBlue"
            scale="${options.distortionScale + options.blueOffset}"
            xChannelSelector="${options.xChannel}" yChannelSelector="${options.yChannel}" />
          <feColorMatrix in="dispBlue" type="matrix"
            values="0 0 0 0 0
                    0 0 0 0 0
                    0 0 1 0 0
                    0 0 0 1 0" result="blue" />

          <feBlend in="red" in2="green" mode="screen" result="rg" />
          <feBlend in="rg" in2="blue" mode="screen" result="output" />
          <feGaussianBlur in="output" stdDeviation="${Math.max(0, options.displace)}" />
        </filter>
      </defs>
    `;
    return svg;
  };

  const enhance = (element, options) => {
    if (!element) return null;
    if (element.__glassSurface) return element.__glassSurface;

    const config = Object.assign({}, DEFAULTS, options);
    config.uid = makeId();
    config.filterId = `glass-filter-${config.uid}`;

    element.classList.add('glass-surface');
    element.style.setProperty('--glass-frost', String(config.backgroundOpacity));
    element.style.setProperty('--glass-saturation', String(config.saturation));
    element.style.setProperty('--glass-blur', `${config.blur}px`);
    element.style.setProperty('--glass-radius', `${config.borderRadius}px`);

    const mode =
      config.renderer !== 'fallback' && (config.renderer === 'svg' || supportsBackdropUrl()) ? 'svg' : 'fallback';
    element.classList.add(`glass-surface--${mode}`);

    let filterSvg = null;
    let feImage = null;
    let observer = null;
    let timer = 0;

    const paint = () => {
      if (mode !== 'svg' || !feImage) return;
      const url = buildMap(element, config);
      feImage.setAttribute('href', url);
      feImage.setAttributeNS(XLINK_NS, 'xlink:href', url);
    };

    if (mode === 'svg') {
      filterSvg = injectFilter(config);
      element.appendChild(filterSvg);
      feImage = filterSvg.querySelector('feImage');
      element.style.setProperty('--filter-id', `url(#${config.filterId})`);
      paint();
    }

    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(paint, 120);
      });
      observer.observe(element);
    }

    const api = {
      element,
      mode,
      update(next) {
        Object.assign(config, next || {});
        element.style.setProperty('--glass-frost', String(config.backgroundOpacity));
        element.style.setProperty('--glass-saturation', String(config.saturation));
    element.style.setProperty('--glass-blur', `${config.blur}px`);
        element.style.setProperty('--glass-radius', `${config.borderRadius}px`);
        element.style.borderRadius = `${config.borderRadius}px`;
        if (filterSvg) {
          const maps = filterSvg.querySelectorAll('feDisplacementMap');
          const scales = [
            config.distortionScale + config.redOffset,
            config.distortionScale + config.greenOffset,
            config.distortionScale + config.blueOffset,
          ];
          maps.forEach((node, i) => {
            if (scales[i] === undefined) return;
            node.setAttribute('scale', String(scales[i]));
            node.setAttribute('xChannelSelector', config.xChannel);
            node.setAttribute('yChannelSelector', config.yChannel);
          });
        }
        paint();
      },
      destroy() {
        clearTimeout(timer);
        observer?.disconnect();
        filterSvg?.remove();
        element.classList.remove('glass-surface', 'glass-surface--svg', 'glass-surface--fallback');
        element.style.removeProperty('--filter-id');
        element.style.removeProperty('--glass-frost');
        element.style.removeProperty('--glass-saturation');
        element.style.removeProperty('--glass-blur');
        element.style.removeProperty('--glass-radius');
        delete element.__glassSurface;
      },
    };

    element.__glassSurface = api;
    return api;
  };

  global.GlassSurface = { enhance, defaults: DEFAULTS };
})(window);
