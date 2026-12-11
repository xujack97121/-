import { useEffect, useRef, useState } from "react";
import { IconCircleCheck, IconCopy, IconHeart, IconMessageCircle, IconPhoto, IconPlayerPlay } from "@tabler/icons-react";
import { commentCollectionState, commentNoteLink } from "../comments/comment-notes.js";
import "./note-preview.css";

function coverSource(value) {
  if (typeof value !== "string" || value.length > 4096) return "";
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port || !url.hostname.endsWith(".xhscdn.com")) return "";
    url.protocol = "https:";
    return url.href;
  } catch { return ""; }
}

export function NoteSelectAll({ rows, selected, setSelected }) {
  const ref = useRef(null);
  const count = rows.reduce((total, row) => total + Number(selected.has(row.id)), 0);
  useEffect(() => { ref.current.indeterminate = count > 0 && count < rows.length; }, [count, rows.length]);
  return <label className="note-select-all"><input ref={ref} type="checkbox" disabled={!rows.length} checked={count > 0 && count === rows.length} onChange={event => setSelected(event.target.checked ? new Set(rows.map(row => row.id)) : new Set())} />全选</label>;
}

function NoteCover({ sources, title }) {
  const [index, setIndex] = useState(0);
  const src = sources[index];
  return <>
    <div className="note-preview-art">{src
      ? <img key={src} src={src} loading="lazy" decoding="async" referrerPolicy="no-referrer" alt="" onError={() => setIndex(index + 1)} />
      : <div className="note-text-cover"><small>文字预览</small><strong>{title}</strong></div>}
    </div>
    {src && <strong className="note-preview-title">{title}</strong>}
  </>;
}

export function NotePreviewGallery({ rows, selected, setSelected, onOpenLink, onContext, onClone, onCollectComments, onViewComments, commentStarting, activeCommentNoteId, commentCollectionIndex }) {
  return <section className="note-gallery" aria-label="笔记预览卡片">
    {!rows.length ? <div className="note-gallery-empty"><IconPhoto size={26} aria-hidden="true" />还没有符合条件的笔记</div> : <div className="note-grid">
      {rows.map(row => {
        const title = row.title || "未命名笔记";
        const checked = selected.has(row.id);
        const sources = [...new Set([row.coverUrl, row.images?.[0]].map(coverSource).filter(Boolean))];
        const cover = <NoteCover key={JSON.stringify(sources)} sources={sources} title={title} />;
        const link = commentNoteLink(row.link, "xhs");
        const video = row.type === "视频";
        const collection = commentCollectionState(row, commentCollectionIndex, { starting: commentStarting, activeNoteId: activeCommentNoteId });
        const collected = collection.kind === "collected";
        return <article key={row.id} className={`note-preview-card${checked ? " is-selected" : ""}`} aria-label={title} onContextMenu={event => onContext(event, row)}>
          <label className="note-preview-check" title="选择笔记"><input type="checkbox" aria-label={`选择 ${title}`} checked={checked} onChange={event => {
            const enabled = event.target.checked;
            setSelected(previous => { const next = new Set(previous); if (enabled) next.add(row.id); else next.delete(row.id); return next; });
          }} /></label>
          <span className="note-preview-type">{video ? <IconPlayerPlay size={12} /> : <IconPhoto size={12} />}{video ? "视频" : "图文"}</span>
          {link ? <a className="note-preview-open" href={link} target="_blank" rel="noreferrer" title={title} aria-label={`打开笔记：${title}`} onClick={event => onOpenLink?.(event, row)}>{cover}</a> : <div className="note-preview-open" title={title}>{cover}</div>}
          <div className="note-preview-meta"><span title={row.author}>{row.author || "未知作者"}</span><span aria-label={`点赞数：${row.likes ?? "未知"}`}><IconHeart size={14} aria-hidden="true" />{row.likes ?? "—"}</span></div>
          <div className="note-preview-actions">
            <button className="button compact note-clone-action" type="button" aria-label={`一键克隆：${title}`} onClick={() => onClone(row)}><IconCopy size={14} />一键克隆</button>
            <button className={`button quiet compact is-${collection.kind}`} type="button" disabled={Boolean(commentStarting) || collection.kind === "collecting"} aria-label={`${collected ? "查看评论" : collection.label}：${title}`}
              title={collected ? `已采集 ${collection.count.toLocaleString()} 条评论，点击查看` : ["failed", "stopped"].includes(collection.kind) ? `${collection.label}，点击重新采集` : collection.label}
              onClick={() => collected ? onViewComments(row) : onCollectComments(row)}>{collected ? <IconCircleCheck size={14} /> : <IconMessageCircle size={14} />}{collection.label}</button>
          </div>
        </article>;
      })}
    </div>}
  </section>;
}
