import { commentNoteLink } from '../comments/comment-notes.js';

export const DRAFT_LIMIT = 80;
const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';

export function restoreDrafts(rows) {
  return (Array.isArray(rows) ? rows : []).filter(row => typeof row?.sourceId === 'string' && row.sourceId).slice(0, DRAFT_LIMIT).map(row => ({
    sourceId: row.sourceId, sourceTitle: text(row.sourceTitle, 300), author: text(row.author, 120), link: commentNoteLink(row.link, 'xhs'),
    title: text(row.title, 300), body: text(row.body, 12000), tags: text(row.tags, 1000), video: Boolean(row.video),
    images: (Array.isArray(row.images) ? row.images : []).filter(url => typeof url === 'string' && /^https:\/\/[\w.-]+\.xhscdn\.com\//i.test(url)).slice(0, 18),
    dirty: { ...row.dirty }, detailRead: Boolean(row.detailRead), notice: text(row.notice, 350),
    textRevision: text(row.textRevision, 48),
  }));
}

export function newDraft(note) {
  return restoreDrafts([{ sourceId: String(note.id), sourceTitle: note.title, title: note.title, body: note.body, tags: note.tags, images: note.images,
    author: note.author, link: note.link, video: note.type === '视频' }])[0];
}

export function fillDraft(draft, detail) {
  if (detail?.id !== draft.sourceId || draft.textRevision) return draft;
  return { ...draft, link: commentNoteLink(detail.link, 'xhs') || draft.link, author: detail.author || draft.author,
    title: draft.dirty.title ? draft.title : detail.title || draft.title,
    body: draft.dirty.body ? draft.body : detail.body || draft.body,
    tags: draft.dirty.tags ? draft.tags : [...new Set(detail.tags || [])].join(' ') || draft.tags,
    images: detail.images?.length ? detail.images : draft.images,
    video: draft.video || detail.video, detailRead: true, notice: '' };
}

export function mergeGeneration(draft, state) {
  if (draft.sourceId !== state.sourceId || !state.text || draft.textRevision === state.textRevision) return draft;
  const next = { ...draft, textRevision: state.textRevision, dirty: { ...draft.dirty }, notice: '', detailRead: true,
    author: state.source?.author || draft.author, sourceTitle: state.source?.title || draft.sourceTitle, video: Boolean(state.source?.video || draft.video) };
  for (const field of ['title', 'body', 'tags']) {
    if (state.textField !== 'copy' && (state.textField ? state.textField !== field : draft.dirty[field])) continue;
    next[field] = state.text[field];
    next.dirty[field] = false;
  }
  return next;
}

export function draftText(draft) {
  return [draft.title, draft.body, draft.tags].map(part => part?.trim()).filter(Boolean).join('\n\n');
}
