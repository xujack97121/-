const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, WebContentsView, ipcMain, net, screen, shell, session, dialog } = require("electron");
const { createCaptureEngine, makeCaptureState, captureCount } = require('./capture/capture-engine.cjs');
const { NoteCovers } = require('./capture/note-covers.cjs');
const { platformHome, isPlatformPage, platformNavigationUrl, douyinVideoUrl, isXhsCapturePage } = require('./platform/content-platforms.cjs');
const { isDouyinCapturePage, DOUYIN_PAGE_STATE_SCRIPT } = require('./capture/douyin-capture.cjs');
const { NoteCloneService } = require("./operations/note-clone-service.cjs");
const { CloneStore } = require("./operations/clone-store.cjs");
const { registerCloneIpc, createDetailReader } = require("./operations/clone-ipc.cjs");
const { OperationQueue } = require('./operations/operation-queue.cjs');
const { AccountRegistry } = require("./accounts/account-registry.cjs");
const { resolveAppIconPath, setDockIconSafely } = require("./platform/app-icon.cjs");
const { AiService } = require("./ai/ai-service.cjs");
const { AppUpdates, requestReleaseRedirect } = require("./platform/app-updates.cjs");
const { expandedDataDashboardBounds, fitWindowBounds } = require("./platform/data-dashboard-window.cjs");
const { isAllowedRendererNavigation, resolveRendererDevUrl } = require("./platform/renderer-url.cjs");
const { DirectMessageService, MessageLedger } = require("./operations/direct-message-service.cjs");
const { createDirectMessageHost } = require("./operations/direct-message-host.cjs");
const { createCreatorDiscovery } = require("./creators/creator-discovery.cjs");
const { createCreatorWorkerFactory } = require("./creators/creator-worker.cjs");
const { createCreatorPane, layoutCreatorPane } = require("./creators/creator-pane.cjs");

const PROJECT_ROOT = path.join(__dirname, "..");
const HOME_URL = "https://www.xiaohongshu.com/";
const APP_ICON_PATH = resolveAppIconPath({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  projectRoot: PROJECT_ROOT,
});
const { startTask, stopAutoScroll, scrollOneStep, startAutoScroll, publishCapturePayload, readResponseBody, attachNetworkCapture, scheduleDebuggerRecovery } = createCaptureEngine({
  sendStatus, sendToRenderer: (channel, payload) => sendToRenderer(channel, payload), noteIdFromUrl,
  timers: { setTimeout, setInterval, clearTimeout, clearInterval },
});

app.setName("小红书多账号采集工作台");

let mainWindow;
let accountRegistry;
let aiService;
let imageModelService;
let noteClones;
let testingImage = false;
let appUpdates;
let directMessages;
let creators;
let mainRendererUrl = "";
let activeAccountId = "";
let browserBounds = { x: 0, y: 0, width: 1, height: 1 };
let closingWindow = false;
let dataDashboardOpen = false;
let dataDashboardRestoreBounds;
const accountContexts = new Map();
const hardenedSessions = new WeakSet();

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) app.quit();

function isXhsPage(rawUrl) {
  return isPlatformPage(rawUrl, "xhs");
}

function isNoteId(value) {
  return /^[a-f\d]{24}$/i.test(String(value || ""));
}

function noteIdFromUrl(rawUrl) {
  try { return new URL(rawUrl).pathname.match(/\/(?:explore|discovery\/item)\/([a-f\d]{24})/i)?.[1] || ""; }
  catch { return ""; }
}

function requireContext(accountId) {
  const id = String(accountId || "").toLowerCase();
  const context = accountContexts.get(id);
  if (!context || context.disposed) throw new Error("账号页面不存在或正在重建");
  return context;
}

function hasNoteNavigationToken(rawUrl, expectedNoteId) {
  try {
    const url = new URL(rawUrl);
    return isXhsPage(url.href)
      && noteIdFromUrl(url.href) === String(expectedNoteId || "")
      && Boolean(url.searchParams.get("xsec_token"));
  } catch {
    return false;
  }
}

async function findLiveNoteUrl(context, id) {
  const liveUrl = await context.view.webContents.executeJavaScript(`(() => {
    const id = ${JSON.stringify(id)};
    const links = Array.from(document.querySelectorAll('a[href]'));
    const match = links.find((anchor) => {
      try {
        const url = new URL(anchor.href, location.href);
        return url.hostname.endsWith('xiaohongshu.com') && url.pathname.includes(id) && url.searchParams.has('xsec_token');
      } catch { return false; }
    });
    return match ? match.href : '';
  })()`);
  return liveUrl ? platformNavigationUrl(liveUrl, "xhs") : "";
}

async function waitForLiveNoteUrl(context, id, attempts = 20) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (context.disposed) return "";
    const url = await findLiveNoteUrl(context, id);
    if (url) return url;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  return "";
}

async function resolveLiveNoteUrl(context, note) {
  if (context.platform === "douyin") {
    const url = douyinVideoUrl(note?.link);
    if (!url) throw new Error("请输入完整的抖音视频链接（https://www.douyin.com/video/视频ID）");
    return url;
  }
  const id = String(note?.id || "");
  if (!isNoteId(id)) throw new Error("笔记 ID 无效");

  const liveUrl = await findLiveNoteUrl(context, id);
  if (liveUrl) return liveUrl;
  const suppliedUrl = platformNavigationUrl(note?.link, "xhs");
  if (hasNoteNavigationToken(suppliedUrl, id)) return suppliedUrl;

  const title = String(note?.title || "").trim();
  if (title) {
    sendStatus(context, "loading", "旧链接缺少导航参数，正在通过标题重新定位笔记…");
    const searchUrl = `https://www.xiaohongshu.com/search_result/?keyword=${encodeURIComponent(title)}`;
    await context.view.webContents.loadURL(searchUrl);
    const recoveredUrl = await waitForLiveNoteUrl(context, id);
    if (recoveredUrl) return recoveredUrl;
  }

  throw new Error("旧链接缺少导航参数且未能重新定位，请重新采集对应关键词");
}

