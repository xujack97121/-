const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const data = require("../../backend/creators/creator-data.cjs");
const { createCreatorDiscovery } = require("../../backend/creators/creator-discovery.cjs");

const USER_A = "65a200000000000000000003";
const USER_B = "65a200000000000000000004";
const USER_C = "65a200000000000000000005";
const ORIGIN = "https://www.xiaohongshu.com";
const API = `${ORIGIN}/api/sns/web/v1/search/usersearch`;
const NOTES_API = `${ORIGIN}/api/sns/web/v1/search/notes`;
const NOTE_A = "65b200000000000000000001";
const row = (userId, fans, extra = {}) => ({ user_info: { user_id: userId, nickname: `公开用户${userId.slice(-1)}` }, fans, ...extra });
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

function fixture(options = {}) {
  const events = [];
  const accountEvents = [];
  const scripts = [];
  const requests = [];
  const contents = new EventEmitter();
  const foregroundContents = new EventEmitter();
  const debuggerApi = new EventEmitter();
  const bodies = new Map();
  let bodyCount = 0;
  let url = `${ORIGIN}/`;
  let loading = false;
  let destroyed = false;
  let attached = true;
  let loader = "";
  let foregroundUrl = `${ORIGIN}/`;
  let foregroundLoading = false;
  let foregroundDestroyed = false;
  let workerCreations = 0;
  debuggerApi.isAttached = () => attached;
  debuggerApi.attach = () => { attached = true; };
  debuggerApi.sendCommand = async (command, params = {}) => {
    requests.push({ command, params });
    if (command === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame", loaderId: loader } } };
    if (command === "Network.getResponseBody") {
      if (options.body) return options.body(params.requestId, bodies);
      return { body: JSON.stringify(bodies.get(params.requestId)), base64Encoded: false };
    }
    return {};
  };
  contents.debugger = debuggerApi;
  contents.isDestroyed = () => destroyed;
  contents.getURL = () => url;
  contents.isLoading = () => loading;
  contents.setBackgroundThrottling = (value) => {
    events.push({ throttle: value });
    if (options.throttleError && !value) throw new Error("throttle failure");
  };
  contents.stop = () => { loading = false; events.push({ stopped: true }); };
  contents.loadURL = async (nextUrl) => {
    loading = true;
    url = nextUrl;
    loader = `loader-${events.length}`;
    events.push({ navigation: nextUrl });
    debuggerApi.emit("message", {}, "Network.requestWillBeSent", {
      type: "Document", frameId: "main-frame", loaderId: loader,
      documentURL: nextUrl, requestId: `document-${loader}`, request: { url: nextUrl },
    });
    if (options.load) await options.load(nextUrl, api);
    loading = false;
    contents.emit("did-navigate", {}, nextUrl);
  };
  contents.executeJavaScript = async (script) => {
    scripts.push(script);
    if (options.execute) return options.execute(script, api);
    if (script.includes("function readCreatorSearch(")) return { pageMatches: true, rows: options.rows || [], empty: true };
    if (script.includes("function scrollCreatorSearch(")) return { moved: false, atBottom: true };
    if (script.includes("function confirmConversation(")) return { status: "opened", userId: USER_A };
    if (script.includes("function openConversation(")) return { status: "opened" };
    throw new Error("Unexpected page script");
  };
  contents.mainFrame = { executeJavaScript: contents.executeJavaScript };
  foregroundContents.isDestroyed = () => foregroundDestroyed;
  foregroundContents.getURL = () => foregroundUrl;
  foregroundContents.isLoading = () => foregroundLoading;
  foregroundContents.stop = () => { foregroundLoading = false; events.push({ foregroundStopped: true }); };
  foregroundContents.setBackgroundThrottling = (value) => events.push({ foregroundThrottle: value });
  foregroundContents.loadURL = async (nextUrl) => {
    foregroundLoading = true;
    foregroundUrl = nextUrl;
    events.push({ foregroundNavigation: nextUrl });
    const load = options.foregroundLoad || (api.service.getState(context.id).phase === "idle" ? options.load : null);
    if (load) await load(nextUrl, { ...api, contents: foregroundContents, setUrl: (value) => { foregroundUrl = value; } });
    foregroundLoading = false;
    foregroundContents.emit("did-navigate", {}, nextUrl);
  };
  foregroundContents.executeJavaScript = (script) => contents.executeJavaScript(script);
  const context = {
    id: "account-a", platform: "xhs", disposed: false, session: {},
    capture: { active: false }, operation: { active: false }, foregroundOperation: { active: false },
    view: { webContents: foregroundContents },
  };
  contents.session = context.session;
  foregroundContents.session = context.session;
  const api = {
    contents, foregroundContents, debuggerApi, context, events, accountEvents, scripts, requests, bodies,
    get loader() { return loader; },
    get workerCreations() { return workerCreations; },
    setUrl(value) { url = value; },
    setDestroyed(value) { destroyed = value; },
    setForegroundDestroyed(value) { foregroundDestroyed = value; },
    request(request, overrides = {}) {
      const requestId = overrides.requestId || `users-${++bodyCount}`;
      debuggerApi.emit("message", {}, "Network.requestWillBeSent", {
        type: "Fetch", frameId: "main-frame", loaderId: loader,
        documentURL: url, requestId, request, ...overrides,
      });
      return requestId;
    },
    respond(requestId, body, overrides = {}) {
      bodies.set(requestId, body);
      debuggerApi.emit("message", {}, "Network.responseReceived", {
        requestId, frameId: "main-frame", loaderId: loader,
        response: { url: `${API}?keyword=${encodeURIComponent("美妆")}`, status: 200, mimeType: "application/json" }, ...overrides,
      });
      debuggerApi.emit("message", {}, "Network.loadingFinished", { requestId, encodedDataLength: 500 });
    },
    service: null,
  };
  api.service = createCreatorDiscovery({
    requireContext: (id) => {
      if (id !== context.id) throw new Error("No such account");
      return context;
    },
    createSearchWorker: (receivedContext) => {
      workerCreations += 1;
      assert.equal(receivedContext, context);
      if (options.factoryError) throw new Error("factory failed");
      destroyed = false;
      return {
        contents, ready: typeof options.workerReady === "function" ? options.workerReady() : options.workerReady || Promise.resolve(), isDestroyed: () => destroyed,
        show: () => events.push({ workerShown: true }),
        hide: () => events.push({ workerHidden: true }),
        close: () => { destroyed = true; events.push({ workerClosed: true }); contents.emit("destroyed"); },
      };
    },
    publishAccount: () => accountEvents.push({ ...context.operation }),
    onProgress: (state) => events.push({ progress: state }),
    pollIntervalMs: 2, searchTimeoutMs: 1500, initialWaitMs: 0,
    navigationTimeoutMs: 1000, conversationTimeoutMs: 50, scrollIntervalMs: 0, maxScrolls: 4,
    ...options.serviceOptions,
  });
  return api;
}

test("粉丝数严格解析公开数字、万亿与未知值，不将缺失值视为零", () => {
  for (const [value, expected] of [
    [0, 0], [1234, 1234], ["1,234", 1234], ["1.2万", 12000], ["粉丝 2.5亿", 250000000],
    ["3千粉丝", 3000], ["1.6w", 16000], ["2.3K", 2300], ["1.5m", 1500000],
    ["约 12.5 万+", 125000], ["粉丝数：0", 0],
  ]) assert.equal(data.parseFollowers(value), expected, String(value));
  for (const value of [null, undefined, "", "未知", "粉丝", "12位", "1.2万+关注30", -1, 1.1, Infinity, true, {}, "9e99", "99999999999999999999"]) {
    assert.equal(data.parseFollowers(value), null, String(value));
  }
});

test("搜索参数规范化、整数边界与未知粉丝过滤", () => {
  assert.deepEqual(data.validateSearch({ keyword: "  美妆  ", minFollowers: "0", maxFollowers: "999", limit: 20 }), {
    keyword: "美妆", minFollowers: 0, maxFollowers: 999, limit: 20,
  });
  assert.equal(data.validateSearch({ keyword: "ＡＩ" }).keyword, "AI");
  assert.equal(data.isCreatorSearchRequest({ url: `${API}?keyword=${encodeURIComponent("ＡＩ")}` }, "AI"), true);
  for (const input of [
    {}, { keyword: "" }, { keyword: "a".repeat(81) }, { keyword: "a\nb" }, { keyword: "a\u200bb" },
    { keyword: "美妆", minFollowers: true }, { keyword: "美妆", minFollowers: -1 },
    { keyword: "美妆", minFollowers: "1.5" }, { keyword: "美妆", minFollowers: 2, maxFollowers: 1 },
    { keyword: "美妆", limit: 101 }, { keyword: "美妆", limit: true },
  ]) assert.throws(() => data.validateSearch(input));
  assert.equal(data.matchesFollowers({ followers: null }, { minFollowers: null, maxFollowers: null }), true);
  assert.equal(data.matchesFollowers({ followers: null }, { minFollowers: 0, maxFollowers: null }), false);
  assert.equal(data.matchesFollowers({ followers: 1000 }, { minFollowers: 1000, maxFollowers: 1000 }), true);
});

test("只接受 HTTPS 平台笔记/用户搜索及完全匹配的 GET/POST 关键词", () => {
  const query = `${API}?keyword=${encodeURIComponent("美妆")}`;
  assert.equal(data.isCreatorSearchRequest({ url: query }, "美妆"), true);
  assert.equal(data.isCreatorSearchRequest({ url: API, method: "POST", postData: '{"keyword":"美妆"}' }, "美妆"), true);
  assert.equal(data.isCreatorSearchRequest({ url: API, method: "POST", postData: '{"search_user_request":{"keyword":"美妆"}}' }, "美妆"), true);
  assert.equal(data.isCreatorSearchRequest({ url: query, method: "POST", postData: '{"search_user_request":{"keyword":"穿搭"}}' }, "美妆"), false);
  assert.equal(data.isCreatorSearchRequest({ url: API.replace("www.", "edith."), method: "POST", postData: "keyword=%E7%BE%8E%E5%A6%86" }, "美妆"), true);
  assert.equal(data.isCreatorSearchRequest({ url: query.replace("/usersearch", "/notes") }, "美妆"), true);
  for (const request of [
    { url: API, method: "POST" }, { url: API, method: "POST", hasPostData: true },
    { url: API, method: "POST", postData: '{"page":1}' },
    { url: query, method: "POST", postData: '{"keyword":"穿搭"}' },
    { url: `${query}&keyword=穿搭` }, { url: query.replace("https:", "http:") },
    { url: query.replace("www.xiaohongshu.com", "www.xiaohongshu.com.evil.test") },
    { url: query.replace("/usersearch", "/recommend") }, { url: query, method: "DELETE" },
    { url: query.replace("https://", "https://name:password@") },
    { url: API, method: "POST", postData: '{"keyword":["美妆"]}' },
  ]) assert.equal(data.isCreatorSearchRequest(request, "美妆"), false, JSON.stringify(request));
  const search = data.searchUrl("美妆 & 护肤");
  assert.equal(new URL(search).searchParams.get("type"), "0");
  assert.equal(data.isCreatorSearchPage(search, "美妆 & 护肤"), true);
  assert.equal(data.isCreatorSearchPage(search.replace("type=0", "type=51"), "美妆 & 护肤"), true);
  assert.equal(data.isCreatorSearchPage(search.replace("type=0", "type=1"), "美妆 & 护肤"), false);
  assert.equal(data.isCreatorSearchPage(`${search}&keyword=美妆`, "美妆 & 护肤"), false);
});

test("用户结果仅提取公开字段，兼容 snake/camel 包装并去重", () => {
  const creators = data.extractCreators({ data: { users: [
    row(USER_A, "1.2万", { user_info: { user_id: USER_A, nickname: "美妆达人", avatar: "https://sns-avatar.xhscdn.com/a.jpg", desc: "公开简介", private_phone: "never-export" } }),
    { userInfo: { userId: USER_B, nickName: "穿搭达人", fansCount: 2000, redId: "public-red-id" } },
    row(USER_A, "1.3万"),
    row(USER_C, undefined),
    row("masked-user", 0),
    { model_type: "note", user_info: { user_id: USER_C } },
  ] } });
  assert.equal(creators.length, 3);
  assert.equal(creators[0].followers, 13000);
  assert.equal(creators[0].avatarUrl, "https://sns-avatar.xhscdn.com/a.jpg");
  assert.equal(creators[1].followers, 2000);
  assert.equal(creators[1].redId, "public-red-id");
  assert.equal(creators[2].followers, null);
  assert.equal(JSON.stringify(creators).includes("never-export"), false);
  assert.equal(data.normalizeCreator({ userId: USER_A, profileUrl: `https://www.xiaohongshu.com/user/profile/${USER_B}` }), null);
  assert.equal(data.normalizeCreator({ userId: USER_A, avatarUrl: "https://evil.test/track" }).avatarUrl, "");
  assert.equal(data.normalizeCreator({ userId: USER_A, followers: "粉丝 1.2万", followerLabel: "粉丝 1.2万" }).followerLabel, "1.2万");
  assert.equal(data.normalizeCreator({ userId: USER_A, followers: 12001, followerLabel: "1.2万" }).followerLabel, "12001");
  assert.equal(data.normalizeCreator({ userId: USER_A, official_verify_type: -1 }).verified, false);
  assert.equal(data.normalizeCreator({ userId: USER_A, official_verify_type: 1 }).verified, true);
  assert.match(data.normalizeCreator({ userId: USER_A, xsecToken: "public-token" }).profileUrl, /xsec_token=public-token/);
});

test("主页校验拒绝错人、站外、明文、凭据与任意协议，仅保留公开导航 token", () => {
  const creator = { userId: USER_A, profileUrl: `${ORIGIN}/user/profile/${USER_A}?xsec_token=public-search-token&redirect=https://evil.test`, nickname: "达人" };
  assert.equal(data.validateCreator(creator).profileUrl, `${ORIGIN}/user/profile/${USER_A}?xsec_token=public-search-token&xsec_source=pc_search`);
  for (const profileUrl of [
    `${ORIGIN}/user/profile/${USER_B}`, `http://www.xiaohongshu.com/user/profile/${USER_A}`,
    `https://evil.test/user/profile/${USER_A}`, `${ORIGIN}:8443/user/profile/${USER_A}`,
    `https://user:pass@www.xiaohongshu.com/user/profile/${USER_A}`, "javascript:alert(1)",
    `${ORIGIN}/user/profile/${USER_A}#javascript`,
  ]) assert.throws(() => data.validateCreator({ userId: USER_A, profileUrl }));
});

test("被动搜索网络和 DOM 合并去重，精确范围筛选，释放账号互斥锁", async () => {
  const api = fixture({
    rows: [{ userId: USER_A, nickname: "DOM 达人", followers: null, profileUrl: `${ORIGIN}/user/profile/${USER_A}` }, { userId: USER_C, nickname: "未知粉丝" }],
    load: async (_url, host) => {
      const requestId = host.request({ url: `${API}?keyword=${encodeURIComponent("美妆")}` });
      host.respond(requestId, { data: { users: [row(USER_A, 12000), row(USER_B, 500)] } });
      await pause();
    },
  });
  const started = await api.service.search("account-a", { keyword: "美妆", minFollowers: 1000, maxFollowers: 50000 });
  assert.equal(started.active, true);
  assert.equal(api.context.operation.kind, "creator-search");
  await assert.rejects(api.service.search("account-a", { keyword: "美妆" }), /正在查找/);
  await api.service.waitForIdle("account-a");
  const done = api.service.getState("account-a");
  assert.equal(done.phase, "completed", done.message);
  assert.equal(done.creators.length, 1);
  assert.equal(done.creators[0].followers, 12000);
  assert.equal(done.scanned, 3);
  assert.equal(new URL(api.contents.getURL()).searchParams.get("type"), "51");
  const updates = api.events.map((event) => event.progress).filter(Boolean);
  const first = updates.find((progress) => progress.active && progress.creators.length);
  assert.equal(first.scanned, 2);
  assert.equal(done.creators[0].nickname, "DOM 达人");
  for (const progress of [...updates, done]) {
    assert.equal("candidateCards" in progress || "checkingId" in progress || "checked" in progress || "stage" in progress, false);
    assert.equal(progress.matched, progress.creators.length);
    assert.ok(progress.creators.every((creator) => creator.userId === USER_A && !("relevance" in creator)));
    assert.ok(!JSON.stringify(progress).includes(USER_B) && !JSON.stringify(progress).includes(USER_C));
  }
  assert.equal(api.context.operation.active, false);
  assert.deepEqual(api.events.filter((event) => "throttle" in event).map((event) => event.throttle), [false, true]);
  assert.equal(api.foregroundContents.getURL(), `${ORIGIN}/`, "Background search never navigates the foreground");
  assert.equal(api.events.some((event) => "foregroundThrottle" in event), false);
  assert.equal(api.debuggerApi.listenerCount("message"), 0);
  assert.equal(api.contents.listenerCount("did-navigate"), 0);
  assert.ok(done.revision > started.revision);
  assert.ok(api.events.filter((event) => event.progress).every((event) => event.progress.accountId === "account-a"));
});

test("笔记搜索在页面加载完成前推送首批作者，后续结果去重追加，不访问主页", async () => {
  const firstPage = deferred();
  const nextPage = deferred();
  const api = fixture({
    load: async (_url, host) => {
      const requestId = host.request({ url: NOTES_API, method: "POST", postData: '{"keyword":"美妆"}' });
      host.respond(requestId, { data: { items: [
        { id: NOTE_A, model_type: "note", note_card: { user: { user_id: USER_A, nickname: "笔记作者", xsec_token: "navigation" } } },
        { id: NOTE_A, model_type: "note", note_card: { user: { user_id: USER_A } } },
      ] } }, { response: { url: NOTES_API, status: 200, mimeType: "application/json" } });
      await pause();
      firstPage.resolve();
      await nextPage.promise;
    },
    rows: [{ userId: USER_A, nickname: "更新后的昵称", followers: 3000 }, { userId: USER_B }],
  });
  await api.service.search("account-a", { keyword: "美妆" });
  await firstPage.promise;
  const first = api.service.getState("account-a");
  assert.equal(first.active, true);
  assert.equal(api.contents.isLoading(), true);
  assert.deepEqual(first.creators.map((creator) => creator.userId), [USER_A]);
  assert.equal(first.creators[0].followers, null);
  assert.ok(api.events.some(({ progress }) => progress?.active && progress.creators.length === 1));
  nextPage.resolve();
  await api.service.waitForIdle("account-a");
  const done = api.service.getState("account-a");
  assert.equal(done.phase, "completed");
  assert.deepEqual(done.creators.map((creator) => creator.userId), [USER_A, USER_B]);
  assert.equal(done.creators[0].nickname, "更新后的昵称");
  assert.equal(done.creators[0].followers, 3000);
  assert.match(done.creators[0].profileUrl, /xsec_token=navigation/);
  assert.equal(first.creators[0].nickname, "笔记作者");
  assert.deepEqual(api.events.filter((event) => event.navigation).map((event) => event.navigation), [data.searchUrl("美妆")]);
  assert.ok(api.scripts.every((script) => !script.includes("readCreatorProfile")));
});

test("仅 DOM 有结果时不等待图片加载，到达上限立即释放监听与锁", async () => {
  const images = deferred();
  const api = fixture({ rows: [{ userId: USER_A }], load: async (_url, host) => {
    host.contents.emit("dom-ready");
    await images.promise;
  } });
  await api.service.search("account-a", { keyword: "美妆", limit: 1 });
  await api.service.waitForIdle("account-a");
  const done = api.service.getState("account-a");
  assert.equal(done.phase, "completed");
  assert.deepEqual(done.creators.map((creator) => creator.userId), [USER_A]);
  assert.equal(api.contents.listenerCount("dom-ready"), 0);
  assert.equal(api.context.operation.active, false);
  assert.equal(api.events.some(({ stopped }) => stopped), true);
  images.resolve();
  await pause();
  assert.deepEqual(api.service.getState("account-a"), done);
});

test("首屏繁忙超过五秒后继续同一轮查找，按配音搜索条件展示粉丝边界，不重复查询框架", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const reading = deferred();
  const results = deferred();
  const api = fixture({
    serviceOptions: { navigationTimeoutMs: 20000, searchTimeoutMs: 45000 },
    execute: () => { reading.resolve(); return results.promise; },
  });
  const query = { keyword: "配音", minFollowers: 500, maxFollowers: 10000, limit: 100 };
  const start = await api.service.search("account-a", query);
  assert.equal(start.message, "正在搜索「配音」");
  await reading.promise;
  t.mock.timers.tick(5600);
  await new Promise(resolve => setImmediate(resolve));
  const pending = api.service.getState("account-a");
  assert.equal(pending.active, true);
  assert.match(pending.message, /读取达人结果.*等待/);
  results.resolve({ pageMatches: true, rows: [row(USER_A, 500), row(USER_B, 10000), row(USER_C, 10001)], empty: true });
  await api.service.waitForIdle("account-a");
  const done = api.service.getState("account-a");
  assert.equal(done.phase, "completed", done.message);
  assert.equal(done.runId, start.runId);
  assert.deepEqual(done.creators.map(creator => creator.followers), [500, 10000]);
  assert.deepEqual(api.events.filter(event => event.navigation).map(event => event.navigation), [data.searchUrl("配音", true)]);
  assert.equal(api.requests.filter(request => request.command === "Page.getFrameTree").length, 1);
  assert.equal(api.scripts.length, 1);
});

