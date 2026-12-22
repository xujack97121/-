import { useId } from 'react';

const tau = Math.PI * 2;
const strokes = Array.from({ length: 13 }, (_, index) => index - 6);
const clamp = value => Math.max(0, Math.min(1, value));

function Ribbon({ stage, phase = 1, reveal = 1 }) {
  const id = useId();
  const active = stage === 'capture' || stage === 'running';
  const time = phase * tau;
  const drift = stage === 'idle' ? Math.sin(time) : 0;
  const scan = 8 + phase * 200;
  const amplitude = active ? 1.08 : .94;
  return <svg width="100%" height="100%" viewBox="0 0 216 44" fill="none">
    <defs>
      <linearGradient id={id} x1="0" x2="1" y1="0" y2="0">
        <stop stopColor="#ff4666" stopOpacity="0"/><stop offset=".21" stopColor="#ff526c"/>
        <stop offset=".52" stopColor="#fa8a71"/><stop offset=".79" stopColor="#876aff"/><stop offset="1" stopColor="#8c6afa" stopOpacity="0"/>
      </linearGradient>
      <clipPath id={`${id}-clip`}><rect width={216 * clamp(reveal)} height="44"/></clipPath>
    </defs>
    <g clipPath={`url(#${id}-clip)`}>
      {strokes.map(offset => {
        const pulse = Math.sin(time + offset * .23);
        const rise = (19 + offset * 2.5 + pulse * 9) * amplitude;
        const fall = (11 - offset * 3 + Math.cos(time + offset * .3) * 8) * amplitude;
        return <path key={offset} d={`M0 23 C41 23 ${53 + drift * 8} ${23 - rise} ${100 + drift * 5} 22 C137 ${22 + rise * .52} ${143 - drift * 5} ${22 + fall} 172 22 S195 22 216 22`}
          stroke={`url(#${id})`} opacity={active ? .68 : .51} strokeWidth={offset === 0 ? 1.7 : .85}/>;
      })}
      {active && <g opacity={Math.sin(phase * Math.PI)}>
        <path d={`M${scan} 4v36`} stroke="#f75070" strokeWidth="1.4"/>
        <circle cx={scan} cy="22" r="6" fill="#ff486c" opacity=".22"/><circle cx={scan} cy="22" r="2.5" fill="#f22b58"/>
      </g>}
    </g>
  </svg>;
}

const sparks = [[29,32,3],[50,81,2],[115,22,4],[125,63,2],[15,55,1.5],[96,87,2.5]];

