const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { validateImage } = require('../ai/reference-images.cjs');
const { updateBrandFields } = require('../ai/brand-fields.mjs');

class CloneStore {
  constructor(root) { this.root = root; }

  accountDirectory(accountId) {
    if (!accountId) throw new Error('无效的账号标识');
    return path.join(this.root, createHash('sha256').update(accountId).digest('hex'));
  }

  directory(accountId, sourceId) {
    if (!/^[a-f\d]{24}$/i.test(sourceId)) throw new Error('无效的草稿标识');
    return path.join(this.accountDirectory(accountId), sourceId);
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

  save(state) {
    return saveJson(path.join(this.directory(state.accountId, state.sourceId), 'state.json'), state);
  }

  async readBrand(accountId) {
    try {
      const file = path.join(this.accountDirectory(accountId), 'brand.json');
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      if (saved.accountId !== accountId || !Number.isSafeInteger(saved.revision) || !Array.isArray(saved.messages)) {
        throw new Error('无效的品牌档案');
      }
      const fields = updateBrandFields({}, saved.fields);
      return { accountId, revision: saved.revision, fields, messages: saved.messages };
    } catch (error) {
      if (error.code === 'ENOENT') return { accountId, revision: 0, messages: [], fields: {} };
      throw new Error('读取品牌档案失败，请检查本地存储');
    }
  }

  async saveBrand(profile) {
    try {
      await saveJson(path.join(this.accountDirectory(profile.accountId), 'brand.json'), profile);
    } catch {
      throw new Error('保存品牌档案失败，请检查本地存储后重试');
    }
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
    return fs.rm(this.accountDirectory(accountId), { recursive: true, force: true });
  }
}

// On Windows a preview reader can briefly lock the destination. Retry only the atomic rename.
async function replaceSnapshot(temp, file) {
  for (const wait of [20, 40, 80, 160]) {
    try {
      return await fs.rename(temp, file);
    } catch (error) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      await delay(wait);
    }
  }
  await fs.rename(temp, file);
}

async function saveJson(file, value) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, randomUUID() + '.tmp');
  try {
    await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    await replaceSnapshot(temp, file);
  } catch (error) {
    if (error.code !== 'EEXIST') await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

module.exports = { CloneStore };
