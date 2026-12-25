const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { CloneStore } = require('../../backend/operations/clone-store.cjs');
const { NoteCloneService } = require('../../backend/operations/note-clone-service.cjs');
const { exportDraft } = require('../../backend/operations/note-clone-export.cjs');
const { createImageEditor, downloadReference } = require('../../backend/ai/reference-images.cjs');
const { AiService } = require('../../backend/ai/ai-service.cjs');
const account = { id: 'account-a', platform: 'xhs' };
const note = { id: '65a200000000000000000001' };
const source = { ...note, author: 'user-private', link: 'https://www.xiaohongshu.com/?xsec_token=secret',
  title: '原标题', body: '原正文', tags: ['#话题'], images: Array.from({ length: 5 }, (_, index) => `https://fixture.xhscdn.com/${index}.png`) };
const output = { title: '新标题', body: '新正文', tags: ['新话题'], style: '简洁', images: source.images.map((_, index) => `配图${index}`) };
const icon = size => fs.readFile(path.join(__dirname, `../../frontend/public/assets/app-icon-${size}.png`));

async function fixture(testContext, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clone-test-'));
  testContext.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new CloneStore(root);
  const progress = [], prompts = [], calls = [];
  const service = new NoteCloneService({ store,
    readDetail: async () => source, onProgress: state => progress.push(state), download: async url => url,
    llm: { cloneProvider: async () => async messages => { prompts.push(messages); return output; } },
    image: { cloneProvider: async () => async (url, prompt) => {
      calls.push({ url, prompt });
      if (calls.length === 3) throw new Error('失败测试');
      return icon(32);
    } }, ...overrides });
  return { service, store, root, calls, prompts, progress };
}

test('brand interviews merge verified fields, retain the conversation and isolate concurrent or invalid changes', async context => {
  const { service, root, store } = await fixture(context);
  const { brands } = service;
  const conversation = [];
  const first = { name: '云杉日记', intro: '轻户外品牌', audience: '周末徒步的上班族' };
  const replies = [
    { reply: '用户最在意什么？', changes: first },
    { reply: '还有什么要补充的？', changes: { needs: '方便收纳', name: '', intro: null } },
    { reply: '错误的字段', changes: { name: '错误', apiKey: 'invalid' } },
    { changes: { name: '缺少回复' } },
  ];
  service.llm.cloneProvider = async () => async messages => {
    conversation.push(JSON.parse(messages[1].content));
    return replies.shift();
  };
  const initial = await brands.read(account.id);
  const input = { revision: initial.revision, message: '云杉日记，轻户外品牌，面向周末徒步的上班族' };
  const sending = brands.update(account, input);
  await assert.rejects(brands.update(account, input), /正在更新/);
  const firstTurn = await sending;
  assert.deepEqual(firstTurn.fields, first);
  await assert.rejects(brands.update(account, input), /重新载入/);
  const second = await brands.update(account, { revision: 1, message: '方便收纳' });
  assert.deepEqual(conversation[1].fields, first);
  assert.equal(conversation[1].lastQuestion, '用户最在意什么？');
  assert.equal(conversation[1].history.at(-2).content, input.message);
  assert.deepEqual(second.fields, { ...first, needs: '方便收纳' });
  assert.deepEqual(await new CloneStore(root).readBrand(account.id), second);
  assert.deepEqual((await brands.read('account-b')).fields, {});
  await assert.rejects(brands.update(account, { revision: 2, message: '一次失败' }), /无法识别/);
  await assert.rejects(brands.update(account, { revision: 2, message: '另一次失败' }), /回复不完整/);
  assert.deepEqual(await brands.read(account.id), second);
  const edited = await brands.update(account, { revision: 2, changes: { intro: '', audience: '初次徒步的家长' } });
  assert.deepEqual(edited.fields, { name: first.name, needs: '方便收纳', audience: '初次徒步的家长' });
  const reset = await brands.update(account, { revision: 3, reset: true });
  assert.deepEqual(reset.messages, []);
  assert.deepEqual(reset.fields, {});
  await store.removeAccount(account.id);
  assert.deepEqual(await brands.read(account.id), initial);
});