function Studio({ stage, phase = 1, reveal = 1, check = 1 }) {
  const id = useId();
  const time = phase * tau;
  const writing = stage === 'writing';
  const drawing = stage === 'drawing';
  const reading = stage === 'reading' || stage === 'checking';
  const done = stage === 'done';
  const lift = Math.sin(time) * 2.7;
  return <svg width="100%" height="100%" viewBox="0 0 144 100" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <defs>
      <linearGradient id={`${id}-back`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#c9bfff"/><stop offset=".5" stopColor="#9878fa"/><stop offset="1" stopColor="#6041de"/></linearGradient>
      <linearGradient id={`${id}-front`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#fff8e5"/><stop offset=".32" stopColor="#ffb3a1"/><stop offset=".72" stopColor="#ff6279"/><stop offset="1" stopColor="#de3461"/></linearGradient>
      <linearGradient id={`${id}-paper`} x1="0" y1="0" x2="0" y2="1"><stop stopColor="white"/><stop offset="1" stopColor="#ffe5ea"/></linearGradient>
      <clipPath id={`${id}-crop`}><rect x="-16" y="-23" width="32" height="32" rx="4"/></clipPath>
    </defs>
    <g transform={`translate(72 ${50 + lift}) scale(${.74 + reveal * .26})`}>
      <ellipse rx="61" ry="19" transform="rotate(-18)" stroke="#ae9eff" opacity=".42" strokeWidth=".8"/>
      <g transform={`translate(${reveal * -17} 2) rotate(${-20 * reveal - lift})`}>
        <rect x="-21" y="-27" width="42" height="55" rx="7" fill={`url(#${id}-back)`} stroke="#e8e2ff" strokeOpacity=".8"/>
        <path d="M-15-16H8M-15-10H4M-15-4H-5" stroke="white" opacity=".72" strokeWidth="2.2"/>
      </g>
      <g transform={`translate(${reveal * 17} 1) rotate(${20 * reveal + lift})`}>
        <rect x="-21" y="-27" width="42" height="55" rx="7" fill={`url(#${id}-front)`} stroke="#ffd6d9"/>
        <path d="M-15 19 0 1l4 6 11-12v24z" fill="#ffdee4" opacity=".55"/>
      </g>
      <g transform={`translate(0 ${8 - reveal * 11}) rotate(${-4 + lift * .4})`}>
        <rect x="-22" y="-28" width="44" height="60" rx="8" fill="#251756" opacity=".18"/>
        <rect x="-22" y="-30" width="44" height="59" rx="8" fill={`url(#${id}-paper)`} stroke="white"/>
        {done ? <g>
          <circle cy="-1" r={16 * check} fill="#118a78"/>
          <path d="m-8-1 5 5L8-7" stroke="white" strokeWidth="3.4" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - check}/>
        </g> : writing ? <g>
          <rect x="-15" y="-21" width="21" height="5" rx="2" fill="#f55370"/>
          {[28,23,30,16,24].map((width, index) => <rect key={index} x="-15" y={index * 6 - 9} rx="1.25" height="2.5" width={width * clamp(phase * 8 - index)} opacity={phase === 1 ? 1 : clamp((1 - phase) * 8)} fill="#8160d8"/>)}
          <path d={`M-15 21h${clamp(phase * 8 - 5) * 12}`} stroke="#f55370" opacity={clamp((1 - phase) * 8)} strokeWidth="2"/>
        </g> : <>
          <g clipPath={`url(#${id}-crop)`}>
            <rect x="-16" y="-23" width="32" height="32" fill={`url(#${id}-front)`}/>
            <circle cx="8" cy={-14 + lift} r="4" fill="#fff7e5"/>
            <path d="M-19 2-8-11 2 1 10-6 19 2V10H-19Z" fill={`url(#${id}-back)`}/>
            {drawing && <rect x="-16" y={-23 + 32 * phase} width="32" height="32" fill="#f8eaff" opacity={.8 * Math.sin(Math.PI * phase)}/>}
          </g>
          <path d="M-14 15H9M-14 21H1" stroke="#ae82a4" strokeWidth="2.6"/>
          {(reading || drawing) && <path d={`M-26 ${-24 + phase * (reading ? 48 : 34)}h52`} stroke="white" strokeWidth="2.5" opacity={Math.sin(phase * Math.PI)}/>}
        </>}
      </g>
      <g transform="rotate(-18)">
        <path d="M-61 0A61 19 0 0 0 61 0" stroke="#fff5fa" strokeOpacity=".65" strokeWidth=".9"/>
        <circle cx={61 * Math.cos(time)} cy={19 * Math.sin(time)} r="2.2" fill="#fff6e4"/>
      </g>
    </g>
    {sparks.map(([left, top, size], index) => <path key={left} fill={index % 2 ? '#ff9c9c' : '#d2c1ff'}
      transform={`translate(${left} ${top}) scale(${size * (.82 + .32 * Math.cos(time + index)) * reveal})`} d="M0-1Q0 0 1 0Q0 0 0 1Q0 0-1 0Q0 0 0-1"/>)}
  </svg>;
}

function Collection({ stage, phase = 1, reveal = 1 }) {
  const id = useId();
  const lift = Math.sin(phase * tau);
  const scan = (1 - Math.cos(phase * tau)) / 2;
  const active = stage === 'capture';
  return <svg width="100%" height="100%" viewBox="0 0 320 184" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <defs>
      <linearGradient id={`${id}-sky`} x2=".3" y2="1"><stop stopColor="#967efa"/><stop offset=".52" stopColor="#ffadbe"/><stop offset="1" stopColor="#ffe2ae"/></linearGradient>
      <linearGradient id={`${id}-sea`} x2=".2" y2="1"><stop stopColor="#6c54be"/><stop offset="1" stopColor="#392864"/></linearGradient>
      <linearGradient id={`${id}-disc`} x2=".4" y2="1"><stop stopColor="#ff8b79"/><stop offset="1" stopColor="#ec285c"/></linearGradient>
      <clipPath id={`${id}-photo`}><rect x="-45" y="-56" width="90" height="85" rx="10"/></clipPath>
    </defs>
    <g transform="translate(160 98)" stroke="#b9aeed">
      <ellipse rx="143" ry="48" transform="rotate(-9)" strokeDasharray="2 5" opacity=".7"/>
      <ellipse rx="131" ry="52" transform="rotate(8)" opacity=".26"/>
      <circle cx={131 * Math.cos(phase * tau)} cy={52 * lift} transform="rotate(8)" r="3" fill="#997afa" stroke="white"/>
    </g>
    <g transform={`translate(160 ${90 - lift * 3}) scale(${.84 + reveal * .16})`}>
      <g transform={`translate(${-52 * reveal} 9) rotate(${-17 * reveal - lift * 2})`}>
        <rect x="-46" y="-56" rx="13" width="92" height="112" fill="#ebe8ff" stroke="#cec5fb"/>
        <rect x="-38" y="-48" rx="8" width="76" height="66" fill="#b0a1fb"/>
        <path d="M-35-13l18-16 20 18v26h-38z" fill="#8b75dc"/>
        <path d="M-33 29H-4M-33 39H-14" stroke="#b4a3f1" strokeWidth="5"/>
      </g>
      <g transform={`translate(${52 * reveal} 8) rotate(${16 * reveal + lift * 2})`}>
        <rect x="-46" y="-56" rx="13" width="92" height="112" fill="#ffe2e8" stroke="#ffbac6"/>
        <path d="M-19-37H13M-20-23H30M-20-12H25M-20-1H15" stroke="#ff98ac" strokeWidth="5"/>
      </g>
      <g transform={`translate(0 ${15 - reveal * 23}) rotate(${-5 * reveal + lift})`}>
        <rect x="-52" y="-58" rx="15" width="104" height="129" fill="#322355" opacity=".09"/>
        <rect x="-52" y="-63" rx="15" width="104" height="129" fill="white" stroke="#e1d9fc"/>
        <g clipPath={`url(#${id}-photo)`}>
          <rect x="-45" y="-56" width="90" height="85" fill={`url(#${id}-sky)`}/>
          <circle cx="14" cy={-23 + lift * 4} r="14" fill="#fff4d8"/>
          <path d="M-45-24Q-32-29-17-15T16-7T46-16V30H-45Z" fill="#bf76b4"/>
          <path d="M-45-15Q-28-14-13-3T19 3T47-3V30H-45Z" fill="#8757b1"/>
          <path d="M-45 10Q-13 12 8 6T45 15V30H-45Z" fill={`url(#${id}-sea)`}/>
          <path d="M-33-35q4-2 7 1 2-4 6-4M-16-28q3-1 6 1 1-3 4-3" stroke="#fff" strokeWidth="1.6"/>
        </g>
        <path d="M-38 41H18M-38 52H-5" stroke="#d5cfee" strokeWidth="5"/>
      </g>
      <g transform={`translate(73 ${33 + lift * 4}) scale(${clamp(reveal)})`}>
        <circle r="25" fill={`url(#${id}-disc)`} stroke="white" strokeWidth="3"/>
        <circle cx="-2" cy="-2" r="8" stroke="white" strokeWidth="3.5"/><path d="M4 4l6 6" stroke="white" strokeWidth="3.5"/>
      </g>
      {active && <path d={`M-112 ${-54 + scan * 108}h224`} stroke="#fb3a68" strokeWidth="2.5" opacity={.8 * Math.sin(phase * Math.PI)}/>}
    </g>
    {[[50,42,9],[247,20,6],[276,80,5],[56,140,4]].map(([left, top, size], index) => <path key={left} fill={index % 2 ? '#ff7588' : '#967cfa'}
      transform={`translate(${left} ${top}) scale(${size * (1 + lift * .22) * reveal})`} d="M0-1Q.1-.1 1 0Q.1.1 0 1Q-.1.1-1 0Q-.1-.1 0-1"/>)}
  </svg>;
}

export const scenes = {
  ribbon: { Artwork: Ribbon, width: 216, height: 44 },
  studio: { Artwork: Studio, width: 144, height: 100 },
  collection: { Artwork: Collection, width: 320, height: 184 },
};
