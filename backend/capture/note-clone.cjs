const { isPlatformPage } = require('../platform/content-platforms.cjs');

function isSourcePage(link, id) {
  if (!/^[a-f\d]{24}$/i.test(id) || !isPlatformPage(link, 'xhs')) return false;
  return new URL(link).pathname.match(/^\/(?:explore|discovery\/item)\/([a-f\d]{24})\/?$/i)?.[1] === id;
}

function imageUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return '';
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port || !url.hostname.endsWith('.xhscdn.com')) return '';
    url.protocol = 'https:';
    return url.href.length <= 4096 ? url.href : '';
  } catch { return ''; }
}

function extractNote(id) {
  if (!['www.xiaohongshu.com', 'xiaohongshu.com'].includes(location.hostname) || location.pathname.match(/^\/(?:explore|discovery\/item)\/([^/]+)\/?$/)?.[1] !== id) return null;
  const root = document.querySelector('#noteContainer, .note-detail-mask .note-container');
  if (!root) return null;
  const desc = root.querySelector('#detail-desc, .note-content .desc');
  const title = root.querySelector('#detail-title, .note-content .title')?.innerText?.trim() || '';
  const video = Boolean(root.querySelector('video, .video-player'));
  const tags = [...(desc?.querySelectorAll('a.tag, a[href*="/search_result"]') || [])].map(anchor => anchor.innerText.trim()).filter(tag => tag.startsWith('#'));
  const body = desc?.cloneNode(true);
  body?.querySelectorAll('a.tag, a[href*="/search_result"]').forEach(anchor => { if (anchor.textContent.trim().startsWith('#')) anchor.remove(); });
  body?.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
  body?.querySelectorAll('div, p').forEach(block => block.append('\n'));
  const slides = [...root.querySelectorAll('.swiper-slide:not(.swiper-slide-duplicate) img, .note-slider img, .note-image img')].filter(img => !img.closest('.swiper-slide-duplicate, .comments-container'));
  const images = slides.map(img => [img.currentSrc, img.getAttribute('data-src'), img.src].find(url => /^https?:\/\/[\w.-]+\.xhscdn\.com\//i.test(url || ''))).filter(Boolean);
  if (!title && !desc && !images.length) return null;
  return { id, title: title.slice(0, 300), body: (body?.textContent || '').trim().slice(0, 12000), tags: tags.slice(0, 50),
    author: root.querySelector('.author-wrapper .username, .author-container .username')?.innerText?.trim().slice(0, 120) || '',
    images: images.slice(0, 36), expectedImages: Math.min(18, root.querySelectorAll('.swiper-slide:not(.swiper-slide-duplicate)').length), video };
}

async function readNoteDetail(context, note, findLiveNoteUrl, { navigate = true } = {}) {
  const id = String(note?.id || '');
  const contents = context.view.webContents;
  if (!/^[a-f\d]{24}$/i.test(id)) throw new Error('笔记 ID 无效');
  if (context.capture.active || context.operation.active) throw new Error('当前账号有任务进行中，请结束后再补读详情');
  if (!isSourcePage(contents.getURL(), id)) {
    if (!navigate) throw new Error('请先点「补读详情」同步左侧原笔记，再开始复刻');
    const supplied = isSourcePage(note.link, id) ? note.link : '';
    const live = !supplied || !new URL(supplied).searchParams.has('xsec_token') ? await findLiveNoteUrl(context, id) : '';
    const target = isSourcePage(live, id) ? live : supplied;
    if (!target) throw new Error('缺少有效的原笔记链接，请重新采集');
    let timer;
    try {
      await Promise.race([contents.loadURL(target), new Promise((_, reject) => {
        timer = setTimeout(() => { reject(new Error('原笔记加载超时')); if (!contents.isDestroyed()) contents.stop(); }, 15000);
      })]);
    } finally { clearTimeout(timer); }
  }
  const script = `(${extractNote.toString()})(${JSON.stringify(id)})`;
  let best;
  for (let attempt = 0; attempt < 16; attempt++) {
    if (context.disposed || contents.isDestroyed() || !isSourcePage(contents.getURL(), id)) throw new Error('未进入目标笔记，请在左侧检查登录或访问限制');
    const detail = await contents.executeJavaScript(script);
    if (detail?.id === id) {
      best = { ...detail, images: [...new Set(detail.images.map(imageUrl).filter(Boolean))].slice(0, 18) };
      if ((best.body || best.tags.length || attempt >= 4) && (best.video || best.images.length >= Math.max(1, best.expectedImages || 0))) break;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!best || !isSourcePage(contents.getURL(), id)) throw new Error('没有读到原笔记详情，请在左侧检查页面后重试');
  return { ...best, link: contents.getURL() };
}

module.exports = { isSourcePage, imageUrl, readNoteDetail };
