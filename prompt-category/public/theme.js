// Load before the stylesheet: saved intent resolves before the first page paint.
// Like stocks, keep the three-way preference separate from the effective palette.
(() => {
  // 首次加载时迁移当前来源的偏好，已有新值优先，保留旧值供回退。
  for (const suffix of [
    'theme', 'palette', 'collapsed', 'collapsed-nodes', 'prompt-view',
    'last-common-selection', 'sidebar-width', 'editor-ratio',
  ]) {
    try {
      const key = `prompt-category-${suffix}`;
      if (window.localStorage.getItem(key) !== null) continue;
      const saved = window.localStorage.getItem(`prompt-flow-${suffix}`);
      if (saved !== null) window.localStorage.setItem(key, saved);
    } catch {
      // 浏览器可能禁用存储或空间不足，继续使用可读取的偏好。
    }
  }
  const storageKey = 'prompt-category-theme';
  const paletteKey = 'prompt-category-palette';
  const palettes = {
    mist: { name: '冷雾', light: '#f7f9fc', dark: '#0b1018' },
    purple: { name: '深空紫', light: '#faf8fd', dark: '#050308' },
    gold: { name: '香槟金', light: '#fbf6eb', dark: '#110e09' },
  };
  const normalizePalette = value => Object.hasOwn(palettes, value) ? value : 'mist';
  let palette = 'mist';
  const normalize = (value) => ['light', 'dark', 'system'].includes(value) ? value : 'system';
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  let mode = 'system';
  let storageAvailable = true;
  let listening = false;
  try {
    mode = normalize(window.localStorage.getItem(storageKey));
    palette = normalizePalette(window.localStorage.getItem(paletteKey));
  } catch {
    storageAvailable = false;
  }

  function render() {
    const dark = mode === 'dark' || (mode === 'system' && media?.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.themeMode = mode;
    document.documentElement.dataset.palette = palette;
    const paletteName = document.querySelector('#palette-name');
    const colors = palettes[palette];
    if (paletteName) paletteName.textContent = colors.name;
    document.querySelector('#palette-trigger')?.setAttribute('aria-label', `颜色主题：${colors.name}`);
    document.querySelectorAll('[data-palette-option]').forEach((option) => {
      option.setAttribute('aria-checked', String(option.dataset.paletteOption === palette));
    });
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? colors.dark : colors.light);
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
      const appearance = `${colors.name} · ${text}`;
      hint.textContent = storageAvailable ? appearance : `${appearance}；偏好无法保存，刷新后需重新选择`;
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
    const trigger = document.querySelector('#palette-trigger');
    const menu = document.querySelector('#palette-menu');
    const options = [...document.querySelectorAll('[data-palette-option]')];
    function positionMenu() {
      const rect = trigger.getBoundingClientRect();
      const scale = Number(document.body.style.zoom) || 1;
      menu.style.top = `${rect.bottom / scale + 10}px`;
      menu.style.left = `${Math.max(8, Math.min(rect.right / scale - 216, document.body.clientWidth - 224))}px`;
    }
    menu?.addEventListener('beforetoggle', (event) => {
      if (event.newState === 'open') positionMenu();
    });
    menu?.addEventListener('toggle', (event) => {
      trigger.setAttribute('aria-expanded', String(event.newState === 'open'));
      if (event.newState === 'open') options.find((option) => option.dataset.paletteOption === palette)?.focus();
    });
    window.addEventListener('resize', () => { if (menu?.matches(':popover-open')) positionMenu(); });
    options.forEach((option, index) => {
      option.addEventListener('click', () => {
        palette = normalizePalette(option.dataset.paletteOption);
        try {
          window.localStorage.setItem(paletteKey, palette);
          storageAvailable = true;
        } catch { storageAvailable = false; }
        render();
        menu.hidePopover();
        trigger.focus();
      });
      option.addEventListener('keydown', (event) => {
        const target = { ArrowDown: (index + 1) % options.length, ArrowUp: (index + options.length - 1) % options.length, Home: 0, End: options.length - 1 }[event.key];
        if (target !== undefined) { event.preventDefault(); options[target].focus(); }
      });
    });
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
    if (event.key === null) {
      mode = 'system'; palette = 'mist'; apply();
    } else if (event.key === storageKey) {
      mode = normalize(event.newValue); apply();
    } else if (event.key === paletteKey) {
      palette = normalizePalette(event.newValue); render();
    }
  });
})();
