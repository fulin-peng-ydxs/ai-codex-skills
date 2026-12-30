import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('./public/theme.js', import.meta.url), 'utf8');

// Run the shipped first-paint script against controlled browser event boundaries.
// Visual appearance and native radio interaction are verified in the browser.
function browser({ legacy = {}, saved = null, palette = null, dark = false, denied = false, mediaAvailable = true } = {}) {
  const storage = new Map(saved === null ? [] : [['prompt-category-theme', saved]]);
  if (palette !== null) storage.set('prompt-category-palette', palette);
  for (const [suffix, value] of Object.entries(legacy)) storage.set(`prompt-flow-${suffix}`, value);
  const listeners = new Set();
  const windowEvents = {};
  const documentEvents = {};
  const button = {
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, handler) { this[name] = handler; },
  };
  const paletteName = { textContent: '' };
  const trigger = { ...button, focus() { this.focused = true; } };
  const menu = { ...button, hidePopover() { this.closed = true; } };
  const options = ['mist', 'purple', 'gold'].map(value => ({ ...button, dataset: { paletteOption: value }, focus() { this.focused = true; } }));
  const hint = { textContent: '' };
  const meta = { setAttribute(name, value) { this[name] = value; } };
  const root = { dataset: {} };
  const media = {
    matches: dark,
    addEventListener(name, handler) { assert.equal(name, 'change'); listeners.add(handler); },
    removeEventListener(name, handler) { listeners.delete(handler); },
  };
  let mounted = false;
  const context = {
    window: {
      matchMedia: mediaAvailable ? () => media : undefined,
      localStorage: {
        getItem(key) { if (denied) throw new Error('denied'); return storage.get(key) ?? null; },
        setItem(key, value) { if (denied) throw new Error('denied'); storage.set(key, value); },
      },
      addEventListener(name, handler) { windowEvents[name] = handler; },
    },
    document: {
      documentElement: root,
      querySelector(selector) { return selector.startsWith('meta') ? meta : !mounted ? null : selector === '#theme-toggle' ? button : selector === '#palette-name' ? paletteName : selector === '#palette-trigger' ? trigger : selector === '#palette-menu' ? menu : hint; },

      querySelectorAll() { return mounted ? options : []; },
      addEventListener(name, handler) { documentEvents[name] = handler; },
    },
  };
  vm.runInNewContext(source, context);
  return {
    root, meta, storage, listeners, hint, paletteName, options, trigger, menu,
    choosePalette(value) { options.find(option => option.dataset.paletteOption === value).click(); },
    mount() { mounted = true; documentEvents.DOMContentLoaded(); },
    choose(value) {
      for (let count = 0; root.dataset.themeMode !== value && count < 3; count++) button.click();
      assert.equal(root.dataset.themeMode, value);
      assert.match(button['aria-label'], /点击切换/);
    },
    system(value) { media.matches = value; [...listeners].forEach((handler) => handler()); },
    sync(value, key = 'prompt-category-theme') { windowEvents.storage({ key, newValue: value }); },
  };
}

test('first paint restores intent; automatic mode responds to system changes', () => {
  const page = browser({ dark: true });
  assert.equal(page.root.dataset.themeMode, 'system');
  assert.equal(page.root.dataset.theme, 'dark');
  assert.equal(page.meta.content, '#0b1018');
  page.mount();
  page.system(false);
  assert.equal(page.root.dataset.theme, 'light');
  assert.match(page.hint.textContent, /跟随系统.*白天/);
  page.system(true);
  assert.equal(page.root.dataset.theme, 'dark');
});

test('manual intent persists, detaches system listener, and survives refresh', () => {
  const page = browser();
  page.mount();
  page.choose('dark');
  assert.equal(page.storage.get('prompt-category-theme'), 'dark');
  assert.equal(page.listeners.size, 0);
  page.system(false);
  assert.equal(page.root.dataset.theme, 'dark');
  const reloaded = browser({ saved: page.storage.get('prompt-category-theme'), dark: false });
  assert.equal(reloaded.root.dataset.theme, 'dark');
  page.choose('light');
  page.system(true);
  assert.equal(page.root.dataset.theme, 'light');
  page.choose('system');
  assert.equal(page.root.dataset.theme, 'dark');
  assert.equal(page.listeners.size, 1);
  page.choose('system');
  assert.equal(page.listeners.size, 1);
});

test('cross-window preferences and cleared storage update the same controller', () => {
  const page = browser({ saved: 'dark' });
  page.mount();
  page.sync('light');
  assert.equal(page.root.dataset.theme, 'light');
  page.sync('dark', 'unrelated-key');
  assert.equal(page.root.dataset.theme, 'light');
  page.sync(null, null);
  assert.equal(page.root.dataset.themeMode, 'system');
  page.system(true);
  assert.equal(page.root.dataset.theme, 'dark');
});