const { operateOnLoadedNote } = require('./operations/note-page.cjs');
async function operateNote(context, task, queueOperation) {
  if (context.platform === "douyin") throw new Error("抖音账号目前仅支持公开视频评论采集，不支持自动化操作");
  if (context.foregroundOperation?.active) throw new Error("正在打开达人主页或私信，请稍后再操作");
  if (context.operation.active && context.operation !== queueOperation) throw new Error("该账号已有笔记操作正在进行");
  if (context.capture.active) throw new Error("该账号正在采集，请先停止采集");
  const requestedActions = task?.actions || {};
  if (!requestedActions.like && !requestedActions.collect && !String(requestedActions.comment || "").trim()) {
    throw new Error("至少启用一项笔记操作");
  }
  if (!queueOperation) context.operation = { active: true, runId: randomUUID(), startedAt: Date.now() };
  context.view.webContents.setBackgroundThrottling(false);
  stopAutoScroll(context);
  try {
    const url = await resolveLiveNoteUrl(context, task?.note);
    sendStatus(context, "operating", "正在打开目标笔记并执行所选操作…", { active: true, url, operationRunId: context.operation.runId });
    await context.view.webContents.loadURL(url);
    const actions = await operateOnLoadedNote(context, requestedActions);
    const outcomes = [["like", actions.like], ["collect", actions.collect], ["comment", actions.comment]]
      .filter(([, value]) => value && typeof value === "object" && value.status);
    const confirmed = outcomes.every(([action, outcome]) => ["done", "already", "skipped"].includes(outcome.status)
      || (action === "comment" && outcome.status === "unconfirmed" && /^已点击发送/.test(outcome.message || "")));
    sendStatus(context, confirmed ? "completed" : "warning", confirmed ? "当前笔记操作已完成" : "当前笔记有操作需要页面确认", { active: false, url, actions });
    return { ok: true, accountId: context.id, url: actions.pageUrl || url, actions };
  } finally {
    if (!queueOperation) context.operation = { active: false, runId: "", startedAt: 0 };
    if (!context.disposed && !context.view.webContents.isDestroyed()) context.view.webContents.setBackgroundThrottling(true);
    if (!context.disposed) {
      publishAccountStatus(context);
      publishAccountsChanged();
    }
  }
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function publicAccount(context) {
  const metadata = accountRegistry.get(context.id);
  return {
    id: metadata.id,
    accountId: metadata.id,
    name: metadata.name,
    platform: context.platform,
    createdAt: metadata.createdAt,
    updatedAt: metadata.updatedAt,
    lastActiveAt: metadata.lastActiveAt,
    active: context.id === activeAccountId,
    url: context.navigation.url,
    loading: context.navigation.loading,
    title: context.navigation.title,
    loginState: context.identity.state,
    profileName: context.identity.name,
    profileUrl: context.identity.profileUrl,
    capture: {
      active: context.capture.active,
      runId: context.capture.runId,
      kind: context.capture.kind,
      noteId: context.capture.noteId,
      collected: captureCount(context),
      target: context.capture.target,
    },
    operationActive: context.operation.active,
    operationKind: context.operation.kind || "",
    foregroundOperationActive: Boolean(context.foregroundOperation?.active),
    foregroundOperationKind: context.foregroundOperation?.kind || "",
    crashed: context.crashed,
  };
}

function listPublicAccounts() {
  return accountRegistry.list().map((metadata) => {
    const context = accountContexts.get(metadata.id);
    return context && !context.disposed ? publicAccount(context) : {
      ...metadata,
      accountId: metadata.id,
      active: metadata.id === activeAccountId,
      url: platformHome(metadata.platform),
      loading: true,
      title: "",
      loginState: "unknown",
      profileName: "",
      profileUrl: "",
      capture: { active: false, runId: "", kind: "notes", collected: 0, target: 100 },
      operationActive: false,
      foregroundOperationActive: false,
      foregroundOperationKind: "",
      crashed: false,
    };
  });
}

function publishAccountsChanged() {
  sendToRenderer("accounts:changed", { accounts: listPublicAccounts(), activeAccountId });
}

function publishAccountStatus(context) {
  if (!context.disposed) sendToRenderer("account:status", publicAccount(context));
}

function sendStatus(context, phase, message, extra = {}) {
  const foregroundAutomation = context.operation.active && context.operation.kind !== "creator-search";
  sendToRenderer("collector:status", {
    accountId: context.id,
    platform: context.platform,
    phase,
    message,
    active: context.capture.active || foregroundAutomation,
    runId: context.capture.runId || (foregroundAutomation ? context.operation.runId : "") || "",
    kind: context.capture.kind,
    noteId: context.capture.noteId,
    ...extra,
  });
  publishAccountStatus(context);
}

function openSafeExternal(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol === "https:" || url.protocol === "http:") shell.openExternal(url.href).catch(() => {});
  } catch { /* deny malformed and custom-protocol URLs */ }
}

