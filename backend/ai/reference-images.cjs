const { imageUrl } = require('../capture/note-clone.cjs');

const MAX_IMAGE = 20 * 1024 * 1024;
const requestOptions = { credentials: 'omit', redirect: 'error', cache: 'no-store' };

async function readBytes(response, limit, operation) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    const status = response.status;
    let hint = '请检查参考图及 images/edits 支持情况';
    if (operation === '成图下载') hint = '服务商已返回图片地址，请核对记录后再重新生成';
    else if (status >= 500) hint = '服务暂时不可用，请稍后重试';
    else if (status === 401 || status === 403) hint = '请检查密钥和访问权限';
    else if (status === 429) hint = '调用频率或额度受限';
    const error = new Error(`${operation}失败（HTTP ${status}），${hint}`);
    error.providerStatus = operation === '生图请求' ? status : null;
    throw error;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw new Error('图片数据超过大小限制');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function validateImage(bytes) {
  if (!bytes?.length || bytes.length > MAX_IMAGE) throw new Error('图片为空或超过 20 MB');
  if (bytes.length >= 33 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && bytes.toString('ascii', 12, 16) === 'IHDR') return 'png';
  if (bytes.length >= 20 && bytes.readUIntBE(0, 3) === 0xffd8ff) return 'jpg';
  if (bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw new Error('无效图片，请使用 PNG、JPEG 或 WebP 格式');
}

async function downloadReference(url, signal, request = fetch) {
  const source = imageUrl(url);
  if (!source) throw new Error('无效的参考图地址');
  try {
    const response = await request(source, { ...requestOptions, signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]) });
    const bytes = await readBytes(response, MAX_IMAGE, '参考图下载');
    validateImage(bytes);
    return bytes;
  } catch {
    throw new Error('参考图过期、格式不支持或下载失败，请补读详情后重试');
  }
}

function createImageEditor({ settings, apiKey, endpoint, request = fetch }) {
  return async (reference, prompt, signal) => {
    const format = validateImage(reference);
    const form = new FormData();
    form.set('model', settings.model);
    form.set('prompt', prompt);
    form.set('n', '1');
    form.set('image', new Blob([reference], { type: `image/${format === 'jpg' ? 'jpeg' : format}` }), `reference.${format}`);
    const options = { ...requestOptions, signal: AbortSignal.any([signal, AbortSignal.timeout(240000)]) };
    const response = await request(endpoint, {
      ...options, method: 'POST', body: form,
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    });
    const raw = await readBytes(response, Math.ceil(MAX_IMAGE * 1.4), '生图请求');
    let result;
    try { result = JSON.parse(raw.toString('utf8'))?.data?.[0]; } catch { throw new Error('生图服务未返回有效的 JSON 图片数据'); }
    let bytes;
    if (typeof result?.b64_json === 'string') {
      bytes = Buffer.from(result.b64_json, 'base64');
    } else if (typeof result?.url === 'string' && URL.canParse(result.url)) {
      const url = new URL(result.url);
      const azure = url.protocol === 'https:' && !url.port && url.hostname.endsWith('.blob.core.windows.net');
      if (url.username || url.password || (!azure && url.origin !== new URL(endpoint).origin)) {
        throw new Error('生图服务返回外部地址，请配置返回 b64_json 图片数据');
      }
      bytes = await readBytes(await request(url.href, options), MAX_IMAGE, '成图下载');
    } else throw new Error('生图模型未返回图片，请确认支持参考图编辑接口');
    validateImage(bytes);
    if (bytes.equals(reference)) throw new Error('生图服务原样返回了参考图，请更换模型或重试');
    return bytes;
  };
}

module.exports = { createImageEditor, downloadReference, validateImage };
