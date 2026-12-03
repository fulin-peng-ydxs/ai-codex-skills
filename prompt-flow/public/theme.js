// Load before the stylesheet: saved intent resolves before the first page paint.
// Like stocks, keep the three-way preference separate from the effective palette.
(() => {
  const storageKey = 'prompt-flow-theme';
  const normalize = (value) => ['light', 'dark', 'system'].includes(value) ? value : 'system';
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  let mode = 'system';
  let storageAvailable = true;
  let listening = false;
  try {
    mode = normalize(window.localStorage.getItem(storageKey));
  } catch {
    storageAvailable = false;
  }

  function render() {
    const dark = mode === 'dark' || (mode === 'system' && media?.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.themeMode = mode;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#161a22' : '#f5f6fa');
    const button = document.querySelector('#theme-toggle');
    const names = { light: '白天', dark: '夜间', system: '自动' };
    const next = { light: 'dark', dark: 'system', system: 'light' };
    if (button) {
      const label = `外观：${names[mode]}，点击切换${names[next[mode]]}`;
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
    }
    const hint = document.querySelector('#theme-hint');
    if (hint) {
      const text = mode === 'system' ? `跟随系统 · 当前${dark ? '夜间' : '白天'}` : `已使用${dark ? '夜间' : '白天'}外观`;
      hint.textContent = storageAvailable ? text : `${text}；偏好无法保存，刷新后需重新选择`;
    }
  }

  function onSystemChange() {
    if (mode === 'system') render();
  }

  function apply() {
    if (media && mode === 'system' && !listening) {
      media.addEventListener('change', onSystemChange);
      listening = true;
    } else if (media && mode !== 'system' && listening) {
      media.removeEventListener('change', onSystemChange);
      listening = false;
    }
    render();
  }

  apply();
  document.addEventListener('DOMContentLoaded', () => {
    render();
    document.querySelector('#theme-toggle')?.addEventListener('click', () => {
      mode = { light: 'dark', dark: 'system', system: 'light' }[mode];
      try {
        window.localStorage.setItem(storageKey, mode);
        storageAvailable = true;
      } catch {
        storageAvailable = false;
      }
      apply();
    });
  });
  window.addEventListener('storage', (event) => {
    if (event.key === storageKey || event.key === null) {
      mode = normalize(event.newValue);
      apply();
    }
  });
})();
