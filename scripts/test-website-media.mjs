import test from 'node:test';
import assert from 'node:assert/strict';
import { MEDIA_MAX_BYTES, validateMedia, mediaSignature, isVideo, compatibleAspect } from '../apps/web/src/lib/website-media.ts';
test('website media format and size boundaries', () => {
  for (const type of ['image/jpeg','image/png','image/webp','image/gif','image/avif','video/mp4','video/webm']) assert.equal(validateMedia({type,size:MEDIA_MAX_BYTES}),null);
  assert.ok(validateMedia({type:'image/png',size:MEDIA_MAX_BYTES+1}));
  assert.ok(validateMedia({type:'video/mp4',size:0}));
  for (const type of ['text/html','image/svg+xml','application/javascript','toString']) assert.ok(validateMedia({type,size:10}));
});
test('website media signature rejects mislabeled text', () => {
  const bytes = s => new Uint8Array(Buffer.from(s, 'latin1'));
  assert.equal(mediaSignature(bytes('GIF89a'),'image/gif'),true);
  assert.equal(mediaSignature(bytes('RIFF0000WEBP'),'image/webp'),true);
  assert.equal(mediaSignature(bytes('\x89PNG\r\n\x1a\n'),'image/png'),true);
  assert.equal(mediaSignature(bytes('0000ftypavif'),'image/avif'),true);
  assert.equal(mediaSignature(bytes('0000ftypisom'),'video/mp4'),true);
  assert.equal(mediaSignature(new Uint8Array([0x1a,0x45,0xdf,0xa3]),'video/webm'),true);
  assert.equal(mediaSignature(bytes('<html>malicious'),'image/png'),false);
  assert.equal(mediaSignature(bytes('0000ftypavif'),'video/mp4'),false);
});
test('website media keeps the aspect ratio and detects video', () => {
  assert.equal(compatibleAspect({w:1400,h:980},{w:1000,h:700}),true);
  assert.equal(compatibleAspect({w:1400,h:980},{w:1000,h:1000}),false);
  assert.equal(compatibleAspect({w:0,h:0},{w:1000,h:700}),false);
  assert.equal(Boolean(isVideo(null,'https://example.com/a.webm?v=1')),true);
  assert.equal(Boolean(isVideo('image/gif','/a.gif')),false);
});
