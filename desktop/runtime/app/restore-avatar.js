(() => {
  const switcher = document.querySelector('.avatar-switch');
  let preferred;
  try {
    preferred = window.labPulsePreferences.getItem(switcher.dataset.preferenceKey);
  } catch {
    return;
  }

  const tabs = Array.from(switcher.querySelectorAll('[data-avatar]'));
  const chosen = tabs.find((tab) => tab.dataset.avatar === preferred);
  if (!chosen || chosen.getAttribute('aria-pressed') === 'true') return;

  const portrait = document.getElementById('homePortraitA');
  portrait.src = chosen.dataset.avatarSrc;
  portrait.alt = chosen.textContent.trim() + ' wearing a gray fabric EEG headband with a blue status light';
  const profile = document.getElementById('workspaceAvatar');
  profile.src = chosen.dataset.profileSrc;
  profile.alt = chosen.textContent.trim() + ' avatar';
  tabs.forEach((tab) => tab.setAttribute('aria-pressed', String(tab === chosen)));
})();
