// Run: node --test scripts/barcode-scanner.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanBuffer, scannedChar } from '../lib/barcode-scanner.ts';

const feed = (keys, gap) => {
  const scan = scanBuffer();
  let result = null;
  keys.forEach((key, i) => { result = scan.push(key, 1000 + i * gap) ?? result; });
  return result;
};

test('a fast burst ending in Enter is a scan', () => {
  assert.equal(feed([...'6291041500213', 'Enter'], 8), '6291041500213');
  assert.equal(feed([...'ABC-12', 'Tab'], 8), 'ABC-12');
});

test('human typing and short bursts are not scans', () => {
  assert.equal(feed([...'12345', 'Enter'], 120), null);
  assert.equal(feed([...'123', 'Enter'], 8), null);
});

test('slow keys before a scan are dropped from the code', () => {
  const scan = scanBuffer();
  scan.push('x', 0);
  scan.push('y', 500);
  [...'98765'].forEach((key, i) => scan.push(key, 1000 + i * 10));
  assert.equal(scan.push('Enter', 1060), '98765');
});

test('physical keys map the same on an Arabic layout', () => {
  assert.equal(scannedChar('KeyA', 'ش'), 'A');
  assert.equal(scannedChar('Digit7', '٧'), '7');
  assert.equal(scannedChar('Numpad3', '3'), '3');
  assert.equal(scannedChar('Minus', '-'), '-');
  assert.equal(scannedChar('ShiftLeft', 'Shift'), '');
});