function wireBrowserEvents(context) {
  const contents = context.view.webContents;
  const publishNavigation = (url = contents.getURL()) => {
    context.navigation = { url, loading: contents.isLoading(), title: contents.getTitle() || context.navigation.title };
    sendToRenderer("browser:navigation", { accountId: context.id, ...context.navigation });
    publishAccountStatus(context);
  };
  contents.on("did-start-loading", () => publishNavigation());
  contents.on("did-stop-loading", () => publishNavigation());
  const didNavigate = (event, legacyUrl, legacyMainFrame = true) => {
    if ((event.isMainFrame ?? legacyMainFrame) === false) return;
    const url = event.url ?? legacyUrl ?? contents.getURL();
    if (context.platform === "douyin" && context.capture.active && context.capture.navigationStarted && !isDouyinCapturePage(url, context.capture.noteId))
      stopAutoScroll(context, "已离开目标视频，评论采集已停止");
    if (context.platform === "xhs" && context.capture.active && context.capture.navigationStarted && !context.capture.searchNavigation
      && context.capture.targetUrl && !isXhsCapturePage(url, context.capture) && !isXhsCapturePage(contents.getURL(), context.capture)) {
      const starting = Boolean(context.capture.pendingStartRunId);
      stopAutoScroll(context, starting
        ? "未进入指定的采集页面，任务已停止；请在左侧确认登录、验证或访问限制后重试"
        : "已离开目标页面，采集已停止", starting ? "error" : "stopped");
    }
    publishNavigation(url);
  };
  contents.on("did-navigate", (_event, url) => didNavigate(_event, url));
  contents.on("did-navigate-in-page", didNavigate);
  contents.on("did-finish-load", () => {
    publishNavigation();
    const runId = context.capture.pendingStartRunId;
    if (runId && !context.capture.searchNavigation && context.capture.active && context.capture.navigationStarted && context.capture.runId === runId) {
      context.capture.pendingStartRunId = "";
      if (context.capture.startTimer) clearTimeout(context.capture.startTimer);
      context.capture.startTimer = setTimeout(() => startAutoScroll(context, runId), 700);
    }
    setTimeout(() => probeAccountIdentity(context).catch(() => {}), 800);
  });
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (isMainFrame && code !== -3 && !context.capture.pendingStartRunId)
      sendStatus(context, context.capture.active ? "warning" : "error", `页面加载失败（错误 ${code}），请检查网络或左侧页面后重试`);
  });
  contents.setWindowOpenHandler(({ url }) => {
    const target = platformNavigationUrl(url, context.platform);
    if (target) contents.loadURL(target).catch(() => sendStatus(context, "error", "页面加载失败，请检查网络或左侧页面后重试"));
    else openSafeExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, legacyUrl) => {
    const url = event.url ?? legacyUrl;
    if (!platformNavigationUrl(url, context.platform)) {
      event.preventDefault();
      if (context.capture.active) {
        if (context.capture.navigationStarted) stopAutoScroll(context, "页面尝试离开当前平台，已阻止并停止采集", "error");
      } else openSafeExternal(url);
    }
  });
  contents.on("will-redirect", (event, url, _isInPlace, isMainFrame) => {
    // Embedded redirects do not navigate the account's top-level page.
    if ((event.isMainFrame ?? isMainFrame) === false) return;
    const destination = event.url ?? url;
    if (!platformNavigationUrl(destination, context.platform)) {
      event.preventDefault();
      if (context.capture.active && context.capture.navigationStarted) {
        let site = "未知站点";
        try { const parsed = new URL(destination); site = `${parsed.protocol}//${parsed.host}`; } catch { /* do not display URL tokens */ }
        stopAutoScroll(context, `页面尝试跳转至平台外或不安全地址（${site}），已阻止并停止采集`, "error");
      }
    }
  });
  contents.debugger.on("detach", () => {
    context.pendingResponses.clear();
    context.requestRuns?.clear();
    if (!context.disposed) {
      sendStatus(context, "warning", "网络监听已断开，正在自动恢复…");
      scheduleDebuggerRecovery(context);
    }
  });
  contents.on("render-process-gone", (_event, details) => {
    if (context.disposed || closingWindow) return;
    context.crashed = true;
    stopAutoScroll(context, "账号页面已停止");
    sendStatus(context, "error", `账号页面异常退出：${details.reason}`);
    recoverAccountContext(context).catch(() => {});
  });
}

async function probeAccountIdentity(context) {
  if (context.disposed || context.view.webContents.isDestroyed()) return null;
  if (!isPlatformPage(context.view.webContents.getURL(), context.platform)) return publicAccount(context);
  if (context.platform === "douyin") {
    const identity = await context.view.webContents.executeJavaScript(DOUYIN_PAGE_STATE_SCRIPT).catch(() => null);
    if (context.disposed) return null;
    context.identity = { state: identity?.loginState || "unknown", name: "", profileUrl: "", checkedAt: Date.now() };
    publishAccountStatus(context);
    publishAccountsChanged();
    return publicAccount(context);
  }
  let domIdentity = { state: "unknown", name: "", profileUrl: "" };
  try {
    domIdentity = await context.view.webContents.executeJavaScript(`(() => {
    const visible = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const exactLogin = Array.from(document.querySelectorAll('button,[role="button"],a,span'))
      .some((element) => visible(element) && (element.textContent || '').trim() === '登录');
    const candidates = Array.from(document.querySelectorAll('a[href*="/user/profile/"]'))
      .filter((link) => visible(link) && !/[?&]xsec_source=(?:pc_search|pc_comment|pc_feed)/.test(link.href || ''))
      .filter((link) => /user|avatar|profile|sidebar|side-bar|nav/i.test(String(link.className || '') + ' ' + String(link.parentElement?.className || '') + ' ' + String(link.parentElement?.parentElement?.className || '')));
    const profile = candidates[0] || null;
    if (profile) {
      const name = (profile.getAttribute('aria-label') || profile.querySelector('img')?.alt || profile.textContent || '').replace(/\s+/g, ' ').trim();
      return { state: 'logged-in', name: name.slice(0, 40), profileUrl: profile.href || '' };
    }
    return { state: exactLogin ? 'logged-out' : 'unknown', name: '', profileUrl: '' };
  })()`);
  } catch { /* a navigation can replace the document while the probe is running */ }
  const loginCookies = await context.session.cookies.get({ url: HOME_URL, name: "web_session" }).catch(() => []);
  const hasWebSession = loginCookies.some((cookie) => Boolean(cookie.value) && (!cookie.expirationDate || cookie.expirationDate * 1000 > Date.now()));
  if (context.disposed) return null;
  context.identity = {
    state: domIdentity?.state === "logged-in" || hasWebSession ? "logged-in" : (domIdentity?.state === "logged-out" ? "logged-out" : "unknown"),
    name: String(domIdentity?.name || "").slice(0, 40),
    profileUrl: isXhsPage(domIdentity?.profileUrl) ? domIdentity.profileUrl : "",
    checkedAt: Date.now(),
  };
  publishAccountStatus(context);
  publishAccountsChanged();
  return publicAccount(context);
}