test("翻页一直无响应时保留卡片和可检查的原页面，重新查找更换后台窗口", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const scrolling = deferred();
  const lateScroll = deferred();
  const api = fixture({
    serviceOptions: { navigationTimeoutMs: 20000, searchTimeoutMs: 45000 },
    execute: (script, host) => {
      if (script.includes("scrollCreatorSearch")) { scrolling.resolve(); return lateScroll.promise; }
      return { pageMatches: true, rows: [row(host.workerCreations === 1 ? USER_A : USER_B, 850)] };
    },
  });
  await api.service.search("account-a", { keyword: "配音" });
  await scrolling.promise;
  t.mock.timers.tick(20000);
  await api.service.waitForIdle("account-a");
  const paused = api.service.getState("account-a");
  assert.equal(paused.phase, "paused");
  assert.match(paused.message, /下一批达人.*超时.*检查任务页面/);
  assert.deepEqual(paused.creators.map(creator => creator.userId), [USER_A]);
  assert.equal(api.context.operation.active, false);
  assert.equal(api.debuggerApi.listenerCount("message"), 0);
  assert.equal((await api.service.openTaskPage("account-a")).url, data.searchUrl("配音"));
  await api.service.search("account-a", { keyword: "新一轮", limit: 1 });
  await api.service.waitForIdle("account-a");
  lateScroll.resolve({ moved: true });
  await new Promise(resolve => setImmediate(resolve));
  const done = api.service.getState("account-a");
  assert.equal(api.workerCreations, 2);
  assert.equal(done.phase, "completed");
  assert.deepEqual(done.creators.map(creator => creator.userId), [USER_B]);
  assert.equal(api.scripts.filter(script => script.includes("scrollCreatorSearch")).length, 1);
});

