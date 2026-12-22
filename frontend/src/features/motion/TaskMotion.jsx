import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react';
import { scenes } from './Visuals.jsx';
import './motion.css';

const Scene = lazy(() => import('./TaskScene.jsx'));

export const TaskMotion = memo(function TaskMotion({ stage, variant = 'studio' }) {
  const [enabled, setEnabled] = useState(false);
  const [entered, setEntered] = useState(false);
  const host = useRef(null);
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let visible = false;
    const update = () => setEnabled(visible && !document.hidden && !reduced.matches);
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    observer.observe(host.current);
    document.addEventListener('visibilitychange', update);
    reduced.addEventListener('change', update);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
      reduced.removeEventListener('change', update);
    };
  }, []);
  const opening = variant === 'ribbon' && stage === 'idle' && !entered;
  useEffect(() => {
    if (variant === 'ribbon' && stage !== 'idle') setEntered(true);
  }, [stage, variant]);
  const playback = opening ? 'intro' : stage;
  const { Artwork } = scenes[variant];
  const still = <Artwork stage={stage}/>;
  return <span ref={host} aria-hidden="true" className={`task-motion motion-${variant}`} data-stage={stage}>
    {enabled ? <Suspense fallback={still}><Scene key={playback} stage={playback} variant={variant} onEntered={opening ? setEntered : null}/></Suspense> : still}
  </span>;
});
