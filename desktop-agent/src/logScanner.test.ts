import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFromEvents, isStructuredQuotaError, parseStructuredEvents } from './logScanner.ts';

test('does not false-positive quota_exhausted when user text mentions rate limit', () => {
  const events = parseStructuredEvents([
    JSON.stringify({ type: 'message', role: 'user', content: 'Please handle rate limit errors properly' }),
  ]);
  assert.equal(isStructuredQuotaError(events[0]), false);
  const now = Date.now();
  const snap = classifyFromEvents('claude', 'Claude', 'tunsagent', events, now - 5_000, now);
  assert.equal(snap.status, 'working');
});

test('detects structured quota error as quota_exhausted', () => {
  const events = parseStructuredEvents([
    JSON.stringify({ type: 'error', error: { code: 'rate_limit_exceeded', message: 'You hit usage limit' } }),
  ]);
  assert.equal(isStructuredQuotaError(events[0]), true);
  const now = Date.now();
  const snap = classifyFromEvents('gpt', 'GPT', 'rollout', events, now - 10_000, now);
  assert.equal(snap.status, 'quota_exhausted');
});

test('discards malformed trailing JSON line safely', () => {
  const events = parseStructuredEvents(['{"type":"message"}', '{"type":"trun']);
  assert.equal(events.length, 1);
});
