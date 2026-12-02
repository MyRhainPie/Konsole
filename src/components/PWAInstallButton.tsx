import { Download, X } from 'lucide-react';
import { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="k-btn-sm inline-flex min-h-[36px] items-center gap-1.5 rounded-sm bg-[#4fd1c5] px-3 py-1.5 text-xs font-bold tracking-wider text-[#0c0d16] uppercase hover:bg-[#6ae0d5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4fd1c5] whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{isIOS ? 'ADD APP' : 'INSTALL'}</span>
      </button>

      {showGuide && (
        <div
          onClick={() => setShowGuide(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0c0d16]/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="install-guide-title"
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="k-panel animate-k-toast w-full max-w-xs rounded-sm p-5"
          >
            <div className="flex items-center justify-between gap-3 border-b-2 border-[#0c0d16] pb-3">
              <h2
                id="install-guide-title"
                className="text-sm font-bold tracking-wider text-[#f4f4f8] uppercase"
              >
                {isIOS ? 'INSTALL ON IOS' : 'INSTALL KONSOLE'}
              </h2>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="k-btn-sm flex h-8 w-8 items-center justify-center rounded-sm bg-[#181a28] text-[#f4f4f8] hover:bg-[#ff6b6b] hover:text-[#0c0d16] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <ol className="mt-4 space-y-2.5 text-xs leading-relaxed text-[#f4f4f8]/90">
              {isIOS ? (
                <>
                  <li>1. Tap SHARE in Safari.</li>
                  <li>2. Tap ADD TO HOME SCREEN.</li>
                </>
              ) : (
                <>
                  <li>1. Open browser install menu.</li>
                  <li>2. Choose INSTALL KONSOLE.</li>
                </>
              )}
            </ol>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="k-btn-sm mt-5 flex min-h-[40px] w-full items-center justify-center rounded-sm bg-[#4fd1c5] px-4 py-2 text-xs font-bold tracking-wider text-[#0c0d16] uppercase hover:bg-[#6ae0d5] cursor-pointer"
            >
              OK
            </button>
          </div>
        </div>
      )}
    </>
  );
}
