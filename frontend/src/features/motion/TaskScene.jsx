import { useEffect, useRef } from 'react';
import { Player } from '@remotion/player';
import { Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { scenes } from './Visuals.jsx';

function Timeline({ stage, variant, loop }) {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const { Artwork } = scenes[variant];
  if (!loop && frame === durationInFrames - 1) return <Artwork stage={stage}/>;
  const phase = loop ? frame / durationInFrames : interpolate(frame, [0, durationInFrames - 1], [0, 1], { easing: Easing.out(Easing.cubic) });
  const reveal = loop ? 1 : spring({ frame, fps, config: { damping: 16, stiffness: 116 } });
  const check = stage === 'done' ? spring({ frame: frame - 4, fps, config: { damping: 17, stiffness: 160 }, overshootClamping: true }) : 1;
  return <Artwork stage={stage} phase={phase} reveal={reveal} check={check}/>;
}

export default function TaskScene({ stage, variant, onEntered }) {
  const player = useRef(null);
  useEffect(() => {
    if (!onEntered) return;
    const current = player.current;
    const finish = () => onEntered(true);
    current.addEventListener('ended', finish);
    return () => current.removeEventListener('ended', finish);
  }, [onEntered]);
  const { width, height } = scenes[variant];
  const drifting = variant === 'ribbon' && stage === 'idle';
  const loop = drifting || ['reading', 'checking', 'capture', 'running', 'writing', 'drawing'].includes(stage);
  const fps = 30;
  const durationInFrames = drifting ? 8 * fps : loop ? 84 : 54;
  return <Player ref={player} component={Timeline} inputProps={{ stage, variant, loop }} durationInFrames={durationInFrames} fps={fps}
    compositionWidth={width} compositionHeight={height}
    autoPlay initiallyMuted moveToBeginningWhenEnded={false} loop={loop} controls={false} spaceKeyToPlayOrPause={false} clickToPlay={false}
    style={{ width: '100%', height: '100%' }}/>;
}
