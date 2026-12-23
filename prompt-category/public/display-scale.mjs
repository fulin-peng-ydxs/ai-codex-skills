const storageKey = 'prompt-category-display-scale';
const validPercent = value => Number.isInteger(value) && value >= 50 && value <= 150;

export function normalizeScale(value) {
  const profiles = Array.isArray(value?.profiles) ? value.profiles : [];
  return {
    mode: value?.mode === 'custom' ? 'custom' : 'auto',
    percent: validPercent(value?.percent) ? value.percent : 100,
    profiles: profiles.filter(item => Number.isSafeInteger(item?.width) && item.width > 0
      && Number.isSafeInteger(item.height) && item.height > 0 && validPercent(item.percent)).slice(-50)
      .map(({ width, height, percent }) => ({ width, height, percent })),
  };
}

// 写入和读取项目文件均严格校验，避免用回退值覆盖损坏的配置。
export function validateScale(value) {
  const clean = normalizeScale(value);
  if (!value || value.mode !== clean.mode || value.percent !== clean.percent ||
      !Array.isArray(value.profiles) || value.profiles.length !== clean.profiles.length ||
      Object.keys(value).length !== 3 || value.profiles.some(item => Object.keys(item).length !== 3)) {
    throw new Error('界面比例配置无效');
  }
  return clean;
}

// 与 stock 一致，宽高分别限制误差，再按相对距离选最近的屏幕。
function nearest(profiles, area, tolerance) {
  let match;
  let best = Infinity;
  for (const profile of profiles) {
    const dx = Math.abs(area.width - profile.width) / profile.width;
    const dy = Math.abs(area.height - profile.height) / profile.height;
    const distance = dx ** 2 + dy ** 2;
    if (Math.max(dx, dy) <= tolerance && distance < best) {
      match = profile;
      best = distance;
    }
  }
  return match;
}

function matchedProfile(state, area) {
  return state.mode === 'custom' ? nearest(state.profiles, area, 0.15) : undefined;
}

export function displayPercent(state, area, viewport) {
  return matchedProfile(state, area)?.percent ?? autoPercent(area, viewport);
}

function autoPercent(area, viewport) {
  const width = Math.min(area.width, viewport.innerWidth);
  const height = Math.min(area.height, viewport.innerHeight);
  const percent = Math.round(100 * (width * height / (2560 * 1440)) ** 0.1);
  return Math.min(110, Math.max(90, percent));
}

export function customize(state, area, percent) {
  // 只切换模式时不记录自动计算值，未匹配的屏幕继续随窗口变化。
  if (percent === undefined) return { ...state, mode: 'custom' };
  const previous = nearest(state.profiles, area, 0.05);
  const profiles = state.profiles.filter(item => item !== previous).slice(-49);
  profiles.push({ ...area, percent });
  return { mode: 'custom', percent, profiles };
}

function legacyScale() {
  try {
    return validateScale(JSON.parse(localStorage.getItem(storageKey)));
  } catch {
    return null;
  }
}

async function requestScale(options) {
  const response = await fetch('/api/display-scale', { signal: AbortSignal.timeout(5000), ...options });
  if (!response.ok) {
    throw new Error(response.status === 409 ? '项目配置已变更，本次调整未保存' : '无法读写项目缩放配置');
  }
  return response.json();
}

function screenArea() {
  return {
    width: screen.availWidth || window.innerWidth,
    height: screen.availHeight || window.innerHeight,
  };
}