function hardenAccountSession(accountSession, platform) {
  if (hardenedSessions.has(accountSession)) return;
  hardenedSessions.add(accountSession);
  accountSession.setPermissionCheckHandler(() => false);
  accountSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  accountSession.on("will-download", (event) => event.preventDefault());
  const domain = platform === "douyin" ? "douyin.com" : "xiaohongshu.com";
  accountSession.webRequest.onBeforeRequest({ urls: [`http://${domain}/*`, `http://*.${domain}/*`] }, (details, callback) => {
    if (details.resourceType !== "mainFrame") { callback({}); return; }
    const secureUrl = platformNavigationUrl(details.url, platform);
    callback(secureUrl ? { redirectURL: secureUrl } : { cancel: true });
  });
}

function createAccountContext(metadata, initialUrl = platformHome(metadata.platform)) {
  const existing = accountContexts.get(metadata.id);
  if (existing && !existing.disposed) return existing;

  const accountSession = session.fromPartition(metadata.partition, { cache: true });
  const platform = metadata.platform || "xhs";
  hardenAccountSession(accountSession, platform);
  const view = new WebContentsView({
    webPreferences: {
      session: accountSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
      allowRunningInsecureContent: false,
    },
  });
  const context = {
    id: metadata.id,
    platform,
    session: accountSession,
    view,
    capture: makeCaptureState(),
    operation: { active: false, runId: "", startedAt: 0 },
    foregroundOperation: { active: false, kind: "", runId: "", startedAt: 0 },
    pendingResponses: new Map(),
    requestRuns: new Map(),
    navigation: { url: platformNavigationUrl(initialUrl, platform) || platformHome(platform), loading: true, title: "" },
    identity: { state: "unknown", name: "", profileUrl: "", checkedAt: 0 },
    debuggerMessageListener: null,
    debuggerRecoveryTimer: undefined,
    cookieChangedListener: null,
    cookieProbeTimer: undefined,
    attachPromise: null,
    disposed: false,
    recovering: false,
    crashed: false,
  };
  if (platform === 'xhs') context.covers = new NoteCovers(context);
  accountContexts.set(context.id, context);

  mainWindow.contentView.addChildView(view);
  view.setBounds(browserBounds);
  view.setVisible(false);
  const chromeUserAgent = view.webContents.getUserAgent().replace(/\sElectron\/[^\s]+/, "");
  view.webContents.setUserAgent(chromeUserAgent);
  view.webContents.setAudioMuted(true);
  context.cookieChangedListener = (_event, cookie) => {
    const cookieDomain = String(cookie?.domain || "").replace(/^\./, "").toLowerCase();
    const relevant = context.platform === "douyin"
      ? ["sessionid", "sessionid_ss"].includes(cookie?.name) && (cookieDomain === "douyin.com" || cookieDomain.endsWith(".douyin.com"))
      : cookie?.name === "web_session" && (cookieDomain === "xiaohongshu.com" || cookieDomain.endsWith(".xiaohongshu.com"));
    if (!relevant) return;
    if (context.cookieProbeTimer) clearTimeout(context.cookieProbeTimer);
    context.cookieProbeTimer = setTimeout(() => {
      context.cookieProbeTimer = undefined;
      probeAccountIdentity(context).catch(() => {});
    }, 250);
  };
  accountSession.cookies.on("changed", context.cookieChangedListener);
  wireBrowserEvents(context);
  attachNetworkCapture(context).catch((error) => sendStatus(context, "error", `网络监听启动失败：${error.message}`));
  view.webContents.loadURL(context.navigation.url).catch((error) => sendStatus(context, "error", `账号页面加载失败：${error.message}`));
  return context;
}

