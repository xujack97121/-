const { randomUUID } = require('node:crypto');
const { COMMENT_DOM_CAPTURE_SCRIPT, COMMENT_SCROLL_SCRIPT, NOTE_PAGE_STATE_SCRIPT } = require("./comment-dom-capture.cjs");
const {
  discardPendingResponsesForRun,
  isActiveCaptureRun,
  normalizeCaptureTarget,
  selectUniqueRowsWithinTarget,
  selectCommentMetricUpdates,
} = require("./capture-lifecycle.cjs");
const { normalizeCapture, normalizeDomComments } = require("./normalizer.cjs");
const { XHS_PAGE_TOOLS, XhsNavigationError, isNoteTransition, openXhsPage } = require("../platform/xhs-search.cjs");
const { platformNavigationUrl, xhsNoteId, isXhsCapturePage, xhsResponseScope, douyinVideoId, douyinVideoUrl, douyinResponseScope } = require("../platform/content-platforms.cjs");
const { normalizeDouyinCapture, isDouyinCapturePage, DOUYIN_PAGE_STATE_SCRIPT, DOUYIN_COMMENT_SCROLL_SCRIPT, DOUYIN_AUTO_SCROLL_INTERVAL_MS, DOUYIN_MAX_AUTO_SCROLL_STEPS } = require("./douyin-capture.cjs");
const { extractMainComments } = require('../operations/direct-message-service.cjs');
const dmPage = require('../operations/direct-message-page.cjs');
const MAX_BODY_BYTES = 15 * 1024 * 1024;

function isCollectableApi(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:"
      && (url.hostname === "xiaohongshu.com" || url.hostname.endsWith(".xiaohongshu.com"))
      && url.pathname.includes("/api/");
  } catch {
    return false;
  }
}

function isXhsResponsePage(url, state) {
  // The app can request the first page before updating the address of the note overlay.
  if (!state.openingComments) return isXhsCapturePage(url, state);
  return state.documentVersion > 0 && (isXhsCapturePage(url, state) || isNoteTransition(url));
}

function isEmptyCommentPage(rawUrl, json) {
  if (json?.success === false || (json?.code != null && json.code !== 0)) return false;
  if (json?.success !== true && json?.code !== 0) return false;
  const page = json.data;
  if (!Array.isArray(page?.comments) || page.comments.length || (page.has_more ?? page.hasMore) !== false) return false;
  const url = new URL(rawUrl);
  return /\/comment\/page\/?$/.test(url.pathname) && !url.searchParams.get("cursor") && !url.searchParams.has("root_comment_id");
}

