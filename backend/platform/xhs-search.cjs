class XhsNavigationError extends Error {}

function xhsPageTools() {
  const visible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  };
  const text = (element) => String(element?.innerText || element?.textContent || "").trim();
  const first = (root, selector) => [...root.querySelectorAll(selector)].find(visible);
  const blocked = (where) => {
    if (first(document, '[data-login-required="true"],.login-container,.login-modal,.login-dialog')) return "小红书要求登录，请" + where + "完成登录后重试";
    if (first(document, '#captcha,.captcha-container,.verify-container,[data-captcha]')) return "小红书要求验证，请" + where + "完成验证后重试";
    const notices = [...document.querySelectorAll('[role="alert"],.toast,.notification,.error-message,[data-platform-notice]')]
      .filter(visible).map(text).join("\n");
    return /频繁|操作过快|稍后再试|访问受限|账号异常|账号限制|今日.*上限/.test(notices) ? "平台限制了当前操作，请稍后再试" : "";
  };
  return { visible, text, first, blocked };
}

const XHS_PAGE_TOOLS = `(${xhsPageTools.toString()})()`;

function isXhsSearchPage(rawUrl, keyword, creatorSearch = false) {
  try {
    const url = new URL(rawUrl);
    const keywords = url.searchParams.getAll("keyword");
    const types = url.searchParams.getAll("type");
    return url.protocol === "https:" && ["xiaohongshu.com", "www.xiaohongshu.com"].includes(url.hostname)
      && !url.username && !url.password && !url.port && /^\/search_result\/?$/.test(url.pathname)
      && keywords.length === 1 && Boolean(keyword?.trim())
      && keywords[0].normalize("NFKC").trim() === keyword.normalize("NFKC").trim()
      && (!creatorSearch || (types.length <= 1 && [undefined, "0", "51"].includes(types[0])));
  } catch { return false; }
}

function isSearchTransition(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || !["xiaohongshu.com", "www.xiaohongshu.com"].includes(url.hostname)
      || url.username || url.password || url.port) return false;
    if (["/", "/explore", "/explore/"].includes(url.pathname)) return true;
    return /^\/search_result\/?$/.test(url.pathname) && url.searchParams.getAll("keyword").length <= 1
      && !url.searchParams.get("keyword")?.trim();
  } catch { return false; }
}

function isNoteTransition(rawUrl) {
  if (isSearchTransition(rawUrl)) return true;
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && ["www.xiaohongshu.com", "xiaohongshu.com"].includes(url.hostname)
      && !url.port && !url.username && !url.password && /^\/(?:search_result|user\/profile\/[a-f\d]{24})\/?$/i.test(url.pathname);
  } catch { return false; }
}

function navigationError(rawUrl, { creatorSearch, matchesNote }, status) {
  const where = creatorSearch ? "点击「检查任务页面」" : "在左侧网页";
  let location = "";
  try {
    const url = new URL(rawUrl);
    location = url.hostname + url.pathname;
  } catch {}
  if (status === 401 || /login|passport/i.test(location)) return "小红书要求登录，请" + where + "完成登录后重试";
  if (/captcha|verify|challenge|security|risk/i.test(location)) return "小红书要求验证，请" + where + "完成验证后重试";
  if (status === 403 || status === 429) return matchesNote ? "小红书限制了笔记访问，请稍后重试" : "小红书限制了搜索访问，请稍后重试";
  if (matchesNote) {
    if (status === 404 || /\/404\b/.test(location)) return "笔记暂时无法访问，请从小红书重新打开笔记并复制完整链接";
    if (isNoteTransition(rawUrl)) return "小红书未完成笔记跳转，请在左侧打开目标笔记后再点「采集评论」";
    return "当前页面与目标笔记不符，请检查笔记链接后重试";
  }
  if (isSearchTransition(rawUrl)) return "未进入指定的搜索页，小红书没有完成跳转。请" + where + "查看提示后重试";
  if (/\/search_result\/?$/.test(location)) return "搜索页与本次关键词或搜索类型不符，请重新搜索";
  return "未进入指定的搜索页，请" + where + "检查当前页面后重试";
}

