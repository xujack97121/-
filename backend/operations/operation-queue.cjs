const { randomUUID } = require('node:crypto');
const { randomizeComment } = require('./comment-randomizer.mjs');
const { randomizeOperationInterval } = require('./operation-interval.mjs');
const { actionResultLabel, isActionComplete, taskTimingLabel } = require('./operation-status.mjs');

class OperationQueue {
  constructor({ operate, onProgress, publish }) {
    this.operate = operate;
    this.onProgress = onProgress;
    this.publish = publish;
    this.runs = new Map();
  }

  snapshot(accountId) {
    return this.runs.get(accountId)?.state ?? null;
  }

  stop(accountId) {
    const run = this.runs.get(accountId);
    if (!run) return;
    run.stopped = true;
    run.wake?.();
  }

  async start(context, config) {
    const accountId = context.id;
    if (context.platform !== 'xhs' || context.disposed || context.foregroundOperation?.active || context.operation.active ||
      context.capture.active || context.capture.pendingStartRunId || this.runs.has(accountId)) throw new Error('当前账号不可用或正在执行其他任务');
    const { notes, likeEnabled, collectEnabled, commentEnabled, intervalSeconds } = config;
    const commentText = String(config.commentText ?? '').trim();
    if (!Array.isArray(notes) || !notes.length || notes.length > 5000) throw new Error('请选择 1 至 5000 条笔记');
    if (![likeEnabled, collectEnabled, commentEnabled].some(value => value === true)) throw new Error('请至少启用一项操作');
    if (commentEnabled && Array.from(commentText).length < 2) throw new Error('评论请至少填写 2 个字符');
    const runId = randomUUID();
    const enabled = { like: likeEnabled === true, collect: collectEnabled === true, comment: commentEnabled === true };
    const labels = label => Object.fromEntries(Object.entries(enabled).map(([key, active]) => [`${key}Status`, active ? label : '未启用']));
    const tasks = notes.map(note => ({ key: note.id || note.link, status: '待执行', elapsedSeconds: 0, ...labels('待执行') }));
    if (new Set(tasks.map(task => task.key)).size !== tasks.length) throw new Error('请先移除重复任务');
    const state = { accountId, runId, tasks, running: true, intervalStatus: '', completed: 0, failed: 0 };
    const run = { state, stopped: false };
    this.runs.set(accountId, run);
    const operation = { active: true, kind: 'note-queue', runId, startedAt: Date.now() };
    context.operation = operation;
    const send = task => {
      if (!context.disposed) this.onProgress(task ? { ...state, tasks: [task] } : state);
    };
    try {
      this.publish(context);
      send();
      for (const [index, note] of notes.entries()) {
        if (run.stopped || context.disposed || context.operation !== operation) break;
        const task = tasks[index];
        const started = Date.now();
        const tick = phase => {
          task.elapsedSeconds = Math.floor((Date.now() - started) / 1000);
          task.status = taskTimingLabel(phase, task.elapsedSeconds);
          send(task);
        };
        const comment = enabled.comment ? randomizeComment(commentText).text : '';
        Object.assign(task, labels('进行中'), { sentComment: comment });
        tick('running');
        const timer = setInterval(() => tick('running'), 1000);
        try {
          const result = await this.operate(context, { note, actions: { like: enabled.like, collect: enabled.collect, comment } }, operation);
          const keys = Object.keys(enabled).filter(key => enabled[key]);
          for (const key of keys) task[`${key}Status`] = actionResultLabel(key, result.actions?.[key]);
          state.completed++;
          tick(keys.every(key => isActionComplete(key, result.actions?.[key])) ? 'completed' : 'unconfirmed');
        } catch (error) {
          state.failed++;
          Object.assign(task, labels('失败'), { error: error.message });
          tick('failed');
        } finally { clearInterval(timer); }
        if (index < notes.length - 1 && !run.stopped && !context.disposed) {
          const interval = randomizeOperationInterval(intervalSeconds);
          state.intervalStatus = `本次实际间隔 ${interval.totalLabel}（随机浮动 ${interval.offsetLabel}）`;
          send(task);
          await new Promise(resolve => {
            const timer = setTimeout(resolve, interval.milliseconds);
            run.wake = () => { clearTimeout(timer); resolve(); };
          });
          run.wake = null;
          state.intervalStatus = '';
        }
      }
    } finally {
      this.runs.delete(accountId);
      if (context.operation === operation) context.operation = { active: false, kind: '', runId: '', startedAt: 0 };
      Object.assign(state, { running: false, stopped: run.stopped, intervalStatus: '' });
      send();
      if (!context.disposed) this.publish(context);
    }
    return { runId, completed: state.completed, failed: state.failed, stopped: run.stopped };
  }
}

module.exports = { OperationQueue };