async function disposeAccountContext(context, { clearData = false } = {}) {
  if (!context || context.disposed) return;
  noteClones?.cancel(context.id);
  noteClones?.brands.cancel(context.id);
  operationQueue.stop(context.id);
  directMessages?.stop(context.id);
  context.disposed = true;
  context.capture.searchNavigation?.abort();
  try { await creators?.dispose(context.id); }
  catch { /* Account teardown must continue if an in-flight discovery fails. */ }
  if (context.capture.scrollTimer) clearInterval(context.capture.scrollTimer);
  if (context.capture.startTimer) clearTimeout(context.capture.startTimer);
  if (context.debuggerRecoveryTimer) clearTimeout(context.debuggerRecoveryTimer);
  if (context.cookieProbeTimer) clearTimeout(context.cookieProbeTimer);
  if (context.cookieChangedListener) context.session.cookies.removeListener("changed", context.cookieChangedListener);
  context.capture.active = false;
  context.pendingResponses.clear();
  context.requestRuns?.clear();

  const contents = context.view.webContents;
  if (!contents.isDestroyed()) {
    if (context.debuggerMessageListener) contents.debugger.removeListener("message", context.debuggerMessageListener);
    if (contents.debugger.isAttached()) {
      try { contents.debugger.detach(); } catch { /* already detached */ }
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(context.view);
  if (!contents.isDestroyed()) contents.close();
  if (accountContexts.get(context.id) === context) accountContexts.delete(context.id);

  if (clearData) {
    await Promise.allSettled([
      context.session.clearData(),
      context.session.clearAuthCache(),
      context.covers?.clear(),
    ]);
    await context.session.closeAllConnections().catch(() => {});
  }
}

async function recoverAccountContext(context) {
  if (context.recovering || context.disposed || closingWindow) return;
  context.recovering = true;
  const wasActive = activeAccountId === context.id;
  const lastUrl = isPlatformPage(context.navigation.url, context.platform) ? context.navigation.url : platformHome(context.platform);
  let metadata;
  try { metadata = accountRegistry.get(context.id); } catch { return; }
  await disposeAccountContext(context);
  if (closingWindow || !mainWindow || mainWindow.isDestroyed()) return;
  const replacement = createAccountContext(metadata, lastUrl);
  if (wasActive) await activateAccount(replacement.id, false);
  publishAccountsChanged();
}

async function activateAccount(accountId, persist = true) {
  const context = requireContext(accountId);
  if (persist) await accountRegistry.setActive(context.id);
  activeAccountId = context.id;
  for (const candidate of accountContexts.values()) {
    candidate.view.setVisible(candidate.id === context.id);
    if (candidate !== context) layoutCreatorPane(candidate, null);
  }
  mainWindow.contentView.addChildView(context.view);
  context.view.setBounds(browserBounds);
  context.view.setVisible(true);
  sendToRenderer("browser:navigation", { accountId: context.id, ...context.navigation });
  publishAccountsChanged();
  publishAccountStatus(context);
  return publicAccount(context);
}

function sanitizeBounds(bounds) {
  const content = mainWindow?.getContentBounds() || { width: 1, height: 1 };
  const x = Math.min(content.width - 1, Math.max(0, Math.round(Number(bounds?.x) || 0)));
  const y = Math.min(content.height - 1, Math.max(0, Math.round(Number(bounds?.y) || 0)));
  const width = Math.min(content.width - x, Math.max(1, Math.round(Number(bounds?.width) || 1)));
  const height = Math.min(content.height - y, Math.max(1, Math.round(Number(bounds?.height) || 1)));
  return { x, y, width, height };
}

function assertMainRenderer(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) throw new Error("无效请求");
  if (!isAllowedRendererNavigation(event.sender.getURL(), [mainRendererUrl])) throw new Error("无效请求来源");
}

function setDataDashboardOpen(open) {
  const nextOpen = Boolean(open);
  if (!mainWindow || mainWindow.isDestroyed() || nextOpen === dataDashboardOpen) return;
  dataDashboardOpen = nextOpen;
  if (mainWindow.isMaximized() || mainWindow.isFullScreen()) {
    if (!nextOpen) dataDashboardRestoreBounds = undefined;
    return;
  }
  if (nextOpen) {
    dataDashboardRestoreBounds = mainWindow.getBounds();
    const workArea = screen.getDisplayMatching(dataDashboardRestoreBounds).workArea;
    mainWindow.setBounds(expandedDataDashboardBounds(dataDashboardRestoreBounds, workArea), true);
    return;
  }
  if (!dataDashboardRestoreBounds) return;
  const restoreBounds = dataDashboardRestoreBounds;
  dataDashboardRestoreBounds = undefined;
  const workArea = screen.getDisplayMatching(restoreBounds).workArea;
  mainWindow.setBounds(fitWindowBounds(restoreBounds, workArea), true);
}

function requireAiService() {
  if (!aiService) throw new Error("AI 服务尚未初始化");
  return aiService;
}

function assertIdleForUpdate() {
  if (testingImage || noteClones?.jobs.size || noteClones?.brands.jobs.size || aiService?.jobs.size || [...accountContexts.values()].some((context) => context.capture.active || context.capture.pendingStartRunId || context.operation.active || context.foregroundOperation?.active)) {
    throw new Error("请先停止采集、自动化任务和 AI 分析，再安装更新。");
  }
}

async function createWindow() {
  closingWindow = false;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 860,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: "#f5f8fc",
    icon: APP_ICON_PATH,
    title: "小红书多账号采集工作台",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  accountRegistry = new AccountRegistry({ filePath: path.join(app.getPath("userData"), "multi-accounts.json") });
  if (!directMessages) {
    directMessages = new DirectMessageService({
      ledger: new MessageLedger(path.join(app.getPath("userData"), "direct-message-ledger.json")),
      host: createDirectMessageHost({
        requireContext, findContext: (id) => accountContexts.get(id), startTask, stopAutoScroll,
        publishAccount: (context) => { publishAccountStatus(context); publishAccountsChanged(); },
      }),
      onProgress: (state) => sendToRenderer("direct-messages:progress", state),
    });
  }
  if (!creators) {
    const createCreatorWindow = createCreatorWorkerFactory({ BrowserWindow });
    creators = createCreatorDiscovery({
      requireContext,
      createSearchWorker: createCreatorWindow,
      createProfilePane: (context) => createCreatorPane({ WebContentsView, window: mainWindow, context }),
      publishAccount: (context) => { publishAccountStatus(context); publishAccountsChanged(); },
      onProgress: (state) => sendToRenderer("creators:progress", state),
    });
  }
  if (process.platform !== "darwin") mainWindow.setMenu(null);
  const modelOptions = {
    safeStorage: process.platform === "darwin" ? undefined : require("electron").safeStorage,
    fetchImpl: (url, options) => net.fetch(url, options),
  };
  aiService ??= new AiService({
    ...modelOptions, filePath: path.join(app.getPath("userData"), "ai-settings.json"),
  });
  imageModelService ??= new AiService({
    ...modelOptions, profile: "image", filePath: path.join(app.getPath("userData"), "image-model-settings.json"),
  });
  noteClones ??= new NoteCloneService({
    store: new CloneStore(path.join(app.getPath('userData'), 'clone-drafts')),
    llm: aiService, image: imageModelService, readDetail,
    onProgress: state => sendToRenderer('note-clone:progress', state),
  });
  if (!appUpdates) {
    const signedMac = app.isPackaged && process.platform === "darwin" && require("node:child_process").spawnSync(
      "/usr/bin/codesign", ["--verify", "--strict", "-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists", path.resolve(path.dirname(process.execPath), "../..")], { timeout: 5000 }
    ).status === 0;
    appUpdates = new AppUpdates({
      version: app.getVersion(),
      isPackaged: app.isPackaged,
      signedMac,
      updater: app.isPackaged && (process.platform === "win32" || signedMac) ? require("electron-updater").autoUpdater : undefined,
      settingsPath: path.join(app.getPath("userData"), "update-settings.json"),
      fetchImpl: (url, options) => net.fetch(url, options),
      openRelease: (url) => shell.openExternal(url),
      releaseRedirectImpl: () => requestReleaseRedirect(net),
      onState: (state) => sendToRenderer("updates:state", state),
      beforeInstall: async () => {
        assertIdleForUpdate();
        const result = await dialog.showMessageBox(mainWindow, {
          type: "question",
          title: "安装更新",
          message: "退出软件并安装已下载的新版本？",
          detail: "账号和本地采集数据将保留，安装完成后重新打开软件。",
          buttons: ["安装并重启", "暂不安装"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        if (result.response !== 0) return false;
        await accountRegistry.writeQueue;
        assertIdleForUpdate();
        session.defaultSession.flushStorageData();
        for (const context of accountContexts.values()) context.session.flushStorageData();
        return true;
      },
    });
    await appUpdates.initialize();
  }
  await accountRegistry.load();
  await accountRegistry.ensureDefault();
  for (const metadata of accountRegistry.list()) createAccountContext(accountRegistry.get(metadata.id));
  activeAccountId = accountRegistry.activeAccountId || accountRegistry.list()[0]?.id || "";
  await activateAccount(activeAccountId, false);

  const rendererFilePath = path.join(PROJECT_ROOT, "dist", "index.html");
  const rendererDevUrl = resolveRendererDevUrl(process.env.ELECTRON_RENDERER_URL, { isPackaged: app.isPackaged });
  mainRendererUrl = rendererDevUrl || pathToFileURL(rendererFilePath).href;
  const rendererId = mainWindow.webContents.id;
  const cancelRendererAi = () => {
    aiService?.cancelForSender(rendererId);
    noteClones?.brands.cancelForSender(rendererId);
  };
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openSafeExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    cancelRendererAi();
    if (!isAllowedRendererNavigation(url, [mainRendererUrl])) {
      event.preventDefault();
      openSafeExternal(url);
    }
  });
  mainWindow.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) cancelRendererAi();
  });
  mainWindow.webContents.on("render-process-gone", () => {
    cancelRendererAi();
    for (const context of accountContexts.values()) layoutCreatorPane(context, null);
  });
  mainWindow.webContents.on("did-start-loading", () => {
    for (const context of accountContexts.values()) layoutCreatorPane(context, null);
  });
  mainWindow.webContents.once("destroyed", cancelRendererAi);
  mainWindow.webContents.on("did-finish-load", publishAccountsChanged);
  if (rendererDevUrl) mainWindow.loadURL(rendererDevUrl);
  else mainWindow.loadFile(rendererFilePath);

  mainWindow.on("closed", () => {
    closingWindow = true;
    for (const context of Array.from(accountContexts.values())) disposeAccountContext(context).catch(() => {});
    accountContexts.clear();
    activeAccountId = "";
    mainRendererUrl = "";
    dataDashboardOpen = false;
    dataDashboardRestoreBounds = undefined;
    mainWindow = undefined;
  });
}

