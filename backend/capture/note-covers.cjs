const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { validateImage } = require('../ai/reference-images.cjs');
const { isPlatformPage } = require('../platform/content-platforms.cjs');
const { imageUrl, isSourcePage } = require('./note-clone.cjs');
const { readLegacyCover, assetKey } = require('./legacy-note-covers.cjs');

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_CACHE = 192 * 1024 * 1024;
const IMAGE_TYPE = /^image\/(?:webp|jpeg|png)\b/i;
const validId = value => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);

function coverKey(id, source) {
  return createHash('sha256').update(`${id}\0${assetKey(source) || source || ''}`).digest('hex');
}

function pageCover(id, fromDetail) {
  if (!['www.xiaohongshu.com', 'xiaohongshu.com'].includes(location.hostname)) return '';
  const photoSource = photo => [photo?.currentSrc, photo?.getAttribute('data-src'), photo?.src]
    .find(source => /^(?:https?:)?\/\/[\w.-]+\.xhscdn\.com\//i.test(source || '')) || '';
  if (fromDetail) {
    if (location.pathname.match(/^\/(?:explore|discovery\/item)\/([^/]+)\/?$/)?.[1] !== id) return '';
    const root = document.querySelector('#noteContainer, .note-detail-mask .note-container');
    if (!root) return '';
    const photo = root.querySelector('.swiper-slide:not(.swiper-slide-duplicate) img, .note-image img, .note-slider img:not(.swiper-slide-duplicate img)');
    return root.querySelector('video[poster]')?.poster || photoSource(photo);
  }
  for (const link of document.querySelectorAll(`.note-item a[href*="${id}"], a.cover[href*="${id}"]`)) {
    if (link.origin !== location.origin || link.pathname.match(/^\/(?:search_result|explore|discovery\/item)\/([^/]+)\/?$/)?.[1] !== id) continue;
    const card = link.closest('.note-item');
    const photo = link.matches('.cover') ? link.querySelector('img') : card?.querySelector('.cover img');
    const source = photoSource(photo);
    if (source) return source;
  }
  return '';
}

async function readPageCover(context, id, fromDetail) {
  const contents = context.view?.webContents;
  if (!contents || contents.isDestroyed() || !isPlatformPage(contents.getURL(), 'xhs')) return '';
  const script = `(${pageCover.toString()})(${JSON.stringify(id)}, ${fromDetail})`;
  for (let attempt = 0; attempt < (fromDetail ? 8 : 1); attempt++) {
    if (context.disposed || contents.isDestroyed()) break;
    const page = contents.getURL();
    if (fromDetail && !isSourcePage(page, id)) break;
    const url = imageUrl(await contents.executeJavaScript(script));
    if (url && !contents.isDestroyed() && contents.getURL() === page) return url;
    if (!fromDetail) break;
    await delay(250);
  }
  return '';
}

async function fetchCover(session, source) {
  const response = await session.fetch(source, {
    credentials: 'omit', redirect: 'error', cache: 'force-cache', signal: AbortSignal.timeout(5500),
  });
  if (!response.ok || !IMAGE_TYPE.test(response.headers.get('content-type')) || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel();
    return null;
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  validateImage(bytes);
  return bytes;
}

async function trimCache(root) {
  const files = [];
  let total = 0;
  for (const name of await fs.readdir(root)) {
    if (!/^[a-f\d]{64}$/.test(name)) continue;
    const file = path.join(root, name);
    const stat = await fs.lstat(file).catch(() => null);
    if (!stat?.isFile()) continue;
    files.push({ file, size: stat.size, time: stat.mtimeMs });
    total += stat.size;
  }
  for (const entry of files.sort((first, second) => first.time - second.time)) {
    if (total <= MAX_CACHE) break;
    await fs.rm(entry.file, { force: true });
    total -= entry.size;
  }
}

class NoteCovers {
  constructor(context) {
    this.context = context;
    const storage = context.session.getStoragePath?.();
    this.root = storage && path.join(storage, 'Note Covers');
    this.pending = new Map();
    this.queue = [];
    this.running = 0;
    this.writes = 0;
  }

  async save(key, bytes) {
    if (!this.root || this.context.disposed || !bytes?.length || bytes.length > MAX_BYTES) return;
    validateImage(bytes);
    const temp = path.join(this.root, `${randomUUID()}.tmp`);
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    try {
      await fs.writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
      if (!this.context.disposed) await fs.rename(temp, path.join(this.root, key));
    } finally { await fs.rm(temp, { force: true }); }
    if (this.writes++ % 64 === 0) trimCache(this.root).catch(() => {});
  }

  track(notes, state) {
    state.coverTargets ||= new Map();
    for (const note of notes) {
      const source = imageUrl(note.coverUrl || note.images?.[0]);
      if (!validId(note.id) || !source) continue;
      const key = coverKey(note.id, source);
      for (const url of [source, ...(note.coverAlternates || []), note.images?.[0]].map(imageUrl).filter(Boolean)) {
        state.coverTargets.set(assetKey(url) || url, key);
      }
    }
  }

  observe(method, params, state) {
    if (!state.coverTargets?.size) return;
    const { requestId, response } = params;
    if (method === 'Network.responseReceived' && params.type === 'Image' && response?.status === 200 && IMAGE_TYPE.test(response.mimeType)) {
      const url = imageUrl(response.url);
      const key = url && state.coverTargets.get(assetKey(url) || url);
      if (key) {
        state.coverRequests ||= new Map();
        state.coverRequests.set(requestId, key);
      }
    } else if (state.coverRequests?.has(requestId) && ['Network.loadingFinished', 'Network.loadingFailed'].includes(method)) {
      const key = state.coverRequests.get(requestId);
      state.coverRequests.delete(requestId);
      if (method !== 'Network.loadingFinished' || params.encodedDataLength > MAX_BYTES) return;
      return this.context.view.webContents.debugger.sendCommand('Network.getResponseBody', { requestId }).then(result => {
        if (!result.base64Encoded || result.body.length > Math.ceil(MAX_BYTES / 3) * 4) return;
        return this.save(key, Buffer.from(result.body, 'base64'));
      }).catch(() => {});
    }
  }

  async resolve(key, id, sources, fromDetail) {
    const { session } = this.context;
    if (this.root && !fromDetail) {
      const file = path.join(this.root, key);
      const stat = await fs.lstat(file).catch(() => null);
      if (stat?.isFile() && stat.size <= MAX_BYTES) {
        const bytes = await fs.readFile(file).catch(() => null);
        try { return { bytes, type: validateImage(bytes) }; } catch { await fs.rm(file, { force: true }); }
      }
    }
    let bytes = null;
    if (!fromDetail) {
      bytes = await readLegacyCover(session, sources);
      for (const source of sources) {
        if (bytes || this.context.disposed) break;
        bytes = await fetchCover(session, source).catch(() => null);
      }
    }
    if (!bytes && !this.context.disposed) {
      const source = await readPageCover(this.context, id, fromDetail);
      if (source && (fromDetail || !sources.includes(source))) bytes = await fetchCover(session, source);
    }
    if (!bytes || this.context.disposed) return null;
    await this.save(key, bytes).catch(() => {});
    return { bytes, type: validateImage(bytes) };
  }

  get({ id, sources, fromDetail } = {}) {
    if (this.context.platform !== 'xhs' || this.context.disposed || !validId(id) || !Array.isArray(sources)) return null;
    const urls = [...new Set(sources.slice(0, 5).map(imageUrl).filter(Boolean))];
    const key = coverKey(id, urls[0]);
    const request = `${key}:${fromDetail === true}`;
    if (this.pending.has(request)) return this.pending.get(request);
    const task = (async () => {
      if (this.running >= 6) await new Promise(resolve => this.queue.push(resolve));
      this.running++;
      try {
        if (!this.context.disposed) return await this.resolve(key, id, urls, fromDetail === true);
      } catch { return null; }
      finally {
        this.running--;
        this.queue.shift()?.();
        this.pending.delete(request);
      }
    })();
    this.pending.set(request, task);
    return task;
  }

  async clear() {
    if (this.root) await fs.rm(this.root, { recursive: true, force: true });
  }
}

module.exports = { NoteCovers };
