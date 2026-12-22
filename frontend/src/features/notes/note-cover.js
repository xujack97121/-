import { useEffect, useMemo, useState } from 'react';

export function coverSource(value) {
  if (typeof value !== "string" || value.length > 4096) return "";
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port || !url.hostname.endsWith(".xhscdn.com")) return "";
    url.protocol = "https:";
    return url.href;
  } catch { return ""; }
}

export function useCover(accountId, row, card) {
  const sources = useMemo(() => [...new Set([
    row.coverUrl, ...(Array.isArray(row.coverAlternates) ? row.coverAlternates.slice(0, 3) : []), row.images?.[0],
  ].map(coverSource).filter(Boolean))], [row.coverUrl, row.coverAlternates, row.images]);
  const desktop = globalThis.collectorDesktop?.noteCovers;
  const useCache = Boolean(desktop && accountId && /^[a-f\d]{24}$/i.test(row.id));
  const [nearby, setNearby] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [cached, setCached] = useState(undefined);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!useCache) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setNearby(true);
      observer.disconnect();
    }, { rootMargin: '400px' });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [card, useCache]);
  useEffect(() => {
    setIndex(0);
    if (!useCache || !nearby) return;
    let current = true;
    let objectUrl;
    setCached(undefined);
    desktop.get(accountId, { id: row.id, sources, fromDetail: refresh > 0 }).then(result => {
      if (!current) return;
      if (result?.bytes?.length) {
        const type = result.type === 'jpg' ? 'jpeg' : result.type;
        objectUrl = URL.createObjectURL(new Blob([result.bytes], { type: `image/${type}` }));
      }
      setCached(objectUrl || null);
    }).catch(() => { if (current) setCached(null); });
    return () => {
      current = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [accountId, desktop, nearby, refresh, row.id, sources, useCache]);
  const src = useCache ? cached : sources[index];
  return {
    src, missing: !src && (!useCache || cached === null),
    failed: () => useCache ? setCached(null) : setIndex(index + 1),
    refresh: () => setRefresh(previous => previous + 1),
  };
}
