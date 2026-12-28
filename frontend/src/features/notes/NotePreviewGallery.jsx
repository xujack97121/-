import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { coverSource, useCover } from './note-cover.js';
import { IconCircleCheck, IconSparkles, IconHeart, IconMessageCircle, IconPhoto, IconPlayerPlayFilled } from "@tabler/icons-react";
import { commentCollectionState, commentNoteLink } from "../comments/comment-notes.js";
import { TaskMotion } from '../motion/TaskMotion.jsx';
import "./note-preview.css";

export function NoteSelectAll({ rows, selected, setSelected }) {
  const ref = useRef(null);
  const count = rows.reduce((total, row) => total + Number(selected.has(row.id)), 0);
  useEffect(() => { ref.current.indeterminate = count > 0 && count < rows.length; }, [count, rows.length]);
  return <label className="note-select-all"><input ref={ref} type="checkbox" disabled={!rows.length} checked={count > 0 && count === rows.length} onChange={event => setSelected(event.target.checked ? new Set(rows.map(row => row.id)) : new Set())} />全选</label>;
}

function AuthorAvatar({ author, avatarUrl }) {
  const src = coverSource(avatarUrl);
  const [failed, setFailed] = useState(false);
  return <span className="note-avatar" aria-hidden="true">{src && !failed
    ? <img src={src} loading="lazy" decoding="async" referrerPolicy="no-referrer" alt="" onError={() => setFailed(true)} />
    : Array.from(author || '佚')[0]}</span>;
}

function coverRatio(width, height) {
  return width > 0 && height > 0 ? Math.min(4 / 3, Math.max(3 / 4, width / height)) : 3 / 4;
}

function NoteCard({ accountId, row, selected, setSelected, onOpenLink, onContext, onClone, onCollectComments, onViewComments, collection, layout }) {
  const card = useRef(null);
  const cover = useCover(accountId, row, card);
  const [ratio, setRatio] = useState(() => coverRatio(row.coverWidth, row.coverHeight));
  useLayoutEffect(() => {
    const element = card.current;
    layout.observe(element);
    return () => layout.unobserve(element);
  }, [layout]);
  const title = row.title || '未命名笔记';
  const link = commentNoteLink(row.link, 'xhs');
  const checked = selected.has(row.id);
  const collected = collection.kind === 'collected';
  const open = async event => {
    await onOpenLink?.(event, row);
    if (cover.missing) cover.refresh();
  };
  const preview = <>
    <div className="note-preview-art">{cover.src
      ? <img key={cover.src} src={cover.src} loading="lazy" decoding="async" referrerPolicy="no-referrer" alt={`${title}的封面`}
          onLoad={({ currentTarget }) => setRatio(coverRatio(currentTarget.naturalWidth, currentTarget.naturalHeight))} onError={cover.failed} />
      : cover.missing && <span className="note-cover-missing"><IconPhoto size={24} aria-hidden="true" />{link ? '打开原笔记' : '暂无封面'}</span>}
    </div>
    <strong className="note-preview-title">{title}</strong>
  </>;
  return <article ref={card} className={`note-preview-card${checked ? ' is-selected' : ''}`} style={{ '--cover-ratio': ratio }} aria-label={title} onContextMenu={event => onContext(event, row)}>
    <label className="note-preview-check" title="选择笔记"><input type="checkbox" aria-label={`选择 ${title}`} checked={checked} onChange={event => {
      const enabled = event.target.checked;
      setSelected(previous => { const next = new Set(previous); if (enabled) next.add(row.id); else next.delete(row.id); return next; });
    }} /></label>
    {row.type === '视频' && <span className="note-preview-video" role="img" aria-label="视频"><IconPlayerPlayFilled size={14} /></span>}
    {link ? <a className="note-preview-open" href={link} target="_blank" rel="noreferrer" title={title} aria-label={`打开笔记：${title}`} onClick={open}>{preview}</a> : <div className="note-preview-open" title={title}>{preview}</div>}
    <div className="note-preview-meta">
      <AuthorAvatar key={row.avatarUrl} author={row.author} avatarUrl={row.avatarUrl} />
      <span className="note-preview-author" title={row.author}>{row.author || '未知作者'}</span>
      <span className="note-preview-likes" aria-label={`点赞数：${row.likes ?? '未知'}`}><IconHeart size={16} stroke={1.65} aria-hidden="true" />{row.likes >= 10000 ? `${Number((row.likes / 10000).toFixed(1))}万` : row.likes ?? '—'}</span>
    </div>
    <div className="note-preview-actions">
      <button className="button compact note-clone-action" type="button" aria-label={`一键复刻：${title}`} title="仿写文案并生成配图，最多同时生成 3 张，按服务商用量计费" onClick={() => onClone(row)}><IconSparkles size={15} />一键复刻</button>
      <button className={`button quiet compact is-${collection.kind}`} type="button" disabled={collection.disabled} aria-label={`${collected ? '查看评论' : collection.label}：${title}`}
        title={collected ? `已采集 ${collection.count.toLocaleString()} 条评论，点击查看` : ['failed', 'stopped', 'empty'].includes(collection.kind) ? `${collection.label}，点击重新采集` : collection.label}
        onClick={() => collected ? onViewComments(row) : onCollectComments(row)}>{collected ? <IconCircleCheck size={14} /> : <IconMessageCircle size={14} />}{collection.label}</button>
    </div>
  </article>;
}

const emptyStates = {
  intro: ['还没有笔记', '输入关键词开始采集，或从「更多」导入笔记。'],
  capture: ['正在等待笔记', '收到第一篇笔记后，封面会出现在这里。'],
  emptyRound: ['本轮暂无笔记', '可重新采集，或切换到「全部笔记」查看历史记录。'],
  filtered: ['没有符合条件的笔记', '试试调整点赞数、类型或发布时间。'],
  author: ['还没有作者笔记', '添加作者链接后，在任务列表里点「开始」。'],
};

export function NotePreviewGallery({ rows, emptyState = 'author', commentStarting, activeCommentNoteId, commentCollectionIndex, ...actions }) {
  const layout = useMemo(() => new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      if (contentRect.height) target.style.gridRowEnd = `span ${Math.ceil((contentRect.height + 18) / 4)}`;
    }
  }), []);
  useEffect(() => () => layout.disconnect(), [layout]);
  return <section className="note-gallery" aria-label="笔记预览卡片">
    {!rows.length ? <div className="note-gallery-empty" role="status">
      <TaskMotion variant="collection" stage={emptyState}/>
      <strong>{emptyStates[emptyState][0]}</strong><span>{emptyStates[emptyState][1]}</span>
    </div> : <div className="note-grid">
      {rows.map(row => {
        const collection = commentCollectionState(row, commentCollectionIndex, { starting: commentStarting, activeNoteId: activeCommentNoteId });
        return <NoteCard key={row.id} row={row} layout={layout} {...actions} collection={{ ...collection, disabled: Boolean(commentStarting) || collection.kind === 'collecting' }} />;
      })}
    </div>}
  </section>;
}
