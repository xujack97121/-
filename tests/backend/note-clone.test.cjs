const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { normalizeCapture } = require('../../backend/capture/normalizer.cjs');
const { imageUrl, isSourcePage, readNoteDetail } = require('../../backend/capture/note-clone.cjs');
const { exportDraft } = require('../../backend/operations/note-clone-export.cjs');

const id = '65a200000000000000000001';
const link = `https://www.xiaohongshu.com/explore/${id}`;
const images = ['https://sns-webpic-qc.xhscdn.com/a', 'https://sns-webpic-qc.xhscdn.com/b'];
test('search and author cards keep available text and images without inventing detail', () => {
  const card = { title: '标题', desc: '第一行\n第二行', user: { nickname: '作者' }, tag_list: [{ name: '旅行' }], image_list: images.map(url => ({ url_default: url })) };
  const search = normalizeCapture('/search/notes', [{ id, note_card: card }]).notes[0];
  assert.deepEqual([search.body, search.tags, search.images], [card.desc, '#旅行', images]);
  const author = normalizeCapture('/user_posted', [{ id, title: '标题', user: card.user, cover: { url: images[1] } }]).notes[0];
  assert.equal(author.body, undefined);
  assert.deepEqual(author.images, images.slice(1));
});
test('only the selected note and safe platform images qualify', async () => {
  assert.ok(isSourcePage(link, id));
  assert.equal(isSourcePage(link + '/other', id), false);
  assert.equal(imageUrl('https://sns.xhscdn.com.bad.example/a'), '');
  assert.equal(imageUrl('https://foo:pwd@sns.xhscdn.com/a'), '');
  await assert.rejects(readNoteDetail({ view: {}, capture: { active: true } }, { id }, null), /任务进行中/);
});
test('generation without a prepared source cannot navigate away from another note', async () => {
  const context = { capture: {}, operation: {}, view: { webContents: {
    getURL: () => link.replace(id, 'b'.repeat(24)),
    loadURL: () => assert.fail('generation must not navigate'),
  } } };
  await assert.rejects(readNoteDetail(context, { id, link }, () => assert.fail('no lookup'), { navigate: false }), /补读详情/);
});
test('export preserves order and discloses missing images; no tokens in source file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'note-export-test-'));
  try {
    const result = await exportDraft(dir, { sourceId: id, title: '../../标题', author: '作者', link: link + '?xsec_token=secret', text: '文案', images: [...images, images[0]] }, async (url, options) => {
      assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
      return new Response('image-fixture', { headers: { 'Content-Type': url === images[1] ? 'text/html' : 'image/jpeg' } });
    });
    assert.equal(path.dirname(result.folder), dir);
    assert.equal(result.saved, 2); assert.deepEqual(result.failed, [2]);
    assert.deepEqual((await fs.readdir(result.folder)).sort(), ['01.jpg', '03.jpg', '文案.txt', '来源.txt'].sort());
    assert.equal(await fs.readFile(path.join(result.folder, '来源.txt'), 'utf8'), `作者\n${link}\n`);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('late details never overwrite manual edits or populate the wrong draft', async () => {
  const { fillDraft, newDraft, restoreDrafts, draftText } = await import('../../frontend/src/features/note-clone/drafts.js');
  const source = { id, title: '标题', link, images };
  const draft = { ...newDraft(source), title: '新标题', dirty: { title: true } };
  const result = fillDraft(draft, { id, title: '原标题', body: '正文', tags: ['#旅行', '#旅行'], images, link });
  assert.equal(draftText(result), '新标题\n\n正文\n\n#旅行'); assert.equal(source.title, '标题');
  assert.deepEqual(restoreDrafts(JSON.parse(JSON.stringify([result])))[0].images, images);
  assert.equal(fillDraft(draft, { id: 'other' }), draft);
  assert.deepEqual(restoreDrafts(null), []);
});