function openXhsPage(contents, target, options) {
  const { signal, creatorSearch = false, matchesNote, onDocument, checkNote, timeoutMs = 20000 } = options;
  const keyword = new URL(target).searchParams.get("keyword");
  const matches = matchesNote || (url => isXhsSearchPage(url, keyword, creatorSearch));
  const transition = matchesNote ? isNoteTransition : isSearchTransition;
  const page = matchesNote ? "笔记页面" : "搜索页面";
  const previous = contents.getURL();
  return new Promise((resolve, reject) => {
    let committed = false;
    let ready = false;
    let finished = false;
    let transitionTimer;
    let settleTimer;
    const timeout = setTimeout(() => finish(new XhsNavigationError("小红书" + page + "加载超时，请检查网络后重试")), timeoutMs);
    const cancel = () => finish();
    function finish(error) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearTimeout(transitionTimer);
      clearTimeout(settleTimer);
      contents.removeListener("did-navigate", documentChanged);
      contents.removeListener("did-navigate-in-page", routeChanged);
      contents.removeListener("did-fail-provisional-load", failed);
      contents.removeListener("dom-ready", domReady);
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve();
    }
    // Allow the web app to mount the overlay and briefly restore the underlying feed URL.
    // When the layout is unknown, hand off to the normal comment listener after a bounded wait.
    function checkDetail(attempt = 0) {
      const timer = setTimeout(async () => {
        const detail = await checkNote();
        if (finished || settleTimer !== timer) return;
        settleTimer = undefined;
        if (!matches(contents.getURL())) return inspect();
        if (detail.blocked) return finish(new XhsNavigationError(detail.blocked));
        if (detail.ready || attempt >= 5) return finish();
        checkDetail(attempt + 1);
      }, attempt ? 500 : 700);
      settleTimer = timer;
    }
    async function inspect(expired = false) {
      if (finished) return;
      const current = contents.getURL();
      if (matches(current)) {
        clearTimeout(transitionTimer);
        transitionTimer = undefined;
        if (!ready) return;
        if (!matchesNote) return finish();
        if (!settleTimer) checkDetail();
        return;
      }
      clearTimeout(settleTimer);
      settleTimer = undefined;
      if (!expired && (transition(current) || current === "about:blank" || !current)) {
        transitionTimer ??= setTimeout(() => inspect(true), Math.min(matchesNote ? 10000 : 3000, timeoutMs));
        return;
      }
      if (expired && matchesNote && transition(current)) {
        const detail = await checkNote();
        if (finished) return;
        if (contents.getURL() !== current) return inspect(true);
        if (detail.blocked) return finish(new XhsNavigationError(detail.blocked));
      }
      finish(new XhsNavigationError(navigationError(current, options)));
    }
    function failed(_event, code, _description, _url, mainFrame) {
      if (mainFrame && code === -310) finish(new XhsNavigationError("小红书" + page + "反复重定向，请检查登录或验证状态后重试"));
    }
    function documentChanged(event, url, status) {
      const destination = event.url ?? url ?? contents.getURL();
      const code = event.httpResponseCode ?? status;
      if (destination !== contents.getURL()) return;
      if ([401, 403, 429].includes(code) || (matchesNote && code === 404)) return finish(new XhsNavigationError(navigationError(destination, options, code)));
      if (code >= 400) return finish(new XhsNavigationError("小红书" + page + "加载失败（HTTP " + code + "），请稍后重试"));
      if (code === -1) return;
      if (!committed && destination === previous && !transition(destination) && !matches(destination)) return;
      ready = false;
      clearTimeout(settleTimer);
      settleTimer = undefined;
      committed = true;
      onDocument?.();
      inspect();
    }
    function routeChanged(event, url, mainFrame) {
      if ((event.isMainFrame ?? mainFrame) === false) return;
      const destination = event.url ?? url ?? contents.getURL();
      if (destination !== contents.getURL() || (!committed && destination === previous)) return;
      inspect();
    }
    function domReady() {
      if (!committed && contents.getURL() === previous) return;
      loaded();
    }
    function loaded() {
      ready = true;
      inspect();
    }
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel);
    contents.on("did-navigate", documentChanged);
    contents.on("did-navigate-in-page", routeChanged);
    contents.on("did-fail-provisional-load", failed);
    contents.on("dom-ready", domReady);
    try {
      contents.loadURL(target).then(loaded, (error) => {
        if (finished) return;
        if (error.code === "ERR_ABORTED") {
          transitionTimer ??= setTimeout(() => inspect(true), Math.min(matchesNote ? 10000 : 3000, timeoutMs));
        } else finish(error);
      });
    } catch (error) { finish(error); }
  });
}

module.exports = { XHS_PAGE_TOOLS, XhsNavigationError, isXhsSearchPage, isSearchTransition, isNoteTransition, openXhsPage };
