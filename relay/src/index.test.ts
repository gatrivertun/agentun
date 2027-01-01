import test from 'node:test';
import assert from 'node:assert/strict';
import { MonitorHub } from './index.ts';

function makeState(data = new Map<string, unknown>()) {
  let ready: Promise<unknown> = Promise.resolve();
  const state = {
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => (ready = fn()),
    storage: {
      get: async (k: string) => structuredClone(data.get(k)),
      put: async (k: string, v: unknown) => void data.set(k, structuredClone(v)),
    },
  };
  return { state, data, ready: () => ready };
}

async function notify(hub: MonitorHub, title: string): Promise<number> {
  const req = new Request('https://relay/notify', { method: 'POST', body: JSON.stringify({ title }) });
  const res = (await (await hub.fetch(req as never)).json()) as { ok: boolean; seq: number };
  assert.equal(res.ok, true);
  return res.seq;
}

const hubOn = async (s: ReturnType<typeof makeState>) => {
  const hub = new MonitorHub(s.state as never, {} as never);
  await s.ready();
  return hub;
};

test('seq keeps growing across restarts and fits a Java int', async () => {
  const s = makeState();
  const hub = await hubOn(s);
  const a = await notify(hub, 'a');
  const b = await notify(hub, 'b');
  assert.ok(b > a && a > 1_700_000_000 && b < 2 ** 31);

  const restarted = await hubOn(makeState(s.data));
  assert.ok((await notify(restarted, 'c')) > b);
  const stored = s.data.get('recent_events') as Array<{ event: { title: string } }>;
  assert.deepEqual(stored.map((e) => e.event.title), ['a', 'b', 'c']);
});

test('only the latest 50 events are kept', async () => {
  const s = makeState();
  const hub = await hubOn(s);
  for (let i = 0; i < 55; i++) await notify(hub, String(i));
  const stored = s.data.get('recent_events') as Array<{ event: { title: string } }>;
  assert.equal(stored.length, 50);
  assert.equal(stored[0].event.title, '5');
});
