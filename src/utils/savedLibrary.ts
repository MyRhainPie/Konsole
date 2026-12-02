import { parseHtmlDataUri, type PayloadEncoding, type PayloadSuccess } from './payloadDecoder';

export const SAVED_STORAGE_KEY = 'konsole:saved-cartridges:v1';
const MAX_SAVED_CARTRIDGES = 64;

// Curated 32-bit handheld cartridge label accents (crisp contrast on dark indigo shell).
const RETRO_LABEL_ACCENTS = [
  '#4fd1c5', // teal
  '#ff6b6b', // coral
  '#f6c453', // gold
  '#7c8cf8', // periwinkle
  '#68d391', // mint
  '#fb923c', // tangerine
  '#c084fc', // orchid
  '#38bdf8', // sky
] as const;

export interface SavedCartridge {
  id: string;
  title: string;
  rawUri: string;
  html: string;
  encoding: PayloadEncoding;
  byteLength: number;
  savedAt: number;
  lastPlayedAt: number;
}

interface StoredRecord {
  id?: unknown;
  title?: unknown;
  rawUri?: unknown;
  savedAt?: unknown;
  lastPlayedAt?: unknown;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface QrCorner {
  x: number;
  y: number;
}

export interface QrLocation {
  topLeftCorner: QrCorner;
  topRightCorner: QrCorner;
  bottomRightCorner: QrCorner;
  bottomLeftCorner: QrCorner;
}

export interface ReticleBoxPct {
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

function generateId(now: number): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `k-${now.toString(36)}-${rand}`;
}

/**
 * Generates a deterministic retro cartridge accent color from the cartridge title.
 */
export function getCartridgeAccent(title: string): string {
  let hash = 2166136261;
  const normalized = title.trim().toLowerCase() || 'konsole';
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = (hash >>> 0) % RETRO_LABEL_ACCENTS.length;
  return RETRO_LABEL_ACCENTS[index];
}

/**
 * Computes the next sequential fallback title ("CART #1", "CART #2", ...).
 */
export function getNextCartFallbackTitle(items: SavedCartridge[]): string {
  const used = new Set<number>();
  for (const item of items) {
    const match = item.title.match(/^CART #(\d+)$/i);
    if (match) {
      used.add(Number(match[1]));
    }
  }
  let n = items.length + 1;
  while (used.has(n)) {
    n += 1;
  }
  // Prefer lowest unused positive integer starting at 1 if earlier slots were deleted.
  for (let candidate = 1; candidate <= items.length + 1; candidate += 1) {
    if (!used.has(candidate)) {
      return `CART #${candidate}`;
    }
  }
  return `CART #${n}`;
}

/**
 * Projects jsQR code.location pixel coordinates from raw video frame space into
 * percentage coordinates inside an object-fit: cover viewport container.
 */
export function mapQrLocationToViewport(
  location: QrLocation,
  videoWidth: number,
  videoHeight: number,
  viewWidth: number,
  viewHeight: number,
): ReticleBoxPct {
  if (!videoWidth || !videoHeight || !viewWidth || !viewHeight) {
    return { leftPct: 22, topPct: 22, widthPct: 56, heightPct: 56 };
  }

  const scale = Math.max(viewWidth / videoWidth, viewHeight / videoHeight);
  const renderedW = videoWidth * scale;
  const renderedH = videoHeight * scale;
  const offsetX = (renderedW - viewWidth) / 2;
  const offsetY = (renderedH - viewHeight) / 2;

  const corners = [
    location.topLeftCorner,
    location.topRightCorner,
    location.bottomRightCorner,
    location.bottomLeftCorner,
  ];

  const xs = corners.map((c) => c.x * scale - offsetX);
  const ys = corners.map((c) => c.y * scale - offsetY);

  const minX = Math.max(0, Math.min(...xs));
  const maxX = Math.min(viewWidth, Math.max(...xs));
  const minY = Math.max(0, Math.min(...ys));
  const maxY = Math.min(viewHeight, Math.max(...ys));

  const padX = Math.max(8, (maxX - minX) * 0.08);
  const padY = Math.max(8, (maxY - minY) * 0.08);

  const left = Math.max(2, ((minX - padX) / viewWidth) * 100);
  const top = Math.max(2, ((minY - padY) / viewHeight) * 100);
  const right = Math.min(98, ((maxX + padX) / viewWidth) * 100);
  const bottom = Math.min(98, ((maxY + padY) / viewHeight) * 100);

  return {
    leftPct: Number(left.toFixed(2)),
    topPct: Number(top.toFixed(2)),
    widthPct: Number(Math.max(14, right - left).toFixed(2)),
    heightPct: Number(Math.max(14, bottom - top).toFixed(2)),
  };
}

export function loadSavedCartridges(storage?: StorageLike | null): SavedCartridge[] {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return [];

  try {
    const raw = store.getItem(SAVED_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const valid: SavedCartridge[] = [];
    for (const entry of parsed) {
      if (typeof entry !== 'object' || entry === null) continue;
      const rec = entry as StoredRecord;
      if (typeof rec.rawUri !== 'string') continue;

      const decoded = parseHtmlDataUri(rec.rawUri);
      if (!decoded.ok) continue;

      const savedAt =
        typeof rec.savedAt === 'number' && Number.isFinite(rec.savedAt) ? rec.savedAt : Date.now();
      const lastPlayedAt =
        typeof rec.lastPlayedAt === 'number' && Number.isFinite(rec.lastPlayedAt)
          ? rec.lastPlayedAt
          : savedAt;
      const title =
        typeof rec.title === 'string' && rec.title.trim()
          ? rec.title.trim().slice(0, 32)
          : decoded.hasExplicitTitle
            ? decoded.title
            : `CART #${valid.length + 1}`;
      const id =
        typeof rec.id === 'string' && rec.id.trim() ? rec.id : generateId(savedAt);

      valid.push({
        id,
        title,
        rawUri: rec.rawUri.trim(),
        html: decoded.html,
        encoding: decoded.encoding,
        byteLength: decoded.byteLength,
        savedAt,
        lastPlayedAt,
      });
    }

    return valid.sort((a, b) => b.lastPlayedAt - a.lastPlayedAt).slice(0, MAX_SAVED_CARTRIDGES);
  } catch {
    return [];
  }
}

export function persistSavedCartridges(
  items: SavedCartridge[],
  storage?: StorageLike | null,
): boolean {
  const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return false;

  try {
    const compact = items.slice(0, MAX_SAVED_CARTRIDGES).map((item) => ({
      id: item.id,
      title: item.title,
      rawUri: item.rawUri,
      savedAt: item.savedAt,
      lastPlayedAt: item.lastPlayedAt,
    }));
    store.setItem(SAVED_STORAGE_KEY, JSON.stringify(compact));
    return true;
  } catch {
    return false;
  }
}

export function upsertSavedCartridge(
  items: SavedCartridge[],
  payload: PayloadSuccess,
  rawUri: string,
  now = Date.now(),
): { items: SavedCartridge[]; saved: SavedCartridge } {
  const normalizedUri = rawUri.trim();
  const existing = items.find(
    (item) => item.rawUri === normalizedUri || item.html === payload.html,
  );

  const resolvedTitle = payload.hasExplicitTitle
    ? payload.title
    : existing
      ? existing.title
      : getNextCartFallbackTitle(items);

  const saved: SavedCartridge = existing
    ? {
        ...existing,
        title: resolvedTitle,
        rawUri: normalizedUri,
        html: payload.html,
        encoding: payload.encoding,
        byteLength: payload.byteLength,
        lastPlayedAt: now,
      }
    : {
        id: generateId(now),
        title: resolvedTitle,
        rawUri: normalizedUri,
        html: payload.html,
        encoding: payload.encoding,
        byteLength: payload.byteLength,
        savedAt: now,
        lastPlayedAt: now,
      };

  const remaining = items.filter((item) => item.id !== saved.id);
  return {
    items: [saved, ...remaining].slice(0, MAX_SAVED_CARTRIDGES),
    saved,
  };
}

export function touchSavedCartridge(
  items: SavedCartridge[],
  id: string,
  now = Date.now(),
): SavedCartridge[] {
  const target = items.find((item) => item.id === id);
  if (!target) return items;
  const updated: SavedCartridge = { ...target, lastPlayedAt: now };
  return [updated, ...items.filter((item) => item.id !== id)];
}

export function removeSavedCartridge(items: SavedCartridge[], id: string): SavedCartridge[] {
  return items.filter((item) => item.id !== id);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  return `${(bytes / 1024).toFixed(1)}KB`;
}
