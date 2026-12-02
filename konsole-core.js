export const STORAGE_KEY = 'konsole:saved-cartridges:v1';
export const MAX_PAYLOAD_BYTES = 512 * 1024;
export const MAX_SAVED_CARTRIDGES = 48;

export const RETRO_ACCENTS = [
  '#4fd1c5',
  '#ff6b6b',
  '#f6c453',
  '#7c8cf8',
  '#68d391',
  '#fb923c',
  '#c084fc',
  '#38bdf8',
];

const DATA_HTML_BASE64_REGEX = /^data:text\/html(?:;charset=[^;,]+)?;base64,/i;
const DATA_HTML_RAW_REGEX = /^data:text\/html(?:;charset=[^;,]+)?,/i;
const HTTP_URL_REGEX = /^https?:\/\//i;
const PERCENT_ESCAPE_REGEX = /%[0-9a-fA-F]{2}/;

function decodeBase64Utf8(base64Body) {
  const cleaned = base64Body.replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 === 1 || !/^[A-Za-z0-9+/=_-]+$/.test(cleaned)) {
    throw new Error('Malformed Base64 payload.');
  }
  const normalized = cleaned.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function decodeHtmlEntities(input) {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

function extractTitle(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    const cleaned = decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim();
    if (cleaned) {
      return { title: cleaned.slice(0, 48), hasExplicitTitle: true };
    }
  }
  return { title: 'CART #1', hasExplicitTitle: false };
}

export function parseHtmlDataUri(rawInput) {
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!trimmed) {
    return {
      ok: false,
      code: 'EMPTY_PAYLOAD',
      message: 'EMPTY QR — NO DATA FOUND',
    };
  }

  const base64Match = trimmed.match(DATA_HTML_BASE64_REGEX);
  const rawMatch = !base64Match ? trimmed.match(DATA_HTML_RAW_REGEX) : null;

  if (!base64Match && !rawMatch) {
    if (HTTP_URL_REGEX.test(trimmed)) {
      return {
        ok: false,
        code: 'URL_REJECTED',
        message: 'BLOCKED URL — NEED DATA:TEXT/HTML,',
      };
    }
    return {
      ok: false,
      code: 'INVALID_SCHEME',
      message: 'INVALID QR — NEED DATA:TEXT/HTML,',
    };
  }

  const prefix = (base64Match || rawMatch)[0];
  const body = trimmed.slice(prefix.length);

  if (!body.trim()) {
    return {
      ok: false,
      code: 'EMPTY_PAYLOAD',
      message: 'EMPTY HTML PAYLOAD',
    };
  }

  let html = '';
  let encoding = 'raw';

  if (base64Match) {
    encoding = 'base64';
    try {
      html = decodeBase64Utf8(body);
    } catch {
      return {
        ok: false,
        code: 'MALFORMED_BASE64',
        message: 'CORRUPT BASE64 PAYLOAD',
      };
    }
  } else if (PERCENT_ESCAPE_REGEX.test(body)) {
    try {
      const decoded = decodeURIComponent(body);
      html = decoded;
      encoding = decoded !== body ? 'urlencoded' : 'raw';
    } catch {
      html = body;
      encoding = 'raw';
    }
  } else {
    html = body;
    encoding = 'raw';
  }

  if (!html.trim()) {
    return {
      ok: false,
      code: 'EMPTY_PAYLOAD',
      message: 'EMPTY HTML PAYLOAD',
    };
  }

  const byteLength = new TextEncoder().encode(html).length;
  if (byteLength > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      code: 'TOO_LARGE',
      message: 'CARTRIDGE EXCEEDS 512KB LIMIT',
    };
  }

  const { title, hasExplicitTitle } = extractTitle(html);

  return {
    ok: true,
    html,
    encoding,
    byteLength,
    title,
    hasExplicitTitle,
    prefix: base64Match ? 'data:text/html;base64,' : 'data:text/html,',
  };
}

export function classifyCameraError(error, isSecureContext = true) {
  if (!isSecureContext) {
    return {
      code: 'INSECURE_CONTEXT',
      message: 'HTTPS REQUIRED FOR CAMERA',
    };
  }

  const name = error && typeof error === 'object' ? String(error.name || '') : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      code: 'PERMISSION_DENIED',
      message: 'CAMERA PERMISSION DENIED',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return {
      code: 'NO_CAMERA',
      message: 'NO CAMERA FOUND',
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      code: 'CAMERA_BUSY',
      message: 'CAMERA IN USE BY ANOTHER APP',
    };
  }
  if (name === 'UnsupportedError') {
    return {
      code: 'UNSUPPORTED',
      message: 'CAMERA NOT SUPPORTED — LOAD QR IMAGE',
    };
  }

  return {
    code: 'UNKNOWN',
    message: 'CAMERA UNAVAILABLE — LOAD QR IMAGE',
  };
}

export function getCartridgeAccent(title) {
  let hash = 2166136261;
  const normalized = String(title || '').trim().toUpperCase() || 'CART';
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return RETRO_ACCENTS[(hash >>> 0) % RETRO_ACCENTS.length];
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  return `${(bytes / 1024).toFixed(1)}KB`;
}

