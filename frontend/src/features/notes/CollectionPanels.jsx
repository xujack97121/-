import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconDownload, IconAdjustmentsHorizontal, IconMessageCircle, IconPlayerPlayFilled, IconPlayerStopFilled, IconPlus, IconRefresh, IconSearch, IconTrash, IconUpload } from '@tabler/icons-react';
import { noteMatchesTimeRange } from '../comments/comment-time-filter.js';
import { NotePreviewGallery, NoteSelectAll } from './NotePreviewGallery.jsx';
import { ActionMenu } from '../../app/ActionMenu.jsx';
import { PROFILE_URL, callDesktop, downloadCsv, parseCsv } from '../../app/workbench-utils.js';

function optionalNumber(value) {
  if (value == null || (typeof value === "string" && !value.trim())) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function NoteContextMenu({ menu, rows, selected, onClose, onSelectAll, onClearSelection, onQueueComments, onQueueOperations }) {
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => onClose();
    const onKeyDown = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
    };
  }, [menu, onClose]);

  if (!menu) return null;
  const checked = rows.filter((row) => selected.has(row.id));
  const run = (callback) => (event) => {
    event.stopPropagation();
    callback();
    onClose();
  };
  return createPortal(
    <div className="context-menu" role="menu" style={{ '--menu-x': `${menu.x}px`, '--menu-y': `${menu.y}px` }} onPointerDown={(event) => event.stopPropagation()}>
      <button role="menuitem" type="button" onClick={run(onSelectAll)}>全选</button>
      <button role="menuitem" type="button" onClick={run(onClearSelection)}>取消选择</button>
      <span className="context-separator" />
      <button role="menuitem" type="button" onClick={run(() => onQueueComments?.([menu.row]))}>添加此条到笔记评论</button>
      <button role="menuitem" type="button" disabled={!checked.length} onClick={run(() => onQueueComments?.(checked))}>添加勾选到笔记评论</button>
      <span className="context-separator" />
      <button role="menuitem" type="button" onClick={run(() => onQueueOperations?.([menu.row]))}>添加此条到自动化</button>
      <button role="menuitem" type="button" disabled={!checked.length} onClick={run(() => onQueueOperations?.(checked))}>添加勾选到自动化</button>
    </div>, document.body
  );
}

function SelectedCommentsButton({ checked, onCollectComments, onQueueComments, starting }) {
  const single = checked.length === 1;
  return <button className="button quiet" type="button" disabled={Boolean(starting)}
    onClick={() => single ? onCollectComments(checked[0]) : onQueueComments(checked)}>
    <IconMessageCircle size={15} aria-hidden="true" />{single ? "采集评论" : "加入笔记评论"}
  </button>;
}

function NoteResults({ rows, selected, setSelected, onQueueComments, onQueueOperations, ...cardActions }) {
  const [menu, setMenu] = useState(null);
  const toggleAll = (checked) => setSelected(checked ? new Set(rows.map((row) => row.id)) : new Set());
  return (
    <>
      <NotePreviewGallery rows={rows} selected={selected} setSelected={setSelected} {...cardActions} onContext={(event, row) => {
        event.preventDefault();
        setMenu({ row, x: event.clientX, y: event.clientY });
      }} />
      <NoteContextMenu
        menu={menu}
        rows={rows}
        selected={selected}
        onClose={() => setMenu(null)}
        onSelectAll={() => toggleAll(true)}
        onClearSelection={() => toggleAll(false)}
        onQueueComments={onQueueComments}
        onQueueOperations={onQueueOperations}
      />
    </>
  );
}

