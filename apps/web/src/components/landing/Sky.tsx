/** A low cloud bank in the privacy section. */
export function FrontClouds() {
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute -bottom-16 left-1/2 z-20 h-[200px] w-[1500px] max-w-none -translate-x-1/2 [mask-image:linear-gradient(to_bottom,#000_55%,transparent)]"
      viewBox="0 0 1500 200"
      preserveAspectRatio="none"
    >
      <defs>
        <filter id="cloud-front" x="-10%" y="-60%" width="120%" height="220%">
          <feTurbulence type="fractalNoise" baseFrequency="0.016" numOctaves="5" seed="11" />
          <feDisplacementMap in="SourceGraphic" scale="90" />
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <linearGradient id="cloud-front-shade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#eef4fe" />
        </linearGradient>
      </defs>
      <g filter="url(#cloud-front)" fill="url(#cloud-front-shade)" opacity="0.96">
        <ellipse cx="420" cy="140" rx="230" ry="62" />
        <ellipse cx="640" cy="150" rx="210" ry="55" />
        <ellipse cx="860" cy="145" rx="220" ry="60" />
        <ellipse cx="1080" cy="140" rx="230" ry="62" />
        <ellipse cx="200" cy="165" rx="220" ry="50" />
        <ellipse cx="1300" cy="165" rx="220" ry="50" />
      </g>
    </svg>
  );
}
