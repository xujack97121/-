const { test } = require('node:test');
const assert = require('node:assert/strict');
const { OperationQueue } = require('../../backend/operations/operation-queue.cjs');

const account = () => ({ id: 'account-a', platform: 'xhs', operation: {}, capture: {} });
const config = { notes: [{ id: 'first' }, { id: 'second' }], likeEnabled: true, intervalSeconds: 30 };

test('queue keeps account lock between tasks, stops an interval immediately and never replays', async () => {
  const context = account();
  const events = [], calls = [];
  const queue = new OperationQueue({ publish() {}, onProgress(state) {
    events.push(structuredClone(state));
    if (state.intervalStatus) setImmediate(() => queue.stop(context.id));
  }, async operate(owner, task, operation) {
    assert.equal(owner.operation, operation);
    calls.push(task.note.id);
    return { actions: { like: { status: 'done' } } };
  } });
  const run = queue.start(context, config);
  await assert.rejects(queue.start(context, config), /执行其他任务/);
  assert.equal(queue.snapshot('other'), null);
  assert.equal((await run).stopped, true);
  assert.deepEqual(calls, ['first']);
  assert.equal(context.operation.active, false);
  assert.equal(events.at(-1).tasks[0].likeStatus, '已完成点赞');
  assert.equal(events.at(-1).tasks[1].status, '待执行');
  assert.equal(queue.snapshot(context.id), null);
});

test('failed operation releases lock and busy capture blocks a queue', async () => {
  const context = account();
  const queue = new OperationQueue({ publish() {}, onProgress() {}, async operate() { throw new Error('fixture'); } });
  assert.equal((await queue.start(context, { ...config, notes: [config.notes[0]] })).failed, 1);
  assert.equal(context.operation.active, false);
  context.capture.active = true;
  await assert.rejects(queue.start(context, config));
});
