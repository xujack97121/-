const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'global-model-settings-')));
if (process.platform === 'darwin') {
  fs.writeFileSync(path.join(app.getPath('userData'), 'ai-settings.json'), JSON.stringify({
    version: 2, model: 'previous-model', baseUrl: 'https://previous.example.test', encryptedApiKey: 'legacy-ciphertext',
  }));
}
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('use-mock-keychain');
delete process.env.ELECTRON_RENDERER_URL;

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error(`超时：${label}`);
}

async function run() {
  await app.whenReady();
  await waitFor(() => BrowserWindow.getAllWindows()[0], '窗口');
  const contents = BrowserWindow.getAllWindows()[0].webContents;
  const evaluate = script => contents.executeJavaScript(script);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const fill = (selector, value) => evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const entry = 'button[aria-label="全局设置"]';
  await waitFor(() => evaluate(`!!document.querySelector('${entry}')`), '全局设置入口');
  await click(entry);
  await waitFor(() => evaluate(`!!document.querySelector('#settings-panel-ai fieldset:not(:disabled) #ai-model-name:not(:disabled)')`), '文本配置');
  const defaultModel = await evaluate(`document.querySelector('#ai-model-name').value`);
  if (process.platform === 'darwin') {
    assert.equal(defaultModel, 'previous-model');
    assert.equal(await evaluate("document.querySelector('.ai-api-key-field').textContent.includes('升级后需重填')"), true);
    assert.equal(await evaluate("document.querySelector('.ai-api-key-field').textContent.includes('明文')"), true);
    assert.equal(await evaluate("document.querySelector('#ai-api-key').value"), '');
    assert.equal(await evaluate("collectorDesktop.ai.getSettings().then(value => JSON.stringify(value).includes('legacy-ciphertext'))"), false);
    await fill('#ai-api-key', 'reentered-test-key');
    await click('.app-settings-modal footer .primary');
    await waitFor(() => evaluate("!!document.querySelector('.ai-key-masked')"), '升级后重新保存文案密钥');
    assert.equal(await evaluate("document.querySelector('.ai-key-status').textContent"), '已保存至本机');
    await click('.ai-clear-key input');
    await click('.app-settings-modal footer .primary');
    await waitFor(() => evaluate("document.querySelector('.settings-feedback')?.textContent.includes('API Key 已清除')"), '清除文案密钥');
  }
  await fill('#ai-model-name', 'unsaved-text-model');
  await click('#settings-tab-image');
  await fill('#settings-panel-image .ai-setting-field input', 'http://127.0.0.1:12345/v1');
  await fill('#ai-model-name', 'fixture-image');
  await fill('#ai-api-key', 'fixture-image-key');
  await click('.app-settings-modal footer .primary');
  await waitFor(() => evaluate(`document.querySelector('.settings-feedback [role="status"]')?.textContent.includes('设置已保存')`), '保存生图配置');
  await click('#settings-tab-ai');
  assert.equal(await evaluate(`document.querySelector('#ai-model-name').value`), 'unsaved-text-model');
  assert.equal(await evaluate(`collectorDesktop.ai.getSettings().then(settings => settings.model)`), defaultModel);
  await fill('#ai-model-name', defaultModel);
  await click('[aria-label="关闭设置"]');
  await click(entry);
  await click('#settings-tab-image');
  await waitFor(() => evaluate(`document.querySelector('#ai-model-name')?.value === 'fixture-image'`), '恢复已保存的生图模型');
  assert.equal(await evaluate("!!document.querySelector('.ai-key-masked')"), true);
  assert.equal(await evaluate("collectorDesktop.imageModel.getSettings().then(value => JSON.stringify(value).includes('fixture-image-key'))"), false);
  const requests = [];
  session.defaultSession.protocol.handle('https', request => {
    requests.push([request.method, request.url, request.headers.get('Authorization')]);
    if (request.headers.get('Authorization') === 'Bearer invalid-key') {
      return Response.json({ error: { message: 'Invalid API Key: invalid-key' } }, { status: 401 });
    }
    return Response.json({ data: [{ id: 'available-model' }] });
  });
  await click('#settings-tab-ai');
  const address = '#settings-panel-ai .ai-setting-field input';
  const canFetch = () => evaluate("document.querySelector('.ai-fetch-models').matches(':enabled')");
  const fetchCatalog = async () => {
    await click('.ai-fetch-models');
    await waitFor(() => evaluate("!!document.querySelector('.ai-model-option input[value=available-model]')"), '获取模型列表');
  };
  await fill('#ai-model-name', '');
  await fill(address, 'https://catalog.example.test/v1/chat/completions');
  assert.equal(await canFetch(), false, 'Remote services need a key');
  await fill('#ai-api-key', 'temporary-key');
  assert.equal(await canFetch(), true, 'A URL and API key must suffice without a model or save');
  assert.equal(await evaluate("document.querySelector('.app-settings-modal footer .primary').disabled"), true);
  assert.equal(await evaluate("document.querySelector('.app-settings-modal footer .button:not(.primary)').disabled"), true);
  await fetchCatalog();
  assert.deepEqual(requests, [['GET', 'https://catalog.example.test/v1/models', 'Bearer temporary-key']]);
  assert.equal(await evaluate('collectorDesktop.ai.getSettings().then(settings => settings.hasApiKey)'), false);
  assert.equal(await evaluate("document.querySelector('#ai-model-name').value"), '');
  await fill('#ai-api-key', 'new-key');
  assert.equal(await evaluate("!!document.querySelector('.ai-model-catalog')"), false);
  await fetchCatalog();
  await click('.ai-model-option input');
  assert.equal(await evaluate("document.querySelector('#ai-model-name').value"), 'available-model');
  await click('.app-settings-modal footer .primary');
  await waitFor(() => evaluate("!!document.querySelector('.ai-key-masked')"), '保存所选模型');
  await fill('#ai-model-name', '');
  await fetchCatalog();
  assert.deepEqual(requests.at(-1), ['GET', 'https://catalog.example.test/v1/models', 'Bearer new-key']);
  await fill(address, 'https://different.example.test/v1');
  assert.equal(await canFetch(), false, 'Saved key must not be reused on a different site');
  assert.equal(await evaluate("!!document.querySelector('.ai-model-catalog')"), false);
  await click('.ai-key-action');
  await fill('#ai-api-key', 'invalid-key');
  await click('.ai-fetch-models');
  await waitFor(() => evaluate("document.querySelector('.ai-model-catalog-error')?.textContent.includes('401')"), '密钥错误');
  assert.equal(await evaluate("document.querySelector('.ai-model-catalog-error').textContent.includes('invalid-key')"), false);
  await fill('#ai-model-name', 'manual-model');
  assert.equal(await evaluate("document.querySelector('.app-settings-modal footer .primary').disabled"), false);
  await fill('#ai-api-key', 'different-key');
  await fetchCatalog();
  assert.deepEqual(requests.at(-1), ['GET', 'https://different.example.test/v1/models', 'Bearer different-key']);
  assert.equal(await evaluate('collectorDesktop.ai.getSettings().then(settings => settings.baseUrl)'), 'https://catalog.example.test/v1/chat/completions');
  assert.equal(requests.length, 5);
  console.log('PASS: isolated image and LLM drafts, model discovery before saving, selection, saved-key and origin isolation');
}

require('../../backend/main.cjs');
run().then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
