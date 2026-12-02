import { QrCode } from 'lucide-react';
import { formatBytes, getCartridgeAccent, type SavedCartridge } from '../utils/savedLibrary';

interface CartridgeDeckProps {
  savedItems: SavedCartridge[];
  onPlaySaved: (item: SavedCartridge) => void;
  onDeleteSaved: (id: string) => void;
  onOpenScanner: () => void;
}

const ACCENT_BG_CLASS: Record<string, string> = {
  '#4fd1c5': 'bg-[#4fd1c5]',
  '#ff6b6b': 'bg-[#ff6b6b]',
  '#f6c453': 'bg-[#f6c453]',
  '#7c8cf8': 'bg-[#7c8cf8]',
  '#68d391': 'bg-[#68d391]',
  '#fb923c': 'bg-[#fb923c]',
  '#c084fc': 'bg-[#c084fc]',
  '#38bdf8': 'bg-[#38bdf8]',
};

export function CartridgeDeck({
  savedItems,
  onPlaySaved,
  onDeleteSaved,
  onOpenScanner,
}: CartridgeDeckProps) {
  if (savedItems.length === 0) {
    return (
      <section
        aria-label="Cartridge Library"
        data-testid="saved-empty-state"
        className="animate-k-view flex min-h-[60dvh] items-center justify-center"
      >
        <div className="k-panel flex w-full max-w-[260px] flex-col items-center rounded-sm p-5 text-center">
          {/* Recessed Empty Cartridge Slot */}
          <div className="flex w-full flex-col items-center rounded-sm border-2 border-dashed border-[#464d73] bg-[#181a28] px-4 py-7">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-sm border-2 border-[#0c0d16] bg-[#252940] text-[#4fd1c5]">
              <QrCode className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="text-xs font-bold tracking-widest text-[#f4f4f8] uppercase">
              SLOT EMPTY
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenScanner}
            className="k-btn mt-4 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-sm bg-[#4fd1c5] px-4 py-2.5 text-xs font-bold tracking-widest text-[#0c0d16] uppercase hover:bg-[#6ae0d5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4fd1c5] cursor-pointer"
          >
            <span>SCAN CARTRIDGE</span>
          </button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Cartridge Library" className="animate-k-view">
      <div
        data-testid="saved-list"
        className="grid grid-cols-[repeat(auto-fill,minmax(145px,1fr))] gap-4"
      >
        {savedItems.map((item) => {
          const accentHex = getCartridgeAccent(item.title);
          const accentBgClass = ACCENT_BG_CLASS[accentHex] ?? 'bg-[#4fd1c5]';

          return (
            <article
              key={item.id}
              data-testid="cartridge-card"
              data-accent={accentHex}
              className="k-cart relative flex flex-col rounded-sm bg-[#252940]"
            >
              {/* Compact pixel-style delete button (sibling to launch button) */}
              <button
                type="button"
                onClick={() => onDeleteSaved(item.id)}
                aria-label={`Delete ${item.title}`}
                className="k-btn-sm absolute top-1.5 right-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-sm bg-[#181a28] text-sm font-bold leading-none text-[#f4f4f8] hover:bg-[#ff6b6b] hover:text-[#0c0d16] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#4fd1c5] cursor-pointer"
              >
                ×
              </button>

              {/* One-tap physical 32-bit cartridge launch surface */}
              <button
                type="button"
                onClick={() => onPlaySaved(item)}
                aria-label={`Play ${item.title}`}
                className="flex h-full w-full flex-col text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4fd1c5] cursor-pointer"
              >
                {/* Notched GBA-style top grip edge */}
                <div className="flex h-10 flex-col justify-center gap-1 border-b-2 border-[#0c0d16] bg-[#1e2236] px-2.5 pr-11">
                  <span className="block h-[3px] w-full bg-[#121422]" aria-hidden="true" />
                  <span className="block h-[3px] w-4/5 bg-[#121422]" aria-hidden="true" />
                </div>

                {/* Recessed retro cartridge sticker label */}
                <div className="flex flex-1 flex-col p-2.5">
                  <div className="flex min-h-[112px] flex-1 flex-col overflow-hidden rounded-sm border-2 border-[#0c0d16] bg-[#181a28]">
                    {/* Deterministic retro accent label header */}
                    <div
                      className={`h-4 w-full border-b-2 border-[#0c0d16] ${accentBgClass}`}
                      aria-hidden="true"
                    />

                    <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                      <p className="line-clamp-2 text-xs font-bold leading-snug tracking-wide text-[#f4f4f8] uppercase break-words">
                        {item.title}
                      </p>
                      <div className="flex items-center justify-between text-[10px] font-bold tracking-wider text-[#9aa0c2] uppercase">
                        <span>PLAY</span>
                        <span className="tabular-nums">{formatBytes(item.byteLength)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Molded bottom insertion notch arrow */}
                  <div className="mt-2 flex justify-center" aria-hidden="true">
                    <span className="block h-1.5 w-8 border-t-2 border-[#121422] bg-[#1e2236]" />
                  </div>
                </div>
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