test('a cancelled interview ignores late model output and releases the account lock', async context => {
  const { service } = await fixture(context);
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  service.llm.cloneProvider = async () => async (_messages, controller) => {
    started.resolve(controller.signal);
    return delayed.promise;
  };
  const job = service.brands.update(account, { revision: 0, message: '我的品牌是云杉' }, 12);
  const signal = await started.promise;
  service.brands.cancelForSender(13);
  assert.equal(signal.aborted, false);
  service.brands.cancelForSender(12);
  assert.equal(signal.aborted, true);
  delayed.resolve({ reply: '收到', changes: { name: '云杉' } });
  await assert.rejects(job, /已停止/);
  assert.equal((await service.brands.read(account.id)).revision, 0);
  assert.equal(service.brands.jobs.size, 0);
});

test('one saved brand per run reaches text and image prompts, while retries and existing drafts use current facts', async context => {
  const { service, calls, prompts, store } = await fixture(context);
  const original = { name: '云杉日记', audience: '上班族', visual: '松石绿', avoid: '禁止夸张承诺' };
  await store.saveBrand({ accountId: account.id, revision: 1, fields: original,
    messages: [{ role: 'user', content: '私密访谈上下文' }] });
  const complete = await service.llm.cloneProvider();
  service.llm.cloneProvider = async () => async messages => {
    await service.brands.update(account, { revision: 1, changes: { name: '新品牌', visual: '暖黄' } });
    return complete(messages);
  };
  const draft = await service.start(account, note);
  assert.equal(draft.brandRevision, 1);
  assert.deepEqual(JSON.parse(prompts[0][1].content).brand,
    { 品牌名: '云杉日记', 用户画像: '上班族', 视觉风格: '松石绿', 表达禁忌: '禁止夸张承诺' });
  assert.ok(calls.every(call => call.prompt.includes('松石绿') && call.prompt.includes('云杉日记')));
  assert.doesNotMatch(JSON.stringify({ draft, prompts, calls }), /私密访谈上下文/);
  service.llm.cloneProvider = async () => complete;
  const retry = await service.start(account, note, 'retry', { failedOnly: true });
  assert.match(calls.at(-1).prompt, /暖黄/);
  assert.equal(prompts.length, 1);
  const rewrite = await service.start(account, note, 'regenerate', { field: 'copy' });
  assert.equal(JSON.parse(prompts.at(-1)[1].content).brand.品牌名, '新品牌');
  assert.equal(rewrite.brandRevision, 2);
  assert.deepEqual(rewrite.slots, retry.slots);
  assert.equal(calls.length, 6);
  const { mergeGeneration, restoreDrafts } = await import('../../frontend/src/features/note-clone/drafts.js');
  const manual = restoreDrafts([{ sourceId: note.id, title: '手动标题', dirty: { title: true } }])[0];
  assert.equal(mergeGeneration(manual, rewrite).title, output.title);
  await service.start({ ...account, id: 'account-b' }, note);
  assert.equal(JSON.parse(prompts.at(-1)[1].content).brand, undefined);
  assert.doesNotMatch(calls.at(-1).prompt, /松石绿|上班族|新品牌/);
});

