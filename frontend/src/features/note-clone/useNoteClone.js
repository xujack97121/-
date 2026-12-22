import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DRAFT_LIMIT, fillDraft, mergeGeneration, newDraft } from './drafts.js';

const cleanError = error => String(error.message).split('Error: ').pop().split('https://')[0];
const reference = draft => ({ id: draft.sourceId, link: draft.link });

export function useNoteClone({ accountId, workspace, updateWorkspace, busy, notify }) {
  const api = globalThis.collectorDesktop?.noteClone;
  const draft = workspace.drafts.find(item => item.sourceId === workspace.ui.selectedDraft) || workspace.drafts[0];
  const sourceId = draft?.sourceId;
  const locks = useRef(new Set());
  const [reading, setReading] = useState({});
  const [states, setStates] = useState({});
  const state = states[accountId]?.[sourceId];
  const changeDraft = useCallback((id, updater, owner = accountId) => updateWorkspace(owner, current => {
    if (!current.drafts.some(item => item.sourceId === id)) return current;
    return { ...current, drafts: current.drafts.map(item => item.sourceId === id ? updater(item) : item) };
  }), [accountId, updateWorkspace]);

  const revisions = useRef(new Map());
  const sync = useCallback(snapshot => {
    if (!snapshot) return;
    const { accountId: owner, sourceId: id, revision } = snapshot;
    const key = `${owner}/${id}`;
    if ((revisions.current.get(key) ?? -1) > revision) return;
    revisions.current.set(key, revision);
    setStates(previous => ({ ...previous, [owner]: { ...previous[owner], [id]: snapshot } }));
    if (snapshot.text) changeDraft(id, item => mergeGeneration(item, snapshot), owner);
  }, [changeDraft]);
  useEffect(() => api?.onProgress?.(sync), [api, sync]);
  useEffect(() => {
    if (!api?.getState || !sourceId || !/^[a-f\d]{24}$/i.test(sourceId)) return;
    let current = true;
    api.getState(accountId, sourceId).then(value => { if (current) sync(value); }).catch(error => {
      if (current) changeDraft(sourceId, item => ({ ...item, notice: cleanError(error) }));
    });
    return () => { current = false; };
  }, [api, accountId, sourceId, sync, changeDraft]);

  const readDraft = async (item, link = item.link) => {
    if (!api?.detail || locks.current.has(accountId) || busy) return;
    locks.current.add(accountId);
    setReading(previous => ({ ...previous, [accountId]: item.sourceId }));
    try {
      const detail = await api.detail(accountId, { id: item.sourceId, link });
      if (detail?.id !== item.sourceId) throw new Error('未读取到对应的原笔记');
      changeDraft(item.sourceId, current => fillDraft(current, detail));
      return detail;
    } catch (error) {
      const notice = `原笔记同步失败。${cleanError(error)}`;
      changeDraft(item.sourceId, current => ({ ...current, notice }));
      notify(notice, 'error');
    } finally {
      locks.current.delete(accountId);
      setReading(previous => ({ ...previous, [accountId]: '' }));
    }
  };
  const generate = async (item, mode, target) => {
    if (!api?.start) return notify('图文复刻需要新版桌面工作台。', 'info');
    if (locks.current.has(accountId)) return notify('该账号正在处理另一篇笔记。', 'info');
    locks.current.add(accountId);
    try {
      sync(await api[mode](accountId, reference(item), target));
    } catch (error) { notify(cleanError(error), 'error'); }
    finally { locks.current.delete(accountId); }
  };
  const cloneNote = async note => {
    if (!note.id) return notify('笔记缺少 ID。', 'error');
    if (api && (busy || locks.current.has(accountId))) return notify('该账号正在执行任务，请结束后再点「一键复刻」。', 'info');
    const existing = workspace.drafts.find(item => item.sourceId === note.id);
    if (!existing && workspace.drafts.length >= DRAFT_LIMIT) return notify(`草稿已满（${DRAFT_LIMIT} 条），请先导出或删除草稿。`, 'error');
    const item = existing || newDraft(note);
    updateWorkspace(accountId, current => ({ ...current,
      drafts: current.drafts.some(row => row.sourceId === item.sourceId) ? current.drafts : [item, ...current.drafts],
      ui: { ...current.ui, activeTab: 'drafts', selectedDraft: item.sourceId, draftFrom: current.ui.activeTab },
    }));
    if (!api) return;
    const detail = await readDraft(item, note.link || item.link);
    if (detail && !existing) await generate(item, 'start');
  };
  const remove = async id => {
    try {
      if (/^[a-f\d]{24}$/i.test(id)) await api?.remove?.(accountId, id);
      revisions.current.delete(`${accountId}/${id}`);
      setStates(previous => ({ ...previous, [accountId]: { ...previous[accountId], [id]: undefined } }));
      updateWorkspace(accountId, current => ({ ...current, drafts: current.drafts.filter(item => item.sourceId !== id) }));
    } catch (error) { notify(cleanError(error), 'error'); }
  };
  const sourceNote = useMemo(() => sourceId && workspace.notes.find(note => note.id === sourceId), [sourceId, workspace.notes]);
  return { cloneNote, editor: { selectedId: sourceId, sourceNote, state, onDelete: remove, onChange: changeDraft,
    onRead: readDraft, readingId: reading[accountId], onGenerate: (mode, target) => generate(draft, mode, target),
    onCancel: () => api.cancel(accountId, state.runId).catch(error => notify(cleanError(error), 'error')) } };
}