test("同一地址的文档重载或主框架替换时丢弃尚未返回的达人", async () => {
  for (const change of [
    contents => contents.emit("did-navigate", {}, contents.getURL(), 200),
    contents => { contents.mainFrame = { ...contents.mainFrame }; },
  ]) {
    const api = fixture({ execute: (_script, host) => {
      change(host.contents);
      return { pageMatches: true, rows: [row(USER_A, 900)], empty: true };
    } });
    await api.service.search("account-a", { keyword: "配音" });
    await api.service.waitForIdle("account-a");
    const done = api.service.getState("account-a");
    assert.equal(done.phase, "paused");
    assert.deepEqual(done.creators, []);
    assert.equal(api.context.operation.active, false);
  }
});

test("启动超时释放窗口和账号锁，初始化期间监听断开立即结束等待", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ready = deferred();
  const timeout = fixture({ workerReady: ready.promise });
  await timeout.service.search("account-a", { keyword: "配音" });
  t.mock.timers.tick(1000);
  await timeout.service.waitForIdle("account-a");
  const state = timeout.service.getState("account-a");
  assert.equal(state.phase, "error");
  assert.match(state.message, /任务页启动超时/);
  assert.equal(timeout.context.operation.active, false);
  assert.equal(timeout.contents.isDestroyed(), true);

  const pending = fixture({ workerReady: ready.promise });
  await pending.service.search("account-a", { keyword: "配音" });
  pending.debuggerApi.emit("detach");
  await pending.service.waitForIdle("account-a");
  ready.resolve();
  assert.match(pending.service.getState("account-a").message, /监听已断开/);
  assert.equal(pending.context.operation.active, false);
  assert.equal(pending.contents.listenerCount("did-navigate"), 0);
  assert.equal(pending.debuggerApi.listenerCount("message"), 0);
  assert.equal(pending.events.some(event => event.navigation), false);
});