test('five-image draft, retry only the third slot, resume, compare, regenerate, export and isolate assets', async context => {
  const { service, calls, prompts, progress, store, root } = await fixture(context);
  const partial = await service.start(account, note);
  assert.equal(partial.stage, 'partial');
  assert.equal(partial.slots[2].error, '失败测试');
  assert.deepEqual(calls.map(call => call.url), source.images);
  assert.match(calls[1].prompt, /配图1/);
  assert.doesNotMatch(JSON.stringify(prompts), /xsec_token|user-private|xhscdn|account-a/);
  assert.ok(progress.some(item => item.stage === 'writing'));
  const first = partial.slots[0].assetId;
  assert.equal((await new CloneStore(root).read(account.id, note.id)).slots[0].assetId, first);
  assert.equal((await service.start(account, note)).stage, 'partial');
  assert.equal(calls.length, 5);
  const done = await service.start(account, note, 'retry');
  assert.equal(done.stage, 'done');
  assert.equal(done.text.tags, '#新话题');
  assert.equal(prompts.length, 1);
  assert.equal(calls.length, 6);
  assert.equal(calls[5].url, source.images[2]);
  assert.equal(done.slots[0].assetId, first);
  await assert.rejects(store.asset('other', note.id, first));
  await assert.rejects(store.asset(account.id, note.id, '../state.json'));
  const exported = await exportDraft(root, { sourceId: note.id, text: '编辑后的正文', images: done.slots.map(slot => slot.assetId) }, undefined,
    asset => store.asset(account.id, note.id, asset));
  assert.equal(exported.saved, 5);
  assert.deepEqual(await fs.readFile(path.join(exported.folder, '03.png')), await icon(32));
  const regenerated = await service.start(account, note, 'regenerate', { field: 'image', index: 0 });
  assert.notEqual(regenerated.slots[0].assetId, first);
  assert.equal(calls.length, 7);
  const rewritten = await service.start(account, note, 'regenerate', { field: 'title' });
  assert.equal(rewritten.textField, 'title');
  assert.equal(calls.length, 7);
  assert.equal(prompts.length, 2);
  const { mergeGeneration, restoreDrafts } = await import('../../frontend/src/features/note-clone/drafts.js');
  const draft = restoreDrafts([{ sourceId: note.id, title: '保留标题', dirty: { title: true } }])[0];
  assert.equal(mergeGeneration(draft, done).title, '保留标题');
  assert.equal(mergeGeneration(draft, rewritten).title, '新标题');
  await store.remove(account.id, note.id);
  assert.equal(await store.read(account.id, note.id), null);
});

test('a busy draft file retries the same snapshot without regenerating text or images', async context => {
  const { service, store, prompts, calls } = await fixture(context);
  const rename = fs.rename;
  const attempts = [];
  context.mock.method(fs, 'rename', async (temp, file) => {
    const snapshot = JSON.parse(await fs.readFile(temp, 'utf8'));
    if (snapshot.stage === 'partial') {
      attempts.push(temp);
      const code = ['EPERM', 'EBUSY', 'EACCES'][attempts.length - 1];
      if (code) throw Object.assign(new Error('file in use'), { code });
    }
    return rename(temp, file);
  });
  const result = await service.start(account, note);
  assert.equal(result.stage, 'partial');
  assert.deepEqual(attempts, Array(4).fill(attempts[0]));
  assert.equal(prompts.length, 1);
  assert.equal(calls.length, source.images.length);
  const saved = await store.read(account.id, note.id);
  assert.equal(saved.stage, 'partial');
  assert.deepEqual(saved.slots, result.slots);
});

test('a failed draft replacement preserves the previous revision and cleans up the temporary file', async context => {
  const { store } = await fixture(context);
  const draft = { accountId: account.id, sourceId: note.id, revision: 1 };
  await store.save(draft);
  const rename = context.mock.method(fs, 'rename', async () => {
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  });
  await assert.rejects(store.save({ ...draft, revision: 2 }), { code: 'ENOSPC' });
  assert.equal(rename.mock.callCount(), 1);
  assert.deepEqual(await store.read(account.id, note.id), draft);
  assert.deepEqual(await fs.readdir(store.directory(account.id, note.id)), ['state.json']);
});

