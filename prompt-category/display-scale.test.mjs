import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customize, displayPercent, normalizeScale } from './public/display-scale.mjs';

const laptop = { width: 1440, height: 900 };
const desktop = { width: 2560, height: 1440 };
const viewport = { innerWidth: 2560, innerHeight: 1440 };

test('自动按窗口和屏幕中较小的面积计算，限制在 90% 到 110%', () => {
  const state = normalizeScale();
  assert.equal(displayPercent(state, laptop, viewport), 90);
  assert.equal(displayPercent(state, desktop, viewport), 100);
  assert.equal(displayPercent(state, desktop, { innerWidth: 800, innerHeight: 600 }), 90);
  assert.equal(displayPercent(state, { width: 5120, height: 2880 }, { innerWidth: 5120, innerHeight: 2880 }), 110);
});

test('按屏幕记忆，首次自定义沿用自动值，切换模式和重载后恢复各屏比例', () => {
  const initial = customize(normalizeScale(), laptop);
  assert.equal(displayPercent(initial, laptop, viewport), 90);
  assert.deepEqual(initial.profiles, []);
  const state = customize(customize(initial, laptop, 82), desktop, 115);
  const saved = normalizeScale(JSON.parse(JSON.stringify({ ...state, mode: 'auto' })));
  assert.equal(displayPercent(saved, laptop, viewport), 90);
  const restored = customize(saved, laptop);
  assert.equal(displayPercent(restored, laptop, viewport), 82);
  assert.equal(displayPercent(restored, desktop, viewport), 115);
  assert.equal(displayPercent(restored, { width: 5000, height: 3000 }, viewport), 100);
});

test('未匹配时随窗口自动计算，手动调整后只记住该屏幕', () => {
  const state = customize(normalizeScale(), laptop, 85);
  const small = { innerWidth: 1280, innerHeight: 720 };
  assert.equal(displayPercent(state, desktop, small), 90);
  assert.equal(displayPercent(state, desktop, viewport), 100);
  assert.deepEqual(state.profiles, [{ ...laptop, percent: 85 }]);
  const adjusted = customize(state, desktop, 97);
  assert.equal(displayPercent(adjusted, desktop, small), 97);
  assert.equal(displayPercent(adjusted, laptop, viewport), 85);
  assert.equal(displayPercent(adjusted, { width: 4000, height: 2400 }, small), 90);
});

test('宽高各自允许 15% 匹配和 5% 合并，保留最近 50 条有效设置', () => {
  let state = customize(normalizeScale(), desktop, 50);
  state = customize(state, laptop, 150);
  assert.equal(displayPercent(state, { ...desktop, width: 2944 }, viewport), 50);
  assert.equal(displayPercent(state, { ...desktop, height: 1657 }, viewport), 100);
  state = customize(state, { ...laptop, width: 1512 }, 100);
  assert.equal(state.profiles.length, 2);
  for (let i = 1; i <= 60; i++) state = customize(state, { width: Math.round(500 * 1.06 ** i), height: 800 }, 99);
  assert.equal(state.profiles.length, 50);
  assert.deepEqual(normalizeScale({ profiles: [null, {}, { ...desktop, percent: 151 }], percent: -1 }), normalizeScale());
});