ipcMain.handle("accounts:list", (event) => {
  assertMainRenderer(event);
  return { accounts: listPublicAccounts(), activeAccountId };
});
ipcMain.handle("accounts:add", async (event, payload) => {
  assertMainRenderer(event);
  const metadata = await accountRegistry.add(payload?.name, payload?.platform || "xhs");
  const context = createAccountContext(metadata);
  await activateAccount(context.id);
  return publicAccount(context);
});
ipcMain.handle("accounts:switch", async (event, payload) => {
  assertMainRenderer(event);
  return activateAccount(payload?.accountId);
});
ipcMain.handle("accounts:rename", async (event, payload) => {
  assertMainRenderer(event);
  const metadata = await accountRegistry.rename(payload?.accountId, payload?.name);
  const context = requireContext(metadata.id);
  publishAccountsChanged();
  publishAccountStatus(context);
  return publicAccount(context);
});
ipcMain.handle("accounts:remove", async (event, payload) => {
  assertMainRenderer(event);
  const context = requireContext(payload?.accountId);
  if (noteClones?.jobs.has(context.id)) throw new Error('请先停止该账号的复刻任务');
  if (noteClones?.brands.jobs.has(context.id)) throw new Error('请先停止该账号的品牌访谈或等待保存完成');
  const removed = await accountRegistry.remove(context.id);
  await disposeAccountContext(context, { clearData: payload?.clearData !== false });
  if (payload.clearData !== false) await noteClones?.store.removeAccount(context.id);
  activeAccountId = accountRegistry.activeAccountId;
  await activateAccount(activeAccountId, false);
  return { ok: true, removedAccountId: removed.id, accounts: listPublicAccounts(), activeAccountId };
});
ipcMain.handle("accounts:status", (event, payload) => {
  assertMainRenderer(event);
  return publicAccount(requireContext(payload?.accountId));
});
ipcMain.handle("accounts:refresh-status", async (event, payload) => {
  assertMainRenderer(event);
  return probeAccountIdentity(requireContext(payload?.accountId));
});

