// One appearance setting for every view in this browser or desktop window.
const CaptainTheme = (() => {
  const key = 'captain-theme';
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const choices = new Set(['system', 'light', 'dark']);
  const preference = () => choices.has(localStorage.getItem(key)) ? localStorage.getItem(key) : 'system';

  function apply() {
    const choice = preference();
    const theme = choice === 'system' ? (media?.matches ? 'dark' : 'light') : choice;
    document.documentElement.dataset.theme = theme;
    void window.captainAppearance?.setTheme(choice).catch(() => {});
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',
      theme === 'dark' ? '#111b1b' : '#173b33');
    for (const input of document.querySelectorAll('input[name="captain-theme"]'))
      input.checked = input.value === choice;
  }

  function choose(choice) {
    if (!choices.has(choice)) return;
    localStorage.setItem(key, choice);
    apply();
  }

  media?.addEventListener?.('change', () => { if (preference() === 'system') apply(); });
  window.addEventListener('storage', event => { if (event.key === key) apply(); });
  document.addEventListener('DOMContentLoaded', () => {
    const menu = document.querySelector('#appearance-menu');
    if (!menu) return;
    menu.addEventListener('change', event => {
      if (event.target.name !== 'captain-theme') return;
      choose(event.target.value);
      menu.open = false;
    });
    document.addEventListener('pointerdown', event => {
      if (!menu.contains(event.target)) menu.open = false;
    });
    apply();
  });
  apply();
  return { apply, choose, preference };
})();
