const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, nativeImage, session } = require('electron');
const { setTimeout: sleep } = require('node:timers/promises');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-studio-'));
const screenshots = process.env.XHS_TEST_SCREENSHOTS;
app.setPath('userData', profile);
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('use-mock-keychain');

async function run() {
  await app.whenReady();
  setTimeout(() => { console.error('Studio test timed out'); app.exit(1); }, 45000).unref();
  const fixture = nativeImage.createFromPath(path.resolve(__dirname, '../../frontend/public/assets/xhs-preview-apricot.png'));
  const crops = [[11, 87, 178], [199, 87, 163], [372, 87, 161], [11, 323, 178], [199, 323, 163], [372, 323, 161], [11, 561, 178], [199, 561, 163], [372, 561, 161]];
  const images = crops.map(([left, top, width], index) => {
    const size = [108, width, 144][index % 3];
    return fixture.crop({ x: left + Math.floor((width - size) / 2), y: top, width: size, height: 144 }).toPNG();
  });
  session.defaultSession.protocol.handle('https', request => {
    const url = new URL(request.url);
    const data = url.host === 'fixture.xhscdn.com' && images[Number(url.pathname.slice(1))];
    return data ? new Response(data, { headers: { 'content-type': 'image/png' } }) : new Response('', { status: 404 });
  });
  const window = new BrowserWindow({ show: false, width: 1440, height: 880, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const contents = window.webContents;
  const evaluate = script => contents.executeJavaScript(script);
  const waitFor = async (script, label) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(script)) return;
      await sleep(50);
    }
    throw new Error(`超时：${label}`);
  };
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const snapshot = async name => {
    if (!screenshots) return;
    fs.mkdirSync(screenshots, { recursive: true });
    await sleep(400);
    fs.writeFileSync(path.join(screenshots, `studio-${name}.png`), (await contents.capturePage()).toPNG());
  };
  const measure = async (name, selectors) => {
    const overflow = await evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(selectors)})).filter(element =>
      element.clientWidth && (element.scrollWidth > element.clientWidth + 1 || element.getBoundingClientRect().right > innerWidth + 1)
    ).map(element => [element.className, element.scrollWidth, element.clientWidth])`);
    assert.deepEqual(overflow, [], name);
  };
  const motion = value => contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  const entry = path.resolve(__dirname, '../../dist/index.html');
  const load = async notes => {
    const data = { 'current-browser': { notes, search: { selectedIds: [] }, ui: { keyword: '生活方式', activeTab: 'search' } } };
    await evaluate(`window.addEventListener('pagehide', () => localStorage.setItem('xhs-collector-workspaces-v2', ${JSON.stringify(JSON.stringify(data))}), { once: true })`);
    await window.loadFile(entry);
    await waitFor(`document.querySelector('.note-gallery') !== null`, '采集页面');
    assert.equal(await evaluate(`document.querySelector('.library-count').textContent`), String(notes.length), '离线测试笔记数量');
  };
  await window.loadFile(entry);
  await waitFor(`!!document.querySelector('.note-gallery')`, '工作台');
  contents.debugger.attach();
  await motion('no-preference');
  await load([]);
  const ribbon = `document.querySelector('.motion-ribbon > div svg path')?.getAttribute('d')`;
  await waitFor(`!!${ribbon}`, 'Remotion 入场');
  const first = await evaluate(ribbon);
  await waitFor(`${ribbon} !== ${JSON.stringify(first)} && !!${ribbon}`, '时间线推进');
  await sleep(2000);
  const samples = await evaluate(`new Promise(resolve => {
    const values = [];
    const timer = setInterval(() => {
      const host = document.querySelector('.motion-ribbon');
      values.push({
        path: ${ribbon},
        width: host.querySelector('clipPath rect')?.width.baseVal.value,
        scanning: Boolean(host.querySelector('circle')),
      });
      if (values.length === 35) {
        clearInterval(timer);
        resolve(values);
      }
    }, 250);
  })`);
  assert.ok(samples.every(sample => sample.path && sample.width > 215.9 && !sample.scanning), '空闲波形应完整显示，不重播展开或扫描');
  for (let start = 0; start < samples.length - 3; start++) {
    assert.ok(new Set(samples.slice(start, start + 4).map(sample => sample.path)).size > 1, '跨越循环边界后波形仍持续飘动');
  }
  await click('.tabs button:nth-child(2)');
  await waitFor(`document.querySelector('.tabs .active')?.textContent === '笔记评论'`, '切换到评论');
  await click('.tabs button:first-child');
  await waitFor(`document.querySelector('.tabs .active')?.textContent === '笔记采集'`, '切回采集');
  assert.equal(await evaluate(`document.querySelector('.motion-ribbon clipPath rect').width.baseVal.value`), 216, '切换模块不重播波形入场');
  console.log('PASS: Remotion entrance and continuous idle drift across the full loop and navigation');
  await snapshot('empty');
  await motion('reduce');
  await waitFor(`!!document.querySelector('.motion-collection > svg') && !document.querySelector('.task-motion > div')`, '减少动态效果');
  const notes = ['午后的窗边，最近喜欢的家居小物', '春日光影｜在家也能拍出自然感', '长沙的周末，从一顿晚饭开始', '咖啡日记｜一杯热拿铁的时间', '给书桌添一点春天', '雪山脚下的第一场日落', '我的晨间护肤记录', '用一盏灯改造客厅角落', '草莓季的第一块蛋糕'].map((title, index) => ({
    id: `studio-${index}`, title, author: ['木与白', '野原日记', '星期天见'][index % 3], type: index === 1 ? '视频' : '笔记',
    coverUrl: `https://fixture.xhscdn.com/${index}`, likes: (index + 1) * 372, link: `https://www.xiaohongshu.com/explore/studio-${index}`,
  }));
  await load(notes);
  const active = '.panel-route:not([hidden])';
  await waitFor(`document.querySelector('${active} .note-preview-art img')?.naturalWidth > 0`, '离线原图');
  const base = '.titlebar, .tabs, .workbench, .module-head, .panel-route, .panel-body, .note-gallery, .search-bar, .clone-panel, .automation-workspace, .comment-controls';
  for (const width of [1440, 980, 390]) {
    window.setSize(width, 860);
    await waitFor(`innerWidth === ${width}`, '宽度');
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    for (const label of ['笔记采集', '笔记评论', '找达人', '自动化', 'AI 草稿', '品牌档案']) {
      await evaluate(`Array.from(document.querySelectorAll('.tabs button')).find(button => button.textContent === '${label}').click()`);
      await waitFor(`document.querySelector('.tabs .active')?.textContent === '${label}'`, label);
      if (label === '品牌档案') {
        await waitFor(`document.querySelectorAll('.brand-node').length === 9`, '品牌图谱');
        await measure('品牌图谱', '.brand-graph, .brand-node, .brand-body, .brand-interview, .brand-page');
      }
      await measure(`${label} ${width}`, base);
      if (label === '笔记采集') {
        await snapshot(`gallery-${width}`);
        await evaluate(`document.querySelector('${active} article').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: innerWidth - 6, clientY: innerHeight - 8 }))`);
        await waitFor(`!!document.querySelector('.context-menu')`, `右键菜单 ${width}`);
        assert.ok(await evaluate(`((rect) => rect.right <= innerWidth && rect.bottom <= innerHeight)(document.querySelector('.context-menu').getBoundingClientRect())`));
        await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))`);
        await click('.collection-switch button:last-child');
        await waitFor(`!!document.querySelector('${active} .author-layout')`, '作者任务');
        await measure(`作者 ${width}`, base);
        await click('.collection-switch button:first-child');
      } else if (width === 980) await snapshot(label);
    }
    await click('[aria-label="全局设置"]');
    await waitFor(`!!document.querySelector('.app-settings-modal')`, '全局设置');
    for (const tab of ['ai', 'image', 'general']) {
      await click(`#settings-tab-${tab}`);
      await waitFor(`!document.querySelector('#settings-panel-${tab}').hidden`, tab);
      await measure(`设置 ${width} ${tab}`, '.app-settings-modal, .settings-tabs, .app-settings-modal footer, [role="tabpanel"], .ai-settings-body');
      if (width === 980 && tab === 'ai') await snapshot('settings');
    }
    await click('[aria-label="关闭设置"]');
  }
  window.setSize(1440, 880);
  await click('.account-dashboard-toggle');
  await waitFor(`!!document.querySelector('.data-dashboard-footer button')`, '看板');
  await measure('看板', '.data-dashboard, .data-dashboard-toolbar');
  await snapshot('dashboard');
  await click('.data-dashboard-footer button');
  await waitFor(`!!document.querySelector('.analysis-view .analytics-page')`, '分析');
  await measure('分析', '.analytics-page, .analysis-view .workspace');
  await snapshot('analysis');
  console.log('PASS: reduced motion, gallery, menus, settings, dashboard and all six modules at 1440/980/390');
}

run().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
app.on('quit', () => fs.rmSync(profile, { recursive: true, force: true }));
