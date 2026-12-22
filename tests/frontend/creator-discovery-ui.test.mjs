import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH ? pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href : "playwright");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge", headless: true });
const output = path.resolve(process.env.UI_TEST_OUTPUT || "../../artifacts/qa-creator-background-20261105");
await mkdir(output, { recursive: true });
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route("https://www.xiaohongshu.com/**", (route) => route.abort());
  await context.route("https://*.xhscdn.com/**", (route) => route.abort());
  await context.addInitScript(() => {
    const accounts = [
      { id: "creator-a", name: "达人测试甲", platform: "xhs", loginState: "logged-in" },
      { id: "creator-b", name: "达人测试乙", platform: "xhs", loginState: "logged-in" },
    ];
    if (!localStorage.getItem("xhs-collector-account-cache-v2")) localStorage.setItem("xhs-collector-account-cache-v2", JSON.stringify({ accounts, activeAccountId: "creator-a" }));
    if (!localStorage.getItem("xhs-collector-workspaces-v2")) localStorage.setItem("xhs-collector-workspaces-v2", JSON.stringify({
      "creator-a": { ui: { activeTab: "creators" } },
      "creator-b": { ui: { activeTab: "creators" } },
    }));
    const listeners = new Set();
    const accountListeners = new Set();
    const calls = [];
    const states = {};
    const reads = {};
    const epoch = crypto.randomUUID();
    const runId = (index) => epoch + "-fixture-run-" + index;
    let run = 0;
    const empty = (accountId) => ({ accountId, runId: "", revision: 0, phase: "idle", active: false, keyword: "", creators: [], scanned: 0, message: "" });
    const broadcast = (state) => { for (const callback of listeners) callback(structuredClone(state)); return structuredClone(state); };
    const accountStatus = (accountId, patch) => {
      const account = accounts.find((item) => item.id === accountId);
      Object.assign(account, patch);
      for (const callback of accountListeners) callback(structuredClone(account));
    };
    const emit = (state) => {
      states[state.accountId] = structuredClone(state);
      accountStatus(state.accountId, { operationActive: state.phase === "searching", operationKind: state.phase === "searching" ? "creator-search" : "", capture: { active: false } });
      return broadcast(state);
    };
    const creator = (index, patch = {}) => ({
      userId: "65b20000000000000000000" + index,
      profileUrl: "https://www.xiaohongshu.com/user/profile/65b20000000000000000000" + index + "?xsec_token=public-fixture&xsec_source=pc_search",
      nickname: index === 1 ? "认真护肤的林同学" : "超长中文达人昵称用于检查窄窗口换行仍然完整可读",
      avatarUrl: "https://sns-avatar-qc.xhscdn.com/avatar/fixture.jpg",
      followers: 12000 + index, followerLabel: "1.2万", redId: "public-creator-" + index,
      description: "专注分享日常护肤、成分研究和真实体验。\n公开简介中的完整内容和长英文标识 creator_public_profile_long_identifier_should_wrap_without_overflow。",
      ...patch,
    });
    globalThis.collectorDesktop = {
      isDesktop: true,
      accounts: {
        list: async () => ({ accounts, activeAccountId: JSON.parse(localStorage.getItem("xhs-collector-account-cache-v2")).activeAccountId }),
        switch: async () => ({ ok: true }),
        onStatus: (callback) => { accountListeners.add(callback); return () => accountListeners.delete(callback); },
      },
      setBrowserBounds() {}, setDataDashboardOpen() {},
      home: async (accountId) => { calls.push({ action: "home", accountId }); accountStatus(accountId, { capture: { active: false } }); return { url: "https://www.xiaohongshu.com/" }; },
      reload: async (accountId) => { calls.push({ action: "reload", accountId }); accountStatus(accountId, { capture: { active: false } }); return { ok: true }; },
      creators: {
        getState: (accountId) => new Promise((resolve) => { reads[accountId] = resolve; }),
        onProgress: (callback) => { listeners.add(callback); return () => listeners.delete(callback); },
        search: async (accountId, config) => {
          calls.push({ action: "search", accountId, config });
          if (qa.rejectSearch) throw new Error("平台要求验证，请先完成验证");
          return emit({ ...empty(accountId), ...config, runId: runId(++run), revision: 1, phase: "searching", active: true, message: "正在搜索「" + config.keyword + "」" });
        },
        stop: async (accountId) => {
          calls.push({ action: "stop", accountId });
          return emit({ ...states[accountId], revision: states[accountId].revision + 1, phase: "stopped", active: false, message: "已停止查找，保留当前结果" });
        },
        openConversation: async (accountId, row) => {
          calls.push({ action: "conversation", accountId, creator: row });
          if (qa.rejectConversation) throw new Error("该达人暂未开放私信");
          if (qa.delayConversation) await new Promise((resolve) => { qa.finishConversation = resolve; });
          return { status: "opened", url: "https://www.xiaohongshu.com/message", recipientId: row.userId };
        },
        openProfile: async (accountId, row) => {
          calls.push({ action: "profile", accountId, creator: row });
          if (qa.delayProfile) await new Promise((resolve) => { qa.finishProfile = resolve; });
          return { status: "opened", url: row.profileUrl };
        },
        openTaskPage: async (accountId) => {
          calls.push({ action: "task-page", accountId });
          if (qa.rejectTaskPage) throw new Error("任务页面暂不可用，请重新查找");
          return { status: "opened", url: "https://www.xiaohongshu.com/search_result?keyword=fixture-task" };
        },
      },
    };
    globalThis.qa = { calls, states, reads, emit, broadcast, accountStatus, creator, empty, runId, rejectSearch: false, rejectConversation: false };
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(process.env.UI_TEST_URL || "http://127.0.0.1:5180/");
  await page.getByRole("button", { name: "找达人", exact: true }).click();
  const panel = page.getByRole("region", { name: "找达人", exact: true });
  await panel.getByText("暂无达人", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("达人粉丝量范围").locator("option").count(), 8);
  await page.getByRole("button", { name: "查找达人", exact: true }).click();
  await page.getByText("请输入 1 至 80 字的行业或领域关键词", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("行业关键词").evaluate((element) => element === document.activeElement), true);
  await page.getByLabel("行业关键词").fill("  护肤领域  ");
  await page.getByLabel("达人粉丝量范围").selectOption("custom");
  await page.getByLabel("最低粉丝量").fill("10000");
  await page.getByLabel("最高粉丝量").fill("5000");
  await page.getByRole("button", { name: "查找达人", exact: true }).click();
  await page.getByText("最高粉丝量不能小于最低粉丝量", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => qa.calls.length), 0);
  await page.getByLabel("最高粉丝量").fill("50000");
  await page.getByLabel("行业关键词").press("Enter");
  await page.getByRole("button", { name: "停止查找", exact: true }).waitFor();
  await panel.getByText("正在搜索「护肤领域」", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => qa.calls[0]), { action: "search", accountId: "creator-a", config: { keyword: "护肤领域", minFollowers: 10000, maxFollowers: 50000, limit: 30 } });
  await page.evaluate(() => {
    qa.reads["creator-a"](qa.empty("creator-a"));
    qa.emit({ ...qa.states["creator-a"], revision: 2, scanned: 3, creators: [
      qa.creator(1), qa.creator(4, { nickname: "粉丝范围不符", followers: 500 }), qa.creator(5, { nickname: "缺少粉丝量", followers: null }),
    ] });
  });
  await panel.getByText("已找到 1 位达人", { exact: true }).waitFor();
  assert.equal(await panel.locator(".creator-card").count(), 1);
  assert.equal(await page.getByRole("button", { name: "停止查找", exact: true }).isEnabled(), true);
  const firstCard = await panel.locator(".creator-card").first().elementHandle();
  await page.evaluate(() => qa.emit({ ...qa.states["creator-a"], revision: 3, scanned: 4, creators: [
    ...qa.states["creator-a"].creators, qa.creator(1), qa.creator(2, { followers: 45000, followerLabel: "4.5万", likes: 24680, noteCount: 123 }),
  ] }));
  await panel.getByText("已找到 2 位达人", { exact: true }).waitFor();
  assert.equal(await panel.locator(".creator-card").count(), 2);
  assert.equal(await firstCard.evaluate((element) => element === document.querySelector(".creator-card")), true);
  assert.equal(await panel.getByRole("progressbar").count(), 0);
  assert.doesNotMatch(await panel.innerText(), /核验|候选|匹配依据|证据不足|粉丝范围不符|缺少粉丝量/);
  await page.screenshot({ path: path.join(output, "creators-stream-1440.png"), animations: "disabled" });
  assert.equal(await page.getByLabel("私信达人 认真护肤的林同学", { exact: true }).isEnabled(), true);
  assert.equal(await page.getByLabel("打开达人主页 认真护肤的林同学", { exact: true }).isEnabled(), true);
  await page.getByRole("button", { name: "返回小红书首页", exact: true }).click();
  await page.getByRole("button", { name: "刷新嵌入页面", exact: true }).click();
  assert.equal(await page.evaluate(() => qa.states["creator-a"].phase), "searching");
  assert.equal(await page.locator(".browser-label .status-dot").getAttribute("class").then((value) => value.includes("running")), false, "Background search is not foreground collection");
  await page.evaluate(() => { qa.delayProfile = true; });
  await page.getByLabel("打开达人主页 认真护肤的林同学", { exact: true }).click();
  await panel.getByText("打开中", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "停止查找", exact: true }).isEnabled(), true, "Opening a profile must not lock stop");
  assert.equal(await page.getByRole("button", { name: "刷新嵌入页面", exact: true }).isDisabled(), true, "Foreground navigation is serialized");
  await page.evaluate(() => qa.emit({ ...qa.states["creator-a"], revision: 4, scanned: 5, creators: [...qa.states["creator-a"].creators, qa.creator(6, { nickname: "搜索中新增的达人" })] }));
  await panel.getByText("搜索中新增的达人", { exact: true }).waitFor();
  await panel.getByText("已找到 3 位达人", { exact: true }).waitFor();
  await page.evaluate(() => { qa.delayProfile = false; qa.finishProfile(); });
  await page.getByText("已打开“认真护肤的林同学”的主页。", { exact: false }).waitFor();
  const shownAddress = await page.locator(".address-field").textContent();
  assert.ok(shownAddress.includes("65b200000000000000000001"));
  assert.doesNotMatch(shownAddress, /xsec_token/);
  assert.equal(await page.evaluate(() => qa.calls.filter((call) => call.action === "stop").length), 0, "Foreground browsing never stops the background search");
  await page.evaluate(() => { qa.rejectConversation = true; });
  await page.getByLabel("私信达人 认真护肤的林同学", { exact: true }).click();
  await panel.getByRole("alert", { name: "达人页面打开失败" }).getByText("该达人暂未开放私信", { exact: true }).waitFor();
  await panel.getByText("正在搜索「护肤领域」", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "停止查找", exact: true }).isEnabled(), true);
  assert.equal(await page.evaluate(() => qa.states["creator-a"].phase), "searching");
  await page.evaluate(() => { qa.rejectConversation = false; });
  await page.screenshot({ path: path.join(output, "creators-background-interactive-1440.png"), animations: "disabled" });
  await page.evaluate(() => {
    qa.broadcast({ ...qa.states["creator-a"], revision: 1, creators: [] });
    qa.broadcast({ ...qa.empty("creator-b"), runId: "foreign", revision: 99, phase: "completed", creators: [qa.creator(3)] });
  });
  assert.equal(await panel.locator(".creator-card").count(), 3);
  await page.evaluate(() => qa.emit({ ...qa.states["creator-a"], revision: 5, phase: "completed", active: false, scanned: 6, message: "查找完成" }));
  await page.getByRole("button", { name: "查找达人", exact: true }).waitFor();
  for (const name of ["返回小红书首页", "刷新嵌入页面"]) {
    await page.evaluate(() => qa.accountStatus("creator-a", { capture: { active: true } }));
    await page.waitForFunction(() => document.querySelector('[aria-label="私信达人 认真护肤的林同学"]').disabled);
    assert.equal(await page.getByRole("button", { name, exact: true }).isEnabled(), true, "Browser navigation retains capture-stop behavior");
    await page.getByRole("button", { name, exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('[aria-label="私信达人 认真护肤的林同学"]').disabled);
  }
  await page.evaluate(() => qa.accountStatus("creator-a", { operationActive: true, operationKind: "like-note" }));
  await page.waitForFunction(() => document.querySelector('[aria-label="刷新嵌入页面"]').disabled);
  assert.equal(await page.getByRole("button", { name: "返回小红书首页", exact: true }).isDisabled(), true, "Active foreground automation remains mutually exclusive");
  await page.evaluate(() => qa.accountStatus("creator-a", { operationActive: false, operationKind: "" }));
  await page.waitForFunction(() => !document.querySelector('[aria-label="刷新嵌入页面"]').disabled);
  assert.equal(await panel.locator(".creator-followers").first().textContent(), "1.2万粉丝");
  assert.equal(await panel.getByText("查看匹配依据", { exact: true }).count(), 0);
  await page.setViewportSize({ width: 820, height: 900 });
  await page.getByLabel("打开达人主页 认真护肤的林同学", { exact: true }).click();
  await page.getByRole("button", { name: "返回达人卡片" }).click();
  await page.getByLabel("私信达人 认真护肤的林同学", { exact: true }).click();
  await page.getByRole("button", { name: "返回达人卡片" }).click();
  for (const width of [1440, 980]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: path.join(output, `creators-${width}.png`), animations: "disabled" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "No page-level horizontal overflow");
    const list = await panel.locator(".creator-list").boundingBox();
    assert.ok(list.height >= 120, "Creator list retains usable height");
    const tiles = await panel.locator(".creator-card").evaluateAll((cards) => cards.slice(0, 2).map((card) => card.getBoundingClientRect().toJSON()));
    assert.ok(tiles[1].x > tiles[0].x && tiles[1].y === tiles[0].y && Math.abs(tiles[0].width - tiles[0].height) < 2, "Compact square tiles sit side by side");
    assert.equal(await panel.locator(".creator-card").evaluateAll((cards) => cards.every((card) => {
      const bounds = card.getBoundingClientRect();
      return [...card.querySelectorAll("h2, p, button")].every((child) => {
        const childBounds = child.getBoundingClientRect();
        return childBounds.left >= bounds.left && childBounds.right <= bounds.right + 1;
      });
    })), true, "Card contents stay inside their card");
  }
  await page.evaluate(() => { qa.delayConversation = true; });
  await page.getByLabel("私信达人 认真护肤的林同学", { exact: true }).click();
  await panel.getByText("打开中", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("私信达人 认真护肤的林同学", { exact: true }).evaluate((button) => button.scrollWidth <= button.clientWidth), true, "Opening label remains inside its fixed-width button");
  await page.evaluate(() => { qa.delayConversation = false; qa.finishConversation(); });
  const conversation = await page.evaluate(() => qa.calls.find((call) => call.action === "conversation"));
  assert.equal(conversation.accountId, "creator-a");
  assert.equal(conversation.creator.userId, "65b200000000000000000001");
  assert.ok(conversation.creator.profileUrl.includes("xsec_token=public-fixture"));
  await page.getByText("已打开与“认真护肤的林同学”的私信会话。", { exact: false }).waitFor();
  await page.evaluate(() => { qa.rejectConversation = true; });
  await page.getByLabel("私信达人 认真护肤的林同学", { exact: true }).click();
  await panel.getByText("该达人暂未开放私信", { exact: true }).waitFor();
  await page.getByLabel("行业关键词").fill("瑜伽");
  await page.getByLabel("达人粉丝量范围").selectOption("all");
  await page.getByRole("button", { name: "查找达人", exact: true }).click();
  await page.getByRole("button", { name: "停止查找", exact: true }).waitFor();
  await page.evaluate(() => {
    qa.broadcast({ ...qa.empty("creator-a"), runId: qa.runId(1), revision: 999, phase: "completed", creators: [qa.creator(1)] });
  });
  assert.equal(await panel.locator(".creator-card").count(), 0, "A retired run cannot replace a new search");
  await page.evaluate(() => qa.emit({ ...qa.states["creator-a"], runId: qa.runId(2), revision: 2, phase: "searching", active: true, creators: [qa.creator(3, { nickname: "瑜伽记录", followers: null, followerLabel: "" })] }));
  await panel.getByText("搜索页未显示粉丝量", { exact: true }).waitFor();
  await page.evaluate(() => { qa.rejectConversation = false; qa.delayConversation = true; });
  await page.getByLabel("私信达人 瑜伽记录", { exact: true }).click();
  await panel.getByText("打开中", { exact: true }).waitFor();
  await page.getByRole("button", { name: "停止查找", exact: true }).click();
  await panel.getByText("已停止查找，保留当前结果", { exact: true }).waitFor();
  assert.equal((await page.evaluate(() => qa.calls.find((call) => call.action === "stop"))).accountId, "creator-a");
  await page.getByRole("tab", { name: /达人测试乙/ }).click();
  await panel.getByText("暂无达人", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("行业关键词").inputValue(), "");
  await page.getByRole("tab", { name: /达人测试甲/ }).click();
  await panel.getByText("瑜伽记录", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("私信达人 瑜伽记录", { exact: true }).isDisabled(), true, "Foreground lock survives an account switch");
  await page.getByRole("tab", { name: /达人测试乙/ }).click();
  await panel.getByText("暂无达人", { exact: true }).waitFor();
  const accountBUrl = await page.locator(".address-field").textContent();
  await page.evaluate(() => { qa.delayConversation = false; qa.finishConversation(); });
  await page.getByText("已打开与“瑜伽记录”的私信会话。", { exact: false }).waitFor();
  assert.equal(await page.locator(".address-field").textContent(), accountBUrl, "Late account A opening must not change account B's URL");
  await page.getByLabel("行业关键词").fill("咖啡");
  await page.getByLabel("达人粉丝量范围").selectOption("under-1k");
  await page.getByRole("button", { name: "查找达人", exact: true }).click();
  await page.getByRole("button", { name: "停止查找", exact: true }).waitFor();
  await page.evaluate(() => {
    qa.broadcast({ ...qa.empty("creator-a"), runId: "late-a", revision: 1000, phase: "completed", creators: [qa.creator(1)] });
    qa.emit({ ...qa.states["creator-b"], revision: 2, phase: "completed", active: false, creators: [qa.creator(4, { nickname: "咖啡记录", followers: 500, followerLabel: "500" })], message: "查找完成" });
  });
  await panel.getByText("咖啡记录", { exact: true }).waitFor();
  assert.equal(await panel.getByText("瑜伽记录", { exact: true }).count(), 0);
  await page.getByRole("tab", { name: /达人测试甲/ }).click();
  await panel.getByText("瑜伽记录", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("行业关键词").inputValue(), "瑜伽");
  assert.equal(await page.getByLabel("达人粉丝量范围").inputValue(), "all");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("xhs-collector-workspaces-v2"))["creator-a"].creators?.snapshot?.creators?.[0]?.nickname === "瑜伽记录");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("xhs-collector-account-cache-v2")).activeAccountId === "creator-a");
  await page.reload();
  await panel.getByText("瑜伽记录", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("行业关键词").inputValue(), "瑜伽");
  await page.evaluate(() => { qa.rejectSearch = true; });
  await page.getByRole("button", { name: "查找达人", exact: true }).click();
  await panel.getByText("平台要求验证，请先完成验证", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "查找达人", exact: true }).isEnabled(), true);
  await page.evaluate(() => { qa.rejectSearch = false; });
  await page.getByRole("button", { name: "查找达人", exact: true }).click();
  await page.getByRole("button", { name: "停止查找", exact: true }).waitFor();
  await page.evaluate(() => qa.emit({ ...qa.states["creator-a"], revision: 2, phase: "paused", active: false, message: "平台要求验证，请检查任务页面" }));
  await panel.getByText("平台要求验证，请检查任务页面", { exact: true }).waitFor();
  const foregroundBeforeTaskPage = await page.locator(".address-field").textContent();
  await page.getByRole("button", { name: "检查任务页面", exact: true }).click();
  assert.equal((await page.evaluate(() => qa.calls.find((call) => call.action === "task-page"))).accountId, "creator-a");
  assert.equal(await page.locator(".address-field").textContent(), foregroundBeforeTaskPage, "Opening validation task page must not replace foreground URL");
  await page.evaluate(() => { qa.rejectTaskPage = true; });
  await page.getByRole("button", { name: "检查任务页面", exact: true }).click();
  await panel.getByRole("alert", { name: "达人页面打开失败" }).getByText("任务页面暂不可用，请重新查找", { exact: true }).waitFor();
  await panel.getByText("平台要求验证，请检查任务页面", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "查找达人", exact: true }).isEnabled(), true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.screenshot({ path: path.join(output, "creators-error-980.png"), animations: "disabled" });
  await page.getByLabel("行业关键词").fill("恢复搜索");
  await page.getByRole("button", { name: "查找达人", exact: true }).click();
  await page.getByRole("button", { name: "停止查找", exact: true }).waitFor();
  await page.evaluate(() => qa.emit({ ...qa.states["creator-a"], revision: 2, phase: "searching", active: true, creators: [qa.creator(7, { nickname: "重启前已找到的达人" })] }));
  await panel.getByText("重启前已找到的达人", { exact: true }).waitFor();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("xhs-collector-workspaces-v2"))["creator-a"].creators?.snapshot?.phase === "searching");
  await page.reload();
  await panel.getByText("重启前已找到的达人", { exact: true }).waitFor();
  await page.waitForFunction(() => typeof qa.reads["creator-a"] === "function");
  await page.evaluate(() => qa.reads["creator-a"](qa.empty("creator-a")));
  await panel.getByText("上次查找已中断，可重新查找", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "查找达人", exact: true }).isEnabled(), true);
  assert.equal(await page.getByLabel("行业关键词").inputValue(), "恢复搜索");
  await page.getByRole("button", { name: "查找达人", exact: true }).click();
  await page.getByRole("button", { name: "停止查找", exact: true }).waitFor();
  await page.evaluate(() => qa.emit({ ...qa.states["creator-a"], revision: 2, phase: "completed", active: false, creators: [qa.creator(8, { nickname: "重启后新找到的达人" })], message: "查找完成" }));
  await panel.getByText("重启后新找到的达人", { exact: true }).waitFor();
  await page.evaluate(() => {
    Object.assign(globalThis.collectorDesktop.creators, {
      setPaneBounds: (_accountId, bounds) => { qa.lastPaneBounds = bounds; },
      paneBack: async () => true,
      openProfile: async (_accountId, row) => ({ target: "pane", status: "opened", url: row.profileUrl }),
    });
  });
  await page.getByLabel("打开达人主页 重启后新找到的达人", { exact: true }).click();
  const detail = page.getByRole("region", { name: "达人网页" });
  await detail.waitFor();
  const cardBounds = await panel.boundingBox();
  const detailBounds = await detail.boundingBox();
  assert.ok(detailBounds.x >= cardBounds.x + cardBounds.width - 1);
  assert.ok(await page.evaluate(() => qa.lastPaneBounds.width > 300 && qa.lastPaneBounds.height > 200));
  await detail.getByRole("button", { name: "关闭达人网页" }).click();
  assert.equal(await page.evaluate(() => qa.lastPaneBounds), null);
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("xhs-collector-workspaces-v2"));
    saved["creator-a"].creators = {
      keyword: "家居", preset: "10k-50k", minFollowers: "123", maxFollowers: "456", limit: 30,
      snapshot: { accountId: "creator-a", runId: "previous-run", phase: "completed", keyword: "家居", relevanceVersion: 2,
        creators: [qa.creator(9, { nickname: "旧版已保存达人", outcome: "matched" })], candidateCards: [qa.creator(3, { nickname: "旧候选" })], message: "已核验 3 位作者" },
    };
    window.addEventListener("pagehide", () => localStorage.setItem("xhs-collector-workspaces-v2", JSON.stringify(saved)), { once: true });
  });
  await page.reload();
  await panel.getByText("旧版已保存达人", { exact: true }).waitFor();
  await page.waitForFunction(() => typeof qa.reads["creator-a"] === "function");
  await page.evaluate(() => qa.reads["creator-a"](qa.empty("creator-a")));
  await panel.getByText("已找到 1 位达人", { exact: true }).waitFor();
  assert.doesNotMatch(await panel.innerText(), /核验|旧候选|匹配依据/);
  assert.equal(await page.getByLabel("行业关键词").inputValue(), "家居");
  assert.equal(await page.getByLabel("达人粉丝量范围").inputValue(), "10k-50k");
  assert.equal(await page.getByRole("button", { name: "查找达人", exact: true }).isEnabled(), true);
  await page.screenshot({ path: path.join(output, "creators-legacy-980.png"), animations: "disabled" });
  assert.deepEqual(errors, []);
  console.log("PASS: background incremental cards, profile/chat while searching, independent stop/navigation/error locks, capture-stop browser navigation, foreground automation exclusion, owner-account late results, task validation page, screenshots and restart recovery");
} finally { await browser.close(); }
