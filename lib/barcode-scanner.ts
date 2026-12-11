'use client';

import { useEffect, useRef } from 'react';

// A USB/Bluetooth scanner is a keyboard that types the code in one fast burst and ends with Enter (or Tab).
const MAX_GAP_MS = 50; // scanners send a key every ~5–30 ms; people cannot keep up under ~80 ms
const MIN_LENGTH = 4;
const SYMBOLS: Record<string, string> = { Minus: '-', NumpadSubtract: '-', Period: '.', NumpadDecimal: '.', Slash: '/', NumpadDivide: '/' };

/** Reads the physical key, so a scan comes out the same while the keyboard is on the Arabic layout. */
export function scannedChar(code: string, key: string): string {
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(code); if (digit) return digit[1];
  const letter = /^Key([A-Z])$/.exec(code); if (letter) return letter[1];
  if (SYMBOLS[code]) return SYMBOLS[code];
  return /^[!-~]$/.test(key) ? key : '';
}

/** Collects keys; push() returns the code when a terminator ends a fast enough, long enough burst. */
export function scanBuffer() {
  let buffer = '';
  let last = -Infinity;
  return {
    idle: (time: number) => time - last > MAX_GAP_MS,
    reset: () => { buffer = ''; last = -Infinity; },
    push(key: string, time: number): string | null {
      const fast = time - last <= MAX_GAP_MS;
      last = time;
      if (key === 'Enter' || key === 'Tab') {
        const code = fast && buffer.length >= MIN_LENGTH ? buffer : null;
        buffer = '';
        return code;
      }
      buffer = fast ? buffer + key : key;
      return null;
    },
  };
}

type Field = HTMLInputElement | HTMLTextAreaElement;

/** Puts back what a focused field held before the burst, through the setter React listens to. */
function restore(field: Field, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Calls onScan for every barcode scanned while the page is open, wherever the focus is. */
export function useBarcodeScanner(onScan: (code: string) => void) {
  const handler = useRef(onScan);
  useEffect(() => { handler.current = onScan; });

  useEffect(() => {
    const scan = scanBuffer();
    let field: Field | null = null;
    let before = '';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey || event.repeat || event.isComposing) { scan.reset(); return; }
      if (event.key === 'Shift') return;
      const key = event.key === 'Enter' || event.key === 'Tab' ? event.key : scannedChar(event.code, event.key);
      if (!key) { scan.reset(); return; }
      if (key.length === 1 && scan.idle(event.timeStamp)) {
        const target = event.target;
        field = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null;
        before = field?.value ?? '';
      }
      const code = scan.push(key, event.timeStamp);
      if (!code) return;
      // Capture phase on window: the focused field never sees this Enter (no form submit, no double add).
      event.preventDefault();
      event.stopPropagation();
      if (field && field.value !== before) restore(field, before);
      handler.current(code);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
