// The desktop service uses a new loopback port each launch. Keep workspace
// selections next to the user's reviews so they survive origin changes.
window.labPulsePreferences = (() => {
  let saved;
  function request(method, payload) {
    const xhr = new XMLHttpRequest();
    xhr.open(method, '/api/preferences', false);
    if (payload) xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.send(payload ? JSON.stringify(payload) : null);
    if (xhr.status !== 200) throw new Error('无法读写本地偏好设置');
    return JSON.parse(xhr.responseText);
  }
  function values() {
    if (!saved) saved = request('GET');
    return saved;
  }
  return {
    getItem(key) { return values()[key] ?? null; },
    setItem(key, value) {
      const prefs = values();
      value = String(value);
      if (prefs[key] === value) return;
      request('POST', { key, value });
      prefs[key] = value;
    },
    removeItem(key) {
      const prefs = values();
      request('POST', { key, value: null });
      delete prefs[key];
    },
  };
})();
