import React, { useId } from 'react';

export interface KnoxLogoProps {
  size?: number;
  variant?: 'card' | 'mark';
  className?: string;
  glow?: boolean;
}

const PATH_A =
  'M 75 360 L 97.5 360.0 Q 120 360 130.8 340.2 L 230.4 157.6 Q 240 140 260.0 140.0 L 260.0 140.0 Q 280 140 289.6 157.6 L 390.4 342.4 Q 400 360 420.0 360.0 L 440 360';
const PATH_B =
  'M 75 140 L 97.5 140.0 Q 120 140 130.8 159.8 L 230.4 342.4 Q 240 360 260.0 360.0 L 260.0 360.0 Q 280 360 289.6 342.4 L 390.4 157.6 Q 400 140 420.0 140.0 L 440 140';

const NODES = [
  [75, 140],
  [440, 140],
  [75, 360],
  [440, 360],
] as const;

export const KnoxLogo: React.FC<KnoxLogoProps> = ({
  size = 24,
  variant = 'mark',
  className = '',
  glow = true,
}) => {
  const rawId = useId();
  const id = rawId.replace(/[^a-zA-Z0-9-_]/g, '');

  const bgGradId = `knox-bg-${id}`;
  const glowFilterId = `knox-glow-${id}`;
  const maskAId = `knox-cutA-${id}`;
  const maskBId = `knox-cutB-${id}`;

  const geometry = (
    <g fill="none" strokeLinejoin="round">
      <g mask={`url(#${maskBId})`}>
        {glow && <path d={PATH_A} stroke="#FF073A" strokeWidth="18" filter={`url(#${glowFilterId})`} />}
        <path d={PATH_A} stroke="#FF073A" strokeWidth="8" />
        <path d={PATH_A} stroke="#FFC8D4" strokeWidth="3" />
      </g>
      <g mask={`url(#${maskAId})`}>
        {glow && <path d={PATH_B} stroke="#FF073A" strokeWidth="18" filter={`url(#${glowFilterId})`} />}
        <path d={PATH_B} stroke="#FF073A" strokeWidth="8" />
        <path d={PATH_B} stroke="#FFC8D4" strokeWidth="3" />
      </g>
      <g>
        {glow &&
          NODES.map(([cx, cy]) => (
            <circle
              key={`glow-${cx}-${cy}`}
              cx={cx}
              cy={cy}
              r="17"
              fill="none"
              stroke="#FF073A"
              strokeWidth="8"
              filter={`url(#${glowFilterId})`}
            />
          ))}
        {NODES.map(([cx, cy]) => (
          <React.Fragment key={`node-${cx}-${cy}`}>
            <circle cx={cx} cy={cy} r="17" fill="#07070D" stroke="#FF073A" strokeWidth="6" />
            <circle cx={cx} cy={cy} r="5" fill="#FFC8D4" />
          </React.Fragment>
        ))}
      </g>
    </g>
  );

  const defs = (
    <defs>
      {variant === 'card' && (
        <radialGradient id={bgGradId} cx="50%" cy="46%" r="65%">
          <stop offset="0" stopColor="#FF073A" stopOpacity=".24" />
          <stop offset="1" stopColor="#FF073A" stopOpacity="0" />
        </radialGradient>
      )}
      {glow && (
        <filter id={glowFilterId} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="9" />
        </filter>
      )}
      <mask id={maskAId} maskUnits="userSpaceOnUse" x="0" y="0" width="500" height="500">
        <rect width="500" height="500" fill="#fff" />
        <path d={PATH_A} fill="none" stroke="#000" strokeWidth="38" />
        <rect width="260" height="500" fill="#fff" />
      </mask>
      <mask id={maskBId} maskUnits="userSpaceOnUse" x="0" y="0" width="500" height="500">
        <rect width="500" height="500" fill="#fff" />
        <path d={PATH_B} fill="none" stroke="#000" strokeWidth="38" />
        <rect x="260" width="240" height="500" fill="#fff" />
      </mask>
    </defs>
  );

  if (variant === 'card') {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 500 500"
        width={size}
        height={size}
        role="img"
        aria-label="Knox"
        className={`shrink-0 select-none ${className}`}
      >
        {defs}
        <rect width="500" height="500" rx="110" fill="#07070D" />
        <rect width="500" height="500" rx="110" fill={`url(#${bgGradId})`} />
        <rect x="3" y="3" width="494" height="494" rx="107" fill="none" stroke="#FF073A" strokeOpacity=".35" strokeWidth="2" />
        <g transform="translate(-8 0)">{geometry}</g>
      </svg>
    );
  }

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="45 105 425 290"
      width={size}
      height={Math.round((size * 290) / 425)}
      role="img"
      aria-label="Knox"
      className={`shrink-0 select-none ${className}`}
    >
      {defs}
      {geometry}
    </svg>
  );
};
