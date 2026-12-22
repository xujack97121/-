import { useState } from 'react';
import { IconListCheck, IconExternalLink, IconPlayerPlay, IconPlus, IconTrash } from '@tabler/icons-react';
import { DirectMessagePanel } from './DirectMessagePanel.jsx';
import { DEFAULT_OPERATION_INTERVAL_SECONDS, normalizeOperationIntervalSeconds } from './operation-interval.js';
import { EXPLORE_URL, noteIdFromUrl, mergeQueue } from '../../app/workbench-utils.js';
import { ActionMenu } from '../../app/ActionMenu.jsx';

export function AutomationPanel(props) {
  const [dmActive, setDmActive] = useState(false);
  const mode = props.state.mode === "direct-message" ? "direct-message" : "interaction";
  const locked = props.state.running || dmActive || props.accountBusy;
  return <div className="automation-workspace">
    <div className="automation-modes" role="group" aria-label="自动化模式">
      <button type="button" aria-pressed={mode === "interaction"} disabled={locked} onClick={() => props.setState({ mode: "interaction" })}>笔记互动</button>
      <button type="button" aria-pressed={mode === "direct-message"} disabled={locked} onClick={() => props.setState({ mode: "direct-message" })}>评论区私信</button>
    </div>
    <div className="automation-content" hidden={mode !== "interaction"}><OperationPanel {...props} otherBusy={dmActive || props.accountBusy} /></div>
    <div className="automation-content" hidden={mode !== "direct-message"}><DirectMessagePanel accountId={props.accountId} config={props.dmConfig} setConfig={props.setDmConfig} tasks={props.tasks} setTasks={props.setTasks} desktopMode={props.data.desktopMode} otherBusy={props.state.running || Boolean(props.captureBusy) || Boolean(props.accountBusy && !dmActive)} notify={props.notify} onActive={setDmActive} /></div>
  </div>;
}

