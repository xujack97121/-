const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { validateImage } = require('../ai/reference-images.cjs');

class CloneStore {
  constructor(root) { this.root = root; }

  directory(accountId, sourceId) {
    if (!accountId || !/^[a-f\d]{24}$/i.test(sourceId)) throw new Error('无效的草稿标识');
    return path.join(this.root, createHash('sha256').update(accountId).digest('hex'), sourceId);
  }

  async read(accountId, sourceId) {
    const file = path.join(this.directory(accountId, sourceId), 'state.json');
    try {
      const state = JSON.parse(await fs.readFile(file, 'utf8'));
      if (state.accountId !== accountId || state.sourceId !== sourceId) throw new Error('草稿与账号不匹配');
      if (state.active) Object.assign(state, {
        active: false, stage: 'stopped', index: null, drawingIndices: [], notice: '上次任务已中断，已保留完成的内容。',
      });
      return state;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error('读取草稿失败，请检查本地存储');
    }
  }

  async save(state) {
    const dir = this.directory(state.accountId, state.sourceId);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = path.join(dir, `${randomUUID()}.tmp`);
    await fs.writeFile(temp, JSON.stringify(state), { mode: 0o600 });
    await fs.rename(temp, path.join(dir, 'state.json'));
  }

  async put(state, bytes) {
    const assetId = `${randomUUID()}.${validateImage(bytes)}`;
    await fs.writeFile(path.join(this.directory(state.accountId, state.sourceId), assetId), bytes, { flag: 'wx', mode: 0o600 });
    return assetId;
  }

  async asset(accountId, sourceId, assetId) {
    if (!/^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(assetId)) throw new Error('图片标识无效');
    const state = await this.read(accountId, sourceId);
    if (!state?.slots.some(slot => slot.assetId === assetId)) throw new Error('图片不属于当前草稿');
    const bytes = await fs.readFile(path.join(this.directory(accountId, sourceId), assetId));
    const type = validateImage(bytes);
    return { bytes, type };
  }

  async discard(state, assetId) {
    if (!/^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(assetId)) return;
    await fs.rm(path.join(this.directory(state.accountId, state.sourceId), assetId), { force: true });
  }

  remove(accountId, sourceId) {
    return fs.rm(this.directory(accountId, sourceId), { recursive: true, force: true });
  }

  removeAccount(accountId) {
    return fs.rm(path.dirname(this.directory(accountId, '0'.repeat(24))), { recursive: true, force: true });
  }
}

module.exports = { CloneStore };
