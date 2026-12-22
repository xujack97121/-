const fs = require('node:fs/promises');
const path = require('node:path');
const { imageUrl } = require('../capture/note-clone.cjs');

const formats = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/avif', 'avif'], ['image/gif', 'gif']]);

async function exportDraft(directory, draft, fetchImage = fetch, readAsset) {
  const title = String(draft?.title || '').trim().slice(0, 300);
  const text = String(draft?.text || '').slice(0, 20000);
  const id = String(draft?.sourceId || '');
  if (!/^[a-f\d]{24}$/i.test(id) || !text.trim()) throw new Error('草稿缺少来源或文案');
  const folder = await fs.mkdtemp(path.join(directory, `笔记-${title.replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 24) || '草稿'}-`));
  await fs.writeFile(path.join(folder, '文案.txt'), text, 'utf8');
  await fs.writeFile(path.join(folder, '来源.txt'), `${String(draft.author || '').slice(0, 120)}\nhttps://www.xiaohongshu.com/explore/${id}\n`, 'utf8');
  const images = Array.isArray(draft.images) ? draft.images.slice(0, 18) : [];
  let saved = 0;
  const failed = [];
  for (const [index, value] of images.entries()) {
    try {
      if (readAsset) {
        const { bytes, type } = await readAsset(value);
        await fs.writeFile(path.join(folder, `${String(index + 1).padStart(2, '0')}.${type}`), bytes);
        saved++;
        continue;
      }
      const url = imageUrl(value);
      if (!url) throw new Error();
      const response = await fetchImage(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000) });
      const format = formats.get(response.headers.get('content-type')?.split(';')[0]?.toLowerCase());
      if (!response.ok || !format) { await response.body?.cancel(); throw new Error(); }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > 15 * 1024 * 1024) throw new Error();
        chunks.push(chunk);
      }
      if (!bytes) throw new Error();
      await fs.writeFile(path.join(folder, `${String(index + 1).padStart(2, '0')}.${format}`), Buffer.concat(chunks));
      saved++;
    } catch { failed.push(index + 1); }
  }
  return { folder, saved, failed };
}

module.exports = { exportDraft };