test('three images run concurrently, refill out of order, and save by source index', { timeout: 5000 }, async context => {
  const { service, store, progress } = await fixture(context);
  const started = source.images.map(() => Promise.withResolvers());
  const edits = source.images.map(() => Promise.withResolvers());
  const running = new Set();
  const order = [];
  service.image.cloneProvider = async () => async (url, prompt) => {
    const index = source.images.indexOf(url);
    running.add(index);
    order.push(index);
    started[index].resolve();
    assert.match(prompt, new RegExp('配图' + index));
    try { return await edits[index].promise; }
    finally { running.delete(index); }
  };
  const run = service.start(account, note);
  await started[2].promise;
  assert.deepEqual([...running], [0, 1, 2]);
  edits[1].resolve(await icon(48));
  await started[3].promise;
  assert.deepEqual([...running], [0, 2, 3]);
  const snapshot = await service.getState(account.id, note.id);
  assert.deepEqual(snapshot.drawingIndices, [0, 2, 3]);
  assert.equal(snapshot.slots[0].assetId, undefined);
  assert.deepEqual((await store.asset(account.id, note.id, snapshot.slots[1].assetId)).bytes, await icon(48));
  edits[2].reject(new Error('HTTP 503'));
  await started[4].promise;
  assert.deepEqual([...running], [0, 3, 4]);
  const bytes = await icon(32);
  for (const i of [4, 3, 0]) edits[i].resolve(bytes);
  const result = await run;
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
  assert.equal(result.stage, 'partial');
  assert.deepEqual(result.slots.map(slot => slot.error), [undefined, undefined, 'HTTP 503', undefined, undefined]);
  assert.deepEqual(result.drawingIndices, []);
  assert.ok(progress.every((s, i) => s.revision === i + 1 && s.drawingIndices.length <= 3));
  assert.deepEqual((await store.read(account.id, note.id)).slots, result.slots);
});

test('retry failed images in a legacy draft skips both successful and never-started slots', async context => {
  const { service, store, calls, prompts } = await fixture(context);
  const saved = { accountId: account.id, sourceId: note.id, text: output, source, stage: 'stopped',
    slots: [{ assetId: 'previous' }, { error: 'HTTP 503' }, {}, { error: 'HTTP 503' }, {}] };
  await store.save(saved);
  const partial = await service.start(account, note, 'retry', { failedOnly: true });
  assert.deepEqual(calls.map(call => call.url), [source.images[1], source.images[3]]);
  assert.deepEqual(partial.slots.map(slot => Boolean(slot.assetId)), [true, true, false, true, false]);
  assert.equal(partial.slots[0].assetId, 'previous');
  assert.equal(partial.stage, 'partial');
  await service.start(account, note, 'retry', { failedOnly: true });
  assert.equal(calls.length, 2);
  const redraw = { field: 'image', index: 1 };
  const failed = await service.start(account, note, 'regenerate', redraw);
  assert.equal(failed.slots[1].assetId, partial.slots[1].assetId);
  assert.equal(failed.slots[1].error, '失败测试');
  const retried = await service.start(account, note, 'regenerate', redraw);
  assert.notEqual(retried.slots[1].assetId, partial.slots[1].assetId);
  assert.equal(retried.slots[1].error, undefined);
  assert.equal(prompts.length, 0);
  assert.deepEqual(calls.slice(2).map(call => call.url), [source.images[1], source.images[1]]);
});

test('accounts share three slots and stopping a queued or active draft never starts more images', { timeout: 5000 }, async context => {
  const { service, store } = await fixture(context);
  const other = { ...account, id: 'account-b' };
  const started = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  const release = Promise.withResolvers();
  const signals = [];
  service.onProgress = state => {
    if (state.accountId === other.id && state.stage === 'drawing') waiting.resolve();
  };
  service.image.cloneProvider = async () => async (_url, _prompt, signal) => {
    signals.push(signal);
    if (signals.length === 3) started.resolve();
    await release.promise;
    return icon(32);
  };
  const first = service.start(account, note);
  await started.promise;
  const second = service.start(other, note);
  await waiting.promise;
  await new Promise(resolve => setImmediate(resolve));
  service.cancel(other.id);
  assert.equal((await second).stage, 'stopped');
  service.cancel(account.id);
  assert.equal(signals.length, 3);
  assert.ok(signals.every(signal => signal.aborted));
  await assert.rejects(service.start(account, note, 'retry'), /已有复刻/);
  release.resolve();
  const stopped = await first;
  assert.equal(stopped.stage, 'stopped');
  assert.deepEqual(stopped.drawingIndices, []);
  assert.ok(stopped.slots.every(slot => !slot.assetId && !slot.error));
  await store.save({ ...stopped, active: true, stage: 'drawing', drawingIndices: [0, 1, 2] });
  assert.deepEqual((await store.read(account.id, note.id)).drawingIndices, []);
  assert.equal((await service.start(account, note, 'retry')).stage, 'done');
});

