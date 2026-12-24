const { readNoteDetail } = require('../capture/note-clone.cjs');
const { exportDraft } = require('./note-clone-export.cjs');

function registerCloneIpc({ ipcMain, assertMainRenderer, requireContext, isActive, getService, chooseFolder }) {
  for (const action of ['detail', 'start', 'retry', 'regenerate', 'cancel', 'state', 'asset', 'remove', 'export',
    'brand-read', 'brand-update', 'brand-cancel']) {
    ipcMain.handle(`note-clone:${action}`, async (event, payload) => {
      assertMainRenderer(event);
      const context = requireContext(payload?.accountId);
      const accountId = context.id;
      if (context.platform !== 'xhs' || !isActive(context)) throw new Error('请选择对应的小红书账号');
      const service = getService();
      const { sourceId, note, target, draft } = payload;
      switch (action) {
        case 'brand-read': return service.brands.read(accountId);
        case 'brand-update': return service.brands.update(context, payload, event.sender.id);
        case 'brand-cancel': return service.brands.cancel(accountId);
        case 'detail': return service.prepare(context, note);
        case 'start': case 'retry': case 'regenerate':
          return service.start(context, note, action, target);
        case 'state': return service.getState(accountId, sourceId);
        case 'cancel': return service.cancel(accountId, payload.runId);
        case 'asset': return service.store.asset(accountId, sourceId, payload.assetId);
        case 'remove': return service.remove(context, sourceId);
        case 'export': {
          const result = await chooseFolder();
          if (result.canceled || !result.filePaths.length || context.disposed || !isActive(context)) return null;
          const state = await service.getState(accountId, draft.sourceId);
          if (!state?.text) return exportDraft(result.filePaths[0], draft);
          const images = state.slots.map(slot => slot.assetId);
          return exportDraft(result.filePaths[0], { ...draft, images }, undefined,
            assetId => service.store.asset(accountId, draft.sourceId, assetId));
        }
      }
    });
  }
}

function createDetailReader({ withForegroundNavigation, findLiveNoteUrl, isActive }) {
  return (context, note, options) => {
    if (!isActive(context) || context.disposed) throw new Error('请切回原账号补读笔记');
    if (context.capture.pendingStartRunId) throw new Error('采集任务正在启动');
    return withForegroundNavigation(context, () => readNoteDetail(context, note, findLiveNoteUrl, options));
  };
}

module.exports = { registerCloneIpc, createDetailReader };