export function SearchPanel({ accountId, accountName, visible, capture, data, state, setState, keyword, setKeyword, setCurrentUrl, live, setLive, notify, openNote, onQueueComments, onQueueOperations, onCollectComments, commentStarting, activeCommentNoteId, commentCollectionIndex, onViewComments, onClone }) {
  const { limit = 100, minLikes = 0, type = "全部", timeRange = "all" } = state;
  const searchCapture = capture?.kind === "notes" ? capture : null;
  const collectionActive = data.desktopMode ? Boolean(searchCapture?.active) : live;
  const capturedThisRun = Math.max(0, Math.floor(Number(searchCapture?.collected) || 0));
  const captureTarget = Math.max(1, Math.floor(Number(searchCapture?.target) || Number(limit) || 100));
  const progressLabel = searchCapture ? `本轮 ${capturedThisRun} / ${captureTarget}` : "本轮尚未开始";
  const fileRef = useRef(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchRequest = useRef(null);
  useEffect(() => () => { searchRequest.current = null; }, [accountId, visible]);
  const { searchNotes, searchRound } = data;
  const filtered = useMemo(() => {
    const matches = searchNotes.filter((note) => (!minLikes || Number(note.likes) >= Number(minLikes))
      && (type === "全部" || note.type === type)
      && noteMatchesTimeRange(note, timeRange));
    return data.desktopMode ? matches : matches.slice(0, limit);
  }, [searchNotes, data.desktopMode, limit, minLikes, timeRange, type]);
  const checked = useMemo(() => {
    const ids = new Set(state.selectedIds);
    return filtered.filter(note => ids.has(note.id));
  }, [filtered, state.selectedIds]);
  const selected = useMemo(() => new Set(checked.map(note => note.id)), [checked]);
  const setSelected = (value) => setState((current) => {
    const next = typeof value === "function" ? value(new Set(current.selectedIds)) : value;
    return { ...current, selectedIds: Array.from(next) };
  });

  const openSearch = async () => {
    if (searchRequest.current || !visible) return;
    const request = {};
    searchRequest.current = request;
    const target = Math.min(1000, Math.max(1, Math.floor(Number(limit) || 100)));
    const url = `https://www.xiaohongshu.com/search_result/?keyword=${encodeURIComponent(keyword.trim() || "创业")}`;
    if (target !== limit) setState({ limit: target });
    setCurrentUrl(url);
    try {
      if (data.desktopMode) {
        const result = await callDesktop("startTask", accountId, { kind: "notes", url, target });
        if (searchRequest.current !== request) return;
        setLive(result?.active !== false);
        notify(result?.active === false ? "本轮采集已结束。" : "真实搜索页已打开，正在监听响应并自动滚动。", "success");
      } else if (data.extensionMode) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id) await chrome.tabs.update(tab.id, { url });
        setLive(true);
        notify("已打开搜索页；浏览和滚动时会记录已返回的笔记。", "success");
      } else notify("当前是网页演示，无法采集；请运行 npm run desktop。", "error");
    } catch (error) {
      if (searchRequest.current !== request) return;
      setLive(false);
      const message = error.message.replace(/^Error invoking remote method 'browser:start-task': (?:Error: )?/, "");
      notify(`启动失败：${message}`, "error");
    } finally {
      if (searchRequest.current === request) searchRequest.current = null;
    }
  };

  const stopSearch = async () => {
    searchRequest.current = null;
    try {
      if (data.desktopMode) await callDesktop("stopTask", accountId);
      setLive(false);
      notify("采集已停止。", "info");
    } catch (error) {
      notify(`停止失败：${error.message}`, "error");
    }
  };

  const removeNotes = async (rows) => {
    const ids = new Set(rows.map(note => note.id));
    await data.editNotes(notes => notes.filter(note => !ids.has(note.id)));
    notify(`已删除 ${ids.size} 条。`);
  };

  const importRows = async (file) => {
    if (!file) return;
    const parsed = parseCsv(await file.text()).map((row, index) => ({
      id: row.ID || row.id || `import-${Date.now()}-${index}`, author: row.作者 || row.author || "未知作者", title: row.标题 || row.title || "",
      link: row.笔记链接 || row.link || "", likes: optionalNumber(row.点赞数 ?? row.likes), type: row.类型 || row.type || "笔记", time: row.发布时间 || row.time || "", source: "导入",
    }));
    await data.editNotes(notes => Array.from(new Map([...notes, ...parsed].map(row => [row.id || row.link, row])).values()), { showAll: true });
    notify(`已导入 ${parsed.length} 条笔记。`, "success");
  };

  return (
    <div className="panel-body collection-panel">
      <div className="control-grid search-controls">
        <fieldset className="search-bar">
          <label className="keyword-input"><IconSearch size={18} aria-hidden="true"/><input aria-label="搜索词" placeholder="输入关键词，搜索小红书笔记" value={keyword} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && !collectionActive) openSearch(); }} onChange={(event) => setKeyword(event.target.value)} /></label>
          <label className="search-limit">数量 <input aria-label="数量" className="short" type="number" min="1" max="1000" value={limit} onChange={(event) => setState({ limit: Number(event.target.value) })} /></label>
          <button className="button filter-toggle" type="button" onClick={() => setFiltersOpen(value => !value)} aria-expanded={filtersOpen}><IconAdjustmentsHorizontal size={17}/>筛选{Boolean(minLikes || type !== '全部' || timeRange !== 'all') && <i aria-label="已启用"/>}</button>
          <button className={`button primary ${collectionActive && data.desktopMode ? 'is-running' : ''}`} type="button" onClick={collectionActive && data.desktopMode ? stopSearch : openSearch}>{collectionActive && data.desktopMode ? <><IconPlayerStopFilled size={14}/>停止采集</> : <><IconPlayerPlayFilled size={14}/>开始采集</>}</button>
          {visible && !state.showAll && searchCapture && (searchCapture.runId || capturedThisRun > 0) && <span className="count-hint" role="status"><progress max={captureTarget} value={capturedThisRun}/>{progressLabel}</span>}
        </fieldset>
        {filtersOpen && <fieldset className="search-filters">
          <label>点赞 ≥ <input className="short" type="number" min="0" value={minLikes} onChange={(event) => setState({ minLikes: Number(event.target.value) })} /></label>
          <label>类型 <select value={type} onChange={(event) => setState({ type: event.target.value })}><option>全部</option><option>视频</option><option>笔记</option></select></label>
          <label>发布时间 <select aria-label="搜索笔记发布时间" value={timeRange} onChange={(event) => setState({ timeRange: event.target.value })}><option value="all">不限</option><option value="day">一天内</option><option value="week">一周内</option><option value="month">一月内</option><option value="half-year">半年内</option></select></label>
          <button className="icon-button filter-reset" type="button" title="重置筛选" aria-label="重置搜索筛选" onClick={() => setState({ minLikes: 0, type: "全部", timeRange: "all" })}><IconRefresh size={15} aria-hidden="true" /></button>
        </fieldset>}
      </div>
      <div className="action-row">
        {data.desktopMode && state.round && <select className="search-scope" aria-label="笔记显示范围" disabled={collectionActive}
          value={searchRound ? 'round' : 'all'} onChange={event => setState({ showAll: event.target.value === 'all', selectedIds: [] })}>
          <option value="round">{state.round.keyword ? `本轮 · ${state.round.keyword}` : '本轮结果'}</option>
          <option value="all">全部笔记</option>
        </select>}
        <NoteSelectAll rows={filtered} selected={selected} setSelected={setSelected} />
        <strong className="result-count">{data.desktopMode && !state.round && searchNotes.length > 0 && '历史 · '}{filtered.length === searchNotes.length ? `${filtered.length} 条笔记` : `已筛选 ${filtered.length} 条`}</strong>
        {checked.length > 0 && <>
          <span className="selection-count">已选 {checked.length}</span>
          <SelectedCommentsButton checked={checked} onCollectComments={onCollectComments} onQueueComments={onQueueComments} starting={commentStarting} />
          <button className="button quiet" type="button" onClick={() => onQueueOperations(checked)}><IconPlus size={15} aria-hidden="true" />加入自动化</button>
        </>}
        <span className="spacer" />
        <ExportNotes rows={filtered} selected={selected} name={`${accountName}-小红书笔记`} />
        <ActionMenu>
          <button type="button" disabled={collectionActive} onClick={() => fileRef.current?.click()}><IconUpload size={16} aria-hidden="true" />导入 CSV</button>
          <button type="button" disabled={!checked.length} onClick={() => removeNotes(checked)}><IconTrash size={16} aria-hidden="true" />删除选中</button>
          <button type="button" disabled={!searchNotes.length} onClick={() => removeNotes(searchNotes)}><IconTrash size={16} aria-hidden="true" />{searchRound ? '清空本轮' : '清空全部笔记'}</button>
        </ActionMenu>
        <input className="visually-hidden" ref={fileRef} type="file" accept=".csv,text/csv" onChange={(event) => importRows(event.target.files?.[0])} />
      </div>
      <NoteResults key={`${accountId}:${searchRound?.runId || 'all'}`} accountId={accountId} rows={filtered} emptyState={searchNotes.length ? 'filtered' : collectionActive ? 'capture' : searchRound ? 'emptyRound' : 'intro'} selected={selected} setSelected={setSelected} onOpenLink={openNote} onQueueComments={onQueueComments} onQueueOperations={onQueueOperations} onCollectComments={onCollectComments} commentStarting={commentStarting} activeCommentNoteId={activeCommentNoteId} commentCollectionIndex={commentCollectionIndex} onViewComments={onViewComments} onClone={onClone} />
    </div>
  );
}

