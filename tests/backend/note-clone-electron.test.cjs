const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { app, BrowserWindow, session, nativeImage } = require('electron');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'note-clone-electron-'));
const id = '65a200000000000000000001';
const note = { id, title: '卡片标题', author: '测试作者', likes: 10, type: '笔记', source: '作者', link: `https://www.xiaohongshu.com/explore/${id}?xsec_token=fixture` };
const image = 'https://fixture.xhscdn.com/first.png';
const batchId = '65a200000000000000000007';
const batchImages = Array.from({ length: 8 }, (_, i) => 'https://fixture.xhscdn.com/slide-' + (i + 1) + '.png');
const store = 'xhs-collector-workspaces-v2';
app.setPath('userData', directory);
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('use-mock-keychain');
delete process.env.ELECTRON_RENDERER_URL;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, label) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await check()) return;
    await sleep(80);
  }
  throw new Error(`超时：${label}`);
}

async function reloadWorkspace(contents) {
  const loaded = once(contents, 'did-finish-load', { signal: AbortSignal.timeout(12000) });
  contents.reload();
  await loaded;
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
  const fixture = nativeImage.createFromPath(path.join(__dirname, '../../frontend/public/assets/app-icon-128.png'));
  const portrait = fixture.crop({ x: 16, y: 0, width: 96, height: 128 }).toPNG();
  const landscape = fixture.crop({ x: 0, y: 16, width: 128, height: 96 }).toPNG();
  const landscapeUrl = 'https://fixture.xhscdn.com/landscape.png';
  const missingId = '65a200000000000000000003';
  const visits = [];
  accountView.webContents.on('did-navigate', (_event, url) => visits.push(new URL(url).pathname));
  const previews = new Map([[image, portrait], [landscapeUrl, landscape]]);
  for (const url of batchImages) previews.set(url, portrait);
  const imageResponse = request => previews.has(request.url)
    ? new Response(previews.get(request.url), { headers: { 'content-type': 'image/png' } })
    : new Response('', { status: 404 });
  await accountView.webContents.session.protocol.handle('https', request => {
    const url = new URL(request.url);
    if (url.hostname.endsWith('.xhscdn.com')) return imageResponse(request);
    const images = url.pathname.endsWith(batchId) ? batchImages : [image];
    const slides = images.map(src => `<div class="swiper-slide"><img src="${src}"></div>`).join('');
    return new Response(`<main id="noteContainer"><div id="detail-title">完整标题</div><div id="detail-desc">第一段<br>第二段<a class="tag">#话题</a></div>${slides}<div class="comments-container"><img src="https://fixture.xhscdn.com/avatar.png"></div></main>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  });
  await waitFor(() => evaluate(`!!JSON.parse(localStorage.getItem('${store}') || '{}')[${JSON.stringify(owner.id)}]`), '账号存储');
  contents.setUserAgent('Mozilla/5.0 ElectronFixture');
  session.defaultSession.protocol.handle('https', imageResponse);
  contents.send('collector:capture', { accountId: owner.id, runId: 'fixture-run', kind: 'author', notes: [
    { ...note, images: [image], coverUrl: 'https://fixture.xhscdn.com/expired', avatarUrl: image },
    { ...note, id: '65a200000000000000000004', title: '视频横图', source: '搜索', type: '视频', link: '', likes: 12500, coverUrl: landscapeUrl },
    { ...note, id: missingId, title: '旧记录没有图片', source: '搜索', link: note.link.replace(id, missingId), likes: null },
    { ...note, id: '65a200000000000000000005', title: '缩略图已失效', source: '搜索', coverUrl: 'https://fixture.xhscdn.com/expired', link: '' },
    { ...note, id: '65a200000000000000000006', title: '第一张配图作为封面，标题最多显示两行，多余的文字应当省略', source: '搜索', images: [image] },
  ].reverse(), comments: [] });
  const gallery = `document.querySelector('.panel-route:not([hidden]) .note-gallery')`;
  await waitFor(() => evaluate(`${gallery}?.querySelector('.note-preview-art img')?.naturalWidth === 96 && ${gallery}.querySelectorAll('.note-cover-missing').length === 2`), '加载首图及无图回退');
  assert.equal(await evaluate(`${gallery}.querySelectorAll('.note-text-cover, .note-preview-type').length`), 0);
  assert.equal(await evaluate(`${gallery}.querySelectorAll('.note-preview-video').length`), 1);
  assert.equal(await evaluate(`${gallery}.querySelector('.note-preview-art img').src.startsWith('blob:')`), true);
  assert.equal(await evaluate(`${gallery}.querySelector('.note-avatar img').naturalWidth`), 96);
  assert.equal(await evaluate(`${gallery}.querySelector('article:nth-child(2) .note-preview-likes').textContent`), '1.3万');
  assert.equal(await evaluate(`${gallery}.querySelector('article .note-preview-title').textContent`), note.title);
  assert.equal(await evaluate(`${gallery}.querySelector('.note-preview-art').textContent`), '');
  assert.equal(await evaluate(`localStorage.getItem('${store}').includes('blob:')`), false);
  await evaluate(`${gallery}.querySelector('article:nth-child(3) .note-cover-missing').click()`);
  await waitFor(() => evaluate(`${gallery}.querySelector('article:nth-child(3) .note-preview-art img')?.naturalWidth === 96`), '仅在手动打开对应笔记后补图');
  previews.delete(landscapeUrl);
  assert.equal(await evaluate(`(async () => (await collectorDesktop.noteCovers.get(${JSON.stringify(owner.id)}, {id:'65a200000000000000000004',sources:['${landscapeUrl}']}))?.type)()`), 'png');
  await evaluate(`${gallery}.querySelector('input[type="checkbox"]').click()`);
  assert.equal(await evaluate(`document.querySelector('.panel-route:not([hidden]) .note-select-all input').indeterminate`), true);
  await evaluate(`document.querySelector('.panel-route:not([hidden]) .note-select-all input').click()`);
  assert.equal(await evaluate(`${gallery}.querySelectorAll('.is-selected').length`), 5);
  await evaluate(`${gallery}.querySelector('article').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:800,clientY:400}))`);
  await waitFor(() => evaluate(`!!document.querySelector('.context-menu')`), '卡片右键菜单');
  await evaluate(`document.querySelector('.context-menu button:nth-child(2)').click()`);
  assert.equal(await evaluate(`${gallery}.querySelectorAll('.is-selected').length`), 0);
  for (const width of [1440, 980]) {
    const viewSize = { width, height: 860 };
    contents.enableDeviceEmulation({
      screenPosition: 'desktop', screenSize: viewSize, viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 0, viewSize, scale: 1,
    });
    await waitFor(() => evaluate(`innerWidth === ${width}`), `测试页面宽度 ${width}`);
    assert.ok(await evaluate(`getComputedStyle(${gallery}.querySelector('.note-grid')).gridTemplateColumns.split(' ').length >= 2 && ${gallery}.scrollWidth <= ${gallery}.clientWidth + 1`));
    await waitFor(() => evaluate(`(() => {
      const cards = Array.from(${gallery}.querySelectorAll('article'), card => card.getBoundingClientRect());
      const [portrait, landscape] = cards;
      return landscape.height < portrait.height && cards.some(card => card.top > landscape.top && card.top < portrait.bottom)
        && cards.every((card, index) => cards.slice(index + 1).every(other => card.bottom <= other.top || other.bottom <= card.top || card.right <= other.left + 1 || other.right <= card.left + 1));
    })()`), '横竖原图按高度错落、不重叠');
  }
  const cloneButton = `document.querySelector('.panel-route:not([hidden]) button[aria-label^="一键复刻"]')`;
  const leftPath = () => new URL(accountView.webContents.getURL()).pathname;
  await waitFor(() => evaluate(`!!${cloneButton}`), '搜索结果卡片');
  if (process.env.XHS_TEST_SCREENSHOTS) fs.writeFileSync(path.join(process.env.XHS_TEST_SCREENSHOTS, 'gallery.png'), (await contents.capturePage()).toPNG());
  contents.disableDeviceEmulation();
  assert.equal(leftPath(), `/explore/${missingId}`);
  await evaluate(`${cloneButton}.click()`);
  const editor = `document.querySelector('.clone-panel textarea')`;
  await waitFor(() => leftPath() === `/explore/${id}`, '未配置模型时，卡片点击即同步左侧原笔记');
  await waitFor(() => evaluate(`${editor}?.value === '第一段\\n第二段'`), '详情正文');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.clone-media img'), img => img.src)`), [image]);
  assert.equal(await evaluate(`document.querySelector('#clone-tags').value`), '#话题');
  await waitFor(() => evaluate(`document.querySelector('.clone-status').textContent.includes('配置文案模型')`), '原笔记同步后提示模型配置');
  assert.equal(visits.filter(pathname => pathname === `/explore/${id}`).length, 1);
  await evaluate(`(function(){const editor=${editor};Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(editor,'我修改的正文');editor.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const tab = label => evaluate(`Array.from(document.querySelectorAll('.tabs button, .collection-switch button')).find(btn => btn.textContent === ${JSON.stringify(label)}).click()`);
  await tab('笔记采集');
  await tab('作者笔记'); await waitFor(() => evaluate(`!!${cloneButton}`), '作者结果卡片');
  assert.equal(await evaluate(`${gallery}.querySelectorAll('article').length`), 1);
  await accountView.webContents.loadURL(note.link.replace(id, missingId));
  await evaluate(`${cloneButton}.click()`);
  await waitFor(() => leftPath() === `/explore/${id}`, '作者卡片已有草稿仍同步左侧原笔记');
  await waitFor(() => evaluate(`${editor}?.value === '我修改的正文' && !document.querySelector('.clone-status').textContent.includes('同步原笔记')`), '重新同步后保留手动修改');
  assert.equal(visits.filter(pathname => pathname === `/explore/${id}`).length, 2);
  assert.equal(await evaluate(`document.querySelectorAll('.clone-panel select option').length`), 1);
  await evaluate(`collectorDesktop.accounts.add({name:'隔离测试账号',platform:'xhs'})`);
  await waitFor(() => evaluate(`document.querySelector('.tabs [aria-current="page"]')?.textContent === '笔记采集'`), '切换账号');
  assert.equal(await evaluate(`collectorDesktop.noteCovers.get(${JSON.stringify(owner.id)}, {id:'${id}',sources:['${image}']})`), null);
  await tab('AI 草稿');
  await waitFor(() => evaluate(`!!document.querySelector('.clone-empty')`), '另一账号没有草稿');
  await evaluate(`collectorDesktop.accounts.switch(${JSON.stringify(owner.id)})`);
  await waitFor(() => evaluate(`${editor}?.value === '我修改的正文'`), '恢复账号');
  await reloadWorkspace(contents);
  await waitFor(() => evaluate(`${editor}?.value === '我修改的正文'`), '重载后恢复本地草稿');
  await verifyGeneration({ contents, evaluate, owner, tab, editor, accountView, leftPath, visits });
  console.log('PASS: isolated Electron search/author clone, actual IPC + fixture detail, media, edits, duplicate, account isolation and reload');
}

async function verifyGeneration({ contents, evaluate, owner, tab, editor, accountView, leftPath, visits }) {
  const requests = [];
  const batchCalls = [];
  const writingGate = Promise.withResolvers();
  const retryGate = Promise.withResolvers();
  let batch = false;
  const original = fs.readFileSync(path.join(__dirname, '../../frontend/public/assets/app-icon-32.png'));
  const generated = fs.readFileSync(path.join(__dirname, '../../frontend/public/assets/app-icon-48.png'));
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ path: request.url, bytes: Buffer.concat(chunks), authorization: request.headers.authorization });
    response.setHeader('content-type', 'application/json');
    const text = { title: '仿写标题', body: '新正文', tags: ['新话题'], images: batch ? batchImages.map((_, i) => '配图' + i) : ['封面'] };
    if (request.url.endsWith('/completions') && requests.length === 2) {
      response.setHeader('content-type', 'text/event-stream');
      const content = JSON.stringify(text);
      const delta = part => 'data: ' + JSON.stringify({ choices: [{ delta: { content: part } }] }) + '\n\n';
      response.write(delta(content.slice(0, 8)));
      await writingGate.promise;
      response.end(delta(content.slice(8)) + 'data: [DONE]\n\n');
      return;
    }
    if (batch && request.url.endsWith('/edits')) {
      const number = Number(requests.at(-1).bytes.toString().match(/第 (\d+)\/8 张/)?.[1]);
      batchCalls.push(number);
      const attempt = batchCalls.filter(item => item === number).length;
      if (attempt === 2) await retryGate.promise;
      if ((attempt === 1 && [3, 7, 8].includes(number)) || (attempt === 2 && number === 7)) {
        response.writeHead(503).end('{}');
        return;
      }
    }
    response.end(JSON.stringify(request.url.endsWith('/edits') ? { data: [{ b64_json: generated.toString('base64') }] } :
      { choices: [{ message: { content: JSON.stringify(text) } }], output_text: JSON.stringify(text) }));
  });
  const realFetch = globalThis.fetch;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = `http://127.0.0.1:${server.address().port}`;
    globalThis.fetch = (url, options) => url === image || batchImages.includes(url) ? Promise.resolve(new Response(original, { headers: { 'content-type': 'image/png' } })) : realFetch(url, options);
    await evaluate(`collectorDesktop.ai.saveSettings({ baseUrl: '${address}', model:'fake-text', wireApi:'chat_completions', apiKey: 'fake-text-key' })`);
    await evaluate(`collectorDesktop.imageModel.saveSettings({ baseUrl: '${address}/v1/images/edits', model: 'fake-image', apiKey: 'fake-image-key' })`);
    await evaluate('collectorDesktop.imageModel.testConnection()');
    await tab('笔记采集');
    const newId = '65a200000000000000000002';
    contents.send('collector:capture', { accountId: owner.id, runId: 'second', kind: 'notes', notes: [
      { ...note, id: newId, link: note.link.replace(id, newId), title: 'AI测试' },
    ], comments: [] });
    const action = `document.querySelector('.panel-route:not([hidden]) button[aria-label="一键复刻：AI测试"]')`;
    await waitFor(() => evaluate(`!!${action}`), '一键复刻');
    await evaluate(`${action}.click()`);
    await waitFor(() => requests.length >= 2 && evaluate("/已用时 [1-9][0-9]* 秒/.test(document.querySelector('.clone-status[data-stage=writing]')?.textContent)"), '文案生成计时');
    assert.equal(requests.length, 2, '文案完成后才开始配图');
    assert.equal(JSON.parse(requests[1].bytes).stream, true);
    writingGate.resolve();
    const ready = `!!document.querySelector('.clone-status[data-stage=done]') && document.querySelector('#clone-title')?.value === '仿写标题' && document.querySelector('.clone-hero img')?.naturalWidth === 48`;
    await waitFor(() => evaluate(ready), 'AI生成图片与文案');
    assert.equal(leftPath(), `/explore/${newId}`);
    assert.equal(visits.filter(pathname => pathname === `/explore/${newId}`).length, 1);
    await waitFor(() => evaluate(`document.querySelector('.clone-status[data-stage=done] .task-motion svg circle[cy="-1"]')?.r.baseVal.value >= 15.9`), '复刻完成对勾');
    await sleep(1950);
    assert.ok(await evaluate(`Math.abs(Number(document.querySelector('.clone-status .task-motion svg path[pathLength]').getAttribute('stroke-dashoffset'))) < 0.001`), '完成动画结束后保留对勾');
    assert.equal(await evaluate(`document.querySelectorAll('.clone-steps .complete').length`), 3);
    assert.equal(await evaluate(`${editor}.value`), '新正文');
    assert.deepEqual(requests.map(item => item.path), ['/v1/images/edits', '/v1/chat/completions', '/v1/images/edits']);
    assert.deepEqual(requests.map(item => item.authorization), ['Bearer fake-image-key', 'Bearer fake-text-key', 'Bearer fake-image-key']);
    assert.ok(requests[2].bytes.includes(original));
    assert.doesNotMatch(requests[1].bytes.toString(), /xsec_token|fixture.xhscdn/);
    if (process.env.XHS_TEST_SCREENSHOTS) fs.writeFileSync(path.join(process.env.XHS_TEST_SCREENSHOTS, 'draft.png'), (await contents.capturePage()).toPNG());
    await evaluate(`document.querySelector('.clone-media button[aria-pressed]').click()`);
    await waitFor(() => evaluate(`${editor}.value === '第一段\\n第二段'`), '对比原稿');
    await evaluate(`document.querySelector('.clone-media button[aria-pressed]').click()`);
    await tab('笔记采集');
    await accountView.webContents.loadURL(note.link);
    await evaluate(`${action}.click()`);
    await waitFor(() => leftPath() === `/explore/${newId}`, '已生成的笔记也要同步左侧');
    await waitFor(() => evaluate(`${ready} && !document.querySelector('.clone-status').textContent.includes('同步原笔记')`), '已有生成图文');
    assert.equal(requests.length, 3, '重复点击只同步左侧，不重复生成');
    await waitFor(() => evaluate(`JSON.parse(localStorage.getItem('${store}'))[${JSON.stringify(owner.id)}].drafts[0].textRevision`), '持久化');
    await reloadWorkspace(contents);
    await waitFor(() => evaluate(ready), '重载恢复生成图片');
    assert.equal(requests.length, 3);
    await tab('笔记采集');
    const firstCard = `document.querySelector('.panel-route:not([hidden]) button[aria-label="一键复刻：卡片标题"]')`;
    await evaluate(`${firstCard}.click()`);
    const start = `document.querySelector('.clone-status[data-stage=failed] button.primary:enabled')`;
    await waitFor(() => leftPath() === `/explore/${id}` && evaluate(`${editor}?.value === '我修改的正文' && ${start}?.textContent === '开始复刻'`), '恢复旧草稿并同步原笔记后可开始复刻');
    assert.equal(requests.length, 3);
    await accountView.webContents.loadURL(note.link.replace(id, newId));
    const visitsBeforeStart = visits.length;
    await evaluate(`${start}.click()`);
    await waitFor(() => requests.length > 3, '开始复刻已请求文案');
    await waitFor(() => evaluate(ready), '开始复刻使用之前同步的原稿，并保存完整图文');
    assert.equal(visits.length, visitsBeforeStart, '开始复刻不得再次导航');
    assert.equal(leftPath(), `/explore/${newId}`);
    assert.equal(await evaluate(`${editor}.value`), '我修改的正文');
    assert.deepEqual(requests.slice(3).map(item => item.path), ['/v1/chat/completions', '/v1/images/edits']);
    console.log('PASS: card synchronizes left page before generation, start reuses the source without navigation');
    console.log('PASS: mock HTTP text + multipart edits, generated image preview, compare, Remotion and restart without repeated calls');
    batch = true;
    await tab('笔记采集');
    contents.send('collector:capture', { accountId: owner.id, runId: 'batch', kind: 'notes', notes: [
      { ...note, id: batchId, link: note.link.replace(id, batchId), title: '并行复刻' },
    ], comments: [] });
    const batchButton = `document.querySelector('.panel-route:not([hidden]) button[aria-label="一键复刻：并行复刻"]')`;
    await waitFor(() => evaluate(`!!${batchButton}`), '多图笔记');
    await evaluate(`${batchButton}.click()`);
    await waitFor(() => evaluate(`document.querySelector('.clone-panel select')?.value === '${batchId}'`), '打开多图草稿');
    await waitFor(() => batchCalls.length >= 8, '八张图片均已请求');
    const retryButton = `document.querySelector('.clone-status[data-stage=partial] button.primary')`;
    await waitFor(() => evaluate(`${retryButton}?.textContent === '重试失败图片（3）'`), '三张失败可重试');
    assert.deepEqual(batchCalls.slice().sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(await evaluate(`document.querySelectorAll('.clone-thumbs .needs-retry').length`), 3);
    await evaluate(`(() => {
      const thumbnail = document.querySelector('.clone-thumbs [aria-label="第 7 张"]');
      thumbnail.scrollIntoView({ inline: 'center', block: 'nearest' });
      thumbnail.click();
    })()`);
    await waitFor(() => evaluate(`document.querySelector('.clone-media [role=alert]')?.textContent.includes('生图请求失败（HTTP 503）')`), '503 提示');
    if (process.env.XHS_TEST_SCREENSHOTS) {
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      fs.writeFileSync(path.join(process.env.XHS_TEST_SCREENSHOTS, 'failed.png'), (await contents.capturePage()).toPNG());
    }
    await evaluate(`${retryButton}.click()`);
    await waitFor(() => batchCalls.length === 11, '三张并行重试');
    assert.deepEqual(batchCalls.slice(8).sort(), [3, 7, 8]);
    assert.equal(await evaluate(`document.querySelectorAll('.clone-thumbs [aria-busy=true]').length`), 3);
    assert.ok(await evaluate(`document.querySelector('.clone-status').textContent.includes('正在生成第 3、7、8 张')`));
    if (process.env.XHS_TEST_SCREENSHOTS) fs.writeFileSync(path.join(process.env.XHS_TEST_SCREENSHOTS, 'retry.png'), (await contents.capturePage()).toPNG());
    retryGate.resolve();
    await waitFor(() => evaluate(`${retryButton}?.textContent === '重试失败图片（1）'`), '单张失败');
    const single = `document.querySelector('.clone-media > button')`;
    assert.equal(await evaluate(`${single}.textContent`), '重试这张图');
    await evaluate(`${single}.click()`);
    await waitFor(() => evaluate(`!!document.querySelector('.clone-status[data-stage=done]') && document.querySelectorAll('.clone-thumbs img').length === 8`), '补齐八张图片');
    assert.deepEqual(batchCalls.slice(11), [7]);
    assert.equal(requests.filter(item => item.path.endsWith('/completions')).length, 3, '重试图片不重写文案');
    console.log('PASS: retry only 3/7/8 in parallel, then retry only 7, preserving all other images and text');
  } catch (error) {
    const panel = await evaluate(`({
      stage: document.querySelector('.clone-status')?.dataset.stage,
      message: document.querySelector('.clone-stage-copy > span')?.textContent,
      preview: document.querySelector('.clone-hero img')?.naturalWidth,
    })`).catch(() => null);
    console.error('Clone fixture:', JSON.stringify({ panel, paths: requests.map(item => item.path), batchCalls }));
    throw error;
  } finally { writingGate.resolve(); retryGate.resolve(); globalThis.fetch = realFetch; server.close(); }
}

require('../../backend/main.cjs');
run().then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
