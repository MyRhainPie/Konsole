import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyCameraError, parseHtmlDataUri } from './payloadDecoder';

test('parses raw data:text/html, payload', () => {
  const result = parseHtmlDataUri('data:text/html,<title>Arcade</title><h1>Play</h1>');
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.encoding, 'raw');
    assert.equal(result.title, 'Arcade');
    assert.equal(result.html, '<title>Arcade</title><h1>Play</h1>');
  }
});

test('preserves raw HTML containing unescaped percent signs (e.g. width: 100%)', () => {
  const raw = 'data:text/html,<div style="width:100%">50% Ready</div>';
  const result = parseHtmlDataUri(raw);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.encoding, 'raw');
    assert.equal(result.html, '<div style="width:100%">50% Ready</div>');
  }
});

test('decodes URL-encoded data:text/html, payload', () => {
  const html = '<title>Encoded Test</title><h1>Hello World & Co</h1>';
  const result = parseHtmlDataUri(`data:text/html,${encodeURIComponent(html)}`);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.encoding, 'urlencoded');
    assert.equal(result.title, 'Encoded Test');
    assert.equal(result.html, html);
  }
});

test('decodes Base64 data:text/html;base64, payload with UTF-8 characters', () => {
  const html = '<title>Neon ⭐</title><p>Café 100%</p>';
  const bytes = new TextEncoder().encode(html);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const b64 = btoa(binary);

  const result = parseHtmlDataUri(`data:text/html;base64,${b64}`);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.encoding, 'base64');
    assert.equal(result.title, 'Neon ⭐');
    assert.equal(result.html, html);
  }
});

test('supports case-insensitive prefix and optional charset parameter', () => {
  const result = parseHtmlDataUri('DATA:TEXT/HTML;charset=utf-8,<h1>OK</h1>');
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.html, '<h1>OK</h1>');
  }
});

test('rejects normal HTTP/HTTPS URLs instead of executing them', () => {
  const res1 = parseHtmlDataUri('https://example.com/game');
  assert.equal(res1.ok, false);
  if (!res1.ok) assert.equal(res1.reason, 'url');

  const res2 = parseHtmlDataUri('http://192.168.1.1/login');
  assert.equal(res2.ok, false);
  if (!res2.ok) assert.equal(res2.reason, 'url');
});

test('rejects plain text, javascript: URIs, and non-HTML data URIs', () => {
  for (const sample of [
    'Just some plain text QR code',
    'javascript:alert(1)',
    'data:text/plain,hello',
    'data:image/png;base64,iVBORw0KGgo=',
    '',
  ]) {
    const res = parseHtmlDataUri(sample);
    assert.equal(res.ok, false, `Expected rejection for: ${sample}`);
  }
});

test('rejects malformed Base64 payloads gracefully', () => {
  const res = parseHtmlDataUri('data:text/html;base64,***not-valid-base64***');
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.reason, 'invalid_base64');
});

test('classifies camera errors clearly for insecure HTTP, permission denial, and missing camera', () => {
  assert.equal(classifyCameraError(null, false, true).code, 'insecure_context');
  assert.equal(classifyCameraError(null, true, false).code, 'unsupported');
  assert.equal(
    classifyCameraError({ name: 'NotAllowedError' }, true, true).code,
    'permission_denied',
  );
  assert.equal(
    classifyCameraError({ name: 'NotFoundError' }, true, true).code,
    'not_found',
  );
  assert.equal(
    classifyCameraError({ name: 'NotReadableError' }, true, true).code,
    'in_use',
  );
});
