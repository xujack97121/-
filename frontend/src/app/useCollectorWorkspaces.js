import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { platformOf, platformHome } from '../features/platforms/content-platforms.js';
import { normalizeNoteTime } from '../features/comments/comment-time-filter.js';
import { removeCommentCards } from '../features/comments/comment-notes.js';
import { restoreDrafts } from '../features/note-clone/drafts.js';
import { DEFAULT_OPERATION_INTERVAL_SECONDS, normalizeOperationIntervalSeconds } from '../features/operations/operation-interval.js';
import { DEFAULT_DM_CONFIG, normalizeDmConfig } from '../features/operations/direct-messages.js';
import { DEFAULT_CREATOR_STATE, normalizeCreatorState, restoreCreatorState } from '../features/creators/creator-discovery.js';
import { PROFILE_URL, EXPLORE_URL, resolveEventAccountId } from './workbench-utils.js';

const demoNotes = [
  { id: "65a2-demo-01", author: "张六千", authorId: "653500d40000", title: "没钱还想创业？互联网是年轻人的第一桶金", link: "https://www.xiaohongshu.com/explore/65a2-demo-01", likes: 2529, type: "视频", time: "2小时前", source: "搜索" },
  { id: "65a2-demo-02", author: "Yolo Studio", authorId: "65f120d30000", title: "1500 元启动资金，一年时间赚了 30 万", link: "https://www.xiaohongshu.com/explore/65a2-demo-02", likes: 1688, type: "笔记", time: "昨天 10:15", source: "作者" },
  { id: "65a2-demo-03", author: "石榴商业", authorId: "64ef20c20000", title: "创业 6 年后，整理了这份项目复盘", link: "https://www.xiaohongshu.com/explore/65a2-demo-03", likes: 467, type: "视频", time: "5天前", source: "搜索" },
  { id: "65a2-demo-04", author: "小红薯研究所", authorId: "66b8a02f0000", title: "从 0 到 1 的内容创业清单", link: "https://www.xiaohongshu.com/explore/65a2-demo-04", likes: 136, type: "笔记", time: "20天前", source: "搜索" },
  { id: "65a2-demo-05", author: "一页计划", authorId: "6681d1130000", title: "普通人如何判断一个副业是否值得做", link: "https://www.xiaohongshu.com/explore/65a2-demo-05", likes: 73, type: "笔记", time: "5个月前", source: "搜索" },
  { id: "65a2-demo-06", author: "工作室日志", authorId: "64bd9a720000", title: "小团队经营的三个真实成本", link: "https://www.xiaohongshu.com/explore/65a2-demo-06", likes: 6129, type: "视频", time: "1年前", source: "作者" },
];

const demoComments = [
  { id: "comment-demo-01", noteId: "65a2-demo-01", time: "2026-07-28 09:14", nickname: "栗子", content: "这个复盘很有帮助，尤其是成本那一段。", authorId: "5f22••••001", region: "山东" },
  { id: "comment-demo-02", noteId: "65a2-demo-01", time: "2026-07-28 10:32", nickname: "山风", content: "请问表格模板在哪里可以看到？", authorId: "60a1••••210", region: "江苏" },
  { id: "comment-demo-03", noteId: "65a2-demo-01", time: "2026-07-29 08:07", nickname: "Mona", content: "先收藏，晚上认真看。", authorId: "6351••••005", region: "上海" },
  { id: "comment-demo-04", noteId: "65a2-demo-03", time: "2026-07-29 11:40", nickname: "小满", content: "数据说话，比空泛建议实用。", authorId: "6617••••127", region: "浙江" },
];

const QUEUE_STORAGE_KEY = "xhs-collector-task-queues-v1";
const WORKSPACES_STORAGE_KEY = "xhs-collector-workspaces-v2";
function commentIdentity(comment) {
  if (comment?.platform === "douyin" && comment.id) return ["douyin", comment.noteId, comment.id].join("\u0000");
  return [comment?.noteId, comment?.authorId || comment?.nickname, comment?.content]
    .map((value) => String(value || "").trim())
    .join("\u0000");
}