test("单批 35 位作者立即展示前 30 位，到上限不再滚动或等待空闲", async () => {
  const rows = Array.from({ length: 35 }, (_, index) => ({ userId: (index + 1).toString(16).padStart(24, "0") }));
  const api = fixture({ rows, serviceOptions: { initialWaitMs: 6000 } });
  await api.service.search("account-a", { keyword: "社交", limit: 30 });
  await api.service.waitForIdle("account-a");
  const done = api.service.getState("account-a");
  assert.equal(done.phase, "completed");
  assert.deepEqual(done.creators.map((creator) => creator.userId), rows.slice(0, 30).map((row) => row.userId));
  assert.ok(api.events.some(({ progress }) => progress?.active && progress.creators.length === 30));
  assert.equal(api.events.filter((event) => event.navigation).length, 1);
  assert.equal(api.scripts.length, 1);
  assert.equal(api.service.getState("account-b").creators.length, 0);
});

test("粉丝数补齐时即使作者总数不变也增量更新，超出范围移除，重复批次不重复推送", async () => {
  const pages = [
    [row(USER_A, null), row(USER_B, 1200), row(USER_C, 400)],
    [row(USER_A, 2500), row(USER_B, 1200)],
    [row(USER_A, 2500), row(USER_B, 1200)],
    [row(USER_A, 2800), row(USER_B, 9000)],
  ];
  const api = fixture({ execute: async (script) => {
    if (script.includes("scrollCreatorSearch")) return { moved: true };
    const rows = pages.shift();
    return { pageMatches: true, rows, empty: !pages.length };
  } });
  await api.service.search("account-a", { keyword: "美妆", minFollowers: 1000, maxFollowers: 5000 });
  await api.service.waitForIdle("account-a");
  const updates = api.events.map((event) => event.progress).filter((state) => state?.active && state.scanned);
  assert.deepEqual(updates.map((state) => state.creators.map((creator) => creator.userId)), [[USER_B], [USER_B, USER_A], [USER_A]]);
  assert.equal(updates.at(-1).creators[0].followers, 2800);
  assert.equal(api.service.getState("account-a").phase, "completed");
});

