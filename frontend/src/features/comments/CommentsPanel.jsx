import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  IconChartBar, IconChevronLeft, IconChevronRight, IconDownload, IconFilter,
  IconLoader2, IconMessageCircle, IconPlayerStop, IconPlus, IconRefresh, IconSparkles, IconTrash, IconX,
} from "@tabler/icons-react";
import { filterNoteComments, groupCommentNotes, summarizeNoteComments } from "./comment-notes.js";
import "./comments-panel.css";
import { CommentInsights } from "./CommentInsights.jsx";
import { ANALYSIS_STAGES, analysisStage, commentInputKey } from "./comment-insights.js";
import { analysisPending, commentSessionKey } from "./comment-sessions.js";

const PAGE_SIZE = 50;
const columns = [
  { key: "noteId", label: "笔记ID" }, { key: "time", label: "时间" },
  { key: "nickname", label: "昵称" }, { key: "content", label: "评论内容" },
  { key: "authorId", label: "公开UID（已脱敏）" }, { key: "region", label: "地区" },
  { key: "likes", label: "评论点赞数" }, { key: "replyCount", label: "评论回复数" },
];

function Distribution({ title, rows, total, empty, tone = "" }) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return <section className={`comment-distribution ${tone}`}>
    <h3>{title}</h3>
    {rows.length ? <ul>{rows.map((row) => <li key={row.label}>
      <span title={row.label}>{row.label}</span>
      <span className="comment-bar"><i style={{ width: `${row.count / max * 100}%` }} /></span>
      <b>{row.count}<small>{total ? ` · ${Math.round(row.count / total * 100)}%` : ""}</small></b>
    </li>)}</ul> : <p className="comment-muted">{empty}</p>}
  </section>;
}

function hasCommentResult(group) {
  return group.comments.length > 0 || group.task?.status === "暂无评论";
}

function commentPlaceholder(group, pending) {
  if (group.comments.length) return "没有符合筛选条件的评论";
  if (pending) return "正在等待评论返回…";
  return group.task?.status === "暂无评论" ? "笔记当前暂无公开评论" : "暂无已采集评论";
}

const analysisLabels = {
  queued: "AI 排队中", running: "AI 分析中", stopping: "正在停止分析", complete: "AI 已分析",
  error: "AI 分析失败", cancelled: "AI 分析已取消", interrupted: "AI 分析中断", stale: "评论已更新，待分析",
};

function CardAnalysis({ group, session }) {
  const inputKey = useMemo(() => commentInputKey(group), [group]);
  const phase = !analysisPending(session) && inputKey !== session.inputKey ? "stale" : session.phase;
  const progress = session.progress;
  const running = phase === "running";
  const stage = analysisStage(progress?.phase);
  const batches = running && stage === 0 && progress?.totalBatches > 0;
  const Icon = running ? IconLoader2 : IconSparkles;
  return <span className={`comment-card-analysis is-${phase}`} role="status">
    <span className="comment-card-analysis-label"><Icon size={14} className={running ? "comment-ai-spinner" : ""} aria-hidden="true" />{analysisLabels[phase]}</span>
    {running && <span className="comment-card-analysis-stage">{batches
      ? `${progress.completedBatches || 0} / ${progress.totalBatches} 批`
      : ANALYSIS_STAGES[stage]}</span>}
    {running && <span className="comment-ai-activity" aria-hidden="true">{batches && progress.completedBatches > 0
      ? <i style={{ width: `${Math.min(100, 100 * progress.completedBatches / progress.totalBatches)}%`, animation: "none" }} />
      : <i />}</span>}
  </span>;
}

