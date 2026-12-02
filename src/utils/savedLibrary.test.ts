import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHtmlDataUri } from './payloadDecoder';
import {
  getCartridgeAccent,
  loadSavedCartridges,
  mapQrLocationToViewport,
  persistSavedCartridges,
  removeSavedCartridge,
  SAVED_STORAGE_KEY,
  touchSavedCartridge,
  upsertSavedCartridge,
  type StorageLike,
} from './savedLibrary';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test('starts empty when storage has no saved cartridges or invalid JSON', () => {
  const storage = createMemoryStorage();
  assert.deepEqual(loadSavedCartridges(storage), []);

  storage.setItem(SAVED_STORAGE_KEY, '{not-valid-json');
  assert.deepEqual(loadSavedCartridges(storage), []);
});

test('assigns sequential CART #N fallback titles when <title> is omitted', () => {
  const r1 = 'data:text/html,<h1>No title 1</h1>';
  const r2 = 'data:text/html,<h1>No title 2</h1>';
  const p1 = parseHtmlDataUri(r1);
  const p2 = parseHtmlDataUri(r2);
  assert.equal(p1.ok && p2.ok, true);
  if (!p1.ok || !p2.ok) return;

  const first = upsertSavedCartridge([], p1, r1, 1000);
  assert.equal(first.saved.title, 'CART #1');

  const second = upsertSavedCartridge(first.items, p2, r2, 2000);
  assert.equal(second.saved.title, 'CART #2');
});

test('saves newly scanned HTML cartridge and persists across reloads', () => {
  const storage = createMemoryStorage();
  const rawUri = 'data:text/html,<title>Pong Mini</title><h1>Pong</h1>';
  const parsed = parseHtmlDataUri(rawUri);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const { items } = upsertSavedCartridge([], parsed, rawUri, 1000);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Pong Mini');

  assert.equal(persistSavedCartridges(items, storage), true);

  const reloaded = loadSavedCartridges(storage);
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].title, 'Pong Mini');
  assert.equal(reloaded[0].html, '<title>Pong Mini</title><h1>Pong</h1>');
});

test('deduplicates repeat scans and moves them to the top', () => {
  const raw1 = 'data:text/html,<title>First</title><p>1</p>';
  const raw2 = 'data:text/html,<title>Second</title><p>2</p>';
  const p1 = parseHtmlDataUri(raw1);
  const p2 = parseHtmlDataUri(raw2);
  assert.equal(p1.ok && p2.ok, true);
  if (!p1.ok || !p2.ok) return;

  let list = upsertSavedCartridge([], p1, raw1, 1000).items;
  list = upsertSavedCartridge(list, p2, raw2, 2000).items;
  assert.equal(list[0].title, 'Second');

  list = upsertSavedCartridge(list, p1, raw1, 3000).items;
  assert.equal(list.length, 2);
  assert.equal(list[0].title, 'First');
  assert.equal(list[0].lastPlayedAt, 3000);
});

test('filters out tampered non-HTML entries when reading storage', () => {
  const storage = createMemoryStorage();
  storage.setItem(
    SAVED_STORAGE_KEY,
    JSON.stringify([
      { id: 'bad', title: 'Evil', rawUri: 'https://example.com/phish', savedAt: 1, lastPlayedAt: 1 },
      { id: 'good', title: 'Good', rawUri: 'data:text/html,<title>Good</title><b>ok</b>', savedAt: 2, lastPlayedAt: 2 },
    ]),
  );

  const loaded = loadSavedCartridges(storage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'good');
});

test('touches and deletes saved cartridges cleanly', () => {
  const raw1 = 'data:text/html,<title>One</title><p>1</p>';
  const raw2 = 'data:text/html,<title>Two</title><p>2</p>';
  const p1 = parseHtmlDataUri(raw1);
  const p2 = parseHtmlDataUri(raw2);
  if (!p1.ok || !p2.ok) return;

  let list = upsertSavedCartridge([], p1, raw1, 1000).items;
  list = upsertSavedCartridge(list, p2, raw2, 2000).items;
  const firstId = list[1].id;

  list = touchSavedCartridge(list, firstId, 5000);
  assert.equal(list[0].id, firstId);

  list = removeSavedCartridge(list, firstId);
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'Two');
});

test('generates deterministic retro accent colors from cartridge titles', () => {
  const a = getCartridgeAccent('Star Runner');
  const b = getCartridgeAccent('star runner');
  assert.equal(a, b);
  assert.match(a, /^#[0-9a-f]{6}$/i);
});

test('maps jsQR code.location corners accurately into viewport percentages', () => {
  const box = mapQrLocationToViewport(
    {
      topLeftCorner: { x: 200, y: 150 },
      topRightCorner: { x: 400, y: 150 },
      bottomRightCorner: { x: 400, y: 350 },
      bottomLeftCorner: { x: 200, y: 350 },
    },
    600,
    500,
    600,
    500,
  );
  assert.ok(box.leftPct > 25 && box.leftPct < 35);
  assert.ok(box.topPct > 22 && box.topPct < 32);
  assert.ok(box.widthPct > 30 && box.widthPct < 45);
  assert.ok(box.heightPct > 35 && box.heightPct < 52);
});
