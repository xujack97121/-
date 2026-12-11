const { platformNavigationUrl } = require("../platform/content-platforms.cjs");

function layoutCreatorPane(context, bounds) {
  context.creatorPaneBounds = bounds;
  const pane = context.creatorPane;
  if (!pane || pane.isDestroyed()) return;
  if (bounds) pane.view.setBounds(bounds);
  pane.view.setVisible(Boolean(bounds));
}

function createCreatorPane({ WebContentsView, window, context }) {
  if (context.disposed || !context.session || !window || window.isDestroyed()) throw new Error("账号页面已关闭");
  const view = new WebContentsView({ webPreferences: {
    session: context.session, sandbox: true, contextIsolation: true, nodeIntegration: false,
    webSecurity: true, allowRunningInsecureContent: false,
  } });
  const contents = view.webContents;
  let crashed = false;
  let closed = false;
  const guard = (event, legacyUrl, _inPlace, legacyMain = true) => {
    if ((event.isMainFrame ?? legacyMain) && !platformNavigationUrl(event.url ?? legacyUrl, "xhs")) event.preventDefault();
  };
  contents.on("will-navigate", guard);
  contents.on("will-redirect", guard);
  contents.on("render-process-gone", () => { crashed = true; });
  contents.setWindowOpenHandler(({ url }) => {
    const target = platformNavigationUrl(url, "xhs");
    if (target && !context.disposed) contents.loadURL(target).catch(() => {});
    return { action: "deny" };
  });
  contents.setUserAgent(context.view.webContents.getUserAgent());
  contents.setAudioMuted(context.view.webContents.isAudioMuted());
  view.setVisible(false);
  window.contentView.addChildView(view);
  const pane = {
    view, contents, ready: Promise.resolve(),
    isDestroyed: () => closed || contents.isDestroyed() || crashed || window.isDestroyed(),
    show: () => layoutCreatorPane(context, context.creatorPaneBounds),
    back() {
      const history = contents.navigationHistory;
      const index = history.getActiveIndex();
      if (index < 1) return false;
      history.goToIndex(index - 1);
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      if (context.creatorPane === pane) context.creatorPane = null;
      if (!window.isDestroyed() && !contents.isDestroyed()) window.contentView.removeChildView(view);
      if (!contents.isDestroyed()) contents.close();
    },
  };
  context.creatorPane = pane;
  return pane;
}

module.exports = { createCreatorPane, layoutCreatorPane };
