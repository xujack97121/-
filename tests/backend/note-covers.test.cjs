const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { NoteCovers } = require('../../backend/capture/note-covers.cjs');
const { readLegacyCover } = require('../../backend/capture/legacy-note-covers.cjs');

const id = '65a200000000000000000001';
const asset = 'a'.repeat(40);
const source = `https://sns-webpic-qc.xhscdn.com/202612111220/${'d'.repeat(32)}/folder/${asset}!nc_n_webp_prv_1`;
const medium = source.replace('1220', '1330').replace('d'.repeat(32), 'e'.repeat(32)).replace('prv_1', 'mw_1');
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
const request = { id, sources: [source] };

function entry(url, bytes = webp) {
  const header = Buffer.alloc(24);
  header.write('305c72a71b6dfbfc05000000', 'hex');
  const key = Buffer.from(`1/0/${url}`);
  header.writeUInt32LE(key.length, 12);
  return Buffer.concat([header, key, bytes, Buffer.from('d8410d97456ffaf4', 'hex'), Buffer.from('unrelated metadata')]);
}

async function fixture(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'note-covers-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const cache = path.join(root, 'Cache', 'Cache_Data');
  await fs.mkdir(cache, { recursive: true });
  const session = { getStoragePath: () => root };
  return { root, cache, session, file: path.join(cache, '123456789abcdef0_0') };
}

test('recover only the WebP payload of the same account and full asset path, not cache metadata', async context => {
  const { session, file } = await fixture(context);
  const other = await fixture(context);
  await fs.writeFile(file, entry(medium));
  assert.equal(await readLegacyCover(other.session, [source]), null);
  assert.equal(await readLegacyCover(session, [source.replace('folder', 'other')]), null);
  assert.equal(await readLegacyCover(session, [source.replace('sns-webpic-qc', 'other')]), null);
  assert.deepEqual(await readLegacyCover(session, [source]), webp);
  await fs.writeFile(file, entry(medium.replace(asset, 'b'.repeat(40))));
  assert.equal(await readLegacyCover(session, [source]), null);
  await fs.writeFile(file, entry(medium).subarray(0, -23));
  assert.equal(await readLegacyCover(session, [source]), null);
  const huge = Buffer.from(webp);
  huge.writeUInt32LE(0xffffffff, 4);
  await fs.writeFile(file, entry(medium, huge));
  assert.equal(await readLegacyCover(session, [source]), null);
  await fs.writeFile(file, entry(medium, Buffer.alloc(0)));
  assert.equal(await readLegacyCover(session, [source]), null);
});

test('ignore links to other files, invalid note IDs, non-CDN links and unrelated accounts', async context => {
  const { session, file, root } = await fixture(context);
  const unrelated = path.join(root, 'unrelated');
  await fs.writeFile(unrelated, entry(medium));
  await fs.symlink(unrelated, file);
  assert.equal(await readLegacyCover(session, [source]), null);
  let requests = 0;
  session.fetch = async () => { requests++; return new Response(webp, { headers: { 'content-type': 'image/webp' } }); };
  const covers = new NoteCovers({ platform: 'xhs', session });
  assert.equal(await covers.get({ ...request, id: '../file' }), null);
  assert.equal(await covers.get({ id, sources: ['file:///tmp/test', 'https://fixture.xhscdn.com.example/a', 'https://user:pwd@sns.xhscdn.com/a'] }), null);
  assert.equal(await new NoteCovers({ platform: 'douyin', session }).get(request), null);
  assert.equal(requests, 0);
});

test('cache the real preview, deduplicate loads, survive URL expiration and clear with the owning account', async context => {
  const { session, file, root } = await fixture(context);
  await fs.writeFile(file, entry(medium));
  let calls = 0;
  session.fetch = async () => { calls++; return new Response(null, { status: 403 }); };
  const covers = new NoteCovers({ platform: 'xhs', session });
  const first = covers.get(request);
  assert.equal(first, covers.get(request));
  assert.deepEqual(await first, { bytes: webp, type: 'webp' });
  assert.equal(calls, 0);
  await fs.rm(file);
  const restarted = new NoteCovers({ platform: 'xhs', session: { ...session } });
  assert.deepEqual((await restarted.get({ id, sources: [medium] })).bytes, webp);
  assert.equal(calls, 0);
  assert.equal(await restarted.get({ id: 'a'.repeat(24), sources: [medium] }), null);
  assert.equal(calls, 1);
  await restarted.clear();
  assert.deepEqual(await fs.readdir(root), ['Cache']);
});

test('fall back to a real alternate, with no credentials or redirects, and skip invalid bodies', async context => {
  const { session } = await fixture(context);
  const responses = [new Response(null, { status: 403 }),
    new Response('not an image', { headers: { 'content-type': 'image/png' } }),
    new Response(webp, { headers: { 'content-type': 'text/html' } }),
    new Response(webp, { headers: { 'content-type': 'image/webp', 'content-length': 5 * 1024 * 1024 } }),
    new Response(webp, { headers: { 'content-type': 'image/webp' } })];
  const sources = responses.map((response, index) => `https://fixture.xhscdn.com/${index}`);
  const calls = [];
  session.fetch = async (url, options) => {
    calls.push([url, options.credentials, options.redirect]);
    return responses.shift();
  };
  const covers = new NoteCovers({ platform: 'xhs', session });
  assert.deepEqual((await covers.get({ id, sources })).bytes, webp);
  assert.deepEqual(calls, sources.map(url => [url, 'omit', 'error']));
});

test('page response listener only stores images matched to captured notes', async context => {
  const { session } = await fixture(context);
  const requested = [];
  const view = { webContents: { debugger: { sendCommand: async (method, params) => {
    requested.push([method, params.requestId]);
    return { base64Encoded: true, body: webp.toString('base64') };
  } } } };
  const covers = new NoteCovers({ platform: 'xhs', session, view });
  const state = {};
  covers.track([{ id, coverUrl: source }], state);
  for (const [requestId, url] of [['unrelated', medium.replace(asset, 'b'.repeat(40))], ['selected', medium]]) {
    covers.observe('Network.responseReceived', { requestId, type: 'Image', response: { status: 200, mimeType: 'image/webp', url } }, state);
    await covers.observe('Network.loadingFinished', { requestId, encodedDataLength: webp.length }, state);
  }
  assert.deepEqual(requested, [['Network.getResponseBody', 'selected']]);
  assert.deepEqual((await covers.get(request))?.bytes, webp);
});

test('opening an unrelated detail page cannot populate a missing cover', async context => {
  const { session } = await fixture(context);
  let reads = 0;
  const view = { webContents: { isDestroyed: () => false, getURL: () => `https://www.xiaohongshu.com/explore/${'b'.repeat(24)}`,
    executeJavaScript() { reads++; } } };
  const covers = new NoteCovers({ platform: 'xhs', session, view });
  assert.equal(await covers.get({ id, sources: [], fromDetail: true }), null);
  assert.equal(reads, 0);
});
