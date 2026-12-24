const { randomUUID } = require('node:crypto');
const { rewriteNote, imagePrompt } = require('../ai/note-rewrite.cjs');
const { BrandProfiles } = require('../ai/brand-profile.cjs');
const { downloadReference } = require('../ai/reference-images.cjs');

const IMAGE_CONCURRENCY = 3;

function failure(error, stage) {
  if (error?.name === 'TimeoutError' || error?.code === 'TIMEOUT') {
    const operation = stage === 'writing' ? '文案生成' : '请求';
    return operation + '超时，请核实服务商记录后手动重试';
  }
  if (['API_KEY_MISSING', 'INVALID_SETTINGS', 'ENCRYPTION_UNAVAILABLE', 'DECRYPTION_FAILED'].includes(error?.code)) return error.message;
  if (error?.code && !['HTTP_ERROR', 'INVALID_RESPONSE', 'NETWORK_ERROR', 'PROVIDER_ERROR'].includes(error.code)) return '任务失败，请检查模型设置和本地存储';
  return String(error?.message || '请求失败').split(/https?:\/\//)[0].slice(0, 180);
}

class NoteCloneService {
  constructor({ store, llm, image, readDetail, onProgress, download = downloadReference }) {
    Object.assign(this, { store, llm, image, readDetail, onProgress, download });
    this.brands = new BrandProfiles(store, llm);
    this.jobs = new Map();
    this.prepared = new WeakMap();
    this.availableImageSlots = IMAGE_CONCURRENCY;
    this.imageWaiters = new Set();
  }

  async prepare(context, note) {
    if (this.jobs.has(context.id)) throw new Error('该账号已有复刻任务，请等待完成');
    if (!this.prepared.has(context)) this.prepared.set(context, new Map());
    const pending = this.prepared.get(context);
    pending.delete(note?.id);
    const detail = await this.readDetail(context, note);
    if (context.disposed || detail?.id !== note.id) throw new Error('账号或笔记发生变化');
    pending.set(note.id, detail);
    return detail;
  }

  async remove(context, sourceId) {
    if (this.jobs.has(context.id)) throw new Error('复刻任务进行中，请稍后删除');
    await this.store.remove(context.id, sourceId);
    this.prepared.get(context)?.delete(sourceId);
  }

  async getState(accountId, sourceId) {
    const job = this.jobs.get(accountId);
    if (job?.state?.sourceId === sourceId) return structuredClone(job.snapshot ?? job.state);
    return this.store.read(accountId, sourceId);
  }

  async start(context, note, mode = 'start', target = {}) {
    const accountId = context.id;
    const sourceId = note?.id;
    if (context.platform !== 'xhs' || typeof sourceId !== 'string' || !/^[a-f\d]{24}$/i.test(sourceId)) throw new Error('请选择有效的小红书笔记');
    if (this.jobs.has(accountId)) throw new Error('该账号已有复刻任务，请等待完成');
    const job = { controller: new AbortController() };
    this.jobs.set(accountId, job);
    try {
      const saved = await this.store.read(accountId, sourceId);
      if (saved && mode === 'start') return saved;
      if (mode === 'retry' && target.failedOnly) {
        if (!saved?.text) throw new Error('请选择有失败图片的草稿');
        if (!saved.slots.some(slot => slot.error)) return saved;
      }
      if (mode === 'regenerate' && (!saved?.text || !['title', 'body', 'tags', 'image', 'copy'].includes(target.field))) throw new Error('请选择已生成的内容');
      if (mode === 'regenerate' && target.field === 'image' && (!Number.isInteger(target.index) || !saved.slots[target.index])) throw new Error('图片序号无效');
      const state = job.state = { accountId, sourceId, slots: [], ...saved, active: true,
        runId: randomUUID(), stage: 'checking', writingStartedAt: null, notice: '', index: null, drawingIndices: [], settingsTab: '' };
      // Images finish independently. Commit snapshots in revision order before exposing their assets.
      let writes = Promise.resolve();
      const publish = patch => {
        Object.assign(state, patch, { revision: (state.revision || 0) + 1 });
        const snapshot = structuredClone(state);
        const commit = writes.then(async () => {
          await this.store.save(snapshot);
          job.snapshot = snapshot;
          if (!context.disposed) this.onProgress(snapshot);
        });
        writes = commit.catch(() => {});
        return commit;
      };
      try {
        await publish({});
        await this.generate(context, note, mode, target, job, publish);
        job.controller.signal.throwIfAborted();
        const missing = state.slots.filter(slot => !slot.assetId || slot.error).length;
        await publish({ active: false, index: null, drawingIndices: [], stage: missing ? 'partial' : 'done',
          notice: missing ? `${missing} 张图片待重试，其余内容已保存。` : '复刻完成，已保存到本地。' });
      } catch (error) {
        const stopped = job.controller.signal.aborted;
        await publish({ active: false, stage: stopped ? 'stopped' : 'failed', index: null, drawingIndices: [],
          notice: stopped ? '已停止，已完成的内容已保留。' : failure(error, state.stage) });
      }
      return state;
    } finally {
      this.jobs.delete(accountId);
    }
  }

  async generate(context, note, mode, target, job, publish) {
    const { state, controller } = job;
    const { signal } = controller;
    // Pin one account's saved facts for the entire run, including parallel image requests.
    const { fields, revision } = await this.brands.read(context.id);
    job.brand = fields;
    signal.throwIfAborted();
    const regen = mode === 'regenerate';
    const field = regen ? target.field : '';
    const textOnly = regen && field !== 'image';
    const needsText = !state.text || textOnly;
    const prepared = this.prepared.get(context)?.get(state.sourceId);
    const reuse = !state.text && target.refresh !== true && prepared?.id === state.sourceId;
    const needsImages = !textOnly && (!state.source || state.slots.length > 0 || reuse && prepared.images.length > 0);
    let complete, edit;
    if (needsText) {
      state.settingsTab = 'ai';
      complete = await this.llm.cloneProvider();
    }
    if (needsImages) {
      state.settingsTab = 'image';
      edit = await this.image.cloneProvider();
    }
    state.settingsTab = '';
    signal.throwIfAborted();
    if (!state.source || target.refresh === true || reuse) {
      if (!reuse) await publish({ stage: 'reading' });
      signal.throwIfAborted();
      const detail = reuse ? prepared : await this.readDetail(context, note, { navigate: target.refresh === true });
      signal.throwIfAborted();
      if (detail.id !== state.sourceId || context.disposed) throw new Error('账号或笔记发生变化');
      if (!detail.video && detail.expectedImages > detail.images.length) throw new Error('原图未加载完整，请在左侧查看全部配图后重试');
      if (!detail.images.length && !detail.video) throw new Error('未读到参考图片，请检查原笔记后重试');
      if (state.text && state.slots.length !== detail.images.length) throw new Error('原图数量已变化，无法匹配已生成图片');
      state.source = { title: detail.title, body: detail.body, tags: detail.tags, images: detail.images, author: detail.author, video: detail.video };
      if (!state.text) state.slots = detail.images.map(() => ({}));
      this.prepared.get(context)?.delete(state.sourceId);
    }
    if (needsText) {
      await publish({ stage: 'writing', writingStartedAt: Date.now() });
      signal.throwIfAborted();
      const text = await rewriteNote(complete, state.source, controller, job.brand);
      signal.throwIfAborted();
      if (textOnly && field !== 'copy') {
        state.text = { ...state.text, [field]: text[field] };
      } else {
        state.text = text;
        state.brandRevision = Object.keys(fields).length ? revision : null;
      }
      await publish({ textRevision: state.runId, textField: field });
    }
    if (textOnly) return;
    const pending = [];
    for (const [index, slot] of state.slots.entries()) {
      const needsImage = slot.error || (!slot.assetId && !target.failedOnly);
      if (regen ? index === target.index : needsImage) pending.push(index);
    }
    if (pending.length) await this.drawImages(job, pending, edit, publish);
  }

  // All accounts share the same image provider. Hand an available slot to the oldest waiter.
  async withImageSlot(signal, run) {
    signal.throwIfAborted();
    if (this.availableImageSlots > 0) {
      this.availableImageSlots--;
    } else {
      const { promise, resolve, reject } = Promise.withResolvers();
      const cancel = () => {
        if (this.imageWaiters.delete(resolve)) reject(signal.reason);
      };
      this.imageWaiters.add(resolve);
      signal.addEventListener('abort', cancel, { once: true });
      await promise;
      signal.removeEventListener('abort', cancel);
    }
    try {
      signal.throwIfAborted();
      await run();
    } finally {
      const [next] = this.imageWaiters;
      if (next) {
        this.imageWaiters.delete(next);
        next();
      } else this.availableImageSlots++;
    }
  }

  async drawImages(job, pending, edit, publish) {
    const { state, controller } = job;
    const { signal } = controller;
    const drawing = new Set();
    let blockingError;
    const progress = () => {
      const drawingIndices = [...drawing].sort((a, b) => a - b);
      return publish({ stage: 'drawing', drawingIndices, index: drawingIndices[0] ?? null });
    };
    const generateImage = async index => {
      try {
        const reference = await this.download(state.source.images[index], signal);
        signal.throwIfAborted();
        if (blockingError) return;
        const bytes = await edit(reference, imagePrompt(state.text, index, job.brand), signal);
        signal.throwIfAborted();
        state.slots[index] = { assetId: await this.store.put(state, bytes) };
      } catch (error) {
        signal.throwIfAborted();
        const message = failure(error);
        state.slots[index].error = message;
        const status = error?.providerStatus === undefined ? Number(message.match(/HTTP (\d{3})\b/)?.[1]) : error.providerStatus;
        if ([400, 401, 403, 404, 429].includes(status)) {
          state.settingsTab = 'image';
          blockingError ??= error;
        }
      }
    };
    const draw = async index => {
      if (blockingError) return;
      const previousId = state.slots[index].assetId;
      drawing.add(index);
      try {
        await progress();
        signal.throwIfAborted();
        if (!blockingError) await generateImage(index);
      } finally {
        drawing.delete(index);
      }
      await progress();
      if (previousId && state.slots[index].assetId !== previousId) await this.store.discard(state, previousId);
    };
    const worker = async () => {
      while (pending.length && !blockingError) {
        const index = pending.shift();
        try {
          await this.withImageSlot(signal, () => draw(index));
        } catch (error) {
          blockingError ??= error;
        }
      }
    };
    await publish({ stage: 'drawing' });
    await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, pending.length) }, worker));
    if (blockingError) throw blockingError;
  }

  cancel(accountId, runId) {
    const job = this.jobs.get(accountId);
    if (job && (!runId || job.state?.runId === runId)) job.controller.abort();
  }
}

module.exports = { NoteCloneService };