export function initDisplayScale(onLayoutChange) {
  const panel = document.querySelector('#scale-panel');
  const trigger = document.querySelector('#scale-trigger');
  const slider = panel.querySelector('input');
  const reset = panel.querySelector('#scale-reset');
  const hint = panel.querySelector('small');
  const defaultHint = hint.textContent;
  const modes = panel.querySelectorAll('[data-scale-mode]');
  const steps = panel.querySelectorAll('[data-scale-step]');
  const reload = panel.querySelector('#scale-reload');
  const channel = window.BroadcastChannel && new BroadcastChannel(storageKey);
  let state = normalizeScale();
  let revision;
  let pending = false;
  let saving = false;
  let reading = false;
  let refreshRequested = false;
  let area;
  let percent;

  function showHint(profile, message = defaultHint) {
    hint.textContent = state.mode === 'custom' && !profile
      ? '未匹配此屏幕，当前自动缩放。手动调整后记忆比例。'
      : message;
  }

  function update() {
    area = screenArea();
    const profile = matchedProfile(state, area);
    percent = displayPercent(state, area, window);
    if (revision && !saving) showHint(profile);
    const scale = percent / 100;
    document.body.style.zoom = scale;
    // 保持滑杆位置与长度稳定，避免拖动时控件随页面缩放。
    panel.style.zoom = 1 / scale;
    trigger.textContent = percent + '%';
    panel.querySelector('output').textContent = trigger.textContent;
    trigger.setAttribute('aria-label', `界面比例，${profile ? '自定义' : '自动'} ${percent}%`);
    slider.value = percent;
    slider.setAttribute('aria-valuetext', percent + '%');
    slider.disabled = !revision;
    reset.disabled = !revision || profile?.percent === 100;
    for (const button of modes) {
      const active = state.mode === button.dataset.scaleMode;
      button.disabled = !revision;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    for (const button of steps) {
      button.disabled = !revision || !validPercent(percent + Number(button.dataset.scaleStep));
    }
    onLayoutChange();
  }

  function failed(error) {
    revision = undefined;
    pending = false;
    reload.hidden = false;
    hint.textContent = error.name === 'TimeoutError' ? '请求超时，请重新读取确认保存结果' :
      error instanceof TypeError ? '工作台服务不可用，请重新读取' : error.message;
    trigger.title = hint.textContent;
    update();
  }

  async function load() {
    if (reading || saving || pending) {
      refreshRequested = true;
      return;
    }
    const startRevision = revision;
    reading = true;
    try {
      const result = await requestScale();
      // 读取期间发生本地编辑时，让条件写入处理冲突，避免覆盖刚调整的值。
      if (pending || saving || revision !== startRevision) return;
      revision = result.revision;
      const legacy = !result.data && legacyScale();
      state = result.data || legacy || normalizeScale();
      hint.textContent = defaultHint;
      trigger.title = '界面比例';
      reload.hidden = true;
      update();
      if (legacy) save(legacy);
    } catch (error) {
      if (!saving && !pending && revision === startRevision) failed(error);
    } finally {
      reading = false;
      refreshIfNeeded();
    }
  }

  function refreshIfNeeded() {
    if (refreshRequested && !saving && !pending && !reading && revision) {
      refreshRequested = false;
      load();
    }
  }

  // 同时只发送一次写入，连续拖动期间合并尚未发出的中间值。
  async function save(next) {
    state = next;
    pending = true;
    update();
    if (saving) return;
    saving = true;
    hint.textContent = '正在保存界面比例…';
    try {
      while (pending) {
        pending = false;
        const result = await requestScale({
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision, data: state }),
          keepalive: true,
        });
        revision = result.revision;
      }
      showHint(matchedProfile(state, area), '已保存到项目的 display-scale.json');
      channel?.postMessage(revision);
    } catch (error) {
      failed(error);
    } finally {
      saving = false;
      refreshIfNeeded();
    }
  }

  reload.onclick = load;
  channel?.addEventListener('message', event => {
    if (event.data !== revision) load();
  });
  window.addEventListener('prompt-studio-reload', event => {
    if (saving || pending) event.preventDefault();
  });

  for (const button of modes) {
    button.onclick = () => {
      if (state.mode === button.dataset.scaleMode) return;
      save(state.mode === 'auto' ? customize(state, screenArea()) : { ...state, mode: 'auto' });
    };
  }
  for (const button of steps) {
    button.onclick = () => save(customize(state, screenArea(), percent + Number(button.dataset.scaleStep)));
  }
  reset.onclick = () => save(customize(state, screenArea(), 100));
  slider.oninput = () => save(customize(state, screenArea(), slider.valueAsNumber));
  panel.onbeforetoggle = event => {
    if (event.newState === 'open') {
      update();
      panel.style.top = Math.min(trigger.getBoundingClientRect().bottom + 10, Math.max(8, innerHeight - 200)) + 'px';
    }
  };
  window.addEventListener('resize', update, { capture: true });
  // 窗口平移到另一块显示器时，浏览器可能不触发 resize。
  function checkScreen() {
    if (document.hidden) return;
    const current = screenArea();
    if (current.width !== area.width || current.height !== area.height) update();
  }
  document.addEventListener('visibilitychange', checkScreen);
  window.setInterval(checkScreen, 1000);
  update();
  load();
}
