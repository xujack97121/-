const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'global-model-settings-')));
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
  await fill('#ai-model-name', 'unsaved-text-model');
  await click('#settings-tab-image');
  await fill('#settings-panel-image .ai-setting-field input', 'http://127.0.0.1:12345/v1');
  await fill('#ai-model-name', 'fixture-image');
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
  console.log('PASS: isolated desktop settings opened, independent drafts and saved image configuration verified without model calls');
}

require('../../backend/main.cjs');
run().then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
