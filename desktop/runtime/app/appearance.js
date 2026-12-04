// 顶栏 wordmark：React Bits TechText（原生移植版），按需调整下面的 props。
(function () {
  var host = document.getElementById('brandWordmark');
  document.getElementById('homeBrand').append(document.getElementById('siteBrand'));
  if (!host || !window.TechText) return;
  host.textContent = '';
  host.classList.add('is-mounted');
  window.LabPulseWordmark = window.TechText.create(host, {
    text: 'LabPulse',
    fontWeight: 600,
    fontSize: 106,
    letterSpacing: -0.03,
    align: 'left',
    reveal: 'letter',
    dashLength: 4,
    dashGap: 2,
    strokeWidth: 1.5,
    specks: 15,
    selection: true,
    labels: true,
    draggable: false,
    clickKick: true,
    intro: 'none',
    introDuration: 2,
    sweep: true,
    speed: 0.8,
    guides: false,
    accentColor: 'currentColor'
  });
})();

// 为各工作区的主面板应用玻璃边缘。
(function () {
  if (!window.GlassSurface) return;
  var panels = document.querySelectorAll('.workspace-shell .panel');
  for (var i = 0; i < panels.length; i++) {
    window.GlassSurface.enhance(panels[i], {
      renderer: 'auto',
      borderRadius: 28,
      borderWidth: 0.08,
      blur: 3,
      brightness: 50,
      opacity: 1,
      backgroundOpacity: 0,
      saturation: 1.05,
      distortionScale: -42,
      greenOffset: 3,
      blueOffset: 6
    });
  }
})();

// 左上角图标：把同一份 SVG 交给 MetallicPaint 渲染成流动金属，
// WebGL2 不可用时保留原来的静态 SVG 图标。
(function () {
  var host = document.getElementById('brandMarkPaint');
  var icon = document.querySelector('.brand-mark__svg');
  if (!host || !icon || !window.MetallicPaint) return;
  var markup = icon.outerHTML
    .replace('width="42" height="42"', 'width="448" height="448"');
  var source = 'data:image/svg+xml,' + encodeURIComponent(markup);
  window.MetallicPaint.create(host, {
    imageSrc: source,
    color: '#ffffff',
    backgroundColor: 'transparent',
    density: 2,
    softness: 0.08,
    dispersion: 0.28,
    distortion: 0.04,
    edgeBend: 0.6,
    angle: 70,
    speed: 0.68,
    cyclePause: 0,
    intro: false,
    scale: 1,
    rotation: 0,
    mouseTilt: 0,
    dpr: 6
  });
})();
