import { Camera, Grid2x2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { CameraScanner } from './components/CameraScanner';
import { CartridgeDeck } from './components/CartridgeDeck';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SandboxedPlayer } from './components/SandboxedPlayer';
import { useServiceWorker } from './hooks/usePWAInstall';
import { parseHtmlDataUri, type PayloadSuccess } from './utils/payloadDecoder';
import {
  loadSavedCartridges,
  persistSavedCartridges,
  removeSavedCartridge,
  touchSavedCartridge,
  upsertSavedCartridge,
  type SavedCartridge,
} from './utils/savedLibrary';

type ActiveTab = 'cartridges' | 'scanner';

interface ToastState {
  id: number;
  message: string;
  tone: 'error' | 'info';
}

export default function App() {
  useServiceWorker();

  const [activeTab, setActiveTab] = useState<ActiveTab>('cartridges');
  const [savedItems, setSavedItems] = useState<SavedCartridge[]>(() => loadSavedCartridges());
  const [activePayload, setActivePayload] = useState<PayloadSuccess | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = useCallback((message: string, tone: 'error' | 'info' = 'error') => {
    setToast({ id: Date.now(), message, tone });
  }, []);

  // Auto-dismiss pixel toast banners after 3.2 seconds.
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      setToast(null);
    }, 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const handleValidScan = useCallback(
    (rawUri: string) => {
      const parsed = parseHtmlDataUri(rawUri);
      if (!parsed.ok) {
        showToast(parsed.message, 'error');
        return;
      }

      const result = upsertSavedCartridge(savedItems, parsed, rawUri);
      persistSavedCartridges(result.items);
      setSavedItems(result.items);

      setToast(null);
      setActivePayload({
        ...parsed,
        title: result.saved.title,
      });
    },
    [savedItems, showToast],
  );

  const handlePlaySaved = useCallback((item: SavedCartridge) => {
    setSavedItems((prev) => {
      const next = touchSavedCartridge(prev, item.id);
      persistSavedCartridges(next);
      return next;
    });
    setToast(null);
    setActivePayload({
      ok: true,
      html: item.html,
      encoding: item.encoding,
      byteLength: item.byteLength,
      title: item.title,
      hasExplicitTitle: true,
      prefix: item.encoding === 'base64' ? 'data:text/html;base64,' : 'data:text/html,',
    });
  }, []);

  const handleDeleteSaved = useCallback((id: string) => {
    setSavedItems((prev) => {
      const next = removeSavedCartridge(prev, id);
      persistSavedCartridges(next);
      return next;
    });
  }, []);

  // Eject destroys iframe and returns smoothly to the Cartridges view.
  const handleEject = useCallback(() => {
    setActivePayload(null);
    setActiveTab('cartridges');
  }, []);

  const showScanner = activeTab === 'scanner' && activePayload === null;

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[#181a28] text-[#f4f4f8]">
      {/* Minimal 32-bit Console Header */}
      <header className="sticky top-0 z-30 h-12 border-b-2 border-[#0c0d16] bg-[#252940]">
        <div className="mx-auto flex h-full max-w-5xl items-center justify-between gap-4 px-4">
          <span className="text-base font-bold tracking-[0.18em] text-[#f4f4f8] uppercase whitespace-nowrap shrink-0">
            KONSOLE
          </span>
          <PWAInstallButton />
        </div>
      </header>

      {/* Main Content Area: Strictly 2 Views (CARTRIDGES | SCANNER) */}
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 pt-5 pb-24">
        {activeTab === 'cartridges' ? (
          <CartridgeDeck
            savedItems={savedItems}
            onPlaySaved={handlePlaySaved}
            onDeleteSaved={handleDeleteSaved}
            onOpenScanner={() => setActiveTab('scanner')}
          />
        ) : showScanner ? (
          <CameraScanner onValidScan={handleValidScan} onToast={showToast} />
        ) : null}
      </main>

      {/* Auto-Dismissing Pixel Toast Banner */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          data-testid="pixel-toast"
          className={`animate-k-toast fixed right-4 bottom-20 left-4 z-40 mx-auto max-w-md rounded-sm border-2 border-[#0c0d16] px-3.5 py-2.5 text-center text-xs font-bold tracking-wider uppercase shadow-[4px_4px_0_#0c0d16] ${
            toast.tone === 'error'
              ? 'bg-[#ff6b6b] text-[#0c0d16]'
              : 'bg-[#4fd1c5] text-[#0c0d16]'
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Chunky Fixed 2-Tab Bottom Navigation Bar (CARTRIDGES | SCANNER) */}
      <nav
        aria-label="Console views"
        className="fixed right-0 bottom-0 left-0 z-30 border-t-2 border-[#0c0d16] bg-[#252940] pb-safe"
      >
        <div
          role="tablist"
          aria-label="Konsole views"
          className="mx-auto grid h-14 max-w-5xl grid-cols-2 gap-2 px-3 py-1.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'cartridges'}
            onClick={() => setActiveTab('cartridges')}
            className={`k-btn-sm flex min-h-[42px] items-center justify-center gap-2 rounded-sm px-3 text-xs font-bold tracking-widest uppercase whitespace-nowrap cursor-pointer ${
              activeTab === 'cartridges'
                ? 'bg-[#4fd1c5] text-[#0c0d16]'
                : 'bg-[#181a28] text-[#f4f4f8]/80 hover:bg-[#1f2235]'
            }`}
          >
            <Grid2x2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>CARTRIDGES</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'scanner'}
            onClick={() => setActiveTab('scanner')}
            className={`k-btn-sm flex min-h-[42px] items-center justify-center gap-2 rounded-sm px-3 text-xs font-bold tracking-widest uppercase whitespace-nowrap cursor-pointer ${
              activeTab === 'scanner'
                ? 'bg-[#4fd1c5] text-[#0c0d16]'
                : 'bg-[#181a28] text-[#f4f4f8]/80 hover:bg-[#1f2235]'
            }`}
          >
            <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>SCANNER</span>
          </button>
        </div>
      </nav>

      <OfflineIndicator />

      {/* Fullscreen Sandboxed Player Overlay */}
      {activePayload && (
        <SandboxedPlayer payload={activePayload} onEject={handleEject} />
      )}
    </div>
  );
}
