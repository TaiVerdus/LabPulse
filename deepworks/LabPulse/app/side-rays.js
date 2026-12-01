/**
 * SideRays - 侧光背景的原生实现（WebGL 片元着色器，无依赖）。
 *
 * 从画面某个角发散出若干条柔和光柱：冷暖两色渐变、亮度缓慢呼吸、
 * 整体随指针做轻微视差。
 *
 * 为什么用 shader 而不是 canvas 2D：光柱的横截面必须是一条连续的衰减
 * 曲线（高斯）。用多个扇形叠加去逼近，层与层之间一定留下可辨认的硬边，
 * 在半透明玻璃面板后面会变成一道道光栅。逐像素计算则天然平滑。
 *
 * 参数语义与原组件一致：
 *   rayColor1 / rayColor2  光束两端颜色，按光束索引线性插值
 *   origin                 光源所在角：top-left | top-right | bottom-left | bottom-right | top | bottom | left | right
 *   speed                  动画速率，1 左右为缓慢
 *   intensity              总亮度乘子
 *   spread                 扇形张角，0~1
 *   density                光束数量（最多 8）
 *   followMouse            是否跟随指针
 *   sharpness              0 柔和漫射，1 光束分明
 *   glow                   0~1，外圈散射光晕强度
 *   mouseInfluence         指针影响强度
 */