async function inspectNote(contents, signal) {
  if (signal.aborted) return null;
  let timer;
  let cancel;
  try {
    const timeout = new Promise(resolve => {
      cancel = () => resolve(null);
      signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(cancel, 1200);
    });
    return await Promise.race([contents.executeJavaScript(NOTE_PAGE_STATE_SCRIPT), timeout]);
  } catch { return null; }
  finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

function commentIdentity(comment, fallbackNoteId = "") {
  if (comment?.platform === "douyin" && comment.id) return ["douyin", comment.noteId || fallbackNoteId, comment.id].join("\u0000");
  return [comment?.noteId || fallbackNoteId, comment?.authorId || comment?.nickname, comment?.content]
    .map((value) => String(value || "").trim())
    .join("\u0000");
}

function makeCaptureState() {
  return {
    active: false,
    runId: "",
    kind: "notes",
    target: 100,
    seen: new Set(),
    seenComments: new Set(),
    commentMetrics: new Map(),
    domCommentFingerprints: new Set(),
    stalls: 0,
    autoScrollSteps: 0,
    noteId: "",
    pendingStartRunId: "",
    pageNavigation: null,
    documentVersion: 0,
    openingComments: null,
    emptyCommentPage: false,
    targetUrl: "",
    navigationStarted: false,
    error: "",
    scrollTimer: undefined,
    startTimer: undefined,
    scrollBusy: false,
  };
}

function captureCount(context) {
  return context.capture.kind === "comments" ? context.capture.seenComments.size : context.capture.seen.size;
}

function createCaptureEngine({ sendStatus, sendToRenderer, timers }) {
  const { setTimeout, setInterval, clearTimeout, clearInterval } = timers;

  function stopAutoScroll(context, reason = "已停止", phase = "stopped") {
    const state = context.capture;
    const stoppedRunId = state.runId;
    const startupFailed = phase === "error" && Boolean(state.pendingStartRunId) && (state.kind === "notes" || Boolean(state.openingComments));
    state.pageNavigation?.abort();
    state.openingComments = null;
    if (state.scrollTimer) clearInterval(state.scrollTimer);
    if (state.startTimer) clearTimeout(state.startTimer);
    state.scrollTimer = undefined;
    state.startTimer = undefined;
    state.scrollBusy = false;
    const wasActive = state.active;
    const collected = captureCount(context);
    const target = state.target;
    discardPendingResponsesForRun(context.pendingResponses, stoppedRunId);
    discardPendingResponsesForRun(context.requestRuns, stoppedRunId);
    state.active = false;
    state.runId = "";
    state.pendingStartRunId = "";
    if (phase === "error") state.error = reason;
    if (!context.operation.active && !context.foregroundOperation?.active && !context.disposed && !context.view.webContents.isDestroyed()) {
      context.view.webContents.setBackgroundThrottling(true);
    }
    if (wasActive) sendStatus(context, phase, reason, { collected, target, runId: stoppedRunId, startupFailed });
    return { wasActive, runId: stoppedRunId, collected, target };
  }

  async function scrollOneStep(context, runId) {
    const state = context.capture;
    if (!state.active || state.runId !== runId || state.scrollBusy || context.disposed || context.view.webContents.isDestroyed()) return;
    state.scrollBusy = true;
    try {
      if (context.platform === "douyin") {
        if (!isDouyinCapturePage(context.view.webContents.getURL(), state.noteId)) {
          stopAutoScroll(context, "已离开目标视频，评论采集已停止");
          return;
        }
        const page = await context.view.webContents.executeJavaScript(DOUYIN_PAGE_STATE_SCRIPT);
        if (!isActiveCaptureRun(context.capture, runId)) return;
        if (page?.blocked) { stopAutoScroll(context, page.blocked, "error"); return; }
        const result = await context.view.webContents.executeJavaScript(DOUYIN_COMMENT_SCROLL_SCRIPT);
        if (!isActiveCaptureRun(context.capture, runId)) return;
        if (result?.moved || result?.expanded) state.autoScrollSteps++;
        if (state.autoScrollSteps >= DOUYIN_MAX_AUTO_SCROLL_STEPS) {
          clearInterval(state.scrollTimer);
          state.scrollTimer = undefined;
          sendStatus(context, "warning", "已暂停自动翻页；仍在监听本视频，可在左侧手动滚动评论区继续采集", { collected: captureCount(context), target: state.target });
          return;
        }
        state.stalls = result?.waiting || result?.atBottom && !result?.moved && !result?.expanded ? state.stalls + 1 : 0;
        if (result?.waiting && state.stalls === 1) sendStatus(context, "collecting", "请在左侧打开视频评论区；正在监听该视频正常加载的评论", { collected: captureCount(context), target: state.target });
        if (state.stalls >= 6) stopAutoScroll(context, result?.waiting
          ? `未检测到可滚动的评论区，已保留 ${captureCount(context)} 条；请打开评论区后重新采集`
          : `评论区暂未加载更多内容，已保留 ${captureCount(context)} 条，可重新采集`);
        return;
      }
      if (state.targetUrl && !isXhsCapturePage(context.view.webContents.getURL(), state)) {
        stopAutoScroll(context, "已离开目标页面，采集已停止");
        return;
      }
      if (state.purpose === "direct-message") {
        await harvestVisibleComments(context, runId);
        if (!isActiveCaptureRun(context.capture, runId)) return;
        const result = await context.view.webContents.executeJavaScript(dmPage.scrollCommentsScript());
        if (!isActiveCaptureRun(context.capture, runId)) return;
        state.stalls = result?.atBottom && !result?.moved ? state.stalls + 1 : 0;
        if (state.stalls >= 6) stopAutoScroll(context, "主评论区暂未加载更多内容，已保留当前结果");
        return;
      }
      const result = await context.view.webContents.executeJavaScript(state.kind === "comments" ? COMMENT_SCROLL_SCRIPT : `(() => {
        const blocked = ${state.kind === "notes" ? XHS_PAGE_TOOLS : "null"}?.blocked("在左侧网页");
        if (blocked) return { blocked };
        const candidates = [document.scrollingElement, ...document.querySelectorAll('*')]
          .filter((el) => el && el.scrollHeight > el.clientHeight + 120 && getComputedStyle(el).overflowY !== 'hidden')
          .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
        const scroller = candidates[0] || document.scrollingElement;
        if (!scroller) return { moved: false, atBottom: true };
        const before = scroller.scrollTop;
        scroller.scrollBy({ top: Math.max(420, scroller.clientHeight * 0.82), behavior: 'smooth' });
        const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        return { moved: scroller.scrollTop > before, atBottom: scroller.scrollTop >= max - 8, before, max };
      })()`);
      if (!isActiveCaptureRun(context.capture, runId)) return;
      if (result?.blocked) { stopAutoScroll(context, result.blocked, "error"); return; }
      if (state.kind === "comments") {
        await harvestVisibleComments(context, runId);
        if (!isActiveCaptureRun(context.capture, runId)) return;
        if (!captureCount(context)) {
          if (result?.empty || state.emptyCommentPage) {
            stopAutoScroll(context, "这篇笔记当前暂无公开评论", "empty");
            return;
          }
          if (result?.waiting) {
            state.stalls++;
            if (state.stalls === 2) sendStatus(context, "collecting", "已打开目标笔记，正在等待评论加载。可在左侧点「评论」打开评论区。");
            if (state.stalls >= 15) stopAutoScroll(context, "尚未读取到评论，请在左侧确认评论区已打开后重新采集");
            return;
          }
        }
      }
      state.stalls = !result?.expanded && result?.atBottom && !result?.moved ? state.stalls + 1 : 0;
      if (state.stalls >= 6) stopAutoScroll(context, `页面已到底，共采集 ${captureCount(context)} 条`);
    } catch (error) {
      if (state.active && state.runId === runId) sendStatus(context, "warning", `页面滚动暂时不可用：${error.message}`);
    } finally {
      state.scrollBusy = false;
    }
  }

  function startAutoScroll(context, runId) {
    const state = context.capture;
    if (!state.active || state.runId !== runId || context.disposed) return;
    if (context.platform === "douyin" && state.autoScrollSteps >= DOUYIN_MAX_AUTO_SCROLL_STEPS) return;
    if (state.scrollTimer) clearInterval(state.scrollTimer);
    state.stalls = 0;
    context.view.webContents.setBackgroundThrottling(false);
    scrollOneStep(context, runId);
    if (!isActiveCaptureRun(context.capture, runId)) return;
    state.scrollTimer = setInterval(() => scrollOneStep(context, runId), context.platform === "douyin" ? DOUYIN_AUTO_SCROLL_INTERVAL_MS : 1400);
    const message = state.kind === "comments"
      ? state.purpose === "direct-message" ? "正在采集主评论用户，不展开楼中楼回复" : "已打开目标笔记，正在读取评论和回复…"
      : "真实页面已加载，正在监听页面响应并滚动采集";
    sendStatus(context, "collecting", context.platform === "douyin" ? "请在左侧打开评论区，正在监听目标视频的公开评论" : message, { collected: captureCount(context), target: state.target });
  }

  async function openCommentPage(contents, state, refresh) {
    const signal = state.pageNavigation.signal;
    const matchesNote = current => isXhsCapturePage(current, state);
    const onDocument = () => {
      state.documentVersion++;
      state.openingComments.clear();
      state.emptyCommentPage = false;
    };
    state.openingComments = new Map();
    // A retry after a failed navigation can already be on the correct, rendered note.
    if (!refresh && matchesNote(contents.getURL()) && !contents.isLoadingMainFrame?.()) {
      onDocument();
      const page = await inspectNote(contents, signal);
      if (signal.aborted) return;
      if (page?.blocked) throw new XhsNavigationError(page.blocked);
      if (page?.visible && matchesNote(contents.getURL())) return;
    }
    const checkNote = async () => {
      const page = await inspectNote(contents, signal);
      return { blocked: page?.blocked, ready: page?.visible || state.openingComments?.size > 0 || state.emptyCommentPage };
    };
    await openXhsPage(contents, state.targetUrl, { signal, matchesNote, onDocument, checkNote });
  }

  async function openCapturePage(context, state, refresh) {
    const contents = context.view.webContents;
    const { runId, kind, targetUrl } = state;
    state.pageNavigation = new AbortController();
    try {
      if (kind === "comments") await openCommentPage(contents, state, refresh);
      else await openXhsPage(contents, targetUrl, { signal: state.pageNavigation.signal });
    } finally { state.pageNavigation = null; }
    if (!isActiveCaptureRun(context.capture, runId) || context.disposed) return;
    if (!isXhsCapturePage(contents.getURL(), state)) {
      throw new XhsNavigationError(kind === "comments" ? "当前页面与目标笔记不符，请检查笔记链接后重试" : "搜索页面已变化，请重新采集");
    }
    state.pendingStartRunId = "";
    if (kind === "notes") {
      state.startTimer = setTimeout(() => startAutoScroll(context, runId), 700);
      return;
    }
    const pending = state.openingComments;
    state.openingComments = null;
    if (pending.size) {
      const page = new URL(contents.getURL());
      const pageUrl = page.origin + page.pathname;
      publishCapturePayload(context, {
        accountId: context.id, platform: "xhs", runId, kind, url: pageUrl, pageUrl,
        capturedAt: Date.now(), source: "network-response", notes: [], comments: [...pending.values()],
      }, runId);
    } else if (state.emptyCommentPage) {
      stopAutoScroll(context, "这篇笔记当前暂无公开评论", "empty");
      return;
    }
    startAutoScroll(context, runId);
  }

  async function startTask(context, task, internal = {}) {
    if (context.foregroundOperation?.active) throw new Error("正在打开达人主页或私信，请稍后再采集");
    if (context.operation.active && !(internal.directMessage && context.operation.kind === "direct-message")) throw new Error("该账号正在执行笔记操作，请稍后再采集");
    const kind = ["notes", "author", "comments"].includes(task?.kind) ? task.kind : "notes";
    const target = normalizeCaptureTarget(task?.target, kind === "comments" ? 500 : 100);
    const navigationUrl = platformNavigationUrl(task?.url, context.platform);
    if (!navigationUrl) throw new Error("链接平台与当前账号不匹配，或链接包含不安全的协议、端口或凭据");
    const url = context.platform === "douyin" ? douyinVideoUrl(navigationUrl) : navigationUrl;
    if (context.platform === "douyin" && (kind !== "comments" || !url)) throw new Error("抖音账号仅支持完整公开视频链接的评论采集");
    const noteId = context.platform === "douyin" ? douyinVideoId(url) : xhsNoteId(url);
    const comments = context.platform === "xhs" && kind === "comments" && !internal.directMessage;
    if (comments && !noteId) throw new Error("请输入包含笔记 ID 的完整小红书笔记链接");
    stopAutoScroll(context);
    const runId = randomUUID();
    const state = { ...makeCaptureState(), active: true, runId, kind, target, targetUrl: url, noteId, pendingStartRunId: runId };
    if (internal.directMessage) Object.assign(state, { purpose: "direct-message", dmRows: new Map(), dmAuthorId: "", dmAuthorConflict: false });
    context.capture = state;
    sendStatus(context, "loading", comments ? "正在打开并核对目标笔记…" : `正在打开真实${context.platform === "douyin" ? "抖音视频" : "小红书"}页面…`, {
      collected: 0, target,
      ...(kind === "notes" ? { keyword: new URL(url).searchParams.get("keyword") || "" } : {}),
    });
    let listening = false;
    try {
      await attachNetworkCapture(context);
      listening = true;
      if (!isActiveCaptureRun(context.capture, runId) || context.disposed) throw new Error("该采集任务已取消或被新任务替换");
      state.navigationStarted = true;
      const search = context.platform === "xhs" && kind === "notes" && /^\/search_result\/?$/.test(new URL(url).pathname);
      if (search || comments) await openCapturePage(context, state, task.refresh === true);
      else await context.view.webContents.loadURL(url);
      if (state.error) throw new Error(state.error);
      if (context.capture !== state || context.disposed) throw new Error("该采集任务已取消或被新任务替换");
    } catch (error) {
      const replaced = context.capture !== state || context.disposed || !state.active && !state.error;
      const message = state.error || (replaced ? "该采集任务已取消或被新任务替换"
        : error instanceof XhsNavigationError ? error.message : /ERR_TOO_MANY_REDIRECTS/.test(error?.code || "")
        ? "平台页面反复重定向，采集已停止；请在左侧检查登录或验证状态后重试"
        : /^ERR_[A-Z_]+$/.test(error?.code || "")
          ? `页面加载失败（${error.code}），采集已停止；请检查网络或左侧页面后重试`
          : listening ? "页面加载失败，采集已停止；请检查左侧页面后重试"
            : "网络监听启动失败，采集未开始；请重启软件后重试");
      if (isActiveCaptureRun(context.capture, runId)) stopAutoScroll(context, message, "error");
      throw new Error(message);
    }
    return { ok: true, accountId: context.id, runId, kind, target, active: state.active };
  }

  function publishCapturePayload(context, payload, runId) {
    const state = context.capture;
    if (!isActiveCaptureRun(state, runId)) return 0;
    if (state.openingComments) {
      for (const row of payload.comments) {
        if (row.noteId !== state.noteId) continue;
        if (state.openingComments.size >= state.target) break;
        state.openingComments.set(row.id, row);
      }
      return 0;
    }
    if (context.platform === "xhs" && state.targetUrl && !isXhsCapturePage(context.view.webContents.getURL(), state)) return 0;
    const commentsMode = state.kind === "comments";
    if (context.platform === "douyin") {
      if (!isDouyinCapturePage(context.view.webContents.getURL(), state.noteId)) return 0;
      payload = {
        ...payload,
        notes: (payload.notes || []).filter((row) => row.platform === "douyin" && row.id === state.noteId),
        comments: (payload.comments || []).filter((row) => row.platform === "douyin" && row.noteId === state.noteId),
      };
      if (payload.notes.length) sendToRenderer("collector:capture", { ...payload, comments: [] });
    }
    if (context.platform === "xhs" && commentsMode && state.noteId) {
      payload = { ...payload, comments: payload.comments.filter((row) => row.noteId === state.noteId) };
    }
    const seenKeys = commentsMode ? state.seenComments : state.seen;
    const selected = selectUniqueRowsWithinTarget({
      rows: commentsMode ? payload.comments : payload.notes,
      seenKeys,
      target: state.target,
      keyOf: commentsMode ? (row) => commentIdentity(row, state.noteId) : (row) => row?.id,
    });
    for (const key of selected.keys) seenKeys.add(key);
    const publishedRows = commentsMode ? selectCommentMetricUpdates({
      rows: payload.comments, seenKeys, metrics: state.commentMetrics,
      keyOf: (row) => commentIdentity(row, state.noteId),
    }) : selected.rows;
    if (!publishedRows.length) return 0;
    if (commentsMode) {
      if (selected.rows.length) state.stalls = 0;
      for (const row of selected.rows) {
        if (row?.id) state.seen.add(row.id);
      }
    }

    const boundedPayload = {
      ...payload,
      notes: commentsMode ? [] : selected.rows,
      comments: commentsMode ? publishedRows : [],
    };
    if (!commentsMode) context.covers?.track(selected.rows, state);
    sendToRenderer("collector:capture", boundedPayload);
    sendStatus(context, "collecting", `已采集 ${selected.collected} / ${selected.target}`, {
      collected: selected.collected,
      target: selected.target,
    });
    if (selected.reachedTarget) stopAutoScroll(context, `已达到目标，共采集 ${selected.collected} 条`);
    return selected.rows.length;
  }

  async function readResponseBody(context, requestId, meta) {
    try {
      if (context.disposed || context.view.webContents.isDestroyed() || !isActiveCaptureRun(context.capture, meta?.runId)) return;
      const result = await context.view.webContents.debugger.sendCommand("Network.getResponseBody", { requestId });
      if (context.disposed || context.view.webContents.isDestroyed() || !isActiveCaptureRun(context.capture, meta?.runId)) return;
      if (context.platform === "xhs" && (meta.documentVersion !== context.capture.documentVersion
        || !isXhsResponsePage(context.view.webContents.getURL(), context.capture))) return;
      const body = result.base64Encoded ? Buffer.from(result.body, "base64").toString("utf8") : result.body;
      if (!body || Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) return;
      const json = JSON.parse(body);
      if (context.platform === "xhs" && json?.success === false) {
        stopAutoScroll(context, "小红书拒绝了本次数据请求，采集已停止；请在左侧检查登录、验证或访问限制", "error");
        return;
      }
      if (context.capture.purpose === "direct-message") {
        ingestDirectMessageRows(context, extractMainComments(meta.url, json, context.capture.noteId), meta.runId);
        return;
      }
      if (context.platform === "xhs" && meta.kind === "comments" && isEmptyCommentPage(meta.url, json)) {
        context.capture.emptyCommentPage = true;
      }
      const normalized = context.platform === "douyin"
        ? normalizeDouyinCapture(meta.url, json, meta.noteId, context.capture.seen)
        : normalizeCapture(meta.url, json);
      if (normalized.blocked) { stopAutoScroll(context, normalized.blocked, "error"); return; }
      if (meta.noteId && normalized.comments.length) {
        normalized.comments = normalized.comments.map((comment) => comment.noteId ? comment : { ...comment, noteId: meta.noteId });
      }
      normalized.notes = normalized.notes.map((note) => ({ ...note, accountId: context.id }));
      normalized.comments = normalized.comments.map((comment) => ({ ...comment, accountId: context.id }));
      if (!normalized.notes.length && !normalized.comments.length) return;
      const payload = {
        ...normalized,
        accountId: context.id,
        platform: context.platform,
        runId: meta.runId,
        kind: meta.kind,
        url: context.platform === "douyin" ? `https://www.douyin.com/video/${meta.noteId}` : meta.url,
        pageUrl: context.platform === "douyin" ? `https://www.douyin.com/video/${meta.noteId}` : meta.pageUrl,
        capturedAt: Date.now(),
        source: "network-response",
      };
      publishCapturePayload(context, payload, meta.runId);
    } catch {
      // Cached or redirected responses can lose their body before it is read.
    }
  }

  async function harvestVisibleComments(context, runId) {
    if (context.platform === "douyin") return 0;
    const state = context.capture;
    if (!state.active || state.runId !== runId || state.kind !== "comments" || context.disposed || context.view.webContents.isDestroyed()) return 0;
    const pageUrl = context.view.webContents.getURL();
    if (state.targetUrl && !isXhsCapturePage(pageUrl, state)) return 0;
    if (state.purpose === "direct-message") {
      const result = await context.view.webContents.executeJavaScript(dmPage.collectPageScript());
      if (!isActiveCaptureRun(state, runId) || result?.noteId !== state.noteId) return 0;
      if (result.blocked) { stopAutoScroll(context, result.blocked, "error"); return 0; }
      if (result.authorId) {
        if (state.dmAuthorId && state.dmAuthorId !== result.authorId) state.dmAuthorConflict = true;
        state.dmAuthorId = result.authorId;
      }
      return ingestDirectMessageRows(context, result.rows, runId);
    }
    const rawComments = await context.view.webContents.executeJavaScript(COMMENT_DOM_CAPTURE_SCRIPT);
    const comments = normalizeDomComments(pageUrl, rawComments)
      .map((comment) => ({ ...(comment.noteId ? comment : { ...comment, noteId: state.noteId }), accountId: context.id }))
      .filter((comment) => {
        const fingerprint = [commentIdentity(comment, state.noteId), comment.time, comment.region, comment.likes, comment.replyCount].join("\u0000");
        if (state.domCommentFingerprints.has(fingerprint)) return false;
        state.domCommentFingerprints.add(fingerprint);
        return true;
      });
    if (!comments.length) return 0;
    const payload = { notes: [], comments, accountId: context.id, runId, kind: state.kind, url: pageUrl, pageUrl, capturedAt: Date.now(), source: "rendered-page" };
    return publishCapturePayload(context, payload, runId);
  }

  function ingestDirectMessageRows(context, rows, runId) {
    const state = context.capture;
    if (!isActiveCaptureRun(state, runId) || state.purpose !== "direct-message") return 0;
    const before = state.dmRows.size;
    for (const row of rows || []) {
      if (state.dmRows.size >= state.target) break;
      const key = `${row.userId}\0${row.content}`;
      if (!state.dmRows.has(key)) state.dmRows.set(key, row);
      state.seenComments.add(key);
    }
    sendStatus(context, "collecting", `已采集 ${state.dmRows.size} / ${state.target} 条主评论`, { collected: state.dmRows.size, target: state.target });
    // The author must be verified from the note header before ending at the limit.
    if (state.dmRows.size >= state.target && state.dmAuthorId) stopAutoScroll(context, "已达到 500 条主评论上限");
    return state.dmRows.size - before;
  }

  async function attachNetworkCapture(context) {
    if (context.disposed || context.attachPromise) return context.attachPromise;
    const contents = context.view.webContents;
    context.requestRuns ||= new Map();
    context.attachPromise = (async () => {
    if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
    await contents.debugger.sendCommand("Network.enable", { maxTotalBufferSize: 50 * 1024 * 1024, maxResourceBufferSize: MAX_BODY_BYTES });
    if (!context.debuggerMessageListener) {
      context.debuggerMessageListener = (_event, method, params) => {
      context.covers?.observe(method, params, context.capture);
      if (method === "Network.requestWillBeSent") {
        const state = context.capture;
        const relevant = state.active && state.navigationStarted && state.runId && (context.platform === "douyin"
          ? isDouyinCapturePage(contents.getURL(), state.noteId) && douyinResponseScope(params.request?.url, state.noteId, state.seen)
          : xhsResponseScope(params.request?.url, state, state.seen) && isXhsResponsePage(contents.getURL(), state)
            && (state.kind !== "notes" || !params.documentURL || isXhsCapturePage(params.documentURL, state)));
        if (relevant) context.requestRuns.set(params.requestId, { runId: state.runId, documentVersion: state.documentVersion });
      }
      if (method === "Network.responseReceived") {
        const state = context.capture;
        const request = context.requestRuns.get(params.requestId);
        if (!state.active || !state.runId || request?.runId !== state.runId || request.documentVersion !== state.documentVersion) return;
        if (context.platform === "douyin") {
          if (!douyinResponseScope(params.response?.url, state.noteId, state.seen)
            || !isDouyinCapturePage(contents.getURL(), state.noteId)) return;
          if ([401, 403, 429].includes(params.response?.status)) {
            stopAutoScroll(context, "抖音限制了当前访问，请在左侧检查登录或验证后稍后重试");
            return;
          }
        } else {
          if (!isCollectableApi(params.response?.url) || !xhsResponseScope(params.response?.url, state, state.seen)
            || !isXhsResponsePage(contents.getURL(), state)) return;
          if ([401, 403, 429].includes(params.response?.status)) {
            stopAutoScroll(context, "小红书限制了本次数据请求，采集已停止；请在左侧检查登录、验证或访问限制", "error");
            return;
          }
        }
        context.pendingResponses.set(params.requestId, {
          url: params.response.url,
          mimeType: params.response.mimeType || "",
          pageUrl: contents.getURL(),
          runId: state.runId,
          documentVersion: state.documentVersion,
          kind: state.kind,
          noteId: state.noteId,
        });
      }
      if (method === "Network.loadingFinished") {
        context.requestRuns.delete(params.requestId);
        const meta = context.pendingResponses.get(params.requestId);
        if (!meta) return;
        context.pendingResponses.delete(params.requestId);
        readResponseBody(context, params.requestId, meta);
      }
      if (method === "Network.loadingFailed") {
        context.requestRuns.delete(params.requestId);
        context.pendingResponses.delete(params.requestId);
      }
      };
      contents.debugger.on("message", context.debuggerMessageListener);
    }
    })().finally(() => { context.attachPromise = null; });
    return context.attachPromise;
  }

  function scheduleDebuggerRecovery(context) {
    if (context.disposed || context.debuggerRecoveryTimer) return;
    context.debuggerRecoveryTimer = setTimeout(() => {
      context.debuggerRecoveryTimer = undefined;
      attachNetworkCapture(context).catch((error) => sendStatus(context, "error", `网络监听恢复失败：${error.message}`));
    }, 1000);
  }

  return { startTask, stopAutoScroll, scrollOneStep, startAutoScroll, publishCapturePayload, readResponseBody, attachNetworkCapture, scheduleDebuggerRecovery };
}

module.exports = { createCaptureEngine, makeCaptureState, captureCount };
