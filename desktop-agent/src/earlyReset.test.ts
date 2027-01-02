import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EarlyResetWatcher, earlyResetAlert } from './earlyReset.ts';
import type { AgentQuota } from './quota.ts';

const NOW = Date.parse('2027-01-02T02:00:00Z');
const MIN = 60_000;
/** 第 min 分钟读到的额度；两个窗口都在 resetMin 分钟后重置 */
const q = (min: number, five: number, week = five, resetMin = 200): { gemini: AgentQuota } => ({
  gemini: {
    capturedAt: new Date(NOW + min * MIN).toISOString(),
    windows: [
      { key: 'five_hour', usedPercent: five, resetsAt: new Date(NOW + resetMin * MIN).toISOString(), windowMinutes: 300 },
      { key: 'weekly', usedPercent: week, resetsAt: new Date(NOW + 5000 * MIN).toISOString(), windowMinutes: 10080 },
    ],
  },
});
const run = (w: EarlyResetWatcher, ...steps: [number, number, number?, number?][]) =>
  steps.map(([min, five, week, reset]) => w.check(q(min, five, week, reset), NOW + min * MIN).length);

test('an early reset is announced once, after a second reading agrees', () => {
  const w = new EarlyResetWatcher();
  assert.deepEqual(run(w, [0, 62, 40]), [0]);
  assert.deepEqual(w.check(q(15, 0, 0), NOW), []);
  assert.equal(w.pending, true);
  assert.equal(w.covers('gemini'), true);
  assert.deepEqual(w.check(q(15, 0, 0), NOW), [], '同一次读数不能自己确认自己');
  const [hit] = w.check(q(18, 1, 0), NOW);
  assert.deepEqual(hit.windows, [{ key: 'five_hour', from: 62, to: 1 }, { key: 'weekly', from: 40, to: 0 }]);
  assert.match(earlyResetAlert(hit, 'Gemini').body, /5 小时 62% → 1%，每周 40% → 0%/);
  assert.ok(w.recent('gemini', NOW));
  assert.equal(w.recent('gemini', NOW + 25 * 60 * MIN), undefined);
  assert.deepEqual(run(w, [33, 2, 1], [48, 5, 2]), [0, 0]);
});

test('a one-off bad reading, a normal reset and small changes stay quiet', () => {
  const glitch = new EarlyResetWatcher();
  assert.deepEqual(run(glitch, [0, 62], [15, 0], [18, 63], [33, 64]), [0, 0, 0, 0]);
  const normal = new EarlyResetWatcher();
  // 第 200 分钟到点，之后读到 0%；每周那个窗口没动
  assert.deepEqual(run(normal, [0, 90, 30], [205, 0, 30, 505], [220, 3, 31, 505]), [0, 0, 0]);
  const near = new EarlyResetWatcher();
  assert.deepEqual(run(near, [0, 90, 30], [195, 0, 30, 500], [210, 0, 30, 500]), [0, 0, 0]);
  const small = new EarlyResetWatcher();
  assert.deepEqual(run(small, [0, 8], [15, 0], [30, 0], [45, 60], [60, 52], [75, 52]), [0, 0, 0, 0, 0, 0]);
});

test('a reset while the computer was off is still noticed', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'early-')), 'd', 'seen.json');
  run(new EarlyResetWatcher(file), [0, 70]);
  const next = new EarlyResetWatcher(file);
  assert.deepEqual(run(next, [120, 0]), [0]);
  // 还没确认就又重启，也不会漏
  assert.deepEqual(run(new EarlyResetWatcher(file), [122, 0], [125, 0]), [0, 1]);
});