test('invalid or unavailable preferences fall back safely without blocking controls', () => {
  assert.equal(browser({ saved: 'invalid', dark: true }).root.dataset.theme, 'dark');
  assert.equal(browser({ mediaAvailable: false }).root.dataset.theme, 'light');
  const page = browser({ denied: true });
  page.mount();
  page.choose('dark');
  assert.equal(page.root.dataset.theme, 'dark');
  assert.match(page.hint.textContent, /偏好无法保存/);
});


test('palette restores before paint and persists without changing appearance mode', () => {
  const page = browser({ saved: 'dark', palette: 'purple' });
  assert.equal(page.root.dataset.palette, 'purple');
  assert.equal(page.meta.content, '#050308');
  page.mount();
  assert.equal(page.paletteName.textContent, '深空紫');
  page.choosePalette('mist');
  assert.equal(page.root.dataset.themeMode, 'dark');
  assert.equal(page.storage.get('prompt-category-palette'), 'mist');
  page.choosePalette('purple');
  const reload = browser({ saved: page.storage.get('prompt-category-theme'), palette: page.storage.get('prompt-category-palette') });
  assert.equal(reload.root.dataset.palette, 'purple');
  page.choose('light');
  assert.equal(page.root.dataset.palette, 'purple');
  assert.equal(page.meta.content, '#faf8fd');
});

test('香槟金保存后在首屏恢复，跟随系统外观，支持跨窗口切换', () => {
  const page = browser({ palette: 'purple' });
  page.mount();
  page.choosePalette('gold');
  assert.equal(page.trigger['aria-label'], '颜色主题：香槟金');
  assert.equal(page.options[2]['aria-checked'], 'true');
  assert.equal(page.options[1]['aria-checked'], 'false');
  assert.equal(page.meta.content, '#fbf6eb');
  const reload = browser({ palette: page.storage.get('prompt-category-palette'), dark: true });
  assert.equal(reload.root.dataset.palette, 'gold');
  assert.equal(reload.meta.content, '#110e09');
  reload.mount();
  reload.system(false);
  assert.equal(reload.meta.content, '#fbf6eb');
  assert.match(reload.hint.textContent, /香槟金.*白天/);
  reload.sync('mist', 'prompt-category-palette');
  assert.equal(reload.paletteName.textContent, '冷雾');
  reload.sync('gold', 'prompt-category-palette');
  assert.equal(reload.paletteName.textContent, '香槟金');
});

test('palette sync, invalid preferences and storage denial keep controls usable', () => {
  assert.equal(browser({ palette: 'invalid' }).root.dataset.palette, 'mist');
  const page = browser({ dark: true }); page.mount();
  page.sync('purple', 'prompt-category-palette');
  assert.equal(page.paletteName.textContent, '深空紫');
  assert.equal(page.root.dataset.themeMode, 'system');
  page.system(false);
  assert.equal(page.root.dataset.palette, 'purple');
  assert.equal(page.root.dataset.theme, 'light');
  page.sync(null, null);
  assert.equal(page.paletteName.textContent, '冷雾');
  const denied = browser({ denied: true }); denied.mount(); denied.choosePalette('purple');
  assert.equal(denied.root.dataset.palette, 'purple');
  assert.match(denied.hint.textContent, /偏好无法保存/);
});

 test('palette selection updates radio state, closes menu and restores trigger focus', () => {
  const page = browser(); page.mount();
  page.choosePalette('purple');
  assert.equal(page.options[0]['aria-checked'], 'false');
  assert.equal(page.options[1]['aria-checked'], 'true');
  assert.equal(page.menu.closed, true);
  assert.equal(page.trigger.focused, true);
  let prevented = false;
  page.options[0].keydown({key: 'ArrowDown', preventDefault() { prevented = true; }});
  assert.equal(prevented, true);
  assert.equal(page.options[1].focused, true);
});

test('migrates legacy preferences before first paint without overwriting newer values', () => {
  const legacy = {
    theme: 'dark', palette: 'purple', collapsed: '["开发"]', 'collapsed-nodes': '["a"]',
    'prompt-view': 'edit', 'last-common-selection': '{"id":"a"}',
    'sidebar-width': '330', 'editor-ratio': '55',
  };
  const page = browser({ legacy });
  assert.equal(page.root.dataset.themeMode, 'dark');
  for (const [suffix, value] of Object.entries(legacy)) {
    assert.equal(page.storage.get(`prompt-category-${suffix}`), value);
  }
  const updated = browser({ legacy, saved: 'light', palette: 'mist' });
  assert.equal(updated.root.dataset.themeMode, 'light');
  assert.equal(updated.storage.get('prompt-category-palette'), 'mist');
});