function ExportNotes({ rows, selected, name }) {
  const checked = rows.filter(note => selected.has(note.id));
  const columns = [{ key: 'author', label: '作者' }, { key: 'title', label: '标题' }, { key: 'link', label: '笔记链接' }, { key: 'likes', label: '点赞数' }, { key: 'type', label: '类型' }, { key: 'time', label: '发布时间' }];
  return <button className="button" type="button" disabled={!rows.length} onClick={() => downloadCsv(`${name}.csv`, checked.length ? checked : rows, columns)}><IconDownload size={16} />{checked.length ? '导出选中' : '导出'}</button>;
}

export function AuthorPanel({ accountId, accountName, data, state, setState, setCurrentUrl, setLive, notify, openNote, onQueueComments, onQueueOperations, onCollectComments, commentStarting, activeCommentNoteId, commentCollectionIndex, onViewComments, onClone }) {
  const { url = PROFILE_URL, tasks = [], intervalSeconds = 3 } = state;
  const setTasks = (value) => setState((current) => ({ ...current, tasks: typeof value === "function" ? value(current.tasks ?? []) : value }));
  const authorNotes = data.notes.filter((note) => note.source === "作者");
  const selected = useMemo(() => new Set(state.selectedIds ?? []), [state.selectedIds]);
  const checked = authorNotes.filter(note => selected.has(note.id));
  const setSelected = (value) => setState((current) => {
    const previous = new Set(current.selectedIds ?? []);
    const next = typeof value === "function" ? value(previous) : value;
    return { ...current, selectedIds: Array.from(next) };
  });

  const addTask = () => {
    if (!/^https:\/\/www\.xiaohongshu\.com\/user\/profile\//.test(url)) { notify("请输入小红书作者主页链接。", "error"); return; }
    setTasks((previous) => previous.some((task) => task.url === url) ? previous : [...previous, { url, status: "待采集" }]);
    notify("作者链接已加入任务列表。", "success");
  };
  const removeTask = (task) => {
    setTasks((previous) => previous.filter((item) => item.url !== task.url));
    notify(["监听中", "正在打开"].includes(task.status) ? "作者链接已从列表删除；当前采集不会自动停止。" : "作者链接已从任务列表删除。", "success");
  };
  const start = async (task) => {
    setCurrentUrl(task.url); setLive(true);
    setTasks((previous) => previous.map((item) => item.url === task.url ? { ...item, status: "监听中" } : item));
    try {
      if (data.desktopMode) await callDesktop("startTask", accountId, { kind: "author", url: task.url, target: 500 });
      else if (data.extensionMode) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id) await chrome.tabs.update(tab.id, { url: task.url });
      } else {
        setLive(false);
        notify("当前是网页演示，无法采集；请运行桌面版。", "error");
        return;
      }
      notify("真实作者主页已打开，正在采集已返回的公开笔记。", "success");
    } catch (error) {
      setLive(false);
      notify(`作者采集启动失败：${error.message}`, "error");
    }
  };
  return (
    <div className="panel-body collection-panel">
      <div className="author-layout">
        <fieldset className="task-box"><legend>作者任务</legend>
          <div className="inline-form"><input aria-label="作者链接" value={url} onChange={(event) => setState({ url: event.target.value })} /><button className="button primary" onClick={addTask}><IconPlus size={16} aria-hidden="true" />添加作者</button></div>
          <div className="task-list">{tasks.length ? tasks.map((task, index) => <div className="task-item" key={task.url}><span>{index + 1}</span><code title={task.url}>{task.url}</code><b>{task.status}</b><button className="button compact task-delete-button" type="button" aria-label={`删除作者任务 ${index + 1}`} title="删除作者任务" onClick={() => removeTask(task)}><IconTrash size={14} /></button><button className="button compact primary" type="button" onClick={() => start(task)}>开始</button></div>) : <div className="empty-task">暂无作者任务</div>}</div>
        </fieldset>
        <fieldset className="backup-box"><legend>采集设置</legend>
          <label>翻页间隔 <input className="short" type="number" value={intervalSeconds} min="2" onChange={(event) => setState({ intervalSeconds: Number(event.target.value) })} /> 秒</label>
          <button className="button" onClick={() => notify("任务和结果已保存到本地浏览器。", "success")}>保存备份</button>
          <button className="button" onClick={() => setTasks([])}>清空任务</button>
          {data.desktopMode && <button className="button" onClick={() => { callDesktop("stopTask", accountId); setLive(false); }}>停止采集</button>}
        </fieldset>
      </div>
      <div className="action-row"><NoteSelectAll rows={authorNotes} selected={selected} setSelected={setSelected} /><strong>作者笔记 {authorNotes.length} 条</strong>
        {checked.length > 0 && <>
          <SelectedCommentsButton checked={checked} onCollectComments={onCollectComments} onQueueComments={onQueueComments} starting={commentStarting} />
          <button className="button quiet" onClick={() => onQueueOperations(checked)}>加入自动化</button>
        </>}
        <span className="spacer" /><ExportNotes rows={authorNotes} selected={selected} name={`${accountName}-作者笔记`} /></div>
      <NoteResults key={accountId} accountId={accountId} rows={authorNotes} selected={selected} setSelected={setSelected} onOpenLink={openNote} onQueueComments={onQueueComments} onQueueOperations={onQueueOperations} onCollectComments={onCollectComments} commentStarting={commentStarting} activeCommentNoteId={activeCommentNoteId} commentCollectionIndex={commentCollectionIndex} onViewComments={onViewComments} onClone={onClone} />
    </div>
  );
}
