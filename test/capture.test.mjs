import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createWorkbench } from '../src/api.mjs';

test('capture persists two sources and deduplicates a repeated request', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'capture-test-'));
  let calls = 0;
  const app = createWorkbench({ root, creative: { async createAngles({ text }) { calls++; assert.equal(JSON.parse(text).length, 2); return ['一', '二', '三']; } } });
  const id = randomUUID();
  const excerpts = ['a', 'b'].map(text => ({ text, title: text, url: 'https://example.com/' + text, capturedAt: new Date().toISOString(), note: '' }));
  try {
    await app.capture({ id, excerpts });
    await app.capture({ id, excerpts });
    for (let i = 0; i < 100; i++) {
      const task = await app.captureStatus(id);
      if (task.status === 'choose_angle') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const task = await app.captureStatus(id);
    assert.equal(task.status, 'choose_angle');
    assert.equal(task.angles.length, 3);
    assert.equal(calls, 1);
    await assert.rejects(app.capture({ id, excerpts: excerpts.slice(0, 1) }), /另一批素材/);
    assert.deepEqual((await app.dispatch('get', { id })).excerpts, excerpts);
  } finally { await rm(root, { recursive: true, force: true }); }
});
