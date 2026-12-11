import { useState } from 'react';
import { IconCopy, IconExternalLink, IconDownload } from '@tabler/icons-react';
import { draftText } from './drafts.js';
import './note-clone.css';

export function NoteClonePanel({ drafts, selectedId, onSelect, onChange, onDelete, onRead, readingId, onSource, onPublishPage, accountId, accountName, busy, onSearch, storageFailed }) {
  const draft = drafts.find(item => item.sourceId === selectedId) || drafts[0];
  const [feedback, setFeedback] = useState('');
  const [exporting, setExporting] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const api = globalThis.collectorDesktop?.noteClone;
  const copy = async () => {
    try { await navigator.clipboard.writeText(draftText(draft)); setFeedback('已复制标题、正文和话题。'); }
    catch { setFeedback('未取得剪贴板权限，可以直接选中编辑框里的文案复制。'); }
  };
  const saveFiles = async () => {
    setExporting(true); setFeedback('');
    try {
      const result = await api.export(accountId, { sourceId: draft.sourceId, title: draft.title, author: draft.author, text: draftText(draft), images: draft.images });
      if (result) setFeedback(`文案、来源及 ${result.saved} 张图片已保存到 ${result.folder}${result.failed.length ? `；第 ${result.failed.join('、')} 张未下载，请检查原图后重试。` : ''}`);
    } catch (error) { setFeedback(`导出失败：${error.message}`); }
    finally { setExporting(false); }
  };
  const editing = (field, value) => onChange(draft.sourceId, current => ({ ...current, [field]: value, dirty: { ...current.dirty, [field]: true } }));
  return <section className="clone-panel" aria-label="笔记克隆草稿">
    <header><div className="clone-kicker">{accountName} · 本地草稿</div><h2>笔记草稿 <small>{drafts.length}</small></h2><p>把已采集的笔记整理成可编辑的图文。仅使用自有或已获授权的素材。</p></header>
    {!draft ? <div className="clone-empty"><IconCopy size={30} /><strong>还没有克隆草稿</strong><span>在搜索笔记或作者笔记的结果行点「一键克隆」开始。</span><button className="button primary" onClick={onSearch}>去搜索笔记</button></div> : <>
      {storageFailed && <div role="alert" className="clone-status">本地存储写入失败。本次修改仅在内存中，请先复制文案或导出图文。</div>}
      <label>切换草稿<select value={draft.sourceId} onChange={event => onSelect(event.target.value)}>{drafts.map(item => <option key={item.sourceId} value={item.sourceId}>{item.title || item.sourceTitle || '未命名草稿'}</option>)}</select></label>
      <div className="clone-source"><span>来源：{draft.author || '未知作者'} · {draft.sourceTitle || draft.sourceId}</span>{draft.link && !busy && !readingId && <a href={draft.link} target="_blank" rel="noreferrer" onClick={event => onSource(event, { id: draft.sourceId, title: draft.sourceTitle, link: draft.link })}>查看原笔记 <IconExternalLink size={13}/></a>}</div>
      <div className="clone-status" role="status">{readingId === draft.sourceId ? '正在左侧读取原笔记…' : draft.notice || (draft.detailRead ? '已读取原笔记，修改只影响这份草稿。' : '目前仅有采集记录，尚未读取原笔记详情。')}
        {api && <button type="button" className="button quiet compact" disabled={Boolean(readingId) || busy} onClick={() => onRead(draft)} title="仅补充未手动编辑的字段">补读详情</button>}</div>
      <label>标题<input value={draft.title} maxLength={300} onChange={event => editing('title', event.target.value)} /></label>
      <label>正文<textarea rows={6} value={draft.body} maxLength={12000} placeholder="未读取到正文，可在这里补写。" onChange={event => editing('body', event.target.value)} /></label>
      <label>话题<input value={draft.tags} maxLength={1000} placeholder="#话题一 #话题二" onChange={event => editing('tags', event.target.value)} /></label>
      <div className="clone-media"><strong>图片素材 · {draft.images.length} 张</strong>{draft.images.length > 0 && <div>{draft.images.map((url, index) => <img key={url} src={url} referrerPolicy="no-referrer" loading="lazy" alt={`素材 ${index + 1}`} />)}</div>}
        <p>{draft.video ? '视频笔记仅整理图文信息，不下载视频文件。' : draft.images.length ? '图片按原顺序导出。原图链接可能过期，必要时可补读详情。' : '没有读到可导出的图片。'}</p></div>
      <div className="clone-actions"><button className="button primary" disabled={!draftText(draft)} onClick={copy}><IconCopy size={15}/>复制文案</button>
        {api && <button className="button" disabled={exporting || Boolean(readingId) || !draftText(draft)} onClick={saveFiles}><IconDownload size={15}/>{exporting ? '正在导出…' : '导出图文'}</button>}
        {onPublishPage && <button className="button" disabled={busy || Boolean(readingId)} onClick={onPublishPage}>打开发布页</button>}
        {!confirmRemoval ? <button className="button quiet" disabled={exporting || readingId === draft.sourceId} onClick={() => setConfirmRemoval(true)}>删除草稿</button> : <><button className="button" disabled={exporting || readingId === draft.sourceId} onClick={() => onDelete(draft.sourceId)}>确认删除</button><button className="button quiet" onClick={() => setConfirmRemoval(false)}>取消</button></>}</div>
      <p>发布页不会自动填入或发布。请手动上传已导出的图片、粘贴文案并审核。</p>
      {feedback && <div className="clone-status" role="status">{feedback}</div>}
    </>}
  </section>;
}
