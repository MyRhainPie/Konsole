import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReticlePath,
  classifyCameraError,
  getCartridgeAccent,
  loadSavedCartridges,
  mapQrLocationToViewport,
  parseHtmlDataUri,
  persistSavedCartridges,
  removeSavedCartridge,
  STORAGE_KEY,
  touchSavedCartridge,
  upsertSavedCartridge,
} from './konsole-core.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

test('parses raw, URL-encoded, and Base64 data:text/html URIs accurately', () => {
  const raw = parseHtmlDataUri('data:text/html,<title>Pixel</title><div style="width:100%">Hi</div>');
  assert.equal(raw.ok, true);
  assert.equal(raw.title, 'Pixel');
  assert.equal(raw.hasExplicitTitle, true);
  assert.equal(raw.html.includes('100%'), true);

  const enc = parseHtmlDataUri('data:text/html,%3Ctitle%3ERacer%3C%2Ftitle%3E%3Ch1%3EGo%3C%2Fh1%3E');
  assert.equal(enc.ok, true);
  assert.equal(enc.encoding, 'urlencoded');
  assert.equal(enc.title, 'Racer');

  const b64 = parseHtmlDataUri(
    `data:text/html;base64,${Buffer.from('<title>Star ★</title><p>Play</p>', 'utf8').toString('base64')}`,
  );
  assert.equal(b64.ok, true);
  assert.equal(b64.encoding, 'base64');
  assert.equal(b64.title, 'Star ★');
});

test('blocks URLs, javascript URIs, plain text, and corrupt Base64', () => {
  assert.equal(parseHtmlDataUri('https://example.com').ok, false);
  assert.equal(parseHtmlDataUri('https://example.com').code, 'URL_REJECTED');
  assert.equal(parseHtmlDataUri('javascript:alert(1)').ok, false);
  assert.equal(parseHtmlDataUri('just text').ok, false);
  assert.equal(parseHtmlDataUri('data:text/html;base64,!!!invalid!!!').code, 'MALFORMED_BASE64');
});

test('assigns sequential CART #N titles, persists, deduplicates, touches, and deletes', () => {
  const storage = createMemoryStorage();
  const uri1 = 'data:text/html,<h1>First</h1>';
  const uri2 = 'data:text/html,<h1>Second</h1>';
  const p1 = parseHtmlDataUri(uri1);
  const p2 = parseHtmlDataUri(uri2);
  assert.equal(p1.ok, true);
  assert.equal(p2.ok, true);

  const r1 = upsertSavedCartridge([], p1, uri1, 100);
  assert.equal(r1.saved.title, 'CART #1');

  const r2 = upsertSavedCartridge(r1.items, p2, uri2, 200);
  assert.equal(r2.saved.title, 'CART #2');

  persistSavedCartridges(r2.items, storage);
  const reloaded = loadSavedCartridges(storage);
  assert.equal(reloaded.length, 2);
  assert.equal(reloaded[0].title, 'CART #2');

  const touched = touchSavedCartridge(reloaded, r1.saved.id, 300);
  assert.equal(touched[0].title, 'CART #1');

  const removed = removeSavedCartridge(touched, r2.saved.id);
  assert.equal(removed.length, 1);
});

test('filters tampered non-HTML entries from storage on load', () => {
  const storage = createMemoryStorage({
    [STORAGE_KEY]: JSON.stringify([
      { id: 'bad', title: 'Evil', uri: 'https://evil.example', savedAt: 1, lastPlayedAt: 1 },
      { id: 'good', title: 'Safe', uri: 'data:text/html,<title>Safe</title><p>ok</p>', savedAt: 2, lastPlayedAt: 2 },
    ]),
  });
  const loaded = loadSavedCartridges(storage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].title, 'Safe');
});

test('maps QR reticle coordinates, builds SVG path, classifies camera errors, and generates deterministic accents', () => {
  assert.equal(getCartridgeAccent('Astro Bounce'), getCartridgeAccent('astro bounce'));
  assert.equal(classifyCameraError(null, false).code, 'INSECURE_CONTEXT');
  assert.equal(classifyCameraError({ name: 'NotAllowedError' }, true).code, 'PERMISSION_DENIED');

  const box = mapQrLocationToViewport(
    {
      topLeftCorner: { x: 250, y: 250 },
      topRightCorner: { x: 750, y: 250 },
      bottomRightCorner: { x: 750, y: 750 },
      bottomLeftCorner: { x: 250, y: 750 },
    },
    1000,
    1000,
    400,
    400,
  );
  assert.equal(box.x, 25);
  assert.equal(box.y, 25);
  assert.equal(box.width, 50);
  assert.equal(box.height, 50);
  assert.equal(buildReticlePath(box).startsWith('M 25 '), true);
});