function CommentDetails({ accountId, group, filters, onClose, onStart, onStop, collecting, starting, busy, onExport, onConfigure, sessions, session, settingsRevision }) {
  const entity = group.platform === "douyin" ? "视频" : "笔记";
  const [page, setPage] = useState(1);
  const closeRef = useRef(null);
  const rows = useMemo(() => filterNoteComments(group.comments, filters), [group.comments, filters]);
  const stats = useMemo(() => summarizeNoteComments(group.comments), [group.comments]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages);
  useEffect(() => { setPage(1); }, [group.id, filters.region, filters.contains, filters.timeRange, filters.unique]);
  useEffect(() => { closeRef.current?.focus({ preventScroll: true }); }, []);
  return <aside className="comment-details" aria-label={`${entity}评论统计分析`} onKeyDown={(event) => {
    if (event.key === "Escape") { event.stopPropagation(); onClose(); }
  }}>
    <header className="comment-details-heading">
      <div><span className="comment-eyebrow"><IconChartBar size={15} />评论分析</span><h2>{group.title}</h2><p>{group.author}</p></div>
      <button ref={closeRef} className="icon-button" type="button" title="关闭评论分析" aria-label="关闭评论分析" onClick={onClose}><IconX size={18} /></button>
    </header>
    <div className="comment-details-scroll">
      <dl className="comment-metrics">
        <div><dt>已采集评论</dt><dd>{stats.total.toLocaleString()}</dd></div>
        <div><dt>发言用户</dt><dd>{stats.people.toLocaleString()}</dd></div>
        <div><dt>已知地区</dt><dd>{stats.regionCount.toLocaleString()}</dd></div>
      </dl>
      {!!stats.unknownUsers && <p className="comment-muted">{stats.unknownUsers} 条评论缺少用户信息，未计入用户数</p>}
      <CommentInsights accountId={accountId} group={group} collecting={collecting || starting} onConfigure={onConfigure} sessions={sessions} session={session} settingsRevision={settingsRevision} />
      <Distribution title="评论地区 · 前 6 项" rows={stats.regions.slice(0, 6)} total={stats.total} empty="暂无地区数据" />
      <Distribution title="评论发布时间 · 最近 7 个日期" rows={stats.days.slice(-7)} empty="暂无时间数据" tone="comment-time-distribution" />
      {!!stats.unknownTimes && <p className="comment-muted">{stats.unknownTimes} 条评论发布时间未知</p>}
      <section className="comment-detail-list">
        <div className="comment-section-heading"><h3>评论明细 <span>{rows.length} / {group.comments.length}</span></h3>
          <button className="icon-button" type="button" title={`导出当前${entity}筛选结果`} aria-label={`导出当前${entity}评论`} disabled={!rows.length} onClick={() => onExport(rows, group.title)}><IconDownload size={16} /></button>
        </div>
        <ol>{rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map((row, index) => <li key={`${row.id || ""}-${index}`}>
          <div className="comment-person"><strong>{row.nickname || "匿名用户"}</strong><span>{row.region || "未知地区"}</span></div>
          <p>{row.content || "（无文本内容）"}</p>
          <footer><time>{row.time || "时间未知"}</time>{row.authorId && <span title={row.authorId}>UID {row.authorId}</span>}{row.likes != null && <span>点赞 {row.likes}</span>}{row.replyCount != null && <span>回复 {row.replyCount}</span>}</footer>
        </li>)}</ol>
        {!rows.length && <div className="comment-empty">{commentPlaceholder(group, collecting || starting)}</div>}
        {pages > 1 && <div className="comment-pagination">
          <button className="icon-button" type="button" aria-label="上一页评论" title="上一页" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><IconChevronLeft size={16} /></button>
          <span>{currentPage} / {pages}</span>
          <button className="icon-button" type="button" aria-label="下一页评论" title="下一页" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}><IconChevronRight size={16} /></button>
        </div>}
      </section>
    </div>
    <footer className="comment-details-actions">
      <span role="status">{starting ? "正在打开" : collecting ? "采集中" : group.task?.status || "已采集"}</span>
      {collecting ? <button className="button" type="button" onClick={onStop}><IconPlayerStop size={15} />停止采集</button>
        : <button className="button primary" type="button" disabled={starting || busy || !group.link} title={`重新打开${entity}采集，保留已有评论并去重`} onClick={() => onStart(group)}><IconRefresh size={15} />{starting ? "正在打开" : hasCommentResult(group) ? "重新采集" : "采集评论"}</button>}
    </footer>
  </aside>;
}