function mergeComments(previous, incoming, max = 10000) {
  const merged = new Map();
  for (const comment of [...(previous ?? []), ...(incoming ?? [])]) {
    const key = commentIdentity(comment);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, comment);
      continue;
    }
    const incomingHasSyntheticId = String(comment.id || "").startsWith("dom-comment-");
    const existingHasRealId = existing.id && !String(existing.id).startsWith("dom-comment-");
    merged.set(key, {
      ...existing,
      ...comment,
      id: incomingHasSyntheticId && existingHasRealId ? existing.id : (comment.id || existing.id),
      time: comment.time || existing.time,
      region: comment.region || existing.region,
      authorId: comment.authorId || existing.authorId,
      likes: comment.likes ?? existing.likes ?? null,
      replyCount: comment.replyCount ?? existing.replyCount ?? null,
    });
  }
  return Array.from(merged.values()).slice(-max);
}

function mergeNotes(previous, incoming, fromSearch) {
  if (!incoming?.length) return previous;
  const merged = new Map((previous ?? []).map((note) => {
    const normalized = normalizeNoteTime(note);
    return [normalized.id, normalized];
  }));
  for (const rawNote of incoming ?? []) {
    const note = normalizeNoteTime(rawNote);
    const existing = merged.get(note.id);
    const next = existing ? { ...existing, ...note, time: note.time || existing.time || "" } : note;
    if (fromSearch && existing) {
      merged.delete(note.id);
      if (existing.source === "作者") next.source = "作者";
    }
    merged.set(note.id, next);
  }
  return Array.from(merged.values()).slice(-5000);
}

function dedupeComments(rows) {
  return mergeComments([], rows, Number.MAX_SAFE_INTEGER);
}

function restoreOperationTask(task) {
  const normalizeActionStatus = (action, status) => {
    if (!status || status === "—" || status === "执行中") return "待执行";
    if (["已完成", "原本已完成"].includes(status)) {
      return { like: "已完成点赞", comment: "已完成评论", collect: "已完成收藏" }[action];
    }
    if (action === "comment" && status === "需页面确认" && task.sentComment) return "已完成评论";
    return status;
  };
  return {
    ...task,
    status: /^(正在执行|进行中)/.test(task.status || "") ? "待执行" : (task.status || "待执行"),
    likeStatus: normalizeActionStatus("like", task.likeStatus),
    commentStatus: normalizeActionStatus("comment", task.commentStatus),
    collectStatus: normalizeActionStatus("collect", task.collectStatus),
    elapsedSeconds: Math.max(0, Number(task.elapsedSeconds) || 0),
  };
}

function createDefaultWorkspace(realMode, platform = "xhs") {
  const empty = realMode || platform === "douyin";
  return {
    platform,
    notes: empty ? [] : demoNotes,
    drafts: [],
    comments: empty ? [] : demoComments,
    stats: { captures: 0, lastUrl: realMode ? "等待真实页面响应" : "演示数据", updatedAt: Date.now() },
    ui: { activeTab: platform === "douyin" ? "comments" : "search", keyword: platform === "douyin" ? "" : "创业", currentUrl: platformHome(platform), live: false, muted: true },
    search: { limit: 100, minLikes: 0, type: "全部", timeRange: "all", selectedIds: realMode ? [] : [demoNotes[3].id] },
    author: { url: PROFILE_URL, tasks: [], selectedIds: [], intervalSeconds: 3 },
    commentsPanel: { url: platform === "douyin" ? "" : EXPLORE_URL, region: "", contains: "", timeRange: "all", unique: true },
    operation: {
      url: EXPLORE_URL,
      commentText: "支持支持",
      likeEnabled: true,
      collectEnabled: true,
      commentEnabled: false,
      intervalSeconds: DEFAULT_OPERATION_INTERVAL_SECONDS,
      intervalStatus: "",
      running: false,
    },
    commentTasks: [],
    operationTasks: [],
    directMessages: { ...DEFAULT_DM_CONFIG, messages: [""] },
    creators: normalizeCreatorState(DEFAULT_CREATOR_STATE),
  };
}