test("设置粉丝范围时不把未知粉丝计为零，提示调整范围，不补查主页", async () => {
  const api = fixture({ rows: [{ userId: USER_A }] });
  await api.service.search("account-a", { keyword: "美妆", minFollowers: 0 });
  await api.service.waitForIdle("account-a");
  const done = api.service.getState("account-a");
  assert.deepEqual(done.creators, []);
  assert.match(done.message, /不限/);
  assert.equal(api.events.filter((event) => event.navigation).length, 1);
});

test("停止保留已推送的卡片，忽略迟到的下一页", async () => {
  const entered = deferred();
  const second = deferred();
  let firstPage = true;
  const api = fixture({ execute: async (script) => {
    if (script.includes("scrollCreatorSearch")) return { moved: true };
    if (firstPage) {
      firstPage = false;
      return { pageMatches: true, rows: [{ userId: USER_A }] };
    }
    entered.resolve();
    return second.promise;
  } });
  await api.service.search("account-a", { keyword: "美妆" });
  await entered.promise;
  api.service.stop("account-a");
  await api.service.waitForIdle("account-a");
  second.resolve({ pageMatches: true, rows: [{ userId: USER_B }] });
  await pause();
  const stopped = api.service.getState("account-a");
  assert.equal(stopped.phase, "stopped");
  assert.deepEqual(stopped.creators.map((creator) => creator.userId), [USER_A]);
  assert.equal(api.service.getState("account-b").creators.length, 0);
  assert.equal(api.context.operation.active, false);
});

test("POST 请求体关键词校验、错误 frame/loader/页面及旧响应全部排除", async () => {
  const api = fixture({
    load: async (_url, host) => {
      const noKeyword = host.request({ url: API, method: "POST", postData: '{"page":1}' });
      host.respond(noKeyword, { data: { users: [row(USER_B, 9000)] } }, { response: { url: API, status: 200, mimeType: "application/json" } });
      const otherKeyword = host.request({ url: API, method: "POST", postData: '{"keyword":"穿搭"}' });
      host.respond(otherKeyword, { data: { users: [row(USER_B, 9000)] } }, { response: { url: API, status: 200, mimeType: "application/json" } });
      const foreignFrame = host.request({ url: `${API}?keyword=${encodeURIComponent("美妆")}` }, { frameId: "iframe" });
      host.respond(foreignFrame, { data: { users: [row(USER_B, 9000)] } });
      const foreignLoader = host.request({ url: `${API}?keyword=${encodeURIComponent("美妆")}` }, { loaderId: "old-loader" });
      host.respond(foreignLoader, { data: { users: [row(USER_B, 9000)] } });
      const oldDocument = host.request({ url: `${API}?keyword=${encodeURIComponent("美妆")}` }, { documentURL: data.searchUrl("穿搭") });
      host.respond(oldDocument, { data: { users: [row(USER_B, 9000)] } });
      const matching = host.request({ url: API, method: "POST", postData: '{"keyword":"美妆"}' });
      host.respond(matching, { data: { users: [row(USER_A, 1234)] } }, { response: { url: API, status: 200, mimeType: "application/json" } });
      await pause();
    },
  });
  await api.service.search("account-a", { keyword: "美妆" });
  await api.service.waitForIdle("account-a");
  assert.deepEqual(api.service.getState("account-a").creators.map((creator) => creator.userId), [USER_A]);
  assert.equal(api.requests.filter((request) => request.command === "Network.getResponseBody").length, 1);
});

test("慢的正常搜索请求不会被短时间无新 DOM 结果判定结束", async () => {
  const pendingBody = deferred();
  const api = fixture({
    rows: [],
    load: async (_url, host) => {
      const requestId = host.request({ url: `${API}?keyword=${encodeURIComponent("美妆")}` });
      setTimeout(() => {
        host.respond(requestId, { data: { users: [row(USER_A, 2000)] } });
        pendingBody.resolve();
      }, 40);
    },
  });
  await api.service.search("account-a", { keyword: "美妆" });
  await pause(25);
  assert.equal(api.service.getState("account-a").active, true);
  await pendingBody.promise;
  await api.service.waitForIdle("account-a");
  assert.equal(api.service.getState("account-a").creators.length, 1);
});

