import { useEffect, useRef } from 'react';
import { IconDots, IconChevronDown } from '@tabler/icons-react';

export function ActionMenu({ children }) {
  const ref = useRef(null);
  useEffect(() => {
    const closeOutside = (event) => {
      if (!ref.current?.contains(event.target)) ref.current?.removeAttribute("open");
    };
    const closeOnEscape = (event) => {
      if (event.key !== "Escape" || !ref.current?.open) return;
      ref.current.removeAttribute("open");
      ref.current.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);
  return (
    <details className="action-menu" ref={ref}>
      <summary className="button" title="更多操作"><IconDots size={16} aria-hidden="true" /><span>更多</span><IconChevronDown size={12} aria-hidden="true" /></summary>
      <div className="action-menu-items" onClick={(event) => {
        const button = event.target.closest("button");
        if (button && !button.disabled) {
          ref.current.removeAttribute("open");
          ref.current.querySelector("summary")?.focus();
        }
      }}>{children}</div>
    </details>
  );
}