function normalizeWorkspace(value, realMode) {
  const base = createDefaultWorkspace(realMode, platformOf(value));
  const workspace = value && typeof value === "object" ? value : {};
  const search = { ...base.search, ...workspace.search };
  if (!Array.isArray(search.selectedIds)) search.selectedIds = base.search.selectedIds;
  if (!search.round?.runId || !Array.isArray(search.round.ids)) search.round = null;
  const operation = { ...workspace.operation };
  delete operation.intervalMinutes;
  return {
    ...base,
    ...workspace,
    notes: (Array.isArray(workspace.notes) ? workspace.notes : base.notes).map((note) => normalizeNoteTime(note)),
    drafts: restoreDrafts(workspace.drafts),
    comments: dedupeComments(Array.isArray(workspace.comments) ? workspace.comments : base.comments),
    stats: { ...base.stats, ...(workspace.stats ?? {}) },
    ui: { ...base.ui, ...(workspace.ui ?? {}), live: false },
    search,
    author: { ...base.author, ...(workspace.author ?? {}), tasks: Array.isArray(workspace.author?.tasks) ? workspace.author.tasks : [], selectedIds: Array.isArray(workspace.author?.selectedIds) ? workspace.author.selectedIds : [] },
    commentsPanel: { ...base.commentsPanel, ...(workspace.commentsPanel ?? {}) },
    operation: { ...base.operation, ...operation, intervalSeconds: normalizeOperationIntervalSeconds(operation.intervalSeconds), intervalStatus: "", running: false },
    commentTasks: (Array.isArray(workspace.commentTasks) ? workspace.commentTasks : []).map((task) => ({
      ...task,
      status: ["正在打开", "采集中", "监听中"].includes(task.status) ? "已停止" : task.status,
      runId: "",
    })),
    operationTasks: (Array.isArray(workspace.operationTasks) ? workspace.operationTasks : []).map(restoreOperationTask),
    directMessages: normalizeDmConfig(workspace.directMessages),
    creators: restoreCreatorState(workspace.creators),
  };
}

function readStoredWorkspaces(realMode) {
  try {
    const parsed = JSON.parse(localStorage.getItem(WORKSPACES_STORAGE_KEY) || "{}");
    return Object.fromEntries(Object.entries(parsed).map(([accountId, workspace]) => [accountId, normalizeWorkspace(workspace, realMode)]));
  } catch {
    return {};
  }
}

function readLegacyWorkspace(realMode, desktopMode) {
  const base = createDefaultWorkspace(realMode);
  try {
    const dataKey = desktopMode ? "xhs-collector-desktop-v1" : "xhs-collector-demo";
    const parsed = JSON.parse(localStorage.getItem(dataKey) || "{}");
    const queues = JSON.parse(localStorage.getItem(QUEUE_STORAGE_KEY) || "{}");
    if (!parsed.notes && !parsed.comments && !queues.commentTasks && !queues.operationTasks) return null;
    return normalizeWorkspace({
      ...base,
      notes: parsed.notes ?? base.notes,
      comments: parsed.comments ?? base.comments,
      stats: parsed.stats ?? base.stats,
      commentTasks: queues.commentTasks ?? [],
      operationTasks: queues.operationTasks ?? [],
    }, realMode);
  } catch {
    return null;
  }
}