export function getNextCartridgeNumber(items) {
  let highest = 0;
  for (const item of items) {
    const match = String(item.title || '').match(/^CART #(\d+)$/i);
    if (match) {
      highest = Math.max(highest, Number.parseInt(match[1], 10));
    }
  }
  return highest + 1;
}

function hashPayload(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `cart-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function loadSavedCartridges(storage) {
  const target = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  if (!target) return [];

  try {
    const raw = target.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const valid = [];
    const seen = new Set();

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const uri = typeof item.uri === 'string' ? item.uri.trim() : '';
      if (!uri || seen.has(uri)) continue;

      const decoded = parseHtmlDataUri(uri);
      if (!decoded.ok) continue;

      seen.add(uri);
      const storedTitle = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : '';
      const resolvedTitle =
        storedTitle ||
        (decoded.hasExplicitTitle ? decoded.title : `CART #${getNextCartridgeNumber(valid)}`);

      valid.push({
        id: typeof item.id === 'string' && item.id ? item.id : hashPayload(uri),
        title: resolvedTitle,
        uri,
        html: decoded.html,
        encoding: decoded.encoding,
        byteLength: decoded.byteLength,
        savedAt: typeof item.savedAt === 'number' ? item.savedAt : Date.now(),
        lastPlayedAt: typeof item.lastPlayedAt === 'number' ? item.lastPlayedAt : Date.now(),
      });
    }

    return valid.sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
  } catch {
    return [];
  }
}

export function persistSavedCartridges(items, storage) {
  const target = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  if (!target) return false;

  try {
    const compact = items.slice(0, MAX_SAVED_CARTRIDGES).map((item) => ({
      id: item.id,
      title: item.title,
      uri: item.uri,
      savedAt: item.savedAt,
      lastPlayedAt: item.lastPlayedAt,
    }));
    target.setItem(STORAGE_KEY, JSON.stringify(compact));
    return true;
  } catch {
    return false;
  }
}

export function upsertSavedCartridge(items, payload, rawUri, now = Date.now()) {
  const normalizedUri = rawUri.trim();
  const existing = items.find((entry) => entry.uri === normalizedUri);

  if (existing) {
    const updated = {
      ...existing,
      title: payload.hasExplicitTitle ? payload.title : existing.title,
      html: payload.html,
      encoding: payload.encoding,
      byteLength: payload.byteLength,
      lastPlayedAt: now,
    };
    return {
      items: [updated, ...items.filter((entry) => entry.id !== existing.id)],
      saved: updated,
      isNew: false,
    };
  }

  const assignedTitle = payload.hasExplicitTitle
    ? payload.title
    : `CART #${getNextCartridgeNumber(items)}`;

  const created = {
    id: hashPayload(normalizedUri),
    title: assignedTitle,
    uri: normalizedUri,
    html: payload.html,
    encoding: payload.encoding,
    byteLength: payload.byteLength,
    savedAt: now,
    lastPlayedAt: now,
  };

  return {
    items: [created, ...items].slice(0, MAX_SAVED_CARTRIDGES),
    saved: created,
    isNew: true,
  };
}

export function touchSavedCartridge(items, id, now = Date.now()) {
  const target = items.find((entry) => entry.id === id);
  if (!target) return items;
  return [{ ...target, lastPlayedAt: now }, ...items.filter((entry) => entry.id !== id)];
}

export function removeSavedCartridge(items, id) {
  return items.filter((entry) => entry.id !== id);
}

export function mapQrLocationToViewport(location, videoWidth, videoHeight, containerWidth, containerHeight) {
  if (!videoWidth || !videoHeight || !containerWidth || !containerHeight) {
    return { x: 22, y: 22, width: 56, height: 56 };
  }

  const scale = Math.max(containerWidth / videoWidth, containerHeight / videoHeight);
  const renderedWidth = videoWidth * scale;
  const renderedHeight = videoHeight * scale;
  const offsetX = (renderedWidth - containerWidth) / 2;
  const offsetY = (renderedHeight - containerHeight) / 2;

  const corners = [
    location.topLeftCorner,
    location.topRightCorner,
    location.bottomRightCorner,
    location.bottomLeftCorner,
  ];

  const xs = corners.map((pt) => ((pt.x * scale - offsetX) / containerWidth) * 100);
  const ys = corners.map((pt) => ((pt.y * scale - offsetY) / containerHeight) * 100);

  const minX = Math.max(2, Math.min(94, Math.min(...xs)));
  const maxX = Math.max(minX + 8, Math.min(98, Math.max(...xs)));
  const minY = Math.max(2, Math.min(94, Math.min(...ys)));
  const maxY = Math.max(minY + 8, Math.min(98, Math.max(...ys)));

  return {
    x: Number(minX.toFixed(2)),
    y: Number(minY.toFixed(2)),
    width: Number((maxX - minX).toFixed(2)),
    height: Number((maxY - minY).toFixed(2)),
  };
}

export function buildReticlePath(box) {
  const { x, y, width, height } = box;
  const x2 = x + width;
  const y2 = y + height;
  const corner = Math.max(4, Math.min(width, height) * 0.22);

  return [
    `M ${x} ${y + corner} L ${x} ${y} L ${x + corner} ${y}`,
    `M ${x2 - corner} ${y} L ${x2} ${y} L ${x2} ${y + corner}`,
    `M ${x2} ${y2 - corner} L ${x2} ${y2} L ${x2 - corner} ${y2}`,
    `M ${x + corner} ${y2} L ${x} ${y2} L ${x} ${y2 - corner}`,
  ].join(' ');
}