ipcMain.handle("ai:get-settings", (event) => {
  assertMainRenderer(event);
  return requireAiService().getSettings();
});
ipcMain.handle("ai:save-settings", (event, payload) => {
  assertMainRenderer(event);
  return requireAiService().saveSettings(payload);
});
ipcMain.handle("ai:test-connection", (event) => {
  assertMainRenderer(event);
  return requireAiService().testConnection();
});
ipcMain.handle("ai:list-models", (event, draft) => {
  assertMainRenderer(event);
  return requireAiService().listModels(draft);
});
for (const [channel, method] of [["get-settings", "getSettings"], ["save-settings", "saveSettings"], ["list-models", "listModels"]]) {
  ipcMain.handle(`image-model:${channel}`, (event, payload) => {
    assertMainRenderer(event);
    if (!imageModelService) throw new Error("生图服务尚未初始化");
    if (method !== "saveSettings") return imageModelService[method]();
    const { baseUrl, model, apiKey } = payload || {};
    return imageModelService.saveSettings({ baseUrl, model, apiKey });
  });
}
ipcMain.handle('image-model:test-connection', async event => {
  assertMainRenderer(event);
  if (testingImage) throw new Error('生图测试正在进行中');
  testingImage = true;
  const started = Date.now();
  try {
    const edit = await imageModelService.cloneProvider();
    const sample = await require('node:fs/promises').readFile(path.join(PROJECT_ROOT, 'dist/assets/app-icon-128.png'));
    const { signal } = new AbortController();
    await noteClones.withImageSlot(signal, () => edit(sample, '将参考图重新设计为浅蓝色几何图标，白色背景，不添加文字。', signal));
    return { wireApi: 'images/edits', latencyMs: Date.now() - started };
  } finally { testingImage = false; }
});
ipcMain.handle("ai:analyze", (event, payload) => {
  assertMainRenderer(event);
  const sender = event.sender;
  return requireAiService().analyze(payload, {
    senderId: sender.id,
    onProgress: (progress) => {
      if (!sender.isDestroyed()) sender.send("ai:progress", progress);
    },
  });
});
ipcMain.handle("ai:cancel", (event, payload) => {
  assertMainRenderer(event);
  return requireAiService().cancel(payload?.requestId, event.sender.id);
});

for (const [channel, action] of [
  ["updates:get-state", () => appUpdates.getState()],
  ["updates:check", () => appUpdates.check()],
  ["updates:download", () => appUpdates.download()],
  ["updates:install", () => appUpdates.install()],
  ["updates:set-preferences", (payload) => appUpdates.setPreferences(payload)],
  ["updates:open-release", () => appUpdates.openDownloadPage()],
]) {
  ipcMain.handle(channel, (event, payload) => {
    assertMainRenderer(event);
    if (!appUpdates) throw new Error("更新服务尚未初始化");
    return action(payload);
  });
}

function assertForegroundNavigationAllowed(context) {
  if (context.foregroundOperation?.active) throw new Error("正在打开达人主页或私信，请稍后再操作");
  if (context.operation.active && context.operation.kind !== "creator-search") throw new Error("该账号正在执行笔记操作");
}

async function withForegroundNavigation(context, action) {
  assertForegroundNavigationAllowed(context);
  const operation = { active: true, kind: "browser-navigation", runId: randomUUID(), startedAt: Date.now() };
  context.foregroundOperation = operation;
  try {
    publishAccountStatus(context);
    return await action();
  } finally {
    if (context.foregroundOperation === operation) {
      context.foregroundOperation = { active: false, kind: "", runId: "", startedAt: 0 };
      if (!context.disposed) publishAccountStatus(context);
    }
  }
}