export function CommentsPanel({ accountId, accountName, data, state, setState, tasks, onStart, onStop, onOpen, activeNoteId, starting, notify, downloadCsv, onConfigure, sessions, settingsRevision, runtimeStatus }) {
  const analyses = useSyncExternalStore(sessions.subscribe, sessions.getSnapshot);
  const isDouyin = data.platform === "douyin";
  const entity = isDouyin ? "视频" : "笔记";
  const [deleting, setDeleting] = useState(false);
  const scope = state.scope || "all";
  const openerRef = useRef(null);
  const listRef = useRef(null);
  useEffect(() => {
    if (starting && listRef.current) listRef.current.scrollTop = 0;
  }, [starting]);
  const showStatus = isDouyin || (runtimeStatus?.kind === "comments" && runtimeStatus.runId
    && tasks.some((task) => task.runId === runtimeStatus.runId));
  const groups = useMemo(() => groupCommentNotes(data.notes, data.comments, tasks, data.platform), [data.notes, data.comments, tasks, data.platform]);
  const selected = groups.find((group) => group.id === state.selectedNoteId);
  const rows = useMemo(() => filterNoteComments(data.comments, state), [data.comments, state]);
  const collectedCount = groups.filter(hasCommentResult).length;
  const visible = groups.filter((group) => scope === "all" || hasCommentResult(group) === (scope === "collected"));
  const close = () => {
    setState({ selectedNoteId: "" });
    requestAnimationFrame(() => {
      const target = openerRef.current?.isConnected ? openerRef.current : listRef.current;
      target?.focus({ preventScroll: true });
    });
  };
  const exportRows = (items, title = `${entity}评论`) => downloadCsv(`${accountName}-${title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 70)}.csv`, items, isDouyin ? columns.map((column) => column.key === "noteId" ? { ...column, label: "视频ID" } : column) : columns);
  const remove = async (group = null) => {
    if (deleting || starting || (activeNoteId && (!group || activeNoteId === group.id))) return;
    const message = group
      ? `删除“${group.title}”？\n将移除这张卡片及其全部 ${group.comments.length} 条本地评论。`
      : `清空当前账号的全部 ${groups.length} 张卡片和 ${data.comments.length} 条本地评论？`;
    const hasSession = (group ? [group] : groups).some(item => analyses.has(commentSessionKey(accountId, item)));
    const analysisNotice = hasSession ? "\n相关 AI 分析任务将停止，已保存的分析结果将一并删除。" : "";
    if (!window.confirm(`${message}${analysisNotice}\n不会删除${isDouyin ? "抖音原视频" : "小红书原笔记"}或平台评论。此操作无法撤销。`)) return;
    setDeleting(true);
    try {
      await data.deleteCommentCard(group?.id ?? null);
      sessions.remove(accountId, group?.id ?? null);
      notify(group ? "卡片及其本地评论已删除。" : "全部卡片及本地评论已清空。", "success");
      requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    } catch (error) { notify(`删除失败：${error.message}`, "error"); }
    finally { setDeleting(false); }
  };
  return <div className="comments-panel">
    <div className="comment-controls">
      <form className="comment-add-form" onSubmit={(event) => { event.preventDefault(); onStart({ link: state.url, title: isDouyin ? "" : "手动添加的笔记", platform: data.platform }); }}>
        <label htmlFor="comment-note-link">评论采集</label>
        <input id="comment-note-link" aria-label={`评论采集${entity}链接`} value={state.url || ""} placeholder={isDouyin ? "https://www.douyin.com/video/视频ID" : "小红书笔记链接"} onChange={(event) => setState({ url: event.target.value })} />
        <button className="button primary" type="submit" disabled={Boolean(starting) || deleting}><IconPlus size={15} />{starting ? "正在打开" : "采集评论"}</button>
      </form>
      {showStatus && runtimeStatus?.message && <p className={`comment-capture-status ${runtimeStatus.phase === "stopped" || runtimeStatus.phase === "error" ? "is-paused" : ""}`} role="status">{runtimeStatus.message}</p>}
      <details className="comment-filter-controls">
        <summary><IconFilter size={14} />条件筛选{(state.region || state.contains || state.timeRange !== "all" || state.unique) ? " · 已启用" : ""}</summary>
        <div className="comment-filters">
          <label>地区<input value={state.region || ""} onChange={(event) => setState({ region: event.target.value })} /></label>
          <label>评论内容<input value={state.contains || ""} onChange={(event) => setState({ contains: event.target.value })} /></label>
          <label>发布时间<select value={state.timeRange || "all"} onChange={(event) => setState({ timeRange: event.target.value })}><option value="all">不限</option><option value="day">一天内</option><option value="week">一周内</option><option value="month">一月内</option><option value="half-year">半年内</option></select></label>
          <label><input type="checkbox" checked={Boolean(state.unique)} onChange={(event) => setState({ unique: event.target.checked })} />按{entity}去重用户</label>
          <button className="icon-button" type="button" aria-label="重置评论筛选" title="重置筛选" onClick={() => setState({ region: "", contains: "", timeRange: "all", unique: false })}><IconRefresh size={15} /></button>
        </div>
      </details>
      <div className="comment-library-toolbar">
        <div className="comment-scopes" role="group" aria-label={`${entity}范围`}>{[
          ["all", "全部", groups.length], ["collected", "已采集", collectedCount], ["pending", "待采集", groups.length - collectedCount],
        ].map(([id, label, count]) => <button key={id} type="button" aria-pressed={scope === id} onClick={() => setState({ scope: id })}>{label}<span>{count}</span></button>)}</div>
        <span className="spacer" />
        <span className="comment-total">{data.comments.length} 条评论</span>
        {activeNoteId && <button className="icon-button" type="button" aria-label="停止评论采集" title="停止采集" onClick={onStop}><IconPlayerStop size={16} /></button>}
        <button className="icon-button" type="button" aria-label={`导出全部${entity}评论`} title={`导出筛选后的 ${rows.length} 条评论`} disabled={!rows.length} onClick={() => exportRows(rows)}><IconDownload size={16} /></button>
        <button className="icon-button" type="button" aria-label="清空全部卡片" title={activeNoteId || starting ? "请先停止采集" : "清空全部卡片及本地评论"} disabled={!groups.length || Boolean(activeNoteId) || Boolean(starting) || deleting} onClick={() => remove()}><IconTrash size={16} /></button>
      </div>
    </div>
    <div className={`comment-library ${selected ? "has-details" : ""}`}>
      <div ref={listRef} tabIndex={-1} className="comment-card-scroll" aria-label={`${entity}评论卡片`}>
        <div className="comment-note-grid">{visible.map((group) => {
          const collecting = activeNoteId === group.id;
          const opening = starting === group.id;
          const session = analyses.get(commentSessionKey(accountId, group));
          const status = group.task?.status;
          const label = opening ? "正在打开" : collecting ? "采集中" : /失败/.test(status) ? status : group.comments.length ? "已采集" : status || "待采集";
          return <article key={group.id} className={`comment-note-card ${selected?.id === group.id ? "is-selected" : ""}`}>
            <button className="comment-card-open" type="button" aria-label={`查看评论分析：${group.title}`} aria-pressed={selected?.id === group.id} onClick={(event) => {
              openerRef.current = event.currentTarget;
              onOpen(group);
            }}>
              <span className="comment-card-status"><IconMessageCircle size={17} /><span>{label}</span><IconChevronRight size={16} /></span>
              <h3>{group.title}</h3><p className="comment-card-author">{group.author}</p>
              <div className="comment-card-count"><strong>{group.comments.length.toLocaleString()}</strong><span>条评论</span></div>
              <p className="comment-card-excerpt">{group.comments[0]?.content || commentPlaceholder(group, opening || collecting)}</p>
              {session && <CardAnalysis group={group} session={session} />}
            </button>
            <footer className="comment-card-actions">
              <button className="button quiet compact comment-card-delete" type="button" title={collecting || starting ? "请先停止采集再删除" : "删除卡片及其全部本地评论"} aria-label={`删除卡片：${group.title}`} disabled={collecting || Boolean(starting) || deleting} onClick={() => remove(group)}><IconTrash size={14} />删除</button>
              <button className="button quiet compact" type="button" title={`重新打开${entity}采集，保留已有评论并去重`} disabled={collecting || Boolean(starting) || deleting || !group.link} onClick={() => onStart(group)}><IconRefresh size={14} />{opening ? "正在打开" : collecting ? "采集中" : hasCommentResult(group) ? "重新采集" : "采集评论"}</button>
            </footer>
          </article>;
        })}</div>
        {!visible.length && <div className="comment-empty"><IconMessageCircle size={28} /><strong>{scope === "collected" ? `暂无已采集的${entity}` : scope === "pending" ? `没有待采集${entity}` : `暂无${entity}评论`}</strong></div>}
      </div>
      {selected && <CommentDetails key={selected.id} accountId={accountId} group={selected} filters={state} onClose={close} onStart={onStart} onStop={onStop} collecting={activeNoteId === selected.id} starting={Boolean(starting)} busy={deleting} onExport={exportRows} onConfigure={onConfigure} sessions={sessions} session={analyses.get(commentSessionKey(accountId, selected))} settingsRevision={settingsRevision} />}
    </div>
  </div>;
}
