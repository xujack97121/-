const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const data = require("./creator-data.cjs");
const { openXhsSearch, isSearchTransition, SearchNavigationError } = require("../platform/xhs-search.cjs");
const page = require("./creator-page.cjs");
const { openConversationScript } = require("../operations/direct-message-page.cjs");

const BODY_LIMIT = 2 * 1024 * 1024;
const CANCELLED = Symbol("creator-task-cancelled");
class PageTimeoutError extends Error {}

function createCreatorDiscovery({
  requireContext, createSearchWorker, createProfilePane, publishAccount = () => {}, onProgress = () => {},
  pollIntervalMs = 400, searchTimeoutMs = 45000, navigationTimeoutMs = 20000,
  conversationTimeoutMs = 12000, initialWaitMs = 6000, scrollIntervalMs = 2200, maxScrolls = 24,
  maxCandidates = 120,
}) {
  const states = new Map();
  const workers = new Map();
  const profileWindows = new Map();
  const foregroundRuns = new Map();
  const foregroundJobs = new Map();
  const notifyAccount = (context) => { try { publishAccount(context); } catch { /* UI notification cannot retain an operation lock. */ } };
  const checkedContext = (accountId) => {
    const context = requireContext(accountId);
    if (context.platform !== "xhs") throw new Error("找达人目前仅支持小红书账号");
    if (context.disposed || !context.view?.webContents || context.view.webContents.isDestroyed()) throw new Error("账号页面已关闭，请重新打开账号");
    return context;
  };
  const state = (accountId) => {
    if (!states.has(accountId)) states.set(accountId, {
      accountId, runId: "", revision: 0, phase: "idle", active: false, keyword: "",
      minFollowers: null, maxFollowers: null, limit: 30, creators: new Map(), scanned: 0, message: "",
    });
    return states.get(accountId);
  };
  const snapshot = (accountId) => {
    const current = state(accountId);
    return {
      accountId, runId: current.runId, revision: current.revision, phase: current.phase, active: current.active,
      keyword: current.keyword, minFollowers: current.minFollowers, maxFollowers: current.maxFollowers, limit: current.limit,
      scanned: current.scanned, matched: current.creators.size,
      creators: structuredClone([...current.creators.values()]), message: current.message,
    };
  };
  const publish = (current) => {
    current.revision += 1;
    try { onProgress(snapshot(current.accountId)); } catch { /* Preserve task lifecycle when the renderer closes. */ }
  };
  const ownsRun = (run) => (run.foreground
      ? foregroundRuns.get(run.accountId) === run && run.context.foregroundOperation === run.operation
      : states.get(run.accountId) === run.state && run.state.run === run && run.context.operation === run.operation);
  const alive = (run) => ownsRun(run) && !run.cancelled && !run.context.disposed && !run.contents.isDestroyed();
  const check = (run) => { if (!alive(run)) throw CANCELLED; };
  const step = async (run, promise, timeoutMs = navigationTimeoutMs, timeoutMessage = "页面响应超时，请检查账号页面后重试") => {
    check(run);
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve(promise),
        run.cancelPromise.then(() => { throw CANCELLED; }),
        new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new PageTimeoutError(timeoutMessage)), timeoutMs); }),
      ]);
      check(run);
      return result;
    } finally { clearTimeout(timer); }
  };
  const delay = async (run, milliseconds = pollIntervalMs) => {
    let timer;
    try {
      await Promise.race([
        new Promise((resolve) => { timer = setTimeout(resolve, milliseconds); }),
        run.cancelPromise,
      ]);
      check(run);
    } finally { clearTimeout(timer); }
  };
  const lock = (context, kind) => {
    if (context.capture?.active || context.capture?.pendingStartRunId || context.operation?.active
      || context.foregroundOperation?.active) throw new Error("该账号正在采集或执行其他操作，请先停止当前任务");
    const operation = { active: true, kind, target: "background", runId: randomUUID(), startedAt: Date.now() };
    context.operation = operation;
    notifyAccount(context);
    return operation;
  };
  const lockForeground = (context, kind) => {
    if (context.capture?.active || context.capture?.pendingStartRunId || context.foregroundOperation?.active
      || context.operation?.active && context.operation.kind !== "creator-search") {
      throw new Error("该账号正在采集或执行其他操作，请稍后重试");
    }
    const operation = { active: true, kind, target: "foreground", runId: randomUUID(), startedAt: Date.now() };
    context.foregroundOperation = operation;
    notifyAccount(context);
    return operation;
  };
  const unlock = (run) => {
    const { context } = run;
    const key = run.foreground ? "foregroundOperation" : "operation";
    if (context[key] !== run.operation) return;
    context[key] = { active: false, kind: "", runId: "", startedAt: 0 };
    if (!context.disposed) notifyAccount(context);
  };
  const makeRun = (current, context, operation, contents, foreground = false) => {
    let cancel;
    const run = {
      accountId: context.id, state: current, context, contents, foreground,
      operation, cancelled: false, cancelPromise: new Promise((resolve) => { cancel = resolve; }),
      cleanup: [], requests: new Map(), responses: new Map(), pendingBodies: new Set(),
      mainFrameId: "", documentLoaderId: "", documentRequestId: "",
    };
    run.cancel = () => { run.cancelled = true; run.searchNavigation?.abort(); cancel(); };
    return run;
  };
  const getWorker = (context) => {
    const existing = workers.get(context.id);
    if (existing?.context === context && !existing.timedOut && existing.host.canReuse?.() !== false
      && !existing.host.isDestroyed() && !existing.host.contents.isDestroyed()) return existing.host;
    if (existing) { existing.host.close(); workers.delete(context.id); }
    if (typeof createSearchWorker !== "function") throw new Error("后台搜索页面尚未配置");
    const host = createSearchWorker(context);
    if (!context.session || !host?.contents || host.contents === context.view.webContents || host.contents.session !== context.session
      || typeof host.show !== "function" || typeof host.close !== "function" || typeof host.isDestroyed !== "function") {
      host?.close?.();
      throw new Error("后台搜索页面必须使用该账号的独立浏览会话");
    }
    workers.set(context.id, { context, host });
    return host;
  };
  const awaitProfile = async (run, userId, previousUrl) => {
    const until = Date.now() + Math.min(3500, navigationTimeoutMs);
    while (true) {
      check(run);
      const url = run.contents.getURL();
      if (data.profileId(url) === userId) return;
      let path = "";
      try {
        const location = new URL(url);
        if (["xiaohongshu.com", "www.xiaohongshu.com"].includes(location.hostname)) path = location.pathname;
      } catch {}
      if (/login|captcha|verify|challenge|security/i.test(path)) throw new Error("小红书要求登录或验证，请在打开的页面中确认后再试。");
      const transient = url === previousUrl || !url || url === "about:blank" || ["/", "/explore"].includes(path);
      if (!transient || Date.now() >= until) {
        if (data.profileId(url)) throw new Error("页面不是这位达人的主页，未继续操作。");
        if (["/", "/explore"].includes(path)) throw new Error("小红书停在推荐页，没有打开这位达人。请从搜索结果中的作者昵称进入主页。");
        throw new Error("未到达目标主页，请检查当前窗口的小红书提示。");
      }
      await delay(run, Math.min(120, pollIntervalMs));
    }
  };
  const navigate = async (run) => {
    check(run);
    const { keyword, minFollowers, maxFollowers } = run.state;
    const url = data.searchUrl(keyword, minFollowers !== null || maxFollowers !== null);
    run.searchNavigation = new AbortController();
    try {
      await openXhsSearch(run.contents, url, { creatorSearch: true, signal: run.searchNavigation.signal, timeoutMs: navigationTimeoutMs });
      check(run);
    } catch (error) {
      check(run);
      if (error instanceof SearchNavigationError) throw error;
      if (error.code === "ERR_TOO_MANY_REDIRECTS") throw new Error("达人搜索页面反复重定向，请检查任务页面后重试");
      throw new Error("达人搜索页面加载失败，请检查网络或任务页面后重试");
    } finally { run.searchNavigation = null; }
  };
  const checkSearchPage = (run) => {
    check(run);
    if (!run.searchFrame || run.searchFrame !== run.contents.mainFrame || run.searchFrame.detached
      || !matchesRunPage(run, run.contents.getURL())) {
      throw new Error("后台任务页面已变化，已停止使用旧页面内容");
    }
  };
  const runPageScript = async (run, script, stage) => {
    checkSearchPage(run);
    const current = run.state;
    const previousMessage = current.message;
    const slow = setTimeout(() => {
      if (!alive(run)) return;
      current.message = "正在" + stage + "，等待页面响应…";
      publish(current);
    }, 3000);
    try {
      // Keep one operation in flight. Reissuing a slow scroll could skip a page.
      const remaining = Math.min(navigationTimeoutMs, run.deadline - Date.now());
      const result = await step(run, run.searchFrame.executeJavaScript(script), remaining,
        stage + "超时，请点击「检查任务页面」查看后重试");
      checkSearchPage(run);
      if (current.message !== previousMessage) {
        current.message = previousMessage;
        publish(current);
      }
      return result;
    } finally { clearTimeout(slow); }
  };
  const ingest = (run, rows) => {
    if (!alive(run) || !rows.length) return;
    const current = run.state;
    for (const row of rows) {
      const creator = data.normalizeCreator(row);
      if (!creator || run.results.size >= maxCandidates && !run.results.has(creator.userId)) continue;
      const previous = run.results.get(creator.userId);
      run.results.set(creator.userId, data.mergeCreator(previous, creator));
    }
    const creators = new Map(current.creators);
    for (const userId of creators.keys()) {
      const creator = run.results.get(userId);
      if (data.matchesFollowers(creator, current)) creators.set(userId, creator);
      else creators.delete(userId);
    }
    for (const [userId, creator] of run.results) {
      if (creators.size >= current.limit) break;
      if (data.matchesFollowers(creator, current)) creators.set(userId, creator);
    }
    if (current.scanned === run.results.size && isDeepStrictEqual(current.creators, creators)) return;
    current.creators = creators;
    current.scanned = run.results.size;
    publish(current);
  };
  const matchesRunPage = (run, url) => data.isCreatorSearchPage(url, run.state.keyword);
  const failRun = (run, message) => {
    if (!ownsRun(run) || run.cancelled) return;
    run.failure = message;
    run.cancel();
  };
  const onNetworkMessage = (run, method, params) => {
    if (!alive(run)) return;
    if (method === "Network.requestWillBeSent") {
      if (params.type === "Document" && params.frameId === run.mainFrameId) {
        const searchDocument = matchesRunPage(run, params.request?.url);
        if (run.searchNavigation && (searchDocument || isSearchTransition(params.request?.url))) {
          if (params.loaderId !== run.documentLoaderId) {
            run.requests.clear();
            run.responses.clear();
          }
          run.documentLoaderId = params.loaderId || "";
          run.documentRequestId = params.requestId;
        }
        return;
      }
      if (!run.documentLoaderId || params.frameId !== run.mainFrameId || params.loaderId !== run.documentLoaderId
        || !data.isCreatorSearchPage(params.documentURL, run.state.keyword)
        || !data.isCreatorSearchRequest(params.request, run.state.keyword)) return;
      run.requests.set(params.requestId, { url: params.request.url, loaderId: run.documentLoaderId });
    }
    if (method === "Network.responseReceived") {
      if (params.type === "Document" && params.frameId === run.mainFrameId
        && params.loaderId === run.documentLoaderId && params.requestId === run.documentRequestId
        && matchesRunPage(run, params.response?.url)
        && [401, 403, 429].includes(params.response?.status)) {
        failRun(run, "平台限制了后台任务访问，已暂停搜索，请检查任务页面中的登录、验证或访问限制后重试");
        return;
      }
      const request = run.requests.get(params.requestId);
      if (!request || request.loaderId !== run.documentLoaderId || params.loaderId !== request.loaderId
        || params.frameId !== run.mainFrameId || !data.isCreatorSearchPage(run.contents.getURL(), run.state.keyword)
        || params.response?.url !== request.url) return;
      if ([401, 403, 429].includes(params.response.status)) {
        failRun(run, "平台限制了达人搜索，请在账号页面检查登录、验证或访问限制后重试");
        return;
      }
      if (params.response.status < 200 || params.response.status >= 300
        || !/json/i.test(params.response.mimeType || "") || params.response.encodedDataLength > BODY_LIMIT) return;
      run.responses.set(params.requestId, request);
    }
    if (method === "Network.loadingFinished") {
      run.requests.delete(params.requestId);
      const request = run.responses.get(params.requestId);
      run.responses.delete(params.requestId);
      if (!request || params.encodedDataLength > BODY_LIMIT) return;
      const pending = (async () => {
        const result = await step(run, run.contents.debugger.sendCommand("Network.getResponseBody", { requestId: params.requestId }), 5000);
        if (request.loaderId !== run.documentLoaderId
          || !data.isCreatorSearchPage(run.contents.getURL(), run.state.keyword)) return;
        if (typeof result.body !== "string" || result.body.length > BODY_LIMIT * 1.4) return;
        const body = result.base64Encoded ? Buffer.from(result.body, "base64").toString("utf8") : result.body;
        if (Buffer.byteLength(body, "utf8") > BODY_LIMIT) return;
        let json;
        try { json = JSON.parse(body); } catch { return; }
        if (json?.success === false || json?.code && Number(json.code) !== 0 && Number(json.code) !== 200) {
          failRun(run, "平台未返回可用的达人搜索结果，请在账号页面检查访问提示后重试");
          return;
        }
        ingest(run, data.extractSearchCandidates(json, request.url));
      })().catch((error) => {
        if (error !== CANCELLED && alive(run)) run.networkError = true;
      }).finally(() => run.pendingBodies.delete(pending));
      run.pendingBodies.add(pending);
    }
    if (method === "Network.loadingFailed") {
      run.requests.delete(params.requestId);
      run.responses.delete(params.requestId);
    }
  };
  const listen = (run) => {
    const network = (_event, method, params) => onNetworkMessage(run, method, params || {});
    run.contents.debugger.on("message", network);
    run.cleanup.push(() => run.contents.debugger.removeListener("message", network));
    const navigated = (event, legacyUrl, legacyMainFrame = true) => {
      if ((event?.isMainFrame ?? legacyMainFrame) === false || !alive(run)) return;
      const url = event?.url ?? legacyUrl ?? run.contents.getURL();
      if (!run.searchFrame) return;
      if (!matchesRunPage(run, url) && !matchesRunPage(run, run.contents.getURL())) {
        failRun(run, "后台任务页已离开本次达人搜索页面，搜索已暂停");
      }
    };
    const documentNavigated = (event, url) => {
      if (!run.searchFrame || !alive(run)) return;
      const destination = event?.url ?? url;
      if (!destination || destination === run.contents.getURL()) failRun(run, "后台页面已重新导航，已停止使用旧页面内容");
    };
    run.contents.on("did-navigate", documentNavigated);
    run.contents.on("did-navigate-in-page", navigated);
    run.cleanup.push(() => run.contents.removeListener("did-navigate", documentNavigated));
    run.cleanup.push(() => run.contents.removeListener("did-navigate-in-page", navigated));
    const detached = () => failRun(run, "页面监听已断开，已保留当前达人结果，请重新搜索");
    run.contents.debugger.on("detach", detached);
    run.cleanup.push(() => run.contents.debugger.removeListener("detach", detached));
    const destroyed = () => failRun(run, "后台任务页面已关闭，已保留当前达人结果，请重新搜索");
    run.contents.on("destroyed", destroyed);
    run.contents.on("render-process-gone", destroyed);
    run.cleanup.push(() => run.contents.removeListener("destroyed", destroyed));
    run.cleanup.push(() => run.contents.removeListener("render-process-gone", destroyed));
  };
  const cleanup = (run) => {
    for (const remove of run.cleanup.splice(0)) { try { remove(); } catch { /* Host may already be disposed. */ } }
    run.requests.clear();
    run.responses.clear();
    unlock(run);
  };
  async function runSearch(run) {
    const current = run.state;
    try {
      listen(run);
      run.worker.hide?.();
      await step(run, run.worker.ready, navigationTimeoutMs, "达人任务页启动超时，请重新查找");
      run.contents.setBackgroundThrottling(false);
      if (!run.contents.debugger.isAttached()) run.contents.debugger.attach("1.3");
      await step(run, run.contents.debugger.sendCommand("Network.enable", {
        maxTotalBufferSize: 8 * BODY_LIMIT, maxResourceBufferSize: BODY_LIMIT,
      }), navigationTimeoutMs, "达人搜索监听启动超时，请重新查找");
      const tree = await step(run, run.contents.debugger.sendCommand("Page.getFrameTree"), navigationTimeoutMs,
        "识别达人任务页超时，请重新查找");
      run.mainFrameId = tree?.frameTree?.frame?.id;
      if (!run.mainFrameId) throw new Error("未能识别达人任务页，请重新查找");
      run.workerReady = true;
      await navigate(run);
      // Pin the committed Electron frame. Navigation events invalidate it even on a same-URL reload.
      run.searchFrame = run.contents.mainFrame;
      const readScript = page.readCreatorSearchScript({ keyword: current.keyword });
      const scrollScript = page.scrollCreatorSearchScript({ keyword: current.keyword });
      let stalls = 0;
      let scrolls = 0;
      let lastScrollAt = 0;
      const startedAt = Date.now();
      run.deadline = startedAt + searchTimeoutMs;
      let previousSize = -1;
      while (Date.now() < run.deadline) {
        const visible = await runPageScript(run, readScript, "读取达人结果");
        if (!visible?.pageMatches) throw new Error("搜索页面已变化，请重新搜索");
        if (visible.blocked) throw new Error(visible.blocked);
        ingest(run, Array.isArray(visible.rows) ? visible.rows : []);
        const waiting = run.requests.size || run.responses.size || run.pendingBodies.size;
        if (current.creators.size >= current.limit || (current.scanned >= maxCandidates && !waiting) || Date.now() >= run.deadline) break;
        const changed = current.scanned !== previousSize;
        previousSize = current.scanned;
        stalls = changed || waiting ? 0 : stalls + 1;
        if (!waiting && Date.now() - startedAt >= initialWaitMs
          && (visible.empty || stalls >= 7 || scrolls >= maxScrolls && stalls >= 3)) break;
        if (current.scanned < maxCandidates && scrolls < maxScrolls && Date.now() - lastScrollAt >= scrollIntervalMs) {
          await runPageScript(run, scrollScript, "加载下一批达人");
          scrolls += 1;
          lastScrollAt = Date.now();
        }
        await delay(run, Math.min(pollIntervalMs, run.deadline - Date.now()));
      }
      check(run);
      current.phase = "completed";
      if (!current.scanned) current.message = "未读到搜索结果，请检查账号页面或更换关键词";
      else if (!current.creators.size && [...run.results.values()].every((creator) => creator.followers === null)) {
        current.message = "搜索页未显示粉丝量，可将粉丝量改为「不限」后重试";
      } else current.message = current.creators.size >= current.limit ? "已达到展示上限" : "查找完成";
    } catch (error) {
      current.phase = error === CANCELLED && !run.failure ? "stopped" : "paused";
      if (error instanceof PageTimeoutError) {
        const worker = workers.get(run.accountId);
        if (worker?.host === run.worker) worker.timedOut = true;
        if (!run.workerReady) current.phase = "error";
      }
      current.message = run.failure || (error === CANCELLED ? "已停止查找" : error.message || "达人搜索失败，请重试");
    } finally {
      if (!run.failure && !run.cancelled && !run.contents.isDestroyed() && run.contents.isLoading()) {
        try { run.contents.stop(); } catch { /* Only the task worker is stopped here. */ }
      }
      if (!run.contents.isDestroyed()) {
        try { run.contents.setBackgroundThrottling(true); } catch { /* Worker may have crashed during cleanup. */ }
      }
      cleanup(run);
      if (!run.workerReady) {
        const worker = workers.get(run.accountId);
        if (worker?.host === run.worker) {
          workers.delete(run.accountId);
          try { worker.host.close(); } catch { /* Initialization failure must still release the task lock. */ }
        }
      }
      if (states.get(run.accountId) === current && current.run === run) {
        current.active = false;
        current.run = null;
        publish(current);
      }
    }
  }
  async function search(accountId, input) {
    const settings = data.validateSearch(input);
    const context = checkedContext(accountId);
    const current = state(accountId);
    if (current.active) throw new Error("该账号正在查找达人，请先停止当前搜索");
    const operation = lock(context, "creator-search");
    let worker;
    try { worker = getWorker(context); } catch (error) {
      unlock({ context, operation, foreground: false });
      throw error;
    }
    Object.assign(current, settings, {
      runId: operation.runId, phase: "searching", active: true, creators: new Map(), scanned: 0,
      message: `正在搜索「${settings.keyword}」`,
    });
    const run = makeRun(current, context, operation, worker.contents);
    run.worker = worker;
    run.results = new Map();
    current.run = run;
    publish(current);
    current.job = runSearch(run);
    return snapshot(accountId);
  }
  function stop(accountId) {
    const current = state(accountId);
    const run = current.run;
    if (run && current.active) {
      run.cancel();
      if (!run.contents.isDestroyed() && run.contents.isLoading()) {
        try { run.contents.stop(); } catch { /* Closing page is already cancelled. */ }
      }
      current.message = "正在停止达人搜索";
      publish(current);
    }
    return snapshot(accountId);
  }
  function foregroundAction(accountId, input, kind, action) {
    const creator = data.validateCreator(input);
    const context = checkedContext(accountId);
    const operation = lockForeground(context, kind);
    let host;
    try {
      if (createProfilePane) {
        const worker = workers.get(accountId);
        host = profileWindows.get(accountId);
        if (!host || host.isDestroyed()) {
          host?.close();
          host = createProfilePane(context);
          if (host.contents.session !== context.session || host.contents === context.view.webContents || host.contents === worker?.host.contents) {
            throw new Error("达人面板未使用当前账号的独立页面");
          }
          profileWindows.set(accountId, host);
        }
        host.show();
      }
    } catch (error) { unlock({ context, operation, foreground: true }); throw error; }
    const run = makeRun(null, context, operation, host?.contents || context.view.webContents, true);
    foregroundRuns.set(accountId, run);
    const destroyed = () => failRun(run, "账号页面已关闭");
    run.contents.on("destroyed", destroyed);
    run.contents.on("render-process-gone", destroyed);
    run.cleanup.push(() => run.contents.removeListener("destroyed", destroyed));
    run.cleanup.push(() => run.contents.removeListener("render-process-gone", destroyed));
    const job = (async () => {
      let completed = false;
      try {
        if (host) await step(run, host.ready);
        const result = await action(run, creator, Boolean(host));
        completed = true;
        return host ? { ...result, target: "pane" } : result;
      } catch (error) {
        throw new Error(error === CANCELLED ? "前台打开操作已取消" : error.message || "打开达人页面失败");
      } finally {
        if (!completed && !run.contents.isDestroyed() && run.contents.isLoading()) {
          try { run.contents.stop(); } catch { /* Account teardown may already be underway. */ }
        }
        cleanup(run);
        if (foregroundRuns.get(accountId) === run) foregroundRuns.delete(accountId);
      }
    })();
    foregroundJobs.set(accountId, job);
    const finished = () => { if (foregroundJobs.get(accountId) === job) foregroundJobs.delete(accountId); };
    job.then(finished, finished);
    return job;
  }
  const visitProfile = async (run, creator, reuse = false) => {
    const match = states.get(run.accountId)?.creators.get(creator.userId);
    const destination = match && (new URL(match.profileUrl).searchParams.has("xsec_token") || !new URL(creator.profileUrl).searchParams.has("xsec_token"))
      ? data.validateCreator(match).profileUrl : creator.profileUrl;
    const previousUrl = run.contents.getURL();
    if (!reuse || data.profileId(previousUrl) !== creator.userId) await step(run, run.contents.loadURL(destination));
    await awaitProfile(run, creator.userId, previousUrl);
  };
  async function openProfile(accountId, input) {
    return foregroundAction(accountId, input, "creator-profile", async (run, creator, alreadyOnTarget) => {
      await visitProfile(run, creator, alreadyOnTarget);
      return { status: "opened", ...creator, url: run.contents.getURL() };
    });
  }
  async function openConversation(accountId, input) {
    return foregroundAction(accountId, input, "creator-conversation", async (run, creator) => {
        await visitProfile(run, creator);
        const until = Date.now() + conversationTimeoutMs;
        let clicked = false;
        let unavailable = "";
        while (Date.now() < until) {
          check(run);
          if (!clicked) {
            if (data.profileId(run.contents.getURL()) !== creator.userId) throw new Error("达人主页身份已变化，未打开私信");
            const opened = await step(run, run.contents.executeJavaScript(openConversationScript({ userId: creator.userId, manualOpen: true }), true), 5000);
            if (opened?.status === "paused") throw new Error(opened.reason || "私信入口不可用");
            if (opened?.status === "skipped") unavailable = opened.reason || "";
            clicked = opened?.status === "opened";
          }
          if (clicked) {
            const confirmed = await step(run, run.contents.executeJavaScript(page.confirmConversationScript({ userId: creator.userId })), 5000);
            if (confirmed?.status === "opened" && confirmed.userId === creator.userId) return { status: "opened", ...creator, url: run.contents.getURL() };
            if (confirmed?.status === "paused") throw new Error(confirmed.reason || "私信入口不可用");
          }
          await delay(run, Math.min(250, pollIntervalMs));
        }
        throw new Error(clicked ? "未能确认该达人的私信会话，请在账号页面检查私信权限" : unavailable || "该达人没有可用的私信入口，请在账号页面检查");
    });
  }
  async function openTaskPage(accountId) {
    const context = checkedContext(accountId);
    const worker = workers.get(accountId);
    if (worker?.context !== context || worker.host.isDestroyed() || worker.host.contents.isDestroyed()) {
      throw new Error("尚无可检查的后台任务页面，请先开始一次搜索");
    }
    worker.host.show();
    return { status: "opened", url: worker.host.contents.getURL() };
  }
  async function dispose(accountId) {
    const current = states.get(accountId);
    const backgroundRun = current?.run;
    const backgroundJob = current?.job;
    const foreground = foregroundRuns.get(accountId);
    const foregroundJob = foregroundJobs.get(accountId);
    const worker = workers.get(accountId);
    if (current) stop(accountId);
    foreground?.cancel();
    await Promise.all([backgroundJob?.catch(() => {}), foregroundJob?.catch(() => {})]);
    if (current && states.get(accountId) === current && (!current.run || current.run === backgroundRun)) states.delete(accountId);
    if (foregroundRuns.get(accountId) === foreground) foregroundRuns.delete(accountId);
    if (foregroundJobs.get(accountId) === foregroundJob) foregroundJobs.delete(accountId);
    if (worker && workers.get(accountId) === worker) {
      workers.delete(accountId);
      worker.host.close();
    }
    profileWindows.get(accountId)?.close();
    profileWindows.delete(accountId);
  }
  return {
    search, stop, getState: snapshot, openProfile, openConversation, openTaskPage, dispose,
    waitForIdle: (accountId) => states.get(accountId)?.job || Promise.resolve(),
  };
}

module.exports = { createCreatorDiscovery };
