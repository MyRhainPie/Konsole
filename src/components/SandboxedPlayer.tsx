import { useEffect, useState } from 'react';
import type { PayloadSuccess } from '../utils/payloadDecoder';

interface SandboxedPlayerProps {
  payload: PayloadSuccess;
  onEject: () => void;
}

export function SandboxedPlayer({ payload, onEject }: SandboxedPlayerProps) {
  const [dimmed, setDimmed] = useState(false);

  useEffect(() => {
    const prevState = document.body.getAttribute('data-state');
    document.body.setAttribute('data-state', 'playing');

    // Fade EJECT pill to 20% opacity after 3 seconds of gameplay.
    const fadeTimer = window.setTimeout(() => {
      setDimmed(true);
    }, 3000);

    const preventGesture = (event: Event) => {
      event.preventDefault();
    };

    const preventMultiTouchZoom = (event: TouchEvent) => {
      if (event.touches.length > 1) {
        event.preventDefault();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onEject();
      }
    };

    document.addEventListener('gesturestart', preventGesture, { passive: false });
    document.addEventListener('gesturechange', preventGesture, { passive: false });
    document.addEventListener('gestureend', preventGesture, { passive: false });
    window.addEventListener('touchmove', preventMultiTouchZoom, { passive: false });
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.clearTimeout(fadeTimer);
      if (prevState) {
        document.body.setAttribute('data-state', prevState);
      } else {
        document.body.removeAttribute('data-state');
      }
      document.removeEventListener('gesturestart', preventGesture);
      document.removeEventListener('gesturechange', preventGesture);
      document.removeEventListener('gestureend', preventGesture);
      window.removeEventListener('touchmove', preventMultiTouchZoom);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onEject]);

  return (
    <div
      data-testid="sandboxed-player-overlay"
      className="animate-k-view fixed inset-0 z-50 h-[100dvh] w-screen overflow-hidden bg-[#0c0d16] overscroll-none touch-none"
      role="region"
      aria-label={`Playing ${payload.title}`}
    >
      {/* Strictly sandboxed: allow-scripts ONLY (never allow-same-origin or allow-top-navigation). */}
      <iframe
        data-testid="sandboxed-cartridge-frame"
        title={payload.title}
        sandbox="allow-scripts"
        allow=""
        referrerPolicy="no-referrer"
        srcDoc={payload.html}
        className="fixed inset-0 h-full w-full border-0 bg-white"
      />

      {/* Compact 32-bit EJECT pill in top-right safe area; fades to 20% opacity after 3s */}
      <button
        type="button"
        data-testid="eject-button"
        data-dimmed={dimmed ? 'true' : 'false'}
        onClick={onEject}
        className={`k-btn-sm fixed top-[max(12px,env(safe-area-inset-top))] right-[max(12px,env(safe-area-inset-right))] z-[60] inline-flex min-h-[40px] items-center gap-1.5 rounded-sm bg-[#ff6b6b] px-3.5 py-1.5 text-xs font-bold tracking-widest text-[#0c0d16] uppercase hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4fd1c5] whitespace-nowrap cursor-pointer ${
          dimmed ? 'opacity-20' : 'opacity-100'
        }`}
      >
        <span aria-hidden="true">⏏</span>
        <span>EJECT</span>
      </button>
    </div>
  );
}
