const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'note-clone-electron-'));
const id = '65a200000000000000000001';
const note = { id, title: '卡片标题', author: '测试作者', likes: 10, type: '笔记', source: '作者', link: `https://www.xiaohongshu.com/explore/${id}?xsec_token=fixture` };
const image = 'https://fixture.xhscdn.com/first.png';
const store = 'xhs-collector-workspaces-v2';
app.setPath('userData', directory);
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('no-proxy-server');
delete process.env.ELECTRON_RENDERER_URL;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, label) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await check()) return;
    await sleep(80);
  }
  throw new Error(`超时：${label}`);
}

async function run() {
  await app.whenReady();
  await waitFor(() => BrowserWindow.getAllWindows()[0], '主窗口');
  const contents = BrowserWindow.getAllWindows()[0].webContents;
  const evaluate = script => contents.executeJavaScript(script);
  const rendered = () => evaluate(`Boolean(document.querySelector('.note-gallery') && window.collectorDesktop)`);
  await waitFor(rendered, '工作台');
  const { accounts, activeAccountId } = await evaluate('collectorDesktop.accounts.list()');
  const owner = accounts.find(account => account.id === activeAccountId);
  const accountView = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents?.session !== session.defaultSession);
  accountView.webContents.setUserAgent('Mozilla/5.0 ElectronFixture');
  await accountView.webContents.session.protocol.handle('https', () => new Response(`<main id="noteContainer"><div id="detail-title">完整标题</div><div id="detail-desc">第一段<br>第二段<a class="tag">#话题</a></div><div class="swiper-slide"><img src="${image}"></div><div class="comments-container"><img src="https://fixture.xhscdn.com/avatar.png"></div></main>`, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
  await waitFor(() => evaluate(`!!JSON.parse(localStorage.getItem('${store}') || '{}')[${JSON.stringify(owner.id)}]`), '账号存储');
  contents.setUserAgent('Mozilla/5.0 ElectronFixture');
  session.defaultSession.protocol.handle('https', request => request.url === image
    ? new Response('<svg xmlns="http://www.w3.org/2000/svg" width="36" height="45"><rect width="36" height="45" fill="teal"/></svg>', { headers: { 'content-type': 'image/svg+xml' } })
    : new Response('', { status: 404 }));
  contents.send('collector:capture', { accountId: owner.id, runId: 'fixture-run', kind: 'author', notes: [
    { ...note, images: [image], coverUrl: 'https://fixture.xhscdn.com/expired' },
    { ...note, id: 'legacy', title: '旧记录没有图片', source: '搜索', type: '视频', link: '', likes: null },
    { ...note, id: 'expired', title: '缩略图已失效', source: '搜索', coverUrl: 'https://fixture.xhscdn.com/expired', link: '' },
  ], comments: [] });
  const gallery = `document.querySelector('.panel-route:not([hidden]) .note-gallery')`;
  await waitFor(() => evaluate(`${gallery}?.querySelector('img')?.naturalWidth === 36 && ${gallery}.querySelectorAll('.note-text-cover').length === 2`), '加载首图及无图回退');
  await evaluate(`${gallery}.querySelector('input[type="checkbox"]').click()`);
  assert.equal(await evaluate(`document.querySelector('.panel-route:not([hidden]) .note-select-all input').indeterminate`), true);
  await evaluate(`document.querySelector('.panel-route:not([hidden]) .note-select-all input').click()`);
  assert.equal(await evaluate(`${gallery}.querySelectorAll('.is-selected').length`), 3);
  await evaluate(`${gallery}.querySelector('article').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:800,clientY:400}))`);
  await waitFor(() => evaluate(`!!document.querySelector('.context-menu')`), '卡片右键菜单');
  await evaluate(`document.querySelector('.context-menu button:nth-child(2)').click()`);
  assert.equal(await evaluate(`${gallery}.querySelectorAll('.is-selected').length`), 0);
  const mainWindow = BrowserWindow.getAllWindows()[0];
  for (const width of [1440, 980]) {
    mainWindow.setSize(width, 860);
    await waitFor(() => evaluate(`innerWidth === ${width}`), '测试窗口大小');
    assert.ok(await evaluate(`getComputedStyle(${gallery}.querySelector('.note-grid')).gridTemplateColumns.split(' ').length >= 2 && ${gallery}.scrollWidth <= ${gallery}.clientWidth + 1`));
  }
  const cloneButton = `document.querySelector('.panel-route:not([hidden]) button[aria-label^="一键克隆"]')`;
  await waitFor(() => evaluate(`!!${cloneButton}`), '搜索结果卡片');
  await evaluate(`${cloneButton}.click()`);
  const editor = `document.querySelector('.clone-panel textarea')`;
  await waitFor(() => evaluate(`${editor}?.value === '第一段\\n第二段'`), '详情正文');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.clone-media img'), img => img.src)`), [image]);
  assert.equal(await evaluate(`document.querySelector('.clone-panel input:last-of-type[placeholder]').value`), '#话题');
  await evaluate(`(function(){const editor=${editor};Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(editor,'我修改的正文');editor.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const tab = label => evaluate(`Array.from(document.querySelectorAll('.tabs button')).find(btn => btn.textContent === ${JSON.stringify(label)}).click()`);
  await tab('作者笔记'); await waitFor(() => evaluate(`!!${cloneButton}`), '作者结果卡片');
  assert.equal(await evaluate(`${gallery}.querySelectorAll('article').length`), 1);
  await evaluate(`${cloneButton}.click()`);
  await waitFor(() => evaluate(`${editor}?.value === '我修改的正文'`), '已有草稿');
  assert.equal(await evaluate(`document.querySelectorAll('.clone-panel select option').length`), 1);
  await evaluate(`collectorDesktop.accounts.add({name:'隔离测试账号',platform:'xhs'})`);
  await waitFor(() => evaluate(`document.querySelector('.tabs [aria-current="page"]')?.textContent === '搜索笔记'`), '切换账号');
  await tab('笔记草稿');
  await waitFor(() => evaluate(`!!document.querySelector('.clone-empty')`), '另一账号没有草稿');
  await evaluate(`collectorDesktop.accounts.switch(${JSON.stringify(owner.id)})`);
  await waitFor(() => evaluate(`${editor}?.value === '我修改的正文'`), '恢复账号');
  contents.reload();
  await waitFor(() => evaluate(`${editor}?.value === '我修改的正文'`).catch(() => false), '重载后恢复本地草稿');
  console.log('PASS: isolated Electron search/author clone, actual IPC + fixture detail, media, edits, duplicate, account isolation and reload');
}

require('../../backend/main.cjs');
run().then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
