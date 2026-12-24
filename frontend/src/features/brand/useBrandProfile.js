import { useEffect, useRef, useState } from 'react';
import { updateBrandFields } from '../../../../backend/ai/brand-fields.mjs';

const emptyProfile = { fields: {}, messages: [], revision: 0 };

function errorText(error) {
  return String(error?.message || '品牌档案暂时不可用').split('Error: ').pop().split(/https?:\/\//)[0].slice(0, 220);
}

// Keep in-flight interviews tied to their account when switching tabs or accounts.
export function useBrandProfile({ accountId, visible, preview, savePreview }) {
  const api = globalThis.collectorDesktop?.brand;
  const [sessions, setSessions] = useState({});
  const [refresh, setRefresh] = useState(0);
  const locks = useRef(new Set());
  const session = sessions[accountId] || {};
  const profile = api ? session.profile : preview || emptyProfile;

  const patch = values => setSessions(previous => ({
    ...previous, [accountId]: { ...previous[accountId], ...values },
  }));

  useEffect(() => {
    if (!api || !accountId || !visible) return;
    let current = true;
    api.get(accountId).then(saved => {
      if (!current || saved.accountId !== accountId) return;
      setSessions(previous => {
        const prior = previous[accountId];
        if (prior?.profile?.revision > saved.revision) return previous;
        return { ...previous, [accountId]: { ...prior, profile: saved, loadError: '' } };
      });
    }).catch(error => { if (current) patch({ loadError: errorText(error) }); });
    return () => { current = false; };
  }, [api, accountId, visible, refresh]);

  async function update(action, data) {
    if (!profile || locks.current.has(accountId)) return false;
    locks.current.add(accountId);
    patch({ pending: action, error: '' });
    try {
      if (api) {
        const saved = await api[action](accountId, profile.revision, data);
        if (saved.accountId !== accountId) throw new Error('品牌档案与当前账号不匹配');
        patch({ profile: saved, pending: '', ...(action !== 'edit' && { input: '' }) });
      } else {
        const fields = action === 'reset' ? {} : updateBrandFields(profile.fields, data, { manual: true });
        savePreview({ ...emptyProfile, fields, revision: profile.revision + 1 });
        patch({ pending: '' });
      }
      return true;
    } catch (error) {
      const message = errorText(error);
      patch({ pending: '', error: message });
      if (message.includes('重新载入')) setRefresh(value => value + 1);
      return false;
    } finally {
      locks.current.delete(accountId);
    }
  }

  return {
    profile: profile || emptyProfile,
    loading: !profile,
    loadError: session.loadError,
    reload: () => setRefresh(value => value + 1),
    canChat: Boolean(api),
    input: session.input || '',
    setInput: input => patch({ input, error: '' }),
    pending: session.pending,
    error: session.error,
    update,
    cancel: () => api.cancel(accountId).catch(error => patch({ error: errorText(error) })),
  };
}
