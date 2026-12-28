import { useCollectorWorkspaces } from './useCollectorWorkspaces.js';
import { asQueueTask, callDesktop, mergeQueue, resolveEventAccountId, downloadCsv } from './workbench-utils.js';
import { AutomationPanel } from '../features/operations/AutomationPanel.jsx';
import { SearchPanel, AuthorPanel } from '../features/notes/CollectionPanels.jsx';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconChartBar,
  IconBolt,
  IconTopologyStar3,
  IconCards,
  IconLock,
  IconSparkles,
  IconVolumeOff,
  IconDots,
  IconDownload,
  IconHome,
  IconLogin2,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconMessageCircle,
  IconTrash,
  IconUserCircle,
  IconUsers,
  IconVolume,
  IconX,
} from "@tabler/icons-react";
import { CommentsPanel } from "../features/comments/CommentsPanel.jsx";
import { createCommentSessions } from "../features/comments/comment-sessions.js";
import { NoteClonePanel } from "../features/note-clone/NoteClonePanel.jsx";
import { useNoteClone } from '../features/note-clone/useNoteClone.js';
import { useBrandProfile } from '../features/brand/useBrandProfile.js';
import { TaskMotion } from '../features/motion/TaskMotion.jsx';
import { buildCommentCollectionIndex, commentNoteId, commentNoteLink, updateCommentTaskStatus } from "../features/comments/comment-notes.js";
import { CreatorDiscoveryPanel } from "../features/creators/CreatorDiscoveryPanel.jsx";
import { CreatorPagePane } from "../features/creators/CreatorPagePane.jsx";
import { AnalyticsPage } from "../features/analytics/AnalyticsPage.jsx";
import { SettingsDialog } from "../features/settings/SettingsDialog.jsx";
import { useAppUpdates } from "../features/settings/AppUpdates.jsx";
import { DataDashboard } from "../features/dashboard/DataDashboard.jsx";
import { platformOf, platformLabel, platformHome } from "../features/platforms/content-platforms.js";

const BrandProfilePanel = lazy(() => import('../features/brand/BrandProfilePanel.jsx'));

const tabs = [
  { id: "search", label: "笔记采集", icon: IconCards },
  { id: "comments", label: "笔记评论", icon: IconMessageCircle },
  { id: "creators", label: "找达人", icon: IconUsers },
  { id: "safe", label: "自动化", icon: IconBolt },
  { id: "drafts", label: "AI 草稿", icon: IconSparkles },
  { id: "brand", label: "品牌档案", icon: IconTopologyStar3 },
];

function StudioMark() {
  return <svg aria-hidden="true" className="brand-mark" viewBox="0 0 40 40" fill="none">
    <defs><linearGradient id="mark-light" x1="4" y1="3" x2="36" y2="37" gradientUnits="userSpaceOnUse"><stop stopColor="#ff8367"/><stop offset=".58" stopColor="#ff3b62"/><stop offset="1" stopColor="#d62658"/></linearGradient></defs>
    <rect width="40" height="40" rx="12" fill="url(#mark-light)"/>
    <path d="M10 20.5 20 26l10-5.5M10 26l10 5.5L30 26" stroke="white" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="m9 15 11-6 11 6-11 6z" fill="white"/>
  </svg>;
}

const ACCOUNT_CACHE_STORAGE_KEY = "xhs-collector-account-cache-v2";
const FALLBACK_ACCOUNT_ID = "current-browser";

function loginPhaseOf(raw = {}) {
  if (raw.loggedIn === true || raw.authenticated === true) return "logged-in";
  if (raw.loggedIn === false || raw.authenticated === false) return "logged-out";
  const value = String(raw.loginState ?? raw.loginStatus ?? raw.status ?? raw.loginPhase ?? raw.phase ?? "").trim().toLowerCase();
  if (["logged-in", "logged_in", "loggedin", "authenticated", "signed-in", "signed_in", "已登录", "登录成功"].includes(value)) return "logged-in";
  if (["checking", "loading", "detecting", "检查中", "检测中", "登录中"].includes(value)) return "checking";
  if (["error", "failed", "异常", "失败"].includes(value)) return "error";
  if (["logged-out", "logged_out", "signed-out", "signed_out", "login-required", "login_required", "待登录", "未登录", "需要登录"].includes(value)) return "logged-out";
  return "unknown";
}

function loginPhaseLabel(account, desktopMode) {
  if (!desktopMode) return account?.extensionMode ? "当前浏览器" : "网页预览";
  return {
    "logged-in": "已登录",
    checking: "检查中",
    error: "状态异常",
    "logged-out": "待登录",
    unknown: "待确认",
  }[account?.loginPhase || "unknown"];
}

function normalizeAccount(raw, index = 0) {
  const id = String(raw?.id ?? raw?.accountId ?? raw?.partitionId ?? "");
  return {
    ...raw,
    id,
    platform: platformOf(raw),
    name: String(raw?.displayName ?? raw?.name ?? raw?.profileName ?? raw?.nickname ?? raw?.label ?? `账号 ${index + 1}`),
    nickname: String(raw?.profileName ?? raw?.nickname ?? raw?.displayName ?? ""),
    avatarUrl: raw?.avatarUrl ?? raw?.avatar ?? "",
    loginPhase: loginPhaseOf(raw),
  };
}

function normalizeAccountsPayload(payload, fallbackActiveId = "") {
  const source = Array.isArray(payload) ? payload : (payload?.accounts ?? payload?.items ?? payload?.list ?? []);
  const accounts = source.map(normalizeAccount).filter((account) => account.id);
  const activeAccountId = String(payload?.activeAccountId ?? payload?.activeId ?? accounts.find((account) => account.active)?.id ?? fallbackActiveId ?? accounts[0]?.id ?? "");
  return { accounts, activeAccountId };
}

function fallbackAccount(extensionMode) {
  return {
    id: FALLBACK_ACCOUNT_ID,
    name: extensionMode ? "当前浏览器" : "预览账号",
    nickname: "",
    avatarUrl: "",
    loginPhase: "unknown",
    extensionMode,
  };
}

