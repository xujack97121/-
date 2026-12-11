import { useLayoutEffect, useRef } from "react";

export function CreatorPagePane({ accountId, nickname, api, hidden, busy, onClose, notify }) {
  const surface = useRef(null);
  useLayoutEffect(() => {
    const element = surface.current;
    const sync = () => {
      const rect = element.getBoundingClientRect();
      const left = Math.max(0, Math.ceil(rect.left));
      const top = Math.max(0, Math.ceil(rect.top));
      const width = Math.floor(Math.min(innerWidth, rect.right)) - left;
      const height = Math.floor(Math.min(innerHeight, rect.bottom)) - top;
      api.setPaneBounds(accountId, !hidden && width > 1 && height > 1 ? { x: left, y: top, width, height } : null);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
      api.setPaneBounds(accountId, null);
    };
  }, [accountId, api, hidden]);
  const back = async () => {
    try { if (!await api.paneBack(accountId)) notify("已经是这个面板的第一页。", "info"); }
    catch { notify("暂时无法后退，请重新打开达人卡片。", "error"); }
  };
  return <section className="creator-page-pane" aria-label="达人网页">
    <header><strong title={nickname}>{nickname}</strong><span>{busy ? "正在打开…" : "小红书网页"}</span>
      <button className="button" type="button" onClick={back} disabled={busy}>后退</button>
      <button className="button" type="button" onClick={onClose} aria-label="关闭达人网页">关闭</button>
    </header>
    <div className="creator-page-surface" ref={surface} />
  </section>;
}