test("停止加载与慢响应可立即取消、释放锁且不发布陈旧结果", async () => {
  const body = deferred();
  const bodyRequested = deferred();
  const api = fixture({
    body: async () => { bodyRequested.resolve(); return body.promise; },
    load: async (_url, host) => {
      const requestId = host.request({ url: `${API}?keyword=${encodeURIComponent("美妆")}` });
      host.respond(requestId, {});
    },
  });
  await api.service.search("account-a", { keyword: "美妆" });
  await bodyRequested.promise;
  const oldRun = api.service.getState("account-a").runId;
  api.service.stop("account-a");
  await api.service.waitForIdle("account-a");
  assert.equal(api.service.getState("account-a").phase, "stopped");
  assert.equal(api.context.operation.active, false);
  body.resolve({ body: JSON.stringify({ data: { users: [row(USER_B, 9999)] } }) });
  await pause();
  assert.deepEqual(api.service.getState("account-a").creators, []);
  await api.service.search("account-a", { keyword: "美妆" });
  assert.notEqual(api.service.getState("account-a").runId, oldRun);
  api.service.stop("account-a");
  await api.service.waitForIdle("account-a");
  assert.equal(api.debuggerApi.listenerCount("message"), 0);

  const navigation = deferred();
  const hanging = fixture({ load: () => navigation.promise });
  await hanging.service.search("account-a", { keyword: "美妆" });
  await pause();
  hanging.service.stop("account-a");
  await hanging.service.waitForIdle("account-a");
  assert.equal(hanging.context.operation.active, false);
  assert.ok(hanging.events.some((event) => event.stopped));
  navigation.resolve();
});

test("中途取消达人搜索的页面跳转时清理监听，不读推荐页，不误报暂停", async () => {
  const api = fixture({ load: async (_url, host) => {
    host.setUrl(ORIGIN + "/explore");
    host.contents.emit("did-navigate", {}, host.contents.getURL(), 200);
    host.contents.emit("dom-ready");
  } });
  await api.service.search("account-a", { keyword: "美妆" });
  await pause();
  assert.equal(api.service.getState("account-a").active, true);
  api.service.stop("account-a");
  await api.service.waitForIdle("account-a");
  assert.equal(api.service.getState("account-a").phase, "stopped");
  assert.equal(api.context.operation.active, false);
  assert.equal(api.scripts.length, 0);
  for (const event of ["dom-ready", "did-navigate", "did-navigate-in-page", "did-fail-provisional-load"]) assert.equal(api.contents.listenerCount(event), 0);
});

test("达人后台遇到验证页时只提示检查任务页面，不显示完整地址", async () => {
  const api = fixture({ load: async (_url, host) => host.setUrl(ORIGIN + "/captcha?token=private-fixture") });
  await api.service.search("account-a", { keyword: "美妆" });
  await api.service.waitForIdle("account-a");
  const state = api.service.getState("account-a");
  assert.equal(state.phase, "paused");
  assert.match(state.message, /验证.*检查任务页面/);
  assert.doesNotMatch(state.message, /private-fixture|左侧|https:/);
  assert.deepEqual(state.creators, []);
  assert.equal(api.scripts.length, 0);
});

test("任务初始失败、渲染失败、导航离开和平台限制均释放锁", async () => {
  const cases = [
    { workerReady: () => Promise.reject(new Error("initialization failed")) },
    { load: async () => { throw new Error("navigation failed"); } },
    { execute: async () => { throw new Error("renderer failed"); } },
    { load: async (_url, host) => host.setUrl(data.searchUrl("穿搭")) },
    { load: async (_url, host) => {
      const requestId = host.request({ url: `${API}?keyword=${encodeURIComponent("美妆")}` });
      host.respond(requestId, {}, { response: { url: `${API}?keyword=${encodeURIComponent("美妆")}`, status: 429, mimeType: "application/json" } });
    } },
  ];
  for (const options of cases) {
    const api = fixture(options);
    await api.service.search("account-a", { keyword: "美妆" });
    await api.service.waitForIdle("account-a");
    assert.equal(api.service.getState("account-a").phase, "paused");
    assert.equal(api.context.operation.active, false);
    assert.equal(api.debuggerApi.listenerCount("message"), 0);
  }
  const throttled = fixture({ throttleError: true });
  await throttled.service.search("account-a", { keyword: "美妆" });
  await throttled.service.waitForIdle("account-a");
  assert.equal(throttled.service.getState("account-a").phase, "paused");
  assert.equal(throttled.context.operation.active, false);
});

test("采集、待开始采集、其他操作互斥且不改写他人的锁", async () => {
  for (const change of [
    (context) => { context.capture.active = true; },
    (context) => { context.capture.pendingStartRunId = "capture"; },
    (context) => { context.operation = { active: true, kind: "direct-message" }; },
    (context) => { context.foregroundOperation = { active: true, kind: "creator-profile" }; },
  ]) {
    const api = fixture();
    change(api.context);
    const before = api.context.operation;
    await assert.rejects(api.service.search("account-a", { keyword: "美妆" }), /正在采集或执行/);
    assert.equal(api.context.operation, before);
  }
  const api = fixture({ load: async () => pause(20) });
  await api.service.search("account-a", { keyword: "美妆" });
  const replacement = { active: true, kind: "another-operation" };
  api.context.operation = replacement;
  await api.service.waitForIdle("account-a");
  assert.equal(api.context.operation, replacement);
});

test("disposed=true 后也可清理所有后台任务，不重新读取账号上下文", async () => {
  const pending = deferred();
  const api = fixture({ load: () => pending.promise });
  await api.service.search("account-a", { keyword: "美妆" });
  await pause();
  api.context.disposed = true;
  await api.service.dispose("account-a");
  assert.equal(api.context.operation.active, false);
  assert.equal(api.debuggerApi.listenerCount("message"), 0);
  assert.equal(api.service.getState("account-a").phase, "idle");
  pending.resolve();
});