test('rate limit stops new images and waits for other in-flight images to save', { timeout: 5000 }, async context => {
  const { service, store } = await fixture(context);
  const allStarted = Promise.withResolvers();
  const limited = Promise.withResolvers();
  let count = 0;
  service.image.cloneProvider = async () => async url => {
    if (++count === 3) allStarted.resolve();
    if (url === source.images[0]) {
      await allStarted.promise;
      throw new Error('HTTP 429');
    }
    await limited.promise;
    return icon(32);
  };
  service.onProgress = state => { if (state.slots[0]?.error) limited.resolve(); };
  const result = await service.start(account, note);
  assert.equal(count, 3);
  assert.equal(result.stage, 'failed');
  assert.equal(result.settingsTab, 'image');
  assert.equal(result.slots[0].error, 'HTTP 429');
  assert.deepEqual(result.slots.map(s => Boolean(s.assetId)), [false, true, true, false, false]);
  assert.deepEqual((await store.read(account.id, note.id)).slots, result.slots);
});

test('card sync is independent of model configuration and preserves each prepared note across retries', async context => {
  const reads = [];
  const other = { id: '65a200000000000000000002' };
  const { service, prompts, calls } = await fixture(context, {
    readDetail: async (owner, selected) => {
      reads.push([owner.id, selected.id]);
      return { ...source, id: selected.id, body: selected.id === note.id ? '甲的正文' : '乙的正文' };
    },
    llm: { cloneProvider: async () => { throw new Error('缺少配置'); } },
  });
  await service.prepare(account, note);
  assert.equal((await service.start(account, note)).settingsTab, 'ai');
  await service.prepare(account, other);
  assert.deepEqual([prompts.length, calls.length], [0, 0]);
  service.llm.cloneProvider = async () => async () => output;
  assert.equal((await service.start(account, note, 'retry')).source.body, '甲的正文');
  assert.equal((await service.start(account, other)).source.body, '乙的正文');
  assert.deepEqual(reads, [[account.id, note.id], [account.id, other.id]]);
});

test('preflight, cancellation, process interruption and malformed text never silently run paid image requests', async context => {
  const { service, store, calls } = await fixture(context, { llm: { cloneProvider: async () => { throw new Error('缺少配置'); } } });
  const failed = await service.start(account, note);
  assert.equal(failed.settingsTab, 'ai');
  assert.equal(failed.source, undefined);
  service.llm.cloneProvider = async () => async () => ({ ...output, images: [] });
  assert.match((await service.start(account, note, 'retry')).notice, /仿写结果不完整/);
  service.llm.cloneProvider = async () => async () => output;
  service.onProgress = state => { if (state.stage === 'drawing') service.cancel(account.id, state.runId); };
  const run = service.start(account, note, 'retry');
  await assert.rejects(service.start(account, note), /已有复刻/);
  const stopped = await run;
  assert.equal(stopped.stage, 'stopped');
  assert.equal(stopped.text.title, output.title);
  await store.save({ ...stopped, active: true });
  assert.equal((await store.read(account.id, note.id)).active, false);
  assert.equal(calls.length, 0);
});

