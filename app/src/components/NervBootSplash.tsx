import { useEffect, useState } from 'react';

interface NervBootSplashProps {
  onDone: () => void;
}

export function NervBootSplash({ onDone }: NervBootSplashProps) {
  const [fading, setFading] = useState(false);

  useEffect(() => {
    const fadeTimer = window.setTimeout(() => setFading(true), 2450);
    const doneTimer = window.setTimeout(onDone, 2950);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ' || e.key === 'Enter' || e.key === 'Escape') {
        onDone();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
      window.removeEventListener('keydown', onKey);
    };
  }, [onDone]);

  return (
    <div
      className={`nerv-boot-overlay ${fading ? 'nerv-boot-fade' : ''}`}
      onClick={onDone}
      role="presentation"
    >
      <div className="nerv-ambient-glow" />
      <div className="nerv-horizon-line" />

      <div className="nerv-stage">
        <div className="nerv-emblem-wrap">
          <img
            src="./nerv-logo.jpg"
            alt="NERV Logo"
            className="nerv-unified-emblem"
            draggable={false}
          />
          <div className="nerv-gloss-sweep" />
        </div>

        <div className="nerv-boot-telemetry">
          <div className="nerv-boot-line line-1">NERV // MAGI-01 TACTICAL ORCHESTRATOR</div>
          <div className="nerv-boot-line line-2">MELCHIOR-1 · BALTHASAR-2 · CASPER-3</div>
          <div className="nerv-boot-line line-3">CLICK OR PRESS SPACE TO ENTER</div>
        </div>
      </div>
    </div>
  );
}
