// Regression test on the seven recorded nights (1-7 Dec), without the camera.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readMessages, runReplay, score } from '../tools/replay.js';

const file = fileURLToPath(new URL('./fixtures/history.jsonl.gz', import.meta.url));

test('seven recorded nights: both intrusions, the sensor fault, nothing hidden in zones 19-23', () => {
  const msgs = readMessages(file);
  const s = score(runReplay(msgs), msgs);
  const where = (c) => s.incs.filter((i) => i.classification === c).map((i) => i.zones.join()).sort();
  assert.deepEqual(where('intrusion'), ['Z12', 'Z24']);
  assert.deepEqual(where('sensor_fault'), ['Z03']);
  assert.equal(s.protectedBad.length, 0);
  assert.ok(s.tally.nuisance / s.total > 0.85);
});
