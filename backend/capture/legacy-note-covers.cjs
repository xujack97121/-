const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');

const HEADER = Buffer.from('305c72a71b6dfbfc05000000', 'hex');
const FOOTER = Buffer.from('d8410d97456ffaf4', 'hex');
const MAX_BYTES = 4 * 1024 * 1024;
const indexes = new WeakMap();

function assetKey(source) {
  const match = /^https:\/\/(sns-webpic[\w-]*\.xhscdn\.com)\/\d{12}\/[a-f0-9]{32}\/((?:[\w-]+\/)*[\w-]{40})![\w-]+(?:\?[^\s]*)?$/i.exec(source);
  return match && `${match[1]}/${match[2]}`;
}

async function readPart(file, offset, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, offset);
  return bytesRead === length ? buffer : null;
}

async function inspectEntry(filename, expectedPath) {
  const file = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const header = await readPart(file, 0, 24);
    if (!header?.subarray(0, 12).equals(HEADER)) return null;
    const length = header.readUInt32LE(12);
    if (!length || length > 4096) return null;
    const key = await readPart(file, 24, length);
    const source = key?.toString('utf8').match(/^\d+\/\d+\/(https:\/\/[^\s]+)$/)?.[1];
    const asset = source && assetKey(source);
    if (!asset || (expectedPath && asset !== expectedPath)) return null;
    const offset = 24 + length;
    const prefix = await readPart(file, offset, 20);
    if (!prefix || prefix.toString('ascii', 0, 4) !== 'RIFF' || !/^WEBPVP8[ LX]$/.test(prefix.toString('ascii', 8, 16))) return null;
    const size = prefix.readUInt32LE(4) + 8;
    if (size < 20 || size > MAX_BYTES || prefix.readUInt32LE(16) + 20 > size) return null;
    if (!expectedPath) return { asset, filename, size };
    const footer = await readPart(file, offset + size, FOOTER.length);
    if (!footer?.equals(FOOTER)) return null;
    const bytes = await readPart(file, offset, size);
    return bytes?.subarray(0, 20).equals(prefix) ? bytes : null;
  } finally { await file.close(); }
}

async function indexImages(directory) {
  const byPath = new Map();
  const files = (await fs.readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.isFile() && /^[a-f\d]{16}_0$/i.test(entry.name)).slice(0, 12000);
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (files.length) {
      const image = await inspectEntry(path.join(directory, files.pop().name)).catch(() => null);
      if (!image) continue;
      if ((byPath.get(image.asset)?.size || 0) < image.size) byPath.set(image.asset, image);
    }
  }));
  return byPath;
}

async function readLegacyCover(session, sources) {
  const assets = sources.map(assetKey).filter(Boolean);
  const root = session.getStoragePath?.();
  if (!assets.length || !root) return null;
  if (!indexes.has(session)) {
    indexes.set(session, indexImages(path.join(root, 'Cache', 'Cache_Data')).catch(() => null));
  }
  const index = await indexes.get(session);
  if (!index) return null;
  for (const asset of assets) {
    const entry = index.get(asset);
    if (!entry) continue;
    const bytes = await inspectEntry(entry.filename, asset).catch(() => null);
    if (bytes) return bytes;
  }
  return null;
}

module.exports = { readLegacyCover, assetKey };
