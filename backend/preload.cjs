const { contextBridge, ipcRenderer } = require("electron");

const subscribe = (channel, callback) => {
  if (typeof callback !== "function") throw new TypeError("订阅回调必须是函数");
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

const accountIdOf = (value) => typeof value === "string" ? value : value?.accountId;
const nameOf = (value) => typeof value === "string" ? value : value?.name;

const accounts = Object.freeze({
  list: () => ipcRenderer.invoke("accounts:list"),
  add: (options = {}) => ipcRenderer.invoke("accounts:add", {
    name: nameOf(options),
    ...(typeof options === "object" && options?.platform ? { platform: options.platform } : {}),
  }),
  switch: (account) => ipcRenderer.invoke("accounts:switch", { accountId: accountIdOf(account) }),
  rename: (account, name) => ipcRenderer.invoke("accounts:rename", {
    accountId: accountIdOf(account),
    name: name ?? (typeof account === "object" ? account?.name : undefined),
  }),
  remove: (account, options = {}) => ipcRenderer.invoke("accounts:remove", {
    accountId: accountIdOf(account),
    clearData: typeof account === "object" && Object.hasOwn(account, "clearData") ? account.clearData : options.clearData,
  }),
  status: (account) => ipcRenderer.invoke("accounts:status", { accountId: accountIdOf(account) }),
  refreshStatus: (account) => ipcRenderer.invoke("accounts:refresh-status", { accountId: accountIdOf(account) }),
  onChanged: (callback) => subscribe("accounts:changed", callback),
  onStatus: (callback) => subscribe("account:status", callback),
});

const ai = Object.freeze({
  getSettings: () => ipcRenderer.invoke("ai:get-settings"),
  saveSettings: (settings = {}) => ipcRenderer.invoke("ai:save-settings", settings),
  testConnection: () => ipcRenderer.invoke("ai:test-connection"),
  listModels: (draft) => ipcRenderer.invoke("ai:list-models", draft === undefined ? undefined : {
    baseUrl: draft?.baseUrl, apiKey: draft?.apiKey,
  }),
  analyze: (request) => ipcRenderer.invoke("ai:analyze", request),
  cancel: (requestId) => ipcRenderer.invoke("ai:cancel", { requestId }),
  onProgress: (callback) => subscribe("ai:progress", callback),
});

const updates = Object.freeze({
  getState: () => ipcRenderer.invoke("updates:get-state"),
  check: () => ipcRenderer.invoke("updates:check"),
  download: () => ipcRenderer.invoke("updates:download"),
  install: () => ipcRenderer.invoke("updates:install"),
  setPreferences: (preferences) => ipcRenderer.invoke("updates:set-preferences", { autoCheck: preferences?.autoCheck }),
  openRelease: () => ipcRenderer.invoke("updates:open-release"),
  onState: (callback) => subscribe("updates:state", callback),
});

const directMessages = Object.freeze({
  collect: (accountId, notes) => ipcRenderer.invoke("direct-messages:collect", { accountId, notes }),
  review: (accountId, config) => ipcRenderer.invoke("direct-messages:review", { accountId, config }),
  start: (accountId, reviewId) => ipcRenderer.invoke("direct-messages:start", { accountId, reviewId }),
  stop: (accountId) => ipcRenderer.invoke("direct-messages:stop", { accountId }),
  getState: (accountId) => ipcRenderer.invoke("direct-messages:state", { accountId }),
  onProgress: (callback) => subscribe("direct-messages:progress", callback),
});

const creators = Object.freeze({
  setPaneBounds: (accountId, bounds) => ipcRenderer.send("creators:pane-bounds", { accountId, bounds }),
  paneBack: (accountId) => ipcRenderer.invoke("creators:pane-back", accountId),
  search: (accountId, query) => ipcRenderer.invoke("creators:search", { accountId, query }),
  stop: (accountId) => ipcRenderer.invoke("creators:stop", { accountId }),
  getState: (accountId) => ipcRenderer.invoke("creators:state", { accountId }),
  openProfile: (accountId, creator) => ipcRenderer.invoke("creators:open-profile", { accountId, creator }),
  openConversation: (accountId, creator) => ipcRenderer.invoke("creators:open-conversation", { accountId, creator }),
  openTaskPage: (accountId) => ipcRenderer.invoke("creators:open-task-page", { accountId }),
  onProgress: (callback) => subscribe("creators:progress", callback),
});

contextBridge.exposeInMainWorld("collectorDesktop", {
  isDesktop: true,
  accounts,
  ai,
  imageModel: Object.freeze({
    testConnection: () => ipcRenderer.invoke('image-model:test-connection'),
    getSettings: () => ipcRenderer.invoke("image-model:get-settings"),
    saveSettings: (settings) => ipcRenderer.invoke("image-model:save-settings", settings),
    listModels: () => ipcRenderer.invoke("image-model:list-models"),
  }),
  updates,
  directMessages,
  creators,
  brand: Object.freeze({
    get: accountId => ipcRenderer.invoke('note-clone:brand-read', { accountId }),
    chat: (accountId, revision, message) => ipcRenderer.invoke('note-clone:brand-update', { accountId, revision, message }),
    edit: (accountId, revision, changes) => ipcRenderer.invoke('note-clone:brand-update', { accountId, revision, changes }),
    reset: (accountId, revision) => ipcRenderer.invoke('note-clone:brand-update', { accountId, revision, reset: true }),
    cancel: accountId => ipcRenderer.invoke('note-clone:brand-cancel', { accountId }),
  }),
  noteCovers: Object.freeze({
    get: (accountId, { id, sources, fromDetail }) => ipcRenderer.invoke('note-covers:get', { accountId, id, sources, fromDetail: fromDetail === true }),
  }),
  operations: Object.freeze({
    start: (accountId, config) => ipcRenderer.invoke('operations:start', { accountId, config }),
    stop: accountId => ipcRenderer.invoke('operations:stop', { accountId }),
    getState: accountId => ipcRenderer.invoke('operations:state', { accountId }),
    onProgress: callback => subscribe('operations:progress', callback),
  }),
  noteClone: Object.freeze({
    start: (accountId, note) => ipcRenderer.invoke('note-clone:start', { accountId, note }),
    retry: (accountId, note, target) => ipcRenderer.invoke('note-clone:retry', { accountId, note, target }),
    regenerate: (accountId, note, target) => ipcRenderer.invoke('note-clone:regenerate', { accountId, note, target }),
    getState: (accountId, sourceId) => ipcRenderer.invoke('note-clone:state', { accountId, sourceId }),
    cancel: (accountId, runId) => ipcRenderer.invoke('note-clone:cancel', { accountId, runId }),
    onProgress: callback => subscribe('note-clone:progress', callback),
    getAsset: (accountId, sourceId, assetId) => ipcRenderer.invoke('note-clone:asset', { accountId, sourceId, assetId }),
    remove: (accountId, sourceId) => ipcRenderer.invoke('note-clone:remove', { accountId, sourceId }),
    detail: (accountId, note) => ipcRenderer.invoke("note-clone:detail", { accountId, note }),
    export: (accountId, draft) => ipcRenderer.invoke("note-clone:export", { accountId, draft }),
  }),
  listAccounts: accounts.list,
  addAccount: accounts.add,
  createAccount: accounts.add,
  switchAccount: accounts.switch,
  renameAccount: accounts.rename,
  removeAccount: accounts.remove,
  getAccountStatus: accounts.status,
  checkAccountLogin: accounts.refreshStatus,
  onAccountsChanged: accounts.onChanged,
  onAccountStatus: accounts.onStatus,
  navigate: (accountId, url) => ipcRenderer.invoke("browser:navigate", { accountId, url }),
  openNote: (accountId, note) => ipcRenderer.invoke("browser:open-note", { accountId, note }),
  operateNote: (accountId, task) => ipcRenderer.invoke("browser:operate-note", { accountId, task }),
  startTask: (accountId, task) => ipcRenderer.invoke("browser:start-task", { accountId, task }),
  stopTask: (accountId) => ipcRenderer.invoke("browser:stop-task", { accountId }),
  reload: (accountId) => ipcRenderer.invoke("browser:reload", { accountId }),
  home: (accountId) => ipcRenderer.invoke("browser:home", { accountId }),
  setMuted: (accountId, muted) => ipcRenderer.invoke("browser:set-muted", { accountId, muted: Boolean(muted) }),
  setBrowserBounds: (bounds) => ipcRenderer.send("browser:set-bounds", bounds),
  setDataDashboardOpen: (open) => ipcRenderer.send("window:set-data-dashboard-open", Boolean(open)),
  onCapture: (callback) => subscribe("collector:capture", callback),
  onNavigation: (callback) => subscribe("browser:navigation", callback),
  onStatus: (callback) => subscribe("collector:status", callback),
});