test("私信入口仅打开并确认同一达人会话，允许安全恢复的公开达人卡片", async () => {
  const api = fixture();
  const result = await api.service.openConversation("account-a", { userId: USER_A, nickname: "达人", profileUrl: `${ORIGIN}/user/profile/${USER_A}` });
  assert.equal(result.status, "opened");
  assert.equal(result.url, api.foregroundContents.getURL());
  assert.equal(api.context.operation.active, false);
  assert.equal(api.context.foregroundOperation.active, false);
  assert.ok(api.scripts.some((script) => script.includes("function openConversation(")));
  assert.ok(api.scripts.some((script) => script.includes("function confirmConversation(")));
  assert.ok(api.scripts.every((script) => !script.includes("function prepareMessage(") && !script.includes("function submitMessage(")
    && !script.includes('execCommand("insertText"') && !script.includes('dispatchEvent(new InputEvent')));
  assert.equal(api.events.filter((event) => event.foregroundNavigation).length, 1);
  assert.equal(api.workerCreations, 0);
});

test("主页在推荐页短暂停留后提交，不提前拒绝；平台验证页不重试", async () => {
  const creator = { userId: USER_A, profileUrl: data.publicProfileUrl(USER_A) };
  const delayed = fixture({ foregroundLoad: (url, host) => {
    host.setUrl(`${ORIGIN}/explore`);
    setTimeout(() => host.setUrl(url), 15);
  } });
  assert.equal((await delayed.service.openProfile("account-a", creator)).url, creator.profileUrl);
  const blocked = fixture({ foregroundLoad: (_url, host) => host.setUrl(`${ORIGIN}/captcha`) });
  await assert.rejects(blocked.service.openProfile("account-a", creator), /登录或验证/);
  assert.equal(blocked.events.filter((event) => event.foregroundNavigation).length, 1);
});

test("入口点击成功但错误收件人、限制、错页和取消不报告私信已打开", async () => {
  for (const options of [
    { execute: async (script) => script.includes("function openConversation(") ? { status: "opened" } : { status: "waiting", userId: USER_B } },
    { execute: async () => ({ status: "paused", reason: "平台限制" }) },
    { load: async (_url, host) => host.setUrl(`${ORIGIN}/user/profile/${USER_B}`) },
  ]) {
    const api = fixture(options);
    await assert.rejects(api.service.openConversation("account-a", { userId: USER_A, profileUrl: `${ORIGIN}/user/profile/${USER_A}` }));
    assert.equal(api.context.operation.active, false);
  }
  const waiting = fixture({ execute: async (script) => script.includes("function openConversation(") ? { status: "opened" } : { status: "waiting" } });
  const job = waiting.service.openConversation("account-a", { userId: USER_A, profileUrl: `${ORIGIN}/user/profile/${USER_A}` });
  await pause();
  await waiting.service.dispose("account-a");
  await assert.rejects(job, /取消/);
  assert.equal(waiting.context.foregroundOperation.active, false);
});

test("后台搜索与前台主页/私信各自持锁，人工导航不触发后台页面 guard", async () => {
  const navigation = deferred();
  const api = fixture({ load: () => navigation.promise });
  await api.service.search("account-a", { keyword: "美妆" });
  await pause();
  const before = api.service.getState("account-a");
  const operation = api.context.operation;
  const profile = { userId: USER_A, profileUrl: data.publicProfileUrl(USER_A) };
  assert.equal((await api.service.openProfile("account-a", profile)).status, "opened");
  assert.equal(api.context.operation, operation);
  assert.equal(api.context.foregroundOperation.active, false);
  assert.deepEqual(api.service.getState("account-a"), before, "Foreground operations never overwrite discovery state");
  const opened = await api.service.openConversation("account-a", profile);
  assert.equal(opened.status, "opened");
  assert.equal(api.context.operation, operation);
  await api.foregroundContents.loadURL(`${ORIGIN}/explore/${NOTE_A}`);
  assert.equal(api.service.getState("account-a").phase, "searching");
  api.service.stop("account-a");
  await api.service.waitForIdle("account-a");
  assert.equal(api.foregroundContents.getURL(), `${ORIGIN}/explore/${NOTE_A}`);
  assert.equal(api.events.some((event) => event.foregroundStopped || "foregroundThrottle" in event), false);
  assert.equal(api.service.getState("account-a").runId, before.runId);
  navigation.resolve();
});

test("停止后台搜索不取消正在打开的前台聊天，也不覆盖其锁", async () => {
  const navigation = deferred();
  const foregroundNavigation = deferred();
  const api = fixture({ load: () => navigation.promise, foregroundLoad: () => foregroundNavigation.promise });
  await api.service.search("account-a", { keyword: "美妆" });
  await pause();
  const job = api.service.openConversation("account-a", { userId: USER_A, profileUrl: data.publicProfileUrl(USER_A) });
  await pause();
  const foregroundOperation = api.context.foregroundOperation;
  await assert.rejects(api.service.openProfile("account-a", { userId: USER_A, profileUrl: data.publicProfileUrl(USER_A) }), /正在采集或执行/);
  api.service.stop("account-a");
  await api.service.waitForIdle("account-a");
  assert.equal(api.context.foregroundOperation, foregroundOperation);
  assert.equal(api.context.foregroundOperation.active, true);
  assert.equal(api.events.some((event) => event.foregroundStopped), false);
  foregroundNavigation.resolve();
  assert.equal((await job).status, "opened");
  assert.equal(api.service.getState("account-a").phase, "stopped");
  assert.equal(api.context.foregroundOperation.active, false);
  navigation.resolve();
});

test("前台单独打开不创建搜索任务，且拒绝自动采集/私信及正在打开的前台操作", async () => {
  for (const change of [
    (context) => { context.capture.active = true; },
    (context) => { context.capture.pendingStartRunId = "capture"; },
    (context) => { context.operation = { active: true, kind: "direct-message" }; },
    (context) => { context.foregroundOperation = { active: true, kind: "creator-profile" }; },
  ]) {
    const api = fixture();
    change(api.context);
    await assert.rejects(api.service.openProfile("account-a", { userId: USER_A, profileUrl: data.publicProfileUrl(USER_A) }), /正在采集或执行/);
    assert.equal(api.events.some((event) => event.foregroundNavigation), false);
  }
  const api = fixture();
  const before = api.service.getState("account-a");
  await api.service.openProfile("account-a", { userId: USER_A, profileUrl: data.publicProfileUrl(USER_A) });
  assert.deepEqual(api.service.getState("account-a"), before);
  assert.equal(api.workerCreations, 0);
});