function OperationPanel({ accountId, data, state, setState, tasks, setTasks, setCurrentUrl, setLive, notify, openNote, otherBusy }) {
  const {
    url = EXPLORE_URL,
    commentText = "支持支持",
    likeEnabled = true,
    collectEnabled = true,
    commentEnabled = false,
    intervalSeconds = DEFAULT_OPERATION_INTERVAL_SECONDS,
    intervalStatus = "",
    running = false,
  } = state;
  const selectedTasks = tasks.filter((task) => task.selected);

  const updateTask = (task, changes) => setTasks((previous) => previous.map((item) => (item.id || item.link) === (task.id || task.link) ? { ...item, ...changes } : item));
  const toggleTask = (task, checked) => updateTask(task, { selected: checked });
  const addManual = () => {
    if (!/^https:\/\/www\.xiaohongshu\.com\/(explore|discovery\/item)\//.test(url)) { notify("请输入小红书笔记链接。", "error"); return; }
    setTasks((previous) => mergeQueue(previous, [{ id: noteIdFromUrl(url), link: url, title: "手动添加的笔记" }]));
    notify("已加入自动化任务列表。", "success");
  };
  const removeSelected = () => {
    const count = selectedTasks.length;
    setTasks((previous) => previous.filter((task) => !task.selected));
    notify(count ? `已移除 ${count} 个操作任务。` : "请先勾选任务。", count ? "success" : "info");
  };
  const api = globalThis.collectorDesktop?.operations;
  const start = async () => {
    if (!data.desktopMode || !api) return notify('请在新版桌面工作台中执行互动任务。', 'error');
    if (otherBusy) return notify('该账号正在执行其他任务。', 'error');
    try {
      const result = await api.start(accountId, { notes: selectedTasks.map(({ id, title, link }) => ({ id, title, link })),
        likeEnabled, collectEnabled, commentEnabled, commentText, intervalSeconds });
      notify(`${result.stopped ? '已停止' : '执行结束'}，处理 ${result.completed} 条，失败 ${result.failed} 条。`, result.failed ? 'error' : 'info');
    } catch (error) { notify(error.message, 'error'); }
  };
  const stop = async () => {
    try { await api.stop(accountId); notify('将在当前笔记处理结束后停止。', 'info'); }
    catch (error) { notify(error.message, 'error'); }
  };

  return (
    <div className="panel-body operation-panel">
      <div className="operation-controls">
        <fieldset className="operation-link-box"><legend>自动化任务</legend>
          <div className="inline-form"><input aria-label="自动化笔记链接" disabled={running} value={url} onChange={(event) => setState({ url: event.target.value })} /><button className="button" disabled={running} onClick={addManual}><IconPlus size={16} aria-hidden="true" />添加链接</button><button className="icon-button" title="删除选中任务" aria-label="删除选中任务" disabled={!selectedTasks.length || running} onClick={removeSelected}><IconTrash size={16} aria-hidden="true" /></button></div>
        </fieldset>
        <fieldset className="operation-config"><legend>执行配置</legend>
          <label><input type="checkbox" checked={likeEnabled} onChange={(event) => setState({ likeEnabled: event.target.checked })} /> 点赞</label>
          <label><input type="checkbox" checked={collectEnabled} onChange={(event) => setState({ collectEnabled: event.target.checked })} /> 收藏</label>
          <label><input type="checkbox" checked={commentEnabled} onChange={(event) => setState({ commentEnabled: event.target.checked })} /> 发布评论</label>
          <label>间隔 <input className="short" aria-label="自动化间隔秒数" type="number" min="1" max="36000" step="0.1" disabled={running} value={intervalSeconds} onChange={(event) => setState({ intervalSeconds: event.target.value })} onBlur={() => setState({ intervalSeconds: normalizeOperationIntervalSeconds(intervalSeconds) })} /> 秒</label>
          {commentEnabled && <textarea aria-label="评论内容" value={commentText} onChange={(event) => setState({ commentText: event.target.value })} placeholder="输入评论正文" />}
          {intervalStatus && <span className="interval-random-hint" role="status">{intervalStatus}</span>}
          <details className="operation-rules"><summary>执行规则</summary><span>间隔随机浮动 ±1 秒；评论发送前会随机加入 1 个“.”和 1 个 emoji。</span></details>
        </fieldset>
      </div>
      <div className="action-row">
        <strong className="result-count">{tasks.length} 条任务</strong>{selectedTasks.length > 0 && <span className="selection-count">已选 {selectedTasks.length}</span>}
        <span className="spacer" />
        {running ? <button className="button primary" onClick={stop}>停止执行</button> : <button className="button primary" disabled={!selectedTasks.length || otherBusy} onClick={start}><IconPlayerPlay size={16} aria-hidden="true" />开始执行</button>}
        <ActionMenu>
          <button type="button" disabled={running || !tasks.length} onClick={() => setTasks((previous) => previous.map((task) => ({ ...task, selected: true })))}>全选任务</button>
          <button type="button" disabled={running || !selectedTasks.length} onClick={() => setTasks((previous) => previous.map((task) => ({ ...task, selected: false })))}>取消选择</button>
          <button type="button" disabled={running || !tasks.length} onClick={() => setTasks([])}><IconTrash size={16} aria-hidden="true" />清空列表</button>
        </ActionMenu>
      </div>
      <div className="table-wrap"><table><thead><tr><th className="check"><input aria-label="全选操作任务" type="checkbox" disabled={running || !tasks.length} checked={tasks.length > 0 && tasks.every((task) => task.selected)} onChange={(event) => setTasks((previous) => previous.map((task) => ({ ...task, selected: event.target.checked })))} /></th><th className="number">序号</th><th>笔记</th><th className="link-col">链接</th><th className="op-status">点赞</th><th className="op-status">评论</th><th className="op-status">收藏</th><th className="task-status">任务状态</th></tr></thead><tbody>{tasks.map((task, index) => <tr key={task.id || task.link} className={task.selected ? "selected" : ""}><td className="check"><input aria-label={`选择操作任务 ${task.title}`} type="checkbox" checked={Boolean(task.selected)} disabled={running} onChange={(event) => toggleTask(task, event.target.checked)} /></td><td className="number">{index + 1}</td><td className="note-title" title={task.title}>{task.title}</td><td className="link-col"><a className="note-link" href={task.link} target="_blank" rel="noreferrer" title={task.link} aria-label={`打开笔记：${task.title}`} onClick={(event) => openNote(event, task)}><IconExternalLink size={16} aria-hidden="true" /></a></td><td className="op-status">{task.likeStatus || "—"}</td><td className="op-status" title={task.sentComment ? `实际评论：${task.sentComment}` : "尚未生成评论"}>{task.commentStatus || "—"}</td><td className="op-status">{task.collectStatus || "—"}</td><td className="task-status">{task.status || "待执行"}</td></tr>)}{!tasks.length && <tr><td colSpan="8" className="empty"><IconListCheck aria-hidden="true"/><strong>暂无任务</strong>添加笔记链接，或在采集页勾选笔记后点「加入自动化」。</td></tr>}</tbody></table></div>
    </div>
  );
}