(() => {
  'use strict';

  // 归一化坐标，0,0 在屏幕左上；允许落在画布外，让光从角落"渗"进来
  const ORIGINS = {
    'top-left': { x: -0.10, y: -0.14 },
    'top-right': { x: 1.10, y: -0.14 },
    'bottom-left': { x: -0.10, y: 1.14 },
    'bottom-right': { x: 1.10, y: 1.14 },
    top: { x: 0.5, y: -0.16 },
    bottom: { x: 0.5, y: 1.16 },
    left: { x: -0.14, y: 0.5 },
    right: { x: 1.14, y: 0.5 }
  };

  const BASE = {
    rayColor1: '#f9df4f',
    rayColor2: '#96c8ff',
    origin: 'top-left',
    speed: 1,
    intensity: 1,
    spread: 0.85,
    density: 4,
    followMouse: true,
    sharpness: 0.42,
    glow: 0.85,
    mouseInfluence: 0.5
  };

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function hexToRgb(input) {
    let hex = String(input || '').trim().replace('#', '');
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    const int = parseInt(hex.slice(0, 6), 16);
    if (Number.isNaN(int)) return [1, 1, 1];
    return [((int >> 16) & 255) / 255, ((int >> 8) & 255) / 255, (int & 255) / 255];
  }

  const VERT = [
    'attribute vec2 aPos;',
    'void main() { gl_Position = vec4(aPos, 0.0, 1.0); }'
  ].join('\n');

  const FRAG = [
    'precision highp float;',
    '',
    'uniform vec2  uRes;',
    'uniform float uTime;',
    'uniform vec3  uWarm;',
    'uniform vec3  uCool;',
    'uniform vec2  uOrigin;',
    'uniform float uAspect;',
    'uniform float uIntensity;',
    'uniform float uSpread;',
    'uniform float uSharp;',
    'uniform float uGlow;',
    'uniform float uCount;',
    'uniform float uBaseAngle;',
    'uniform float uMouseAngle;',
    '',
    'const float PI = 3.14159265359;',
    '',
    'float hash(float n) {',
    '  return fract(sin(n * 127.1) * 43758.5453123);',
    '}',
    '',
    'float vnoise(float x) {',
    '  float i = floor(x);',
    '  float f = fract(x);',
    '  f = f * f * (3.0 - 2.0 * f);',
    '  return mix(hash(i), hash(i + 1.0), f);',
    '}',
    '',
    'void main() {',
    '  vec2 uv = gl_FragCoord.xy / uRes;',
    '  vec2 sp = vec2(uv.x, 1.0 - uv.y);',          // 0,0 = 左上
    '  vec2 p = (sp - uOrigin) * vec2(uAspect, 1.0);',
    '  float dist = length(p);',
    '  float ang = atan(p.y, p.x);',
    '  float da0 = ang - uBaseAngle - uMouseAngle;',
    '',
    '  float spacing = uSpread / max(uCount, 1.0);',
    '  float sigma = spacing * mix(0.19, 0.07, uSharp);',
    '',
    '  vec3 col = vec3(0.0);',
    '',
    '  for (int i = 0; i < 8; i++) {',
    '    if (float(i) >= uCount) break;',
    '    float t = uCount <= 1.0 ? 0.5 : float(i) / (uCount - 1.0);',
    '    float ph = float(i) * 1.63 + 0.4;',
    '',
    // 每束用各自相位的低频噪声缓慢摆动，避免整排光束同步呼吸
    '    float sway = (vnoise(uTime * 0.20 + ph) - 0.5) * 0.085',
    '               + sin(uTime * 0.37 + ph) * 0.012;',
    '    float center = (t - 0.5) * uSpread + sway;',
    '    float da = da0 - center;',
    '',
    // 光束向外发散：越远越宽，边缘因此更柔
    '    float widen = mix(1.0, 1.32, clamp(dist * 0.50, 0.0, 1.0));',
    '    float w = sigma * widen * (0.9 + 0.5 * vnoise(float(i) * 3.7 + 1.3));',
    '    float g = exp(-(da * da) / (2.0 * w * w));',
    '',
    '    float breath = 0.70 + 0.30 * vnoise(uTime * 0.26 + ph * 2.1);',
    '    float edge = 0.54 + 0.46 * cos((t - 0.5) * PI);',
    '',
    // 沿距离的极轻微疏密，像空气里不均匀的散射，不是噪点
    '    float filament = 0.94 + 0.06 * vnoise(float(i) * 5.1 + dist * 2.4 - uTime * 0.15);',
    '',
    // 冷暖分束而不是线性混色：黄蓝在中间混合只会得到灰白，
    // 用一段快速过渡让光束各自保有纯色，视觉上像穿过不同介质的散射光
    '    float k = smoothstep(0.34, 0.66, t);',
    '    vec3 tint = mix(uWarm, uCool, k);',
    '    float weight = mix(0.82, 1.0, k);',
    '    col += tint * g * breath * edge * filament * weight;',
    '  }',
    '',
    // 距离衰减：靠近光源亮，远端散尽；顶点处压一下，免得出现硬亮斑
    '  float fade = exp(-dist * 1.85) * smoothstep(0.0, 0.12, dist);',
    '  col *= fade * uIntensity;',
    '',
    // 空气中的整体散射
    '  float halo = exp(-dist * 3.0) * uGlow * 0.10;',
    '  col += mix(uWarm, uCool, 0.4) * halo * uIntensity;',
    '',
    // 极细的抖动，破掉大面积平滑渐变在 8bit 上的色带
    '  float grain = (hash(gl_FragCoord.x * 0.7 + gl_FragCoord.y * 131.3) - 0.5) * 0.010;',
    '  col = max(col + grain, 0.0);',
    '',
    '  gl_FragColor = vec4(min(col, vec3(1.0)), 1.0);',
    '}'
  ].join('\n');

  function compile(gl, type, src) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function create(host, options) {
    if (!host) return null;

    const opts = Object.assign({}, BASE, options || {});
    const origin = ORIGINS[opts.origin] || ORIGINS['top-left'];
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

    const gl = host.getContext('webgl', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'low-power'
    });

    // 没有 WebGL 就整层隐藏：页面退回 body 自身的径向渐变，功能不受影响
    if (!gl) {
      host.style.display = 'none';
      return null;
    }

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) {
      host.style.display = 'none';
      return null;
    }

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      host.style.display = 'none';
      return null;
    }
    gl.useProgram(program);

    // 一个覆盖全屏的三角形，省掉 index buffer
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const u = {
      res: gl.getUniformLocation(program, 'uRes'),
      time: gl.getUniformLocation(program, 'uTime'),
      warm: gl.getUniformLocation(program, 'uWarm'),
      cool: gl.getUniformLocation(program, 'uCool'),
      origin: gl.getUniformLocation(program, 'uOrigin'),
      aspect: gl.getUniformLocation(program, 'uAspect'),
      intensity: gl.getUniformLocation(program, 'uIntensity'),
      spread: gl.getUniformLocation(program, 'uSpread'),
      sharp: gl.getUniformLocation(program, 'uSharp'),
      glow: gl.getUniformLocation(program, 'uGlow'),
      count: gl.getUniformLocation(program, 'uCount'),
      baseAngle: gl.getUniformLocation(program, 'uBaseAngle'),
      mouseAngle: gl.getUniformLocation(program, 'uMouseAngle')
    };

    const state = {
      w: 1,
      h: 1,
      aspect: 1,
      baseAngle: 0,
      time: 0,
      pointer: { x: 0, y: 0 },
      eased: { x: 0, y: 0 }
    };

    let frame = 0;
    let previous = null;

    function computeBaseAngle() {
      // 指向画布中心的方向，作为扇形的中轴线（已做宽高比修正）
      const cx = 0.5;
      const cy = 0.5;
      const dx = (cx - origin.x) * state.aspect;
      const dy = cy - origin.y;
      state.baseAngle = Math.atan2(dy, dx);
    }

    function build() {
      state.w = Math.max(1, host.clientWidth || window.innerWidth);
      state.h = Math.max(1, host.clientHeight || window.innerHeight);
      state.aspect = state.w / state.h;

      const ratio = clamp(window.devicePixelRatio || 1, 1, 1.5);
      host.width = Math.round(state.w * ratio);
      host.height = Math.round(state.h * ratio);
      gl.viewport(0, 0, host.width, host.height);

      computeBaseAngle();

      const warm = hexToRgb(opts.rayColor1);
      const cool = hexToRgb(opts.rayColor2);

      gl.uniform2f(u.res, host.width, host.height);
      gl.uniform1f(u.aspect, state.aspect);
      gl.uniform3f(u.warm, warm[0], warm[1], warm[2]);
      gl.uniform3f(u.cool, cool[0], cool[1], cool[2]);
      gl.uniform1f(u.intensity, clamp(opts.intensity, 0, 4));
      gl.uniform1f(u.spread, clamp(opts.spread, 0, 1) * 1.5);
      gl.uniform1f(u.sharp, clamp(opts.sharpness, 0, 1));
      gl.uniform1f(u.glow, clamp(opts.glow, 0, 1));
      gl.uniform1f(u.count, clamp(Math.round(opts.density), 1, 8));
      gl.uniform1f(u.baseAngle, state.baseAngle);
    }

    function draw() {
      const influence = clamp(opts.mouseInfluence, 0, 2);
      const ox = origin.x + (opts.followMouse ? state.eased.x * 0.012 * influence : 0);
      const oy = origin.y + (opts.followMouse ? state.eased.y * 0.012 * influence : 0);
      const mouseAngle = opts.followMouse ? state.eased.x * 0.045 * influence : 0;

      gl.uniform2f(u.origin, ox, oy);
      gl.uniform1f(u.time, state.time);
      gl.uniform1f(u.mouseAngle, mouseAngle);

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function render(now) {
      frame = 0;
      const moving = !reduced.matches && !document.hidden;
      const dt = moving && previous !== null ? Math.min((now - previous) / 1000, 0.05) : 0;
      previous = moving ? now : null;

      if (moving) {
        state.time += dt * clamp(opts.speed, 0, 6) * 0.55;
        const ease = 1 - Math.exp(-3.2 * dt);
        state.eased.x += (state.pointer.x - state.eased.x) * ease;
        state.eased.y += (state.pointer.y - state.eased.y) * ease;
      }

      draw();
      if (moving) frame = requestAnimationFrame(render);
    }

    function sync() {
      cancelAnimationFrame(frame);
      previous = null;
      if (reduced.matches) {
        state.eased.x = state.eased.y = 0;
      }
      render(performance.now());
    }

    let resizeTimer = 0;
    function onResize() {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        build();
        sync();
      }, 140);
    }

    if (opts.followMouse) {
      window.addEventListener('pointermove', (event) => {
        if (event.pointerType === 'touch') return;
        state.pointer.x = (event.clientX / Math.max(1, state.w)) * 2 - 1;
        state.pointer.y = (event.clientY / Math.max(1, state.h)) * 2 - 1;
      }, { passive: true });

      document.documentElement.addEventListener('pointerleave', () => {
        state.pointer.x = state.pointer.y = 0;
      });
      window.addEventListener('blur', () => {
        state.pointer.x = state.pointer.y = 0;
      });
    }

    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', sync);
    reduced.addEventListener('change', sync);

    build();
    sync();

    return {
      update(next) {
        Object.assign(opts, next || {});
        build();
        sync();
      },
      destroy() {
        cancelAnimationFrame(frame);
        window.removeEventListener('resize', onResize);
        document.removeEventListener('visibilitychange', sync);
        reduced.removeEventListener('change', sync);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    };
  }

  window.SideRays = { create: create };
})();
