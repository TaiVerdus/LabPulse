(() => {
  const canvas = document.getElementById('pageParticles');
  const context = canvas.getContext('2d');
  if (!context) return;

  const config = {
    particleColors: ['#ffffff'],
    particleCount: 200,
    particleSpread: 10,
    speed: 0.1,
    particleBaseSize: 100,
    glow: 0.5,
    twinkle: 0.3,
    moveParticlesOnHover: true,
    hoverEffect: 'parallax'
  };

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const sprites = config.particleColors.map((color) => {
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 48;
    const paint = sprite.getContext('2d');
    const halo = paint.createRadialGradient(24, 24, 0, 24, 24, 24);
    halo.addColorStop(0, color);
    halo.addColorStop(0.25, color + Math.round(config.glow * 255).toString(16).padStart(2, '0'));
    halo.addColorStop(1, color + '00');
    paint.fillStyle = halo;
    paint.fillRect(0, 0, 48, 48);
    return sprite;
  });

  const spread = config.particleSpread;
  const particles = Array.from({ length: config.particleCount }, (_, index) => ({
    x: Math.random() * spread,
    y: Math.random() * spread,
    depth: 0.3 + Math.random() * 0.7,
    size: (config.particleBaseSize / 16) * (0.55 + Math.random() * 0.7),
    opacity: 0.25 + Math.random() * 0.65,
    phase: Math.random() * Math.PI * 2,
    drift: Math.random() * 2 - 1,
    sprite: sprites[index % sprites.length]
  }));

  const pointer = { x: 0, y: 0 };
  const offset = { x: 0, y: 0 };
  let width = 0;
  let height = 0;
  let elapsed = 0;
  let previous = null;
  let frame = 0;
  const wrap = (value) => ((value % spread) + spread) % spread;

  function render(now) {
    frame = 0;
    const moving = !reducedMotion.matches && !document.hidden;
    const dt = moving && previous !== null ? Math.min((now - previous) / 1000, 0.05) : 0;
    previous = moving ? now : null;
    elapsed += dt;
    const ease = 1 - Math.exp(-8 * dt);
    offset.x += (pointer.x - offset.x) * ease;
    offset.y += (pointer.y - offset.y) * ease;

    context.clearRect(0, 0, width, height);
    for (const particle of particles) {
      const drift = elapsed * config.speed * particle.depth;
      const x = (wrap(particle.x + drift * particle.drift) / spread) * width;
      const y = (wrap(particle.y - drift) / spread) * height;
      const size = particle.size * particle.depth;
      const flicker = (1 + Math.sin(elapsed * 2 + particle.phase)) / 2;
      context.globalAlpha = particle.opacity * (1 - config.twinkle * flicker);
      context.drawImage(particle.sprite,
        x + offset.x * particle.depth * 22 - size / 2,
        y + offset.y * particle.depth * 16 - size / 2, size, size);
    }
    context.globalAlpha = 1;
    if (moving) frame = requestAnimationFrame(render);
  }

  function syncAnimation() {
    cancelAnimationFrame(frame);
    previous = null;
    if (reducedMotion.matches) offset.x = offset.y = 0;
    render(performance.now());
  }

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    syncAnimation();
  }

  if (config.moveParticlesOnHover && config.hoverEffect === 'parallax') {
    window.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      pointer.x = 2 * event.clientX / width - 1;
      pointer.y = 2 * event.clientY / height - 1;
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => {
      pointer.x = pointer.y = 0;
    });
    window.addEventListener('blur', () => {
      pointer.x = pointer.y = 0;
    });
  }

  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', syncAnimation);
  reducedMotion.addEventListener('change', syncAnimation);
  resize();
})();