test('OpenAI-compatible image editing sends one actual multipart reference and rejects unsafe or copied output', async () => {
  const original = await icon(32), generated = await icon(128);
  let response = { b64_json: generated.toString('base64') };
  const edit = createImageEditor({ settings: { model: 'test-model' }, apiKey: 'test-key', endpoint: 'https://example.org/v1/images/edits',
    request: async (url, options) => {
      assert.match(url, /images\/edits$/);
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer test-key');
      assert.equal(options.body.get('model'), 'test-model');
      assert.deepEqual(Buffer.from(await options.body.get('image').arrayBuffer()), original);
      return Response.json({ data: [response] });
    } });
  const invoke = () => edit(original, '测试提示词', new AbortController().signal);
  assert.deepEqual(await invoke(), generated);
  response = { url: 'http://127.0.0.1/private' };
  await assert.rejects(invoke(), /外部地址/);
  response = { b64_json: original.toString('base64') };
  await assert.rejects(invoke(), /原样返回/);
  await assert.rejects(downloadReference('https://other.example.org/a.png'), /参考图/);
});

test('HTTP 503 distinguishes the edit request from the result download', async () => {
  const reference = await icon(32);
  const endpoint = 'https://example.org/v1/images/edits';
  const unavailable = () => new Response('', { status: 503 });
  const invoke = request => createImageEditor({ settings: { model: 'test-model' }, endpoint, request })(reference, '测试', new AbortController().signal);
  await assert.rejects(invoke(unavailable), /生图请求失败（HTTP 503），服务暂时不可用/);
  await assert.rejects(invoke(url => url === endpoint ? Response.json({ data: [{ url: 'https://example.org/result' }] }) : unavailable()), /成图下载失败（HTTP 503）/);
});

test('text adapter supports both protocols without sending analysis prompts', async context => {
  const { root } = await fixture(context);
  for (const wireApi of ['chat_completions', 'responses']) {
    const service = new AiService({ filePath: path.join(root, `${wireApi}.json`),
      safeStorage: { isEncryptionAvailable: () => false, encryptString() {}, decryptString() {} }, fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.stream, true);
      assert.equal((body.input || body.messages)[0].content, '仿写');
      if (wireApi === 'responses') assert.equal(body.store, false);
      const content = JSON.stringify(output);
      return Response.json({ output_text: content, choices: [{ message: { content } }] });
    } });
    await service.saveSettings({ baseUrl: 'http://127.0.0.1:1234', model: 'fixture', wireApi });
    const complete = await service.cloneProvider();
    assert.deepEqual(await complete([{ role: 'user', content: '仿写' }], new AbortController()), output);
  }
});

test('a stalled rewrite times out after eight idle minutes and retries from the saved source only on demand', async context => {
  let reads = 0;
  const { service, root, calls, store } = await fixture(context, { readDetail: async () => { reads++; return source; } });
  const requested = Promise.withResolvers();
  let requests = 0;
  service.llm = new AiService({
    filePath: path.join(root, 'llm.json'), platform: 'darwin',
    fetchImpl: async (url, options) => {
      requests++;
      if (requests > 1) return Response.json({ output_text: JSON.stringify(output) });
      return new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        requested.resolve(options.signal);
      });
    },
  });
  await service.llm.saveSettings({ baseUrl: 'https://relay.example', model: 'test', apiKey: 'fixture-key', wireApi: 'responses' });
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = service.start(account, note);
  const signal = await requested.promise;
  context.mock.timers.tick(480_000 - 1);
  assert.equal(signal.aborted, false);
  assert.equal((await service.getState(account.id, note.id)).stage, 'writing');
  context.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  const failed = await pending;
  assert.match(failed.notice, /文案生成超时/);
  assert.equal(failed.stage, 'failed');
  assert.equal(failed.text, undefined);
  assert.equal((await store.read(account.id, note.id)).source.body, source.body);
  assert.deepEqual([reads, requests, calls.length], [1, 1, 0]);
  const retried = await service.start(account, note, 'retry');
  assert.equal(retried.text.body, output.body);
  assert.deepEqual([reads, requests, calls.length], [1, 2, source.images.length]);
});
