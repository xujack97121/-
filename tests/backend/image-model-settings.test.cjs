const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { AiService } = require('../../backend/ai/ai-service.cjs');

test('global image and LLM configurations retain separate credentials across restarts', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'model-settings-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const requests = [];
  const makeService = profile => new AiService({ filePath: path.join(root, `${profile}.json`), profile, platform: 'win32',
    safeStorage: { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: buffer => buffer.toString() },
    fetchImpl: async (url, options) => {
      requests.push([url, options.method, options.headers.Authorization]);
      return new Response(JSON.stringify({ data: [{ id: 'test-image' }] }), { headers: { 'Content-Type': 'application/json' } });
    },
  });
  const llm = makeService('llm');
  const image = makeService('image');
  assert.equal((await image.getSettings()).baseUrl, '');
  assert.equal((await image.getSettings()).model, '');
  await llm.saveSettings({ baseUrl: 'https://text.example', model: 'text-model', apiKey: 'llm-secret' });
  await image.saveSettings({ baseUrl: 'https://image.example/v1/images/edits', apiKey: 'image-secret' });
  assert.equal((await image.getSettings()).model, '');
  const saved = await image.saveSettings({ model: 'test-image' });
  assert.equal(saved.baseUrl, 'https://image.example/v1');
  assert.equal(saved.hasApiKey, true);
  assert.equal(Object.hasOwn(saved, 'apiKey') || Object.hasOwn(saved, 'encryptedApiKey'), false);
  assert.ok(!(await fs.readFile(path.join(root, 'image.json'), 'utf8')).includes('image-secret'));
  assert.deepEqual(requests, []);
  const restored = makeService('image');
  assert.deepEqual(await restored.getSettings(), saved);
  assert.equal((await restored.listModels()).models[0].id, 'test-image');
  assert.deepEqual(requests, [['https://image.example/v1/models', 'GET', 'Bearer image-secret']]);
  assert.equal((await restored.saveSettings({ baseUrl: 'https://other.example' })).hasApiKey, false);
  assert.equal((await makeService('llm').getSettings()).hasApiKey, true);
  await assert.rejects(restored.saveSettings({ baseUrl: 'http://other.example' }), /HTTPS/);
});

test('macOS keeps model credentials local and replaces legacy keys without touching Keychain', async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mac-model-settings-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const requests = [];
  const makeService = profile => new AiService({
    profile, platform: 'darwin', filePath: path.join(root, `${profile}.json`),
    fetchImpl: async (url, options) => {
      requests.push([url, options.headers.Authorization]);
      return Response.json({ data: [{ id: 'available' }] });
    },
  });
  for (const profile of ['llm', 'image']) {
    const service = makeService(profile);
    const baseUrl = 'https://' + profile + '.example/v1';
    const legacy = { version: 2, baseUrl, model: 'old-model', encryptedApiKey: 'legacy-ciphertext' };
    await fs.writeFile(service.filePath, JSON.stringify(legacy));
    const original = await service.getSettings();
    assert.equal(original.keyStorage, 'local');
    assert.equal(original.model, legacy.model);
    assert.equal(original.baseUrl, baseUrl);
    assert.equal(original.hasApiKey, false);
    assert.equal(original.requiresApiKeyReentry, true);
    assert.equal(JSON.stringify(original).includes(legacy.encryptedApiKey), false);
    await assert.rejects(service.cloneProvider(), /重新填写/);
    await assert.rejects(service.listModels(), /重新填写/);
    assert.deepEqual(JSON.parse(await fs.readFile(service.filePath, 'utf8')), legacy);
    await service.saveSettings({ model: 'new-model' });
    assert.equal((await makeService(profile).getSettings()).requiresApiKeyReentry, true);
    const key = profile + '-new-secret';
    const saved = await service.saveSettings({ apiKey: key });
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.requiresApiKeyReentry, false);
    assert.equal(JSON.stringify(saved).includes(key), false);
    const file = JSON.parse(await fs.readFile(service.filePath, 'utf8'));
    assert.equal(file.apiKey, key);
    assert.equal(Object.hasOwn(file, 'encryptedApiKey'), false);
    if (process.platform !== 'win32') assert.equal((await fs.stat(service.filePath)).mode & 0o777, 0o600);
    const restored = makeService(profile);
    assert.deepEqual(await restored.getSettings(), saved);
    assert.equal(typeof await restored.cloneProvider(), 'function');
    await restored.listModels();
    await assert.rejects(restored.listModels({ baseUrl: 'https://other.example' }), /API Key/);
    await Promise.all([restored.saveSettings({ apiKey: '' }), restored.saveSettings({ model: 'edited' })]);
    assert.equal((await makeService(profile).getSettings()).hasApiKey, false);
    await restored.saveSettings({ apiKey: key });
    await restored.saveSettings({ baseUrl: 'https://other.example' });
    assert.equal((await makeService(profile).getSettings()).hasApiKey, false);
    assert.equal((await fs.readFile(service.filePath, 'utf8')).includes(key), false);
  }
  assert.deepEqual(requests, [
    ['https://llm.example/v1/models', 'Bearer llm-new-secret'],
    ['https://image.example/v1/models', 'Bearer image-new-secret'],
  ]);
});
