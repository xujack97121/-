const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { app, BrowserWindow, session } = require('electron');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'note-search-electron-')));
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('use-mock-keychain');
delete process.env.ELECTRON_RENDERER_URL;

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await check()) return;
    await sleep(80);
  }
  throw new Error(`超时：${label}`);
}

function results(keyword, start, count) {
  return Array.from({ length: count }, (_, offset) => {
    const index = start + offset;
    const number = keyword === '社交' || index === 2 ? index : index + 100;
    return {
      id: '65a2' + String(number).padStart(20, '0'),
      xsec_token: 'fixture-token',
      note_card: { display_title: index === 2 && keyword === '家具' ? '客厅里的小沙发' : keyword + index,
        cover: { url: `https://fixture.xhscdn.com/${keyword === '社交' ? 32 : 48}.png` },
        user: { nickname: '测试作者' }, interact_info: { liked_count: index } },
    };
  });
}

async function run() {
  await app.whenReady();
  await waitFor(() => BrowserWindow.getAllWindows()[0], '主窗口');
  const main = BrowserWindow.getAllWindows()[0];
  const contents = main.webContents;
  const evaluate = script => contents.executeJavaScript(script);
  const gallery = `document.querySelector('.panel-route:not([hidden]) .note-gallery')`;
  const titles = () => evaluate(`Array.from(${gallery}.querySelectorAll('.note-preview-title'), title => title.textContent)`);
  const progress = () => evaluate(`document.querySelector('.search-bar progress')?.value`);
  await waitFor(() => evaluate(`!!${gallery} && !!document.querySelector('.search-bar .primary')`), '关键词搜索');
  const account = main.contentView.children.find(view => view.webContents?.session !== session.defaultSession).webContents;
  account.setUserAgent('Mozilla/5.0 ElectronFixture');
  const { activeAccountId } = await evaluate('collectorDesktop.accounts.list()');
  const storage = `JSON.parse(localStorage.getItem('xhs-collector-workspaces-v2') || '{}')[${JSON.stringify(activeAccountId)}]`;
  await waitFor(() => evaluate(`!!${storage}`), '账号工作区');
  const legacy = {
    notes: Array.from({ length: 101 }, (_, index) => ({ id: 'legacy-' + index, title: '升级前的笔记' + index, likes: 8, source: '搜索' })),
    ui: { activeTab: 'search' },
  };
  await evaluate(`window.addEventListener('pagehide', () => localStorage.setItem('xhs-collector-workspaces-v2', ${JSON.stringify(JSON.stringify({ [activeAccountId]: legacy }))}), { once: true })`);
  await main.loadFile(path.resolve(__dirname, '../../dist/index.html'));
  await waitFor(() => evaluate(`${gallery}?.querySelector('.note-preview-title')?.textContent === '升级前的笔记100'`), '历史记录最近新增的在前');
  assert.equal((await titles()).length, legacy.notes.length, '采集数量不截断旧版历史记录');
  const covers = new Map([32, 48].map(size => [`/${size}.png`, fs.readFileSync(path.join(__dirname, `../../frontend/public/assets/app-icon-${size}.png`))]));
  let commentRequests = 0;
  let noteLoads = 0;
  const emptyId = '65a299999999999999999999';
  account.session.protocol.handle('https', request => {
    const url = new URL(request.url);
    if (url.hostname === 'fixture.xhscdn.com') return new Response(covers.get(url.pathname), { headers: { 'Content-Type': 'image/png' } });
    if (url.pathname === '/api/sns/web/v1/search/notes') {
      const params = url.searchParams;
      return Response.json({ data: { items: results(params.get('keyword'), Number(params.get('start')), Number(params.get('count'))) } });
    }
    if (url.pathname.startsWith('/explore/')) {
      noteLoads++;
      const noteId = url.pathname.split('/').pop();
      if (noteLoads === 1) {
        return new Response('', { status: 302, headers: { Location: url.origin + '/explore' + url.search + '&open=' + noteId } });
      }
      const html = `<main style="height:6000px">推荐页</main>
        <div id="noteContainer" style="position:fixed;top:10px">
          <div class="comments-container" style="overflow-y:auto;height:180px;width:320px">
            <div style="height:900px">评论列表</div>
          </div>
        </div>
        <script>fetch('/api/sns/web/v2/comment/page?note_id=${noteId}')</script>`;
      return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (url.pathname === '/explore' && url.searchParams.has('open')) {
      const html = `<main style="height:6000px">推荐页</main>
        <div id="noteContainer" style="position:fixed;top:10px;display:none">
          <div class="note-scroller" style="overflow-y:auto;height:180px;width:320px">
            <div class="note-content" style="height:900px">笔记正文</div>
          </div>
        </div>
        <script>
          const target = new URL(location.href);
          const id = target.searchParams.get('open');
          target.pathname = '/explore/' + id;
          target.searchParams.delete('open');
          addEventListener('load', () => setTimeout(() => {
            history.replaceState({}, '', target.href);
            document.querySelector('#noteContainer').style.display = 'block';
            const body = document.querySelector('.note-scroller');
            body.addEventListener('scroll', () => {
              body.insertAdjacentHTML('beforeend', '<div class="comments-container">评论列表</div>');
              fetch('/api/sns/web/v2/comment/page?note_id=' + id);
            }, { once: true });
          }, 150));
        </script>`;
      return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (url.pathname === '/api/sns/web/v2/comment/page') {
      if (url.searchParams.get('note_id') === emptyId) return Response.json({ success: true, data: { comments: [], has_more: false } });
      commentRequests++;
      return Response.json({ data: { comments: [{
        id: 'root', content: '这款沙发多宽？', user_info: { nickname: '顾客', user_id: '123456789012' },
        like_count: commentRequests, sub_comment_count: 1,
        sub_comments: [{ id: 'reply', content: '一米六', userInfo: { nickName: '店主', userId: '987654321098' } }],
      }, {
        id: 'unrelated', note_id: '65a200000000000000000000', content: '其他笔记评论', user: { nickname: '其他用户' },
      }] } });
    }
    return new Response('<main style="height:5000px">离线搜索页</main>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  });
  const fill = (selector, value) => evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const start = async keyword => {
    await fill('.keyword-input input', keyword);
    await click('.search-bar .primary');
    await waitFor(async () => new URL(account.getURL() || 'about:blank').searchParams.get('keyword') === keyword && !account.isLoading()
      && await progress() === 0, '搜索页和本轮进度：' + keyword);
  };
  const batch = async (startIndex, count, expected) => {
    await account.executeJavaScript(`fetch('/api/sns/web/v1/search/notes?start=${startIndex}&count=${count}&' + location.search.slice(1)).then(response => response.ok)`);
    await waitFor(async () => await progress() === expected, '本轮采集进度 ' + expected);
  };

  await start('社交');
  const priorRun = await evaluate('collectorDesktop.accounts.list().then(result => result.accounts[0].capture.runId)');
  await batch(1, 100, 100);
  await waitFor(async () => (await titles()).length === 100, '第一轮 100 条');
  const secondCover = `${gallery}.querySelector('article:nth-child(2) .note-preview-art img')?.naturalWidth`;
  await waitFor(() => evaluate(`${secondCover} === 32`), '第一轮笔记封面');
  await click('.panel-route:not([hidden]) .note-select-all input');
  await evaluate(`${gallery}.scrollTop = 900`);
  await start('家具');
  assert.equal((await titles()).length, 0, '新一轮等待期间不能显示历史笔记');
  assert.equal(await evaluate(`document.querySelector('.search-scope option:checked').textContent`), '本轮 · 家具');
  assert.equal(await evaluate(`${gallery}.scrollTop`), 0);
  await batch(1, 2, 2);
  const first = ['家具1', '客厅里的小沙发'];
  assert.deepEqual(await titles(), first, '流式显示本轮顺序，包括历史重复 ID 和标题未直接含关键词的笔记');
  await waitFor(() => evaluate(`${secondCover} === 48`), '重复笔记显示新返回的封面');
  assert.equal(await evaluate(`${gallery}.querySelectorAll('.is-selected').length`), 0);
  contents.send('collector:capture', { accountId: activeAccountId, runId: priorRun, kind: 'notes', notes: [{ id: 'stale', title: '迟到的旧笔记', likes: 9 }] });
  await batch(2, 99, 100);
  const expected = results('家具', 1, 100).map(item => item.note_card.display_title);
  assert.deepEqual(await titles(), expected, '达到目标后保留本轮，不从历史补齐');
  assert.equal(await evaluate(`document.querySelector('.library-count').textContent`), '100');
  if (process.env.XHS_TEST_SCREENSHOTS) {
    fs.mkdirSync(process.env.XHS_TEST_SCREENSHOTS, { recursive: true });
    await sleep(480);
    fs.writeFileSync(path.join(process.env.XHS_TEST_SCREENSHOTS, 'search-round.png'), (await contents.capturePage()).toPNG());
  }
  await click('.panel-route:not([hidden]) .note-select-all input');
  await click('.filter-toggle');
  await fill('.search-filters input', '99');
  assert.deepEqual(await titles(), ['家具99', '家具100']);
  assert.equal(await evaluate(`document.querySelector('.panel-route:not([hidden]) .selection-count').textContent`), '已选 2');
  const csv = await evaluate(`(async () => {
    const create = URL.createObjectURL;
    const click = HTMLAnchorElement.prototype.click;
    let exported;
    try {
      URL.createObjectURL = blob => { exported = blob; return create(blob); };
      HTMLAnchorElement.prototype.click = () => {};
      document.querySelector('.panel-route:not([hidden]) .action-row .spacer + button').click();
      return await exported.text();
    } finally {
      URL.createObjectURL = create;
      HTMLAnchorElement.prototype.click = click;
    }
  })()`);
  assert.equal(csv.trim().split('\n').length, 3);
  assert.match(csv, /家具99[\s\S]*家具100/);
  await click('.filter-reset');
  const scope = '.search-scope';
  const switchScope = value => evaluate(`(() => {
    const select = document.querySelector('${scope}');
    select.value = '${value}';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await switchScope('all');
  const total = legacy.notes.length + 199;
  assert.equal((await titles()).length, total, '历史记录保留且按笔记 ID 去重');
  assert.ok((await titles()).includes('升级前的笔记0'));
  assert.equal(await evaluate(`${gallery}.querySelectorAll('.is-selected').length`), 0);
  await switchScope('round');
  await waitFor(() => evaluate(`${storage}?.notes.length === ${total} && !${storage}.search.showAll`), '持久化本轮');
  contents.reload();
  await waitFor(() => evaluate(`${gallery}?.querySelectorAll('article').length === 100`).catch(() => false), '重载恢复本轮');
  assert.deepEqual(await titles(), expected);
  await click('.panel-route:not([hidden]) .note-select-all input');
  await click('.filter-toggle');
  await fill('.search-filters input', '99');
  const action = label => evaluate(`Array.from(document.querySelectorAll('.panel-route:not([hidden]) .action-menu button')).find(button => button.textContent === '${label}').click()`);
  await action('删除选中');
  await click('.filter-reset');
  assert.deepEqual(await titles(), expected.slice(0, 98), '删除选中只处理筛选后可见的笔记');
  await start('家具');
  await batch(4, 1, 1);
  await click('.search-bar .is-running');
  await waitFor(() => evaluate(`!document.querySelector('.search-bar .is-running')`), '提前停止');
  assert.deepEqual(await titles(), ['家具4'], '相同关键词再采集也只保留新一轮');
  await action('清空本轮');
  assert.deepEqual(await titles(), []);
  await switchScope('all');
  assert.equal((await titles()).length, total - 3, '清空本轮不清空其他记录');
  console.log('PASS: isolated Electron search rounds, live gallery, overlap, filters, history, reload and partial stop');

  const note = results('家具', 2, 1)[0];
  await click('[aria-label="采集评论：客厅里的小沙发"]');
  const stop = '[aria-label="停止评论采集"]';
  await waitFor(() => new URL(account.getURL()).pathname === '/explore/' + note.id, '推荐页跳转至笔记详情');
  assert.equal(await evaluate('collectorDesktop.accounts.list().then(result => result.accounts[0].capture.active)'), true,
    await evaluate(`document.querySelector('.comment-capture-status')?.textContent`));
  await waitFor(() => evaluate(`document.querySelector('.panel-route:not([hidden]) .comment-card-count strong')?.textContent === '2'`), '从笔记卡片开始采集主评论和回复');
  assert.equal(new URL(account.getURL()).pathname, '/explore/' + note.id);
  assert.equal(new URL(account.getURL()).searchParams.get('xsec_token'), note.xsec_token);
  await waitFor(() => evaluate(`${storage}?.comments.length === 2`), '评论按笔记保存');
  const comments = await evaluate(`${storage}.comments`);
  assert.deepEqual(comments.map(row => [row.noteId, row.nickname, row.authorId, row.content]), [
    [note.id, '顾客', '1234••••012', '这款沙发多宽？'],
    [note.id, '店主', '9876••••098', '一米六'],
  ]);
  assert.ok(await account.executeJavaScript(`document.querySelector('.note-scroller').scrollTop > 0`), '在窄窗口中滚动正文加载下方的评论区');
  assert.equal(await account.executeJavaScript('scrollY'), 0, '不滚动底下的推荐页');
  await click(stop);
  await waitFor(() => evaluate(`!document.querySelector('${stop}')`), '停止评论采集');
  await click('.comment-card-actions button:last-child');
  await waitFor(() => evaluate(`${storage}.comments[0].likes === 2`), '重新采集刷新评论点赞数');
  await waitFor(() => account.executeJavaScript(`document.querySelector('.comments-container').scrollTop > 0`), '滚动独立的评论区');
  await account.executeJavaScript(`document.body.insertAdjacentHTML('afterbegin', '<div class="login-modal">请登录</div>')`);
  await waitFor(() => evaluate(`document.querySelector('.comment-capture-status')?.textContent.includes('完成登录')`), '遇到登录提示停止并说明原因');
  await waitFor(() => evaluate(`${storage}.commentTasks[0].status === '采集失败'`), '登录受限后正确保存状态');
  assert.equal(await evaluate(`document.querySelector('${stop}')`), null);
  assert.equal(await evaluate(`${storage}.comments.length`), 2, '重复采集保留已有评论并去重');
  assert.equal(await evaluate(`${storage}.commentTasks.length`), 1, '同一篇笔记复用卡片');
  console.log('PASS: Electron note card to comment capture, replies, stop, retry, deduplication and storage');

  const visibleId = '65a288888888888888888888';
  const visibleUrl = 'https://www.xiaohongshu.com/explore/' + visibleId;
  await account.executeJavaScript(`(() => {
    history.replaceState({}, '', '/search_result/${visibleId}');
    document.body.innerHTML = '<div id="noteContainer"><div class="comments-container"><div class="comment-item"><a href="/user/profile/123456789012">顾客</a><div class="content">有其他尺寸吗？</div></div></div></div>';
  })()`);
  const before = noteLoads;
  await fill('#comment-note-link', visibleUrl);
  await click('.comment-add-form button');
  await waitFor(() => evaluate(`${storage}.comments.some(row => row.noteId === '${visibleId}' && row.content === '有其他尺寸吗？')`), '在已打开的目标笔记直接读取可见评论');
  assert.equal(noteLoads, before, '已打开目标笔记时保留左侧现场');
  await click(stop);
  await waitFor(() => evaluate(`!document.querySelector('${stop}')`), '停止读取当前笔记');
  const foldedId = '65a277777777777777777777';
  await account.executeJavaScript(`(() => {
    history.replaceState({}, '', '/explore/${foldedId}');
    document.body.innerHTML = '<div id="noteContainer" style="position:fixed"><div class="note-content">正文</div><div class="engage-bar"><button class="like-wrapper">7</button><button class="chat-wrapper">评论</button></div></div>';
    window.clicks = [];
    document.querySelector('.engage-bar').onclick = event => {
      window.clicks.push(event.target.className);
      if (event.target.className === 'chat-wrapper') document.querySelector('#noteContainer').insertAdjacentHTML('beforeend', '<div class="comments-container"><div class="empty">还没有评论</div></div>');
    };
  })()`);
  await fill('#comment-note-link', 'https://www.xiaohongshu.com/search_result/' + foldedId);
  await click('.comment-add-form button');
  await waitFor(() => evaluate(`${storage}.commentTasks.some(task => task.id === '${foldedId}' && task.status === '暂无评论')`), '打开收起的评论区并识别页面的空提示');
  assert.deepEqual(await account.executeJavaScript('window.clicks'), ['chat-wrapper'], '只点一次笔记评论入口');
  assert.equal(noteLoads, before);
  await fill('#comment-note-link', 'https://www.xiaohongshu.com/explore/' + emptyId);
  await click('.comment-add-form button');
  await waitFor(() => evaluate(`document.querySelector('.comment-capture-status')?.textContent.includes('暂无公开评论')`), '空评论与加载失败分开提示');
  await waitFor(() => evaluate(`${storage}.commentTasks.some(task => task.id === '${emptyId}' && task.status === '暂无评论')`), '记录已核对的空评论状态');
  assert.equal(await evaluate(`!!document.querySelector('${stop}')`), false);
  assert.equal(await evaluate(`${storage}.comments.length`), 3, '空结果保留其他笔记评论');
  console.log('PASS: feed transition, lazy note scroller, already-open note and confirmed empty comment page');
}

require('../../backend/main.cjs');
run().then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