test("任务检查页只显示原 worker，重搜复用并隐藏，不导航前台", async () => {
  const api = fixture();
  await assert.rejects(api.service.openTaskPage("account-a"), /尚无/);
  await api.service.search("account-a", { keyword: "美妆" });
  await api.service.waitForIdle("account-a");
  const stateBefore = api.service.getState("account-a");
  const url = api.contents.getURL();
  assert.deepEqual(await api.service.openTaskPage("account-a"), { status: "opened", url });
  assert.equal(api.contents.getURL(), url);
  assert.deepEqual(api.service.getState("account-a"), stateBefore);
  await api.service.search("account-a", { keyword: "美妆" });
  await api.service.waitForIdle("account-a");
  assert.equal(api.workerCreations, 1);
  assert.equal(api.events.filter((event) => event.workerShown).length, 1);
  assert.equal(api.events.filter((event) => event.workerHidden).length, 2);
  assert.equal(api.foregroundContents.getURL(), `${ORIGIN}/`);
  await api.service.dispose("account-a");
  assert.equal(api.events.filter((event) => event.workerClosed).length, 1);
});

test("初始化与双通道加载中 dispose 均立即取消、关闭 worker 并释放各自锁", async () => {
  const ready = deferred();
  const initializing = fixture({ workerReady: ready.promise });
  await initializing.service.search("account-a", { keyword: "美妆" });
  initializing.context.disposed = true;
  await initializing.service.dispose("account-a");
  assert.equal(initializing.context.operation.active, false);
  assert.ok(initializing.events.some((event) => event.workerClosed));
  ready.resolve();
  await pause();
  assert.equal(initializing.events.some((event) => event.navigation), false);
  const background = deferred();
  const foreground = deferred();
  const api = fixture({ load: () => background.promise, foregroundLoad: () => foreground.promise });
  await api.service.search("account-a", { keyword: "美妆" });
  await pause();
  const job = api.service.openConversation("account-a", { userId: USER_A, profileUrl: data.publicProfileUrl(USER_A) });
  const rejected = assert.rejects(job, /取消/);
  api.context.disposed = true;
  await api.service.dispose("account-a");
  await rejected;
  assert.equal(api.context.operation.active, false);
  assert.equal(api.context.foregroundOperation.active, false);
  assert.ok(api.events.some((event) => event.foregroundStopped));
  assert.ok(api.events.some((event) => event.workerClosed));
  assert.equal(api.debuggerApi.listenerCount("message"), 0);
  background.resolve();
  foreground.resolve();
  await pause();
  assert.equal(api.service.getState("account-a").phase, "idle");
});

test("worker 创建失败、共享前台 contents 或跨账号 session 都 fail closed 并释放锁", async () => {
  const factoryFailure = fixture({ factoryError: true });
  await assert.rejects(factoryFailure.service.search("account-a", { keyword: "美妆" }), /factory failed/);
  assert.equal(factoryFailure.context.operation.active, false);
  for (const wrongContents of ["foreground", "session"]) {
    let closed = false;
    const api = fixture({
      serviceOptions: {
        createSearchWorker: (context) => ({
          contents: wrongContents === "foreground" ? context.view.webContents : { session: {} },
          ready: Promise.resolve(), isDestroyed: () => false, show() {}, close() { closed = true; },
        }),
      },
    });
    await assert.rejects(api.service.search("account-a", { keyword: "美妆" }), /独立浏览会话/);
    assert.equal(api.context.operation.active, false);
    assert.equal(api.context.foregroundOperation.active, false);
    assert.equal(closed, true);
  }
});

test("后台崩溃与搜索文档 HTTP429 保守暂停，前台聊天页保持不动", async () => {
  const pending = deferred();
  const api = fixture({ load: () => pending.promise });
  await api.service.search("account-a", { keyword: "美妆" });
  await pause();
  await api.service.openConversation("account-a", { userId: USER_A, profileUrl: data.publicProfileUrl(USER_A) });
  const foregroundUrl = api.foregroundContents.getURL();
  api.contents.emit("render-process-gone", {}, { reason: "crashed" });
  await api.service.waitForIdle("account-a");
  assert.equal(api.service.getState("account-a").phase, "paused");
  assert.equal(api.context.operation.active, false);
  assert.equal(api.foregroundContents.getURL(), foregroundUrl);
  pending.resolve();
  const limited = fixture({
    load: async (url, host) => host.debuggerApi.emit("message", {}, "Network.responseReceived", {
      type: "Document", frameId: "main-frame", loaderId: host.loader, requestId: `document-${host.loader}`,
      response: { url, status: 429, mimeType: "text/html" },
    }),
  });
  await limited.service.search("account-a", { keyword: "美妆" });
  await limited.service.waitForIdle("account-a");
  assert.equal(limited.service.getState("account-a").phase, "paused");
  assert.equal(limited.service.getState("account-a").creators.length, 0);
});

test("搜索途中出现平台访问限制，暂停翻页并保留已返回的作者", async () => {
  const api = fixture({ execute: async (script, host) => {
    if (script.includes("readCreatorSearch")) return { pageMatches: true, rows: [{ userId: USER_A }] };
    const url = API + "?keyword=" + encodeURIComponent("美妆");
    const requestId = host.request({ url });
    const response = { requestId, type: "Fetch", frameId: "main-frame", loaderId: host.loader, response: { url, status: 429, mimeType: "application/json" } };
    host.debuggerApi.emit("message", {}, "Network.responseReceived", { ...response, frameId: "foreign-frame" });
    host.debuggerApi.emit("message", {}, "Network.responseReceived", { ...response, loaderId: "foreign-loader" });
    assert.equal(host.service.getState("account-a").phase, "searching");
    host.debuggerApi.emit("message", {}, "Network.responseReceived", response);
    return { moved: false };
  } });
  await api.service.search("account-a", { keyword: "美妆" });
  await api.service.waitForIdle("account-a");
  const paused = api.service.getState("account-a");
  assert.equal(paused.phase, "paused");
  assert.match(paused.message, /平台限制/);
  assert.deepEqual(paused.creators.map((creator) => creator.userId), [USER_A]);
  assert.equal(api.context.operation.active, false);
  assert.equal(api.requests.filter((request) => request.command === "Network.getResponseBody").length, 0);
  assert.equal(api.events.some((event) => event.stopped), false);
});