export function useCollectorWorkspaces({ desktopMode, extensionMode, accounts, activeAccountId }) {
  const realMode = desktopMode || extensionMode;
  const [workspaces, setWorkspaces] = useState(() => readStoredWorkspaces(realMode));
  const [storageFailed, setStorageFailed] = useState(false);
  const activeAccountRef = useRef(activeAccountId);
  const accountsRef = useRef(accounts);
  const migrationAttemptedRef = useRef(false);

  useEffect(() => { activeAccountRef.current = activeAccountId; }, [activeAccountId]);
  useEffect(() => { accountsRef.current = accounts; }, [accounts]);

  const updateWorkspace = useCallback((accountId, updater) => {
    if (!accountId) return;
    setWorkspaces((previous) => {
      const current = previous[accountId] ?? createDefaultWorkspace(realMode, platformOf(accountsRef.current.find((account) => account.id === accountId)));
      const nextWorkspace = typeof updater === "function" ? updater(current) : { ...current, ...updater };
      if (nextWorkspace === current) return previous;
      return { ...previous, [accountId]: nextWorkspace };
    });
  }, [realMode]);

  useEffect(() => {
    const queue = globalThis.collectorDesktop?.operations;
    if (!queue) return;
    let current = true;
    const apply = snapshot => {
      if (!current || !snapshot || !accountsRef.current.some(account => account.id === snapshot.accountId)) return;
      const { accountId, runId, running, intervalStatus, tasks } = snapshot;
      const results = new Map(tasks.map(({ key, ...task }) => [key, task]));
      updateWorkspace(accountId, workspace => ({ ...workspace,
        operation: { ...workspace.operation, runId, running, intervalStatus },
        operationTasks: workspace.operationTasks.map(task => ({ ...task, ...results.get(task.id || task.link) })),
      }));
    };
    const stop = queue.onProgress(apply);
    if (activeAccountId) queue.getState(activeAccountId).then(apply).catch(() => {});
    return () => { current = false; stop(); };
  }, [activeAccountId, updateWorkspace]);

  useEffect(() => {
    const accountIds = accounts.map((account) => account.id).filter(Boolean);
    if (activeAccountId && !accountIds.includes(activeAccountId)) accountIds.unshift(activeAccountId);
    if (!accountIds.length) return;
    setWorkspaces((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const [index, accountId] of accountIds.entries()) {
        if (next[accountId]) continue;
        const platform = platformOf(accounts.find((account) => account.id === accountId));
        const legacy = platform === "xhs" && !migrationAttemptedRef.current && index === 0 && !Object.keys(previous).length
          ? readLegacyWorkspace(realMode, desktopMode)
          : null;
        next[accountId] = legacy ?? createDefaultWorkspace(realMode, platform);
        changed = true;
      }
      migrationAttemptedRef.current = true;
      return changed ? next : previous;
    });
  }, [accounts, activeAccountId, desktopMode, realMode]);

  useEffect(() => {
    const persist = () => {
      try { localStorage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(workspaces)); setStorageFailed(false); }
      catch { setStorageFailed(true); }
    };
    const timer = window.setTimeout(persist, 180);
    window.addEventListener("pagehide", persist);
    return () => { window.clearTimeout(timer); window.removeEventListener("pagehide", persist); };
  }, [workspaces]);

  useEffect(() => {
    if (!desktopMode || typeof globalThis.collectorDesktop?.onCapture !== "function") return undefined;
    return globalThis.collectorDesktop.onCapture((payload = {}) => {
      const accountId = resolveEventAccountId(payload, activeAccountRef.current, accountsRef.current.length);
      // Multi-account events without an owner are discarded instead of contaminating
      // whichever account happens to be visible when the event arrives.
      if (!accountId || !String(payload.runId || "").trim() || payload.kind === "passive") return;
      const account = accountsRef.current.find((item) => item.id === accountId);
      if (!account || payload.platform && payload.platform !== platformOf(account)) return;
      updateWorkspace(accountId, (workspace) => {
        const fromSearch = payload.kind === "notes";
        const round = fromSearch && workspace.search.round;
        if (round && round.runId !== payload.runId) return workspace;
        const notes = mergeNotes(workspace.notes, payload.notes, fromSearch);
        const comments = payload.comments?.length ? mergeComments(workspace.comments, payload.comments) : workspace.comments;
        let search = workspace.search;
        if (round && payload.notes?.length) {
          const ids = new Set(round.ids);
          for (const note of payload.notes) ids.add(note.id);
          search = { ...search, round: { ...round, ids: Array.from(ids) } };
        }
        return {
          ...workspace,
          search,
          notes,
          comments,
          stats: {
            ...workspace.stats,
            captures: Number(workspace.stats?.captures || 0) + 1,
            lastUrl: payload.url || workspace.stats?.lastUrl,
            updatedAt: payload.capturedAt || Date.now(),
            lastNotesAdded: payload.notes?.length ?? 0,
            lastCommentsAdded: payload.comments?.length ?? 0,
          },
        };
      });
    });
  }, [desktopMode, updateWorkspace]);

  useEffect(() => {
    if (!extensionMode || !activeAccountId) return undefined;
    const hydrate = (result) => updateWorkspace(activeAccountId, (workspace) => ({
      ...workspace,
      notes: (result.collectorNotes ?? []).map((note) => normalizeNoteTime(note)),
      comments: dedupeComments(result.collectorComments ?? []),
      stats: result.captureStats ?? { captures: 0 },
    }));
    chrome.storage.local.get(["collectorNotes", "collectorComments", "captureStats"], hydrate);
    const listener = (changes, area) => {
      if (area !== "local") return;
      updateWorkspace(activeAccountId, (workspace) => ({
        ...workspace,
        notes: changes.collectorNotes ? (changes.collectorNotes.newValue ?? []).map((note) => normalizeNoteTime(note)) : workspace.notes,
        comments: changes.collectorComments ? dedupeComments(changes.collectorComments.newValue ?? []) : workspace.comments,
        stats: changes.captureStats ? (changes.captureStats.newValue ?? {}) : workspace.stats,
      }));
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [activeAccountId, extensionMode, updateWorkspace]);

  const platform = platformOf(accounts.find((account) => account.id === activeAccountId));
  const workspace = workspaces[activeAccountId] ?? createDefaultWorkspace(realMode, platform);
  const searchRound = desktopMode && !workspace.search.showAll ? workspace.search.round : null;
  const searchNotes = useMemo(() => {
    if (!searchRound) return desktopMode ? workspace.notes.toReversed() : workspace.notes;
    const byId = new Map(workspace.notes.map(note => [note.id, note]));
    return searchRound.ids.map(id => byId.get(id)).filter(Boolean);
  }, [workspace.notes, searchRound, desktopMode]);
  const editNotes = useCallback((edit, { showAll = false } = {}) => {
    updateWorkspace(activeAccountId, current => {
      const notes = edit(current.notes);
      const remaining = new Set(notes.map(note => note.id));
      const { round } = current.search;
      return {
        ...current, notes,
        search: {
          ...current.search, selectedIds: [], showAll: showAll || current.search.showAll,
          round: round && { ...round, ids: round.ids.filter(id => remaining.has(id)) },
        },
        author: { ...current.author, selectedIds: current.author.selectedIds.filter(id => remaining.has(id)) },
      };
    });
    if (extensionMode) return chrome.storage.local.set({ collectorNotes: edit(workspace.notes) });
  }, [activeAccountId, extensionMode, updateWorkspace, workspace.notes]);
  const setComments = useCallback((value) => updateWorkspace(activeAccountId, (current) => ({
    ...current,
    comments: typeof value === "function" ? value(current.comments) : value,
  })), [activeAccountId, updateWorkspace]);
  const clearComments = useCallback(async () => {
    updateWorkspace(activeAccountId, (current) => ({ ...current, comments: [] }));
    if (extensionMode) await chrome.storage.local.set({ collectorComments: [] });
  }, [activeAccountId, extensionMode, updateWorkspace]);
  const removeWorkspace = useCallback((accountId) => {
    setWorkspaces((previous) => {
      if (!previous[accountId]) return previous;
      const next = { ...previous };
      delete next[accountId];
      return next;
    });
  }, []);

  const deleteCommentCard = useCallback(async (noteId = null) => {
    if (extensionMode) {
      const stored = await chrome.storage.local.get(["collectorComments"]);
      const next = removeCommentCards({ comments: stored.collectorComments ?? [] }, noteId);
      await chrome.storage.local.set({ collectorComments: next.comments });
    }
    updateWorkspace(activeAccountId, (current) => removeCommentCards(current, noteId));
  }, [activeAccountId, extensionMode, updateWorkspace]);

  return {
    workspaces,
    storageFailed,
    workspace,
    updateWorkspace,
    removeWorkspace,
    data: {
      desktopMode,
      extensionMode,
      realMode,
      platform,
      notes: workspace.notes,
      searchRound,
      searchNotes,
      comments: workspace.comments,
      stats: workspace.stats,
      editNotes,
      setComments,
      clearComments,
      deleteCommentCard,
    },
  };
}
