import type { ReactNode } from 'react';
import './glowing-shadow.css';

interface GlowingShadowProps {
  children: ReactNode;
  className?: string;
}

export function GlowingShadow({ children, className = '' }: GlowingShadowProps) {
  return (
    <div className={`glow-container ${className}`}>
      <span className="glow-aura" aria-hidden="true" />
      <span className="glow-border" aria-hidden="true" />
      <div className="glow-content">{children}</div>
    </div>
  );
}
