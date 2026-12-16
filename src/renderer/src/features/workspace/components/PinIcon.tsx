import { useId } from "react";

export function PinIcon({ pinned, size = 16 }: { pinned: boolean; size?: number }): React.ReactNode {
  const maskId = useId();
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {!pinned && <defs><mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
      <rect width="24" height="24" fill="white" stroke="none" />
      <path d="M3 3 21 21" stroke="black" strokeWidth="5" />
    </mask></defs>}
    <g mask={pinned ? undefined : `url(#${maskId})`}>
      <g transform="rotate(45 12 12)">
        <path d="M12 17v5" />
        <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
      </g>
    </g>
    {!pinned && <path d="M3 3 21 21" />}
  </svg>;
}
