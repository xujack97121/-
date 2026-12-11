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
  const makeService = profile => new AiService({ filePath: path.join(root, `${profile}.json`), profile,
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