ipcMain.handle("browser:navigate", async (event, payload) => {
  assertMainRenderer(event);
  const context = requireContext(payload?.accountId);
  const url = platformNavigationUrl(payload?.url, context.platform);
  if (!url) throw new Error("链接平台与当前账号不匹配，或链接包含不安全的协议、端口或凭据");
  return withForegroundNavigation(context, async () => {
    stopAutoScroll(context);
    await context.view.webContents.loadURL(url);
    return { ok: true, accountId: context.id, url };
  });
});
ipcMain.handle("browser:open-note", async (event, payload) => {
  assertMainRenderer(event);
  const context = requireContext(payload?.accountId);
  return withForegroundNavigation(context, async () => {
    stopAutoScroll(context);
    const url = await resolveLiveNoteUrl(context, payload?.note);
    await context.view.webContents.loadURL(url);
    return { ok: true, accountId: context.id, url };
  });
});
ipcMain.handle("browser:operate-note", async (event, payload) => {
  assertMainRenderer(event);
  return operateNote(requireContext(payload?.accountId), payload?.task);
});
const operationQueue = new OperationQueue({
  operate: operateNote,
  publish: context => { publishAccountStatus(context); publishAccountsChanged(); },
  onProgress: snapshot => sendToRenderer('operations:progress', snapshot),
});
for (const action of ['start', 'stop', 'state']) {
  ipcMain.handle(`operations:${action}`, (event, payload) => {
    assertMainRenderer(event);
    const context = requireContext(payload?.accountId);
    if (action === 'state') return operationQueue.snapshot(context.id);
    if (action === 'stop') return operationQueue.stop(context.id);
    if (context.id !== activeAccountId) throw new Error('请选择对应账号');
    return operationQueue.start(context, payload.config);
  });
}
const isActiveContext = context => context.id === activeAccountId;
ipcMain.handle('note-covers:get', async (event, payload) => {
  assertMainRenderer(event);
  const context = requireContext(payload?.accountId);
  if (!isActiveContext(context) || !context.covers) return null;
  const result = await context.covers.get(payload);
  return isActiveContext(context) && !context.disposed ? result : null;
});
const readDetail = createDetailReader({ withForegroundNavigation, findLiveNoteUrl, isActive: isActiveContext });
registerCloneIpc({
  ipcMain, assertMainRenderer, requireContext, isActive: isActiveContext, getService: () => noteClones,
  chooseFolder: () => dialog.showOpenDialog(mainWindow, { title: '选择图文草稿的导出位置', properties: ['openDirectory', 'createDirectory'] }),
});
for (const [action, handler] of [
  ["collect", (payload) => directMessages.collect(payload.accountId, payload.notes)],
  ["review", (payload) => directMessages.review(payload.accountId, payload.config)],
  ["start", (payload) => directMessages.start(payload.accountId, payload.reviewId)],
  ["stop", (payload) => directMessages.stop(payload.accountId)],
  ["state", (payload) => directMessages.snapshot(payload.accountId)],
]) {
  ipcMain.handle(`direct-messages:${action}`, (event, payload) => {
    assertMainRenderer(event);
    const context = requireContext(payload?.accountId);
    if (context.platform !== "xhs") throw new Error("评论区私信仅支持小红书桌面账号");
    return handler({ ...payload, accountId: context.id });
  });
}
for (const [action, handler] of [
  ["search", (payload) => creators.search(payload.accountId, payload.query)],
  ["stop", (payload) => creators.stop(payload.accountId)],
  ["state", (payload) => creators.getState(payload.accountId)],
  ["open-profile", (payload) => creators.openProfile(payload.accountId, payload.creator)],
  ["open-conversation", (payload) => creators.openConversation(payload.accountId, payload.creator)],
  ["open-task-page", (payload) => creators.openTaskPage(payload.accountId)],
]) {
  ipcMain.handle(`creators:${action}`, (event, payload) => {
    assertMainRenderer(event);
    if (!creators) throw new Error("找达人服务尚未初始化");
    const context = requireContext(payload?.accountId);
    if (context.platform !== "xhs") throw new Error("找达人仅支持小红书桌面账号");
    return handler({ ...payload, accountId: context.id });
  });
}
ipcMain.handle("browser:start-task", async (event, payload) => {
  assertMainRenderer(event);
  return startTask(requireContext(payload?.accountId), payload?.task);
});
ipcMain.handle("browser:stop-task", (event, payload) => {
  assertMainRenderer(event);
  const context = requireContext(payload?.accountId);
  if (context.capture.purpose === "direct-message" && context.capture.active) directMessages.stop(context.id);
  stopAutoScroll(context, "用户已停止采集");
  return { ok: true, accountId: context.id };
});
ipcMain.handle("browser:reload", async (event, payload) => {
  assertMainRenderer(event);
  const context = requireContext(payload?.accountId);
  return withForegroundNavigation(context, () => {
    stopAutoScroll(context);
    context.view.webContents.reload();
    return { ok: true, accountId: context.id };
  });
});
ipcMain.handle("browser:home", async (event, payload) => {
  assertMainRenderer(event);
  const context = requireContext(payload?.accountId);
  return withForegroundNavigation(context, async () => {
    stopAutoScroll(context);
    const url = platformHome(context.platform);
    await context.view.webContents.loadURL(url);
    return { ok: true, accountId: context.id, url };
  });
});
ipcMain.handle("browser:set-muted", (event, payload) => {
  assertMainRenderer(event);
  const context = requireContext(payload?.accountId);
  context.view.webContents.setAudioMuted(Boolean(payload?.muted));
  return { ok: true, accountId: context.id };
});
ipcMain.on("browser:set-bounds", (event, bounds) => {
  try { assertMainRenderer(event); } catch { return; }
  browserBounds = sanitizeBounds(bounds);
  for (const context of accountContexts.values()) context.view.setBounds(browserBounds);
});
ipcMain.on("creators:pane-bounds", (event, payload) => {
  try { assertMainRenderer(event); } catch { return; }
  if (payload?.accountId !== activeAccountId) return;
  const context = accountContexts.get(activeAccountId);
  if (!context || context.disposed || context.platform !== "xhs") return;
  const bounds = payload.bounds && sanitizeBounds(payload.bounds);
  layoutCreatorPane(context, bounds?.width > 1 && bounds.height > 1 ? bounds : null);
});
ipcMain.handle("creators:pane-back", (event, accountId) => {
  assertMainRenderer(event);
  const context = requireContext(accountId);
  if (context.id !== activeAccountId || !context.creatorPaneBounds || context.foregroundOperation?.active || !context.creatorPane || context.creatorPane.isDestroyed()) return false;
  return context.creatorPane.back();
});
ipcMain.on("window:set-data-dashboard-open", (event, open) => {
  try { assertMainRenderer(event); } catch { return; }
  setDataDashboardOpen(open);
});

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

if (singleInstanceLock) app.whenReady().then(() => {
  if (process.platform === "darwin") {
    setDockIconSafely({ dock: app.dock, iconPath: APP_ICON_PATH });
  }
  return createWindow();
}).catch((error) => {
  console.error(error);
  app.quit();
});
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow().catch(() => app.quit()); });
app.on("before-quit", () => { aiService?.cancelAll(); appUpdates?.dispose(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