function finiteNumber(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function normalizeRect(rect = {}) {
  const left = finiteNumber(rect.left, finiteNumber(rect.x, 0));
  const top = finiteNumber(rect.top, finiteNumber(rect.y, 0));
  const right = finiteNumber(rect.right, left + Math.max(0, finiteNumber(rect.width, 0)));
  const bottom = finiteNumber(rect.bottom, top + Math.max(0, finiteNumber(rect.height, 0)));
  return { left, top, right, bottom };
}

function clampBrowserBounds(previewRect, paneRect, viewport = {}) {
  const preview = normalizeRect(previewRect);
  const pane = normalizeRect(paneRect ?? previewRect);
  const viewportWidth = Math.max(0, finiteNumber(viewport.width, Number.POSITIVE_INFINITY));
  const viewportHeight = Math.max(0, finiteNumber(viewport.height, Number.POSITIVE_INFINITY));
  const left = Math.ceil(Math.max(0, preview.left, pane.left));
  const top = Math.ceil(Math.max(0, preview.top, pane.top));
  const right = Math.floor(Math.min(viewportWidth, preview.right, pane.right));
  const bottom = Math.floor(Math.min(viewportHeight, preview.bottom, pane.bottom));
  if (right <= left || bottom <= top) return { x: 0, y: 0, width: 1, height: 1 };
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const DASHBOARD_CAPTURE_LABELS = {
  notes: "搜索笔记采集中",
  author: "作者笔记采集中",
  comments: "笔记评论采集中",
};

const DASHBOARD_CAPTURE_TABS = {
  notes: "search",
  author: "author",
  comments: "comments",
};

function dashboardCount(value) {
  return Math.max(0, Math.floor(Number.isFinite(Number(value)) ? Number(value) : 0));
}

function dashboardCapture(capture = {}) {
  const collected = dashboardCount(capture.collected);
  const target = dashboardCount(capture.target);
  return {
    collected,
    target,
    percent: target > 0 ? Math.min(100, Math.round((collected / target) * 100)) : 0,
  };
}

function dashboardPageLabel(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "等待打开小红书页面";
    return `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return "等待打开小红书页面";
  }
}

function completedOperationCount(tasks) {
  return tasks.filter((task) => /^已完成(?:\s|$)/.test(String(task?.status || ""))).length;
}

function failedOperationCount(tasks) {
  return tasks.filter((task) => /失败/.test(String(task?.status || ""))).length;
}

function dashboardRow(account = {}, workspace = {}, runtime = {}) {
  const capture = dashboardCapture(account.capture);
  const captureActive = Boolean(account.capture?.active);
  const queueRunning = Boolean(workspace.operation?.running);
  const operationActive = Boolean(account.operationActive);
  const pageCrashed = Boolean(account.crashed);
  const runtimeFailed = runtime.phase === "error";
  const operationTasks = Array.isArray(workspace.operationTasks) ? workspace.operationTasks : [];
  const commentTasks = Array.isArray(workspace.commentTasks) ? workspace.commentTasks : [];
  let state = "idle";
  let stateLabel = "空闲";

  if (pageCrashed || runtimeFailed) {
    state = "error";
    stateLabel = pageCrashed ? "页面异常" : "任务异常";
  } else if (queueRunning) {
    state = "queue";
    stateLabel = operationActive ? "自动化操作中" : "自动化队列等待中";
  } else if (captureActive) {
    state = "capture";
    stateLabel = account.platform === "douyin" && account.capture?.kind === "comments"
      ? "视频评论采集中" : DASHBOARD_CAPTURE_LABELS[account.capture?.kind] || "采集中";
  } else if (operationActive) {
    state = "operation";
    stateLabel = {
      "direct-message": "评论区私信中",
      "creator-search": "查找达人中",
      "creator-conversation": "打开达人私信中",
    }[account.operationKind] || "笔记操作中";
  } else if (account.loading) {
    state = "loading";
    stateLabel = "页面加载中";
  }

  const targetTab = operationActive && /^creator-/.test(account.operationKind)
    ? "creators"
    : queueRunning || operationActive ? "safe"
    : DASHBOARD_CAPTURE_TABS[account.capture?.kind] || workspace.ui?.activeTab || "search";

  return {
    id: String(account.id || account.accountId || ""),
    name: String(account.name || "未命名账号"),
    nickname: String(account.profileName || account.nickname || ""),
    avatarUrl: account.avatarUrl || "",
    loginPhase: account.loginPhase || "unknown",
    active: Boolean(account.active),
    state,
    stateLabel,
    runtimeMessage: String(runtime.message || ""),
    capture,
    captureActive,
    canStopCapture: captureActive,
    operationActive,
    queueRunning,
    notesCount: Array.isArray(workspace.notes) ? workspace.notes.length : 0,
    commentsCount: Array.isArray(workspace.comments) ? workspace.comments.length : 0,
    commentQueueCount: commentTasks.length,
    operationQueueCount: operationTasks.length,
    operationCompletedCount: completedOperationCount(operationTasks),
    operationFailedCount: failedOperationCount(operationTasks),
    updatedAt: dashboardCount(workspace.stats?.updatedAt),
    pageLabel: dashboardPageLabel(account.url || workspace.ui?.currentUrl),
    targetTab,
  };
}

function dashboardRows(accounts = [], workspaces = {}, runtimeStatuses = {}) {
  return accounts
    .filter((account) => account?.id)
    .map((account) => dashboardRow(account, workspaces[account.id] || {}, runtimeStatuses[account.id] || {}));
}

function dashboardSummary(rows = []) {
  return {
    total: rows.length,
    loggedIn: rows.filter((row) => row.loginPhase === "logged-in").length,
    collecting: rows.filter((row) => row.captureActive).length,
    queueRunning: rows.filter((row) => row.queueRunning || row.operationActive).length,
    errors: rows.filter((row) => row.state === "error").length,
  };
}

function StatusDot({ active, phase = "unknown" }) {
  return <span className={`status-dot ${active ? "active" : ""} phase-${phase}`} aria-hidden="true" />;
}

function AccountBar({ accounts, activeAccountId, desktopMode, dashboardOpen, onDashboardToggle, onSwitch, onAdd, onRename, onRemove, onRefresh, onSettings }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const activeAccount = accounts.find((account) => account.id === activeAccountId) ?? accounts[0];

  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = () => setMenuOpen(false);
    const onKeyDown = (event) => { if (event.key === "Escape") close(); };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
    };
  }, [menuOpen]);

  return (
    <div className="account-bar" aria-label="小红书账号">
      <div className="account-scroll" role="tablist" aria-label="已创建账号">
        {accounts.map((account) => {
          const active = account.id === activeAccountId;
          const phaseLabel = loginPhaseLabel(account, desktopMode);
          const identityLabel = account.nickname && account.nickname !== account.name ? `${account.nickname} · ${phaseLabel}` : phaseLabel;
          const detailLabel = account.platform === "douyin" ? `抖音 · ${identityLabel}` : identityLabel;
          return (
            <button
              className={`account-chip ${active ? "active" : ""}`}
              key={account.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={`${account.name} · ${detailLabel}`}
              onClick={() => onSwitch(account.id)}
            >
              {account.avatarUrl
                ? <img src={account.avatarUrl} alt="" />
                : <IconUserCircle size={19} stroke={1.7} aria-hidden="true" />}
              <span className="account-chip-copy"><strong>{account.name}</strong><small>{detailLabel}</small></span>
              <StatusDot phase={account.loginPhase} active={account.loginPhase === "logged-in"} />
            </button>
          );
        })}
        {!accounts.length && <span className="account-empty">还没有账号</span>}
      </div>
      <button
        className={`account-dashboard-toggle ${dashboardOpen ? "active" : ""}`}
        type="button"
        aria-pressed={dashboardOpen}
        aria-current={dashboardOpen ? "page" : undefined}
        aria-controls="data-dashboard"
        aria-label="数据看板"
        onClick={onDashboardToggle}
        title={dashboardOpen ? "隐藏数据看板" : "显示数据看板"}
      >
        <IconChartBar size={17} stroke={1.9} /> <span>数据看板</span>
      </button>
      <button className="account-add" aria-label="添加账号" type="button" disabled={!desktopMode} onClick={onAdd} title={desktopMode ? "创建独立登录账号" : "多账号登录仅在桌面版可用"}>
        <IconPlus size={17} stroke={2} /> <span>添加账号</span>
      </button>
      <div className="account-menu-wrap" onPointerDown={(event) => event.stopPropagation()}>
        <button className="account-manage" type="button" aria-label="管理当前账号" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
          <IconDots size={18} stroke={2} />
        </button>
        {menuOpen && (
          <div className="account-menu" role="menu">
            {activeAccount && <div className="account-menu-summary">
              <span className="account-menu-avatar">{activeAccount.avatarUrl ? <img src={activeAccount.avatarUrl} alt="" /> : <IconUserCircle size={24} stroke={1.6} />}</span>
              <span><strong>{activeAccount.name}</strong><small><StatusDot phase={activeAccount.loginPhase} active={activeAccount.loginPhase === "logged-in"} />{loginPhaseLabel(activeAccount, desktopMode)}</small></span>
            </div>}
            <button disabled={!desktopMode || !activeAccount} role="menuitem" type="button" onClick={() => { setMenuOpen(false); onRefresh(activeAccount); }}><IconLogin2 size={16} />检查登录状态</button>
            <button disabled={!desktopMode || !activeAccount} role="menuitem" type="button" onClick={() => { setMenuOpen(false); onRename(activeAccount); }}><IconPencil size={16} />重命名账号</button>
            <button role="menuitem" type="button" onClick={() => { setMenuOpen(false); onSettings(); }}><IconSettings size={16} />设置</button>
            <span className="context-separator" />
            <button disabled={!desktopMode || !activeAccount} className="danger" role="menuitem" type="button" onClick={() => { setMenuOpen(false); onRemove(activeAccount); }}><IconTrash size={16} />移除账号</button>
          </div>
        )}
      </div>
    </div>
  );
}

function AccountDialog({ dialog, busy, onCancel, onSubmit }) {
  const [value, setValue] = useState(dialog.mode === "rename" ? dialog.account?.name ?? "" : dialog.suggestedName ?? "");
  const [platform, setPlatform] = useState("xhs");
  useEffect(() => {
    const onKeyDown = (event) => { if (event.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onCancel]);

  const deleting = dialog.mode === "remove";
  const title = deleting ? "移除账号" : dialog.mode === "rename" ? "重命名账号" : "添加账号";
  const submit = (event) => {
    event.preventDefault();
    if (!deleting && !value.trim()) return;
    onSubmit(value.trim(), platform);
  };
  return (
    <div className="dialog-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
      <form className="account-dialog" role="dialog" aria-modal="true" aria-labelledby="account-dialog-title" onSubmit={submit}>
        <button className="dialog-close" type="button" aria-label="关闭" disabled={busy} onClick={onCancel}><IconX size={18} /></button>
        <h2 id="account-dialog-title">{title}</h2>
        {deleting ? (
          <p>确认移除“{dialog.account?.name}”吗？该账号的独立登录会话、本地采集结果和任务队列都会被清除，其他账号不受影响。</p>
        ) : (
          <>
            <p>{dialog.mode === "add" ? "将创建独立登录空间，其他账号不受影响。" : "仅修改本机账号名称。"}</p>
            {dialog.mode === "add" && <label>平台<select aria-label="账号平台" value={platform} disabled={busy} onChange={(event) => setPlatform(event.target.value)}><option value="xhs">小红书</option><option value="douyin">抖音 · 视频评论</option></select></label>}
            <label>账号名称<input autoFocus disabled={busy} maxLength="24" value={value} onChange={(event) => setValue(event.target.value)} placeholder="例如：品牌主账号" /></label>
          </>
        )}
        <div className="dialog-actions">
          <button className="button" type="button" disabled={busy} onClick={onCancel}>取消</button>
          <button className={`button ${deleting ? "danger" : "primary"}`} type="submit" disabled={busy || (!deleting && !value.trim())}>{busy ? "处理中…" : deleting ? "确认移除" : "确认"}</button>
        </div>
      </form>
    </div>
  );
}

function BrowserPane({ account, keyword, currentUrl, live, muted, extensionMode, desktopMode, navigationBusy = false, onHome, onReload, onMuted, onReturnToCards }) {
  const site = platformLabel(account);
  const address = String(currentUrl || '').split(/[?#]/)[0];
  const browserMode = desktopMode ? "桌面浏览器" : extensionMode ? "当前浏览器" : "不可采集";
  const accountLabel = account?.name || (extensionMode ? "当前浏览器" : "预览账号");
  return (
    <section className="browser-pane" aria-label="浏览器预览">
      <div className="browser-toolbar">
        {onReturnToCards && <button type="button" className="button creator-return" onClick={onReturnToCards}>返回达人卡片</button>}
        <span className="browser-label" title={`${accountLabel} · ${browserMode}`}><StatusDot active={live || account?.loginPhase === "logged-in"} phase={live ? "running" : account?.loginPhase} /><span>{desktopMode ? site : "网页预览"}</span><em>{!desktopMode && !extensionMode ? "演示" : ""}</em></span>
        <div className="browser-actions">
          <button type="button" className="icon-button" onClick={onHome} disabled={navigationBusy} title={`返回${site}首页`} aria-label={`返回${site}首页`}><IconHome size={16} stroke={1.8} /></button>
          <div className="address-field" title={dashboardPageLabel(currentUrl)}><IconLock size={13} stroke={1.8} aria-hidden="true"/><span>{address.replace(/^https?:\/\/(www\.)?/, '')}</span></div>
          <label className="mute-check" title={muted ? '取消静音' : '静音'}><input className="visually-hidden" type="checkbox" aria-label="静音" checked={muted} onChange={(event) => onMuted(event.target.checked)} />{muted ? <IconVolumeOff size={17} /> : <IconVolume size={17} />}</label>
          <button type="button" className="icon-button" onClick={onReload} disabled={navigationBusy} title="刷新嵌入页面" aria-label="刷新嵌入页面"><IconRefresh size={16} stroke={1.8} /></button>
        </div>
      </div>
      <div className={`browser-preview ${desktopMode ? "desktop-live" : ""}`}>
        {!desktopMode && account?.platform !== "douyin" && <img src={`${import.meta.env.BASE_URL}assets/xhs-preview-apricot.png`} alt="小红书内容预览" />}
        <div className="preview-caption">
          <strong>{account?.platform === "douyin" ? "抖音" : keyword || "创业"}</strong>
          <span>{desktopMode ? `真实${site}页面正在载入` : extensionMode ? "真实页面在当前 Chrome 标签中打开" : "网页预览不具备采集权限，请运行桌面版"}</span>
        </div>
      </div>
      <div className="browser-foot">
        <span>{desktopMode ? "可直接登录、搜索、点击和滚动" : "仅桌面版可操作真实网页"}</span>
        <span>{desktopMode ? "实时响应监听已启用" : "不会从演示页伪造数据"}</span>
      </div>
    </section>
  );
}

function readAccountCache() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ACCOUNT_CACHE_STORAGE_KEY) || "{}");
    return normalizeAccountsPayload(parsed, parsed.activeAccountId);
  } catch {
    return { accounts: [], activeAccountId: "" };
  }
}

export function App() {
  const desktop = globalThis.collectorDesktop;
  const desktopMode = Boolean(desktop?.isDesktop);
  const extensionMode = Boolean(globalThis.chrome?.runtime?.id && globalThis.chrome?.storage?.local);
  const accountApi = desktop?.accounts;
  const initialAccountCache = useMemo(() => readAccountCache(), []);
  const fallback = useMemo(() => fallbackAccount(extensionMode), [extensionMode]);
  const [accounts, setAccounts] = useState(() => {
    if (!desktopMode) return [fallback];
    if (initialAccountCache.accounts.length) return initialAccountCache.accounts;
    return accountApi ? [] : [normalizeAccount({ id: "legacy-desktop", name: "默认账号", loginState: "unknown" })];
  });
  const [activeAccountId, setActiveAccountId] = useState(() => {
    if (!desktopMode) return fallback.id;
    return initialAccountCache.activeAccountId || initialAccountCache.accounts[0]?.id || (accountApi ? "" : "legacy-desktop");
  });
  const [toast, setToast] = useState(null);
  const [accountDialog, setAccountDialog] = useState(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [dashboardOpen, setDashboardOpen] = useState(false);
  const [analysisAccountId, setAnalysisAccountId] = useState(null);
  const [analysisMounted, setAnalysisMounted] = useState(false);
  const [settingsTab, setSettingsTab] = useState(null);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [commentSessions] = useState(() => createCommentSessions(desktop?.ai));
  useEffect(() => commentSessions.connect(), [commentSessions]);
  const updates = useAppUpdates();
  const [runtimeStatuses, setRuntimeStatuses] = useState({});
  const [commentStartingByAccount, setCommentStartingByAccount] = useState({});
  const [creatorOpeningByAccount, setCreatorOpeningByAccount] = useState({});
  const [creatorPreviewAccount, setCreatorPreviewAccount] = useState("");
  const [creatorPaneName, setCreatorPaneName] = useState("");
  const commentStartLocks = useRef(new Set());
  const creatorForegroundLocks = useRef(new Set());
  const toastTimerRef = useRef(null);
  const accountsRef = useRef(accounts);
  const activeAccountRef = useRef(activeAccountId);

  useEffect(() => { accountsRef.current = accounts; }, [accounts]);
  useEffect(() => { activeAccountRef.current = activeAccountId; }, [activeAccountId]);

  const notify = useCallback((message, type = "info") => {
    setToast({ message: String(message).replace(/(https?:\/\/[^?#\s'"]+)[?#][^\s'"]*/gi, '$1'), type });
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const notifyForAccount = useCallback((accountId, message, type = "info") => {
    const account = accountsRef.current.find((item) => item.id === accountId);
    const prefix = accountsRef.current.length > 1 && account ? `${account.name}：` : "";
    notify(`${prefix}${message}`, type);
  }, [notify]);

  const applyAccountsPayload = useCallback((payload) => {
    const normalized = normalizeAccountsPayload(payload, activeAccountRef.current);
    setAccounts(normalized.accounts);
    setActiveAccountId((previous) => {
      if (normalized.activeAccountId && normalized.accounts.some((account) => account.id === normalized.activeAccountId)) return normalized.activeAccountId;
      if (normalized.accounts.some((account) => account.id === previous)) return previous;
      return normalized.accounts[0]?.id ?? "";
    });
    return normalized;
  }, []);

  const mergeAccountStatus = useCallback((payload = {}) => {
    const raw = payload.account ?? payload;
    const accountId = String(raw.accountId ?? raw.id ?? payload.accountId ?? "");
    if (!accountId) return;
    setAccounts((previous) => previous.map((account, index) => account.id === accountId
      ? normalizeAccount({ ...account, ...raw, id: accountId }, index)
      : account));
  }, []);

  const refreshAccounts = useCallback(async () => {
    if (!desktopMode || typeof accountApi?.list !== "function") return null;
    const payload = await accountApi.list();
    return applyAccountsPayload(payload);
  }, [accountApi, applyAccountsPayload, desktopMode]);

  useEffect(() => {
    if (!desktopMode || !accountApi) return undefined;
    refreshAccounts().catch((error) => notify(`读取账号失败：${error.message}`, "error"));
    const unsubscribers = [];
    if (typeof accountApi.onChanged === "function") unsubscribers.push(accountApi.onChanged(applyAccountsPayload));
    if (typeof accountApi.onStatus === "function") unsubscribers.push(accountApi.onStatus(mergeAccountStatus));
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe?.());
  }, [accountApi, applyAccountsPayload, desktopMode, mergeAccountStatus, notify, refreshAccounts]);

  useEffect(() => {
    if (!desktopMode) return;
    try { localStorage.setItem(ACCOUNT_CACHE_STORAGE_KEY, JSON.stringify({ accounts, activeAccountId })); } catch { /* backend remains the source of truth */ }
  }, [accounts, activeAccountId, desktopMode]);

  const { workspaces, workspace, storageFailed, updateWorkspace, removeWorkspace, data } = useCollectorWorkspaces({ desktopMode, extensionMode, accounts, activeAccountId });
  const activeAccount = accounts.find((account) => account.id === activeAccountId) ?? accounts[0] ?? null;
  const accountName = activeAccount?.name || "当前账号";
  const platform = platformOf(activeAccount);
  const activeTab = platform === "douyin" ? "comments" : workspace.ui.activeTab;
  const visibleTabs = platform === "douyin" ? [{ id: "comments", label: "视频评论", icon: IconMessageCircle }] : tabs;
  const keyword = workspace.ui.keyword;
  const currentUrl = workspace.ui.currentUrl;
  const live = Boolean(workspace.ui.live);
  const muted = workspace.ui.muted !== false;
  const commentTasks = workspace.commentTasks;
  const commentCollectionIndex = useMemo(() => buildCommentCollectionIndex(data.comments, commentTasks), [data.comments, commentTasks]);
  const commentStarting = commentStartingByAccount[activeAccountId] || "";
  const activeCommentNoteId = activeAccount?.capture?.active && activeAccount.capture.kind === "comments"
    ? activeAccount.capture.noteId || commentTasks.find((task) => task.runId === activeAccount.capture.runId)?.id || ""
    : "";
  const operationTasks = workspace.operationTasks;
  const creatorAccountBusy = Boolean(activeAccount?.capture?.active || workspace.operation?.running
    || activeAccount?.operationActive && activeAccount.operationKind !== "creator-search");
  const creatorNavigationBusy = Boolean(creatorAccountBusy || activeAccount?.foregroundOperationActive || creatorOpeningByAccount[activeAccountId]);
  const browserNavigationBusy = Boolean(activeAccount?.foregroundOperationActive || creatorOpeningByAccount[activeAccountId]
    || activeAccount?.operationActive && activeAccount.operationKind !== "creator-search");

  const setWorkspaceSection = (section, value, accountId = activeAccountId) => updateWorkspace(accountId, (current) => {
    const previous = current[section] ?? {};
    const next = typeof value === "function" ? value(previous) : { ...previous, ...value };
    return { ...current, [section]: next };
  });
  const setWorkspaceList = (field, value, accountId = activeAccountId) => updateWorkspace(accountId, (current) => ({
    ...current,
    [field]: typeof value === "function" ? value(current[field] ?? []) : value,
  }));
  const setUi = (patch, accountId = activeAccountId) => setWorkspaceSection("ui", patch, accountId);
  const setActiveTab = (value) => setUi({ activeTab: value });
  const openWorkbenchTab = (value) => {
    if (value !== activeTab) setToast(null);
    setCreatorPreviewAccount("");
    setAnalysisAccountId(null);
    setActiveTab(value);
  };
  const setKeyword = (value) => setUi({ keyword: typeof value === "function" ? value(keyword) : value });
  const setCurrentUrl = (value) => setUi({ currentUrl: typeof value === "function" ? value(currentUrl) : value });
  const setLive = (value) => setUi({ live: typeof value === "function" ? value(live) : value });
  const setCommentTasks = (value) => setWorkspaceList("commentTasks", value);
  const setOperationTasks = (value) => setWorkspaceList("operationTasks", value);
  const panelNotify = (message, type = "info") => notifyForAccount(activeAccountId, message, type);
  const draftBusy = Boolean(creatorNavigationBusy || workspace.ui.live || activeAccount?.operationActive);
  const { cloneNote, editor } = useNoteClone({ accountId: activeAccountId, workspace, updateWorkspace, busy: draftBusy, notify: panelNotify });
  const mainTab = activeTab === 'author' ? 'search' : activeTab;
  const currentModule = visibleTabs.find(tab => tab.id === mainTab);
  const captureRunning = Boolean(activeAccount?.capture?.active);
  const motionStage = captureRunning ? 'capture' : workspace.operation?.running || activeAccount?.operationActive ? 'running' : 'idle';
  const analysisOpen = analysisAccountId !== null;
  const brandOpen = activeTab === 'brand' && !analysisOpen;
  const brand = useBrandProfile({
    accountId: activeAccountId, visible: brandOpen || activeTab === 'drafts',
    preview: workspace.brand, savePreview: value => setWorkspaceSection('brand', value),
  });
  const previewOpen = Boolean(creatorPreviewAccount && creatorPreviewAccount === activeAccountId && activeTab === "creators" && !analysisOpen);
  const paneOpen = previewOpen && typeof desktop?.creators?.setPaneBounds === "function";

  useEffect(() => {
    for (const account of accounts) {
      updateWorkspace(account.id, (current) => ({
        ...current,
        ui: {
          ...current.ui,
          currentUrl: account.url || current.ui.currentUrl,
          live: typeof account.capture?.active === "boolean" || typeof account.operationActive === "boolean"
            ? Boolean(account.capture?.active || account.operationActive && account.operationKind !== "creator-search")
            : current.ui.live,
        },
      }));
    }
  }, [accounts, updateWorkspace]);

  useEffect(() => {
    if (!desktopMode) return undefined;
    const unsubscribers = [];
    if (typeof desktop?.onNavigation === "function") {
      unsubscribers.push(desktop.onNavigation((state = {}) => {
        const accountId = resolveEventAccountId(state, activeAccountRef.current, accountsRef.current.length);
        if (!accountId || !state.url || !accountsRef.current.some((account) => account.id === accountId)) return;
        setWorkspaceSection("ui", { currentUrl: state.url }, accountId);
      }));
    }
    if (typeof desktop?.onStatus === "function") {
      unsubscribers.push(desktop.onStatus((status = {}) => {
        const accountId = resolveEventAccountId(status, activeAccountRef.current, accountsRef.current.length);
        if (!accountId || !accountsRef.current.some((account) => account.id === accountId)) return;
        setRuntimeStatuses((previous) => ({
          ...previous,
          [accountId]: {
            kind: String(status.kind || ""),
            phase: String(status.phase || ""),
            message: String(status.message || ""),
            runId: String(status.runId || ""),
            updatedAt: Date.now(),
          },
        }));
        const explicitActive = [status.active, status.capture?.active, status.operationActive]
          .find((value) => typeof value === "boolean");
        if (typeof explicitActive === "boolean") setWorkspaceSection("ui", { live: explicitActive }, accountId);
        const startsSearch = status.kind === "notes" && status.phase === "loading" && status.runId && status.target > 0;
        updateWorkspace(accountId, (current) => ({
          ...current,
          search: startsSearch ? {
            ...current.search, round: { runId: status.runId, keyword: status.keyword, ids: [] }, showAll: false, selectedIds: [],
          } : current.search,
          commentTasks: updateCommentTaskStatus(current.commentTasks, status),
        }));
        if (status.phase === "error" && !status.startupFailed) notifyForAccount(accountId, status.message || "任务执行异常。", "error");
        else if (status.phase === "warning" && status.message?.startsWith("已暂停自动翻页")) notifyForAccount(accountId, status.message, "info");
        else if (status.phase === "stopped") notifyForAccount(accountId, status.message || "任务已停止。", "success");
      }));
    }
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe?.());
  }, [desktop, desktopMode, notifyForAccount, updateWorkspace]);

  useEffect(() => {
    if (!desktopMode || !activeAccountId) return undefined;
    if (analysisOpen || brandOpen || settingsTab || paneOpen || accountDialog) {
      desktop.setBrowserBounds({ x: 0, y: 0, width: 1, height: 1 });
      return undefined;
    }
    const preview = document.querySelector(".browser-preview");
    const browserPane = preview?.closest(".browser-pane");
    const dashboard = dashboardOpen ? document.querySelector('.data-dashboard') : null;
    if (!preview) return undefined;
    const updateBounds = () => {
      desktop.setBrowserBounds(clampBrowserBounds(
        preview.getBoundingClientRect(),
        browserPane?.getBoundingClientRect(),
        { width: dashboard?.getBoundingClientRect().left ?? window.innerWidth, height: window.innerHeight },
      ));
    };
    const observer = new ResizeObserver(updateBounds);
    observer.observe(preview);
    if (browserPane) observer.observe(browserPane);
    if (dashboard) observer.observe(dashboard);
    window.addEventListener("resize", updateBounds);
    const frame = requestAnimationFrame(updateBounds);
    return () => { observer.disconnect(); window.removeEventListener("resize", updateBounds); cancelAnimationFrame(frame); };
  }, [activeAccountId, analysisOpen, brandOpen, desktop, desktopMode, settingsTab, accountDialog, paneOpen, dashboardOpen]);

  useEffect(() => {
    if (!desktopMode || typeof desktop?.setDataDashboardOpen !== "function") return;
    desktop.setDataDashboardOpen(dashboardOpen);
  }, [dashboardOpen, desktop, desktopMode]);

  const switchAccount = async (accountId) => {
    if (!accountId || accountId === activeAccountId) return;
    try {
      setCreatorPreviewAccount("");
      if (desktopMode && typeof accountApi?.switch === "function") await accountApi.switch(accountId);
      setActiveAccountId(accountId);
    } catch (error) {
      notify(`切换账号失败：${error.message}`, "error");
    }
  };

  const openDashboardAccount = async (accountId, targetTab) => {
    if (targetTab) setWorkspaceSection("ui", { activeTab: targetTab }, accountId);
    await switchAccount(accountId);
    setAnalysisAccountId(null);
    setDashboardOpen(false);
  };

  const openAccountAnalysis = (accountId) => {
    setDashboardOpen(false);
    setAnalysisMounted(true);
    setAnalysisAccountId(accountId || "");
  };

  const closeAccountAnalysis = () => {
    setAnalysisAccountId(null);
    setDashboardOpen(true);
  };

  const refreshDashboardAccountStatus = async (accountId) => {
    const account = accountsRef.current.find((item) => item.id === accountId);
    if (account) await refreshAccountStatus(account);
  };

  const stopDashboardCapture = async (accountId) => {
    try {
      await callDesktop("stopTask", accountId);
      setWorkspaceSection("ui", { live: false }, accountId);
      notifyForAccount(accountId, "采集已停止。", "info");
    } catch (error) {
      notifyForAccount(accountId, `停止采集失败：${error.message}`, "error");
    }
  };

  const refreshAccountStatus = async (account) => {
    try {
      const result = typeof accountApi?.refreshStatus === "function"
        ? await accountApi.refreshStatus(account.id)
        : await accountApi?.status?.(account.id);
      if (result) mergeAccountStatus(result);
      const normalized = normalizeAccount({ ...account, ...(result?.account ?? result ?? {}) });
      notify(`“${account.name}”状态已更新：${loginPhaseLabel(normalized, true)}。`, "success");
    } catch (error) {
      notify(`检查登录状态失败：${error.message}`, "error");
    }
  };

  const submitAccountDialog = async (name, newPlatform = "xhs") => {
    if (!accountApi || !accountDialog) return;
    setAccountBusy(true);
    try {
      if (accountDialog.mode === "add") {
        const result = await accountApi.add({ name, platform: newPlatform });
        const createdId = result?.accountId ?? result?.id ?? result?.account?.id;
        const refreshed = await refreshAccounts();
        if (createdId) {
          await accountApi.switch(createdId);
          setActiveAccountId(String(createdId));
        } else if (refreshed?.activeAccountId) setActiveAccountId(refreshed.activeAccountId);
        notify("独立账号空间已创建，请在左侧真实页面完成登录。", "success");
      } else if (accountDialog.mode === "rename") {
        await accountApi.rename({ accountId: accountDialog.account.id, name });
        await refreshAccounts();
        notify("账号名称已更新。", "success");
      } else if (accountDialog.mode === "remove") {
        const removedId = accountDialog.account.id;
        await accountApi.remove({ accountId: removedId, clearData: true });
        commentSessions.remove(removedId);
        removeWorkspace(removedId);
        await refreshAccounts();
        notify("账号及其独立本地数据已移除。", "success");
      }
      setAccountDialog(null);
    } catch (error) {
      notify(`账号操作失败：${error.message}`, "error");
    } finally {
      setAccountBusy(false);
    }
  };

  const goHome = async () => {
    if (browserNavigationBusy) return;
    const owner = activeAccountId;
    try {
      if (data.desktopMode) await callDesktop("home", owner);
      else setCurrentUrl(platformHome(platform));
    } catch (error) { notifyForAccount(owner, `打开首页失败：${error.message}`, "error"); }
  };
  const reloadBrowser = async () => {
    if (browserNavigationBusy) return;
    const owner = activeAccountId;
    try { if (data.desktopMode) await callDesktop("reload", owner); }
    catch (error) { notifyForAccount(owner, `刷新页面失败：${error.message}`, "error"); }
  };
  const setMuted = async (nextMuted) => {
    setUi({ muted: nextMuted });
    if (data.desktopMode) {
      try { await callDesktop("setMuted", activeAccountId, nextMuted); } catch (error) { notify(`静音设置失败：${error.message}`, "error"); }
    }
  };
  const openNote = async (event, note) => {
    if (!data.realMode) return;
    event.preventDefault();
    try {
      if (data.desktopMode) {
        const result = await callDesktop("openNote", activeAccountId, { id: note.id, link: note.link, title: note.title });
        setCurrentUrl(result.url);
      } else {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error("没有可用的小红书标签页");
        await chrome.tabs.update(tab.id, { url: note.link });
        setCurrentUrl(note.link);
      }
      setLive(false);
      panelNotify(`已在左侧打开目标${platform === "douyin" ? "视频" : "笔记"}。`, "success");
    } catch (error) {
      panelNotify(`打开笔记失败：${error.message}`, "error");
    }
  };
  const openCreatorPage = async (accountId, creator, kind) => {
    const api = desktop?.creators;
    const method = kind === "profile" ? "openProfile" : "openConversation";
    if (!data.desktopMode || typeof api?.[method] !== "function") throw new Error("请使用支持找达人的桌面版本");
    if (!accountsRef.current.some((account) => account.id === accountId)) throw new Error("目标账号已移除");
    if (creatorForegroundLocks.current.has(accountId)) throw new Error("当前账号正在打开达人页面，请稍候");
    creatorForegroundLocks.current.add(accountId);
    setCreatorPreviewAccount(accountId);
    setCreatorPaneName(creator.nickname);
    setCreatorOpeningByAccount((previous) => ({ ...previous, [accountId]: kind }));
    try {
      const result = await api[method](accountId, creator);
      if (result?.status !== "opened") throw new Error(result?.message || result?.reason || (kind === "profile" ? "尚未确认目标达人的主页" : "尚未确认目标达人的私信会话"));
      if (accountsRef.current.some((account) => account.id === accountId)) {
        if (result.target === "window") setCreatorPreviewAccount((owner) => owner === accountId ? "" : owner);
        else if (result.target !== "pane") setWorkspaceSection("ui", { currentUrl: result.url || result.profileUrl || creator.profileUrl }, accountId);
        notifyForAccount(accountId, kind === "profile" ? `已打开“${creator.nickname}”的主页。` : `已打开与“${creator.nickname}”的私信会话。`, "success");
      }
      return result;
    } catch (error) {
      if (!api.setPaneBounds) setCreatorPreviewAccount((owner) => owner === accountId ? "" : owner);
      throw error;
    } finally {
      creatorForegroundLocks.current.delete(accountId);
      setCreatorOpeningByAccount((previous) => {
        const next = { ...previous };
        delete next[accountId];
        return next;
      });
    }
  };
  const openCreatorProfile = (accountId, creator) => openCreatorPage(accountId, creator, "profile");
  const openCreatorConversation = (accountId, creator) => openCreatorPage(accountId, creator, "conversation");
  const openCreatorTaskPage = async (accountId) => {
    if (!data.desktopMode || typeof desktop?.creators?.openTaskPage !== "function") throw new Error("请使用支持后台找达人的桌面版本");
    const result = await desktop.creators.openTaskPage(accountId);
    if (result?.status !== "opened") throw new Error(result?.message || result?.reason || "尚未打开任务页面");
    return result;
  };
  const openAnalyticsNote = async (accountId, note) => {
    if (!data.realMode || !note?.link) return;
    try {
      if (data.desktopMode) {
        if (accountId && accountId !== activeAccountId && typeof accountApi?.switch === "function") await accountApi.switch(accountId);
        if (accountId) setActiveAccountId(accountId);
        const result = await callDesktop("openNote", accountId || activeAccountId, { id: note.id, link: note.link, title: note.title });
        setWorkspaceSection("ui", { activeTab: platformOf(accountsRef.current.find((item) => item.id === (accountId || activeAccountId))) === "douyin" ? "comments" : "search", currentUrl: result.url, live: false }, accountId || activeAccountId);
      } else {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error("没有可用的小红书标签页");
        await chrome.tabs.update(tab.id, { url: note.link });
        setWorkspaceSection("ui", { activeTab: "search", currentUrl: note.link, live: false }, accountId || activeAccountId);
      }
      setAnalysisAccountId(null);
      setDashboardOpen(false);
      notifyForAccount(accountId || activeAccountId, "已打开来源笔记。", "success");
    } catch (error) {
      notifyForAccount(accountId || activeAccountId, `打开来源笔记失败：${error.message}`, "error");
    }
  };
  const queueComments = (notes) => {
    const valid = notes.filter((note) => commentNoteLink(note.link, platform));
    if (!valid.length) {
      panelNotify("所选笔记缺少有效的小红书笔记链接。", "error");
      return;
    }
    setCommentTasks((previous) => mergeQueue(previous, valid));
    setWorkspaceSection("commentsPanel", { selectedNoteId: "", scope: "all" });
    setActiveTab("comments");
    const skipped = notes.length - valid.length;
    panelNotify(`已把 ${valid.length} 条笔记加入笔记评论。` + (skipped ? `已跳过 ${skipped} 条无效链接。` : ""), "success");
  };
  const collectNoteComments = async (note) => {
    const accountId = activeAccountId;
    if (commentStartLocks.current.has(accountId)) {
      panelNotify("正在打开评论区，请稍候。");
      return;
    }
    const link = commentNoteLink(note.link, platform);
    if (!link) { panelNotify(platform === "douyin" ? "请输入完整抖音视频链接：https://www.douyin.com/video/视频ID；短链接请先在浏览器打开后复制完整地址。" : "请输入完整的小红书笔记链接。", "error"); return; }
    const id = commentNoteId({ ...note, link });
    if (activeCommentNoteId === id) {
      setActiveTab("comments");
      setWorkspaceSection("commentsPanel", { scope: "all", selectedNoteId: id });
      panelNotify("该评论区正在采集，已打开当前进度。");
      return;
    }
    const title = note.title || (platform === "douyin" ? `视频 ${id}` : "未命名笔记");
    const task = {
      ...asQueueTask({ ...note, id, link, platform, title }),
      status: data.realMode ? "正在打开" : "等待桌面版",
      runId: "",
    };
    commentStartLocks.current.add(accountId);
    setCommentStartingByAccount((previous) => ({ ...previous, [accountId]: id }));
    updateWorkspace(accountId, (current) => ({
      ...current,
      ui: { ...current.ui, activeTab: "comments", currentUrl: link },
      commentsPanel: { ...current.commentsPanel, url: link, selectedNoteId: "", scope: "all" },
      commentTasks: [...current.commentTasks.filter((item) => commentNoteId(item) !== id), task],
    }));
    setDashboardOpen(false);
    const updateTask = (patch) => setWorkspaceList("commentTasks", (previous) => previous.map((item) => commentNoteId(item) === id ? { ...item, ...patch } : item), accountId);
    try {
      if (data.desktopMode) {
        const previous = commentCollectionIndex.get(id);
        const refresh = Boolean(previous?.count || previous?.status === "暂无评论");
        const result = await callDesktop("startTask", accountId, { kind: "comments", url: link, target: 1000, refresh });
        // Status events may finish a short run before the navigation promise resolves.
        setWorkspaceList("commentTasks", (previous) => previous.map((item) => commentNoteId(item) === id && item.status === "正在打开"
          ? { ...item, status: result.active === false ? "已停止" : "采集中", runId: result.runId || item.runId } : item), accountId);
        if (result.active === false) return;
      } else if (data.extensionMode) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error("没有可用的小红书标签页");
        await chrome.tabs.update(tab.id, { url: link });
        updateTask({ status: "页面监听" });
        setUi({ live: true }, accountId);
      } else {
        notifyForAccount(accountId, "已加入评论卡片。真实评论采集需在桌面版中运行。", "info");
        return;
      }
      notifyForAccount(accountId, platform === "douyin" ? "已开始监听该视频，请在左侧打开评论区。" : "已启动该笔记的评论采集，结果将自动归入对应卡片。", "success");
    } catch (error) {
      updateTask({ status: "启动失败" });
      const message = error.message.replace(/^Error invoking remote method 'browser:start-task': (?:Error: )?/, "");
      notifyForAccount(accountId, `评论采集启动失败：${message}`, "error");
    } finally {
      commentStartLocks.current.delete(accountId);
      setCommentStartingByAccount((previous) => ({ ...previous, [accountId]: "" }));
    }
  };
  const openCommentNote = async (group) => {
    if (commentStartLocks.current.has(activeAccountId)) {
      panelNotify("笔记正在打开，请稍后查看其他笔记。", "info");
      return;
    }
    setWorkspaceSection("commentsPanel", { selectedNoteId: group.id });
    setDashboardOpen(false);
    if (!group.link || activeCommentNoteId === group.id) return;
    if (!data.realMode) {
      setCurrentUrl(group.link);
      return;
    }
    await openNote({ preventDefault() {} }, group);
  };
  const viewCollectedComments = (note) => {
    setActiveTab("comments");
    setWorkspaceSection("commentsPanel", { scope: "all" });
    openCommentNote({ ...note, id: commentNoteId(note) });
  };
  const stopCommentCollection = async () => {
    const accountId = activeAccountId;
    try {
      if (data.desktopMode) await callDesktop("stopTask", accountId);
      setUi({ live: false }, accountId);
    } catch (error) { notifyForAccount(accountId, `停止采集失败：${error.message}`, "error"); }
  };
  const queueOperations = (notes) => {
    setOperationTasks((previous) => mergeQueue(previous, notes));
    setActiveTab("safe");
    panelNotify(`已把 ${notes.length} 条笔记加入自动化任务列表。`, "success");
  };

  const loggedInCount = accounts.filter((account) => account.loginPhase === "logged-in").length;
  const runningCount = accounts.filter((account) => Boolean(account.capture?.active || account.operationActive || workspaces[account.id]?.ui?.live || workspaces[account.id]?.operation?.running)).length;
  const activePhase = loginPhaseLabel(activeAccount, desktopMode);
  const allDashboardRows = useMemo(
    () => dashboardRows(accounts, workspaces, runtimeStatuses),
    [accounts, runtimeStatuses, workspaces],
  );
  const allDashboardSummary = useMemo(() => dashboardSummary(allDashboardRows), [allDashboardRows]);

  return (
    <main className={`app-shell ${analysisOpen ? "analysis-view" : ""} ${dashboardOpen ? "dashboard-open" : ""}`}>
      <header className="titlebar">
        <div className="brand-lockup" title={`多平台采集工作台 v${__APP_VERSION__}`}><StudioMark/><strong>{platform === "douyin" ? "抖音评论工作台" : "小红书采集工作台"}</strong><span className="app-version" aria-label={`软件版本 ${__APP_VERSION__}`}>v{__APP_VERSION__}</span>{["available", "downloading", "downloaded"].includes(updates.state.status) && <button className="icon-button app-update-notice" type="button" title={updates.state.status === "downloaded" ? "更新已下载" : "发现新版本"} aria-label="查看软件更新" onClick={() => setSettingsTab("general")}><IconDownload size={15} /></button>}</div>
        <AccountBar
          accounts={accounts}
          activeAccountId={activeAccountId}
          desktopMode={desktopMode}
          dashboardOpen={dashboardOpen}
          onDashboardToggle={() => {
            setAnalysisAccountId(null);
            setDashboardOpen((open) => !open);
          }}
          onSwitch={switchAccount}
          onAdd={() => setAccountDialog({ mode: "add", suggestedName: `账号 ${accounts.length + 1}` })}
          onRename={(account) => setAccountDialog({ mode: "rename", account })}
          onRemove={(account) => setAccountDialog({ mode: "remove", account })}
          onRefresh={refreshAccountStatus}
          onSettings={() => setSettingsTab("ai")}
        />
        <button className="icon-button" type="button" title="全局设置" aria-label="全局设置" onClick={() => setSettingsTab('ai')}><IconSettings size={17} /></button>
      </header>
      <nav className="tabs" aria-label="采集模块">{visibleTabs.map(({ icon: Icon, ...tab }) => <button key={tab.id} type="button" className={mainTab === tab.id ? "active" : ""} aria-current={mainTab === tab.id ? "page" : undefined} disabled={tab.disabled || !activeAccountId} onClick={() => openWorkbenchTab(tab.id)}><Icon size={22} stroke={1.7} aria-hidden="true" />{tab.label}</button>)}</nav>
      <div className={`workspace${brandOpen ? " brand-open" : paneOpen ? " creator-pane-open" : previewOpen ? " creator-preview-open" : ""}`}>
        {!analysisOpen && !brandOpen && <BrowserPane account={activeAccount} keyword={keyword} currentUrl={currentUrl} live={live} muted={muted} extensionMode={data.extensionMode} desktopMode={data.desktopMode} navigationBusy={browserNavigationBusy} onHome={goHome} onReload={reloadBrowser} onMuted={setMuted} onReturnToCards={creatorPreviewAccount && creatorPreviewAccount === activeAccountId && activeTab === "creators" ? () => setCreatorPreviewAccount("") : null} />}
        <section className="workbench">
          {analysisMounted && (
            <div className="analysis-route" hidden={!analysisOpen}>
              <AnalyticsPage
                accounts={accounts}
                workspaces={workspaces}
                initialAccountId={analysisAccountId}
                settingsRevision={settingsRevision}
                onConfigure={() => setSettingsTab("ai")}
                onBack={closeAccountAnalysis}
                onOpenAccount={openDashboardAccount}
                onOpenNote={openAnalyticsNote}
              />
            </div>
          )}
          {!analysisOpen && (!activeAccountId ? (
            <div className="account-required"><IconUserCircle size={36} stroke={1.5} /><strong>先添加一个账号</strong><span>创建独立登录空间后，即可在左侧登录并开始采集。</span><button className="button primary" type="button" onClick={() => setAccountDialog({ mode: "add", suggestedName: "账号 1" })}>添加账号</button></div>
          ) : (
            <>
              {mainTab !== 'drafts' && !brandOpen && <div className="module-head">
                <h1>{currentModule?.label}</h1>
                {mainTab === 'search' && <span className="library-count" title={activeTab === 'search' && data.searchRound ? '本轮采集笔记数' : '已采集笔记数'}>{(activeTab === 'search' ? data.searchNotes : data.notes).length.toLocaleString()}</span>}
                <TaskMotion stage={motionStage} variant="ribbon" />
                {mainTab === 'search' && <nav className="collection-switch" aria-label="采集来源">
                  <button aria-pressed={activeTab === 'search'} onClick={() => setActiveTab('search')}><IconSearch size={15} aria-hidden="true"/>关键词搜索</button>
                  <button aria-pressed={activeTab === 'author'} onClick={() => setActiveTab('author')}><IconUserCircle size={16} aria-hidden="true"/>作者笔记</button>
                </nav>}
              </div>}
              {platform !== "douyin" && <>
              <div className="panel-route" hidden={activeTab !== "safe"}><AutomationPanel accountId={activeAccountId} data={data} state={workspace.operation} setState={(value) => setWorkspaceSection("operation", value)} dmConfig={workspace.directMessages} setDmConfig={(value) => setWorkspaceSection("directMessages", value)} accountBusy={Boolean(activeAccount?.operationActive)} captureBusy={Boolean(activeAccount?.capture?.active && activeAccount?.operationKind !== "direct-message")} tasks={operationTasks} setTasks={setOperationTasks} setCurrentUrl={setCurrentUrl} setLive={setLive} notify={panelNotify} openNote={openNote} /></div>
              <div className="panel-route" hidden={activeTab !== "search"}><SearchPanel visible={activeTab === 'search'} accountId={activeAccountId} accountName={accountName} capture={activeAccount?.capture} data={data} state={workspace.search} setState={(value) => setWorkspaceSection("search", value)} keyword={keyword} setKeyword={setKeyword} setCurrentUrl={setCurrentUrl} live={live} setLive={setLive} notify={panelNotify} openNote={openNote} onQueueComments={queueComments} onQueueOperations={queueOperations} onCollectComments={collectNoteComments} commentStarting={commentStarting} activeCommentNoteId={activeCommentNoteId} commentCollectionIndex={commentCollectionIndex} onViewComments={viewCollectedComments} onClone={cloneNote} /></div>
              <div className="panel-route" hidden={activeTab !== "author"}><AuthorPanel accountId={activeAccountId} accountName={accountName} data={data} state={workspace.author} setState={(value) => setWorkspaceSection("author", value)} setCurrentUrl={setCurrentUrl} setLive={setLive} notify={panelNotify} openNote={openNote} onQueueComments={queueComments} onQueueOperations={queueOperations} onCollectComments={collectNoteComments} commentStarting={commentStarting} activeCommentNoteId={activeCommentNoteId} commentCollectionIndex={commentCollectionIndex} onViewComments={viewCollectedComments} onClone={cloneNote} /></div>
              {activeTab === 'drafts' && <div className="panel-route"><NoteClonePanel key={`${activeAccountId}:${editor.selectedId}`} {...editor} drafts={workspace.drafts} accountId={activeAccountId} accountName={accountName} busy={draftBusy} storageFailed={storageFailed}
                onSelect={id => setUi({ selectedDraft: id })} onConfigure={setSettingsTab} onSearch={() => openWorkbenchTab(workspace.ui.draftFrom === 'author' ? 'author' : 'search')}
                brand={brand.profile} onBrand={() => openWorkbenchTab('brand')}
                onSource={openNote} onPublishPage={desktopMode ? () => callDesktop('navigate', activeAccountId, 'https://creator.xiaohongshu.com/publish/publish').catch(() => panelNotify('未能打开发布页，请检查网络或账号状态。', 'error')) : null} /></div>}
              {brandOpen && <div className="panel-route">
                <Suspense fallback={<div className="account-required" role="status">正在打开品牌档案…</div>}>
                  <BrandProfilePanel key={activeAccountId} brand={brand} accountName={accountName}
                    settingsRevision={settingsRevision} onConfigure={() => setSettingsTab('ai')}
                    storageFailed={!desktopMode && storageFailed} />
                </Suspense>
              </div>}
              <div className="panel-route" hidden={activeTab !== "creators"}><CreatorDiscoveryPanel key={activeAccountId} accountId={activeAccountId} desktopMode={data.desktopMode} state={workspace.creators} setState={(value) => setWorkspaceSection("creators", value)} busy={creatorNavigationBusy} navigationBusy={creatorNavigationBusy} notify={panelNotify} onOpenProfile={openCreatorProfile} onOpenConversation={openCreatorConversation} onOpenTaskPage={openCreatorTaskPage} /></div>
              </>}
              <div className="panel-route" hidden={activeTab !== "comments"}><CommentsPanel key={activeAccountId} accountId={activeAccountId} accountName={accountName} data={data} state={workspace.commentsPanel} setState={(value) => setWorkspaceSection("commentsPanel", value)} tasks={commentTasks} onStart={collectNoteComments} onStop={stopCommentCollection} onOpen={openCommentNote} activeNoteId={activeCommentNoteId} starting={commentStarting} notify={panelNotify} downloadCsv={downloadCsv} sessions={commentSessions} settingsRevision={settingsRevision} runtimeStatus={runtimeStatuses[activeAccountId]} onConfigure={() => setSettingsTab("ai")} /></div>
            </>
          ))}
        </section>
        {paneOpen && <CreatorPagePane accountId={activeAccountId} nickname={creatorPaneName} api={desktop.creators} busy={Boolean(creatorOpeningByAccount[activeAccountId])} hidden={Boolean(settingsTab || accountDialog || dashboardOpen)} onClose={() => setCreatorPreviewAccount("")} notify={panelNotify} />}
      </div>
      <footer className="statusbar"><span className="account-status" title={accountName}><StatusDot active={live || activeAccount?.loginPhase === "logged-in"} phase={live ? "running" : activeAccount?.loginPhase} />{live ? `${accountName} · 运行中` : `${accountName} · ${activePhase}`}</span><span>{desktopMode ? `${loggedInCount} 个账号已登录${runningCount ? ` · ${runningCount} 个运行中` : ""}` : "演示模式 · 采集需桌面版"}</span><span className="status-grow" title="每个账号的页面、采集结果和操作队列独立存储，不导出 Cookie"><IconLock size={13} aria-hidden="true"/>本地存储 · 账号隔离</span></footer>
      {dashboardOpen && !analysisOpen && (
        <DataDashboard
          accounts={accounts}
          workspaces={workspaces}
          rows={allDashboardRows}
          summary={allDashboardSummary}
          activeAccountId={activeAccountId}
          onClose={() => setDashboardOpen(false)}
          onOpenFullAnalysis={openAccountAnalysis}
        />
      )}
      {settingsTab && <SettingsDialog updates={updates} initialTab={settingsTab} accountName={accountName} muted={muted} onMuted={setMuted} onClose={() => setSettingsTab(null)} onSaved={() => setSettingsRevision((value) => value + 1)} />}
      {toast && <div role="status" className={`toast ${toast.type}`}>{toast.message}</div>}
      {accountDialog && <AccountDialog key={`${accountDialog.mode}-${accountDialog.account?.id ?? "new"}`} dialog={accountDialog} busy={accountBusy} onCancel={() => !accountBusy && setAccountDialog(null)} onSubmit={submitAccountDialog} />}
    </main>
  );
}
