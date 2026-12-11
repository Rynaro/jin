import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { newOperationId } from '../invoke';

describe('newOperationId', () => {
  const originalCrypto = globalThis.crypto;

  afterEach(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: originalCrypto });
  });

  it('uses Web Crypto getRandomValues when WKWebView has no randomUUID', () => {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {
        getRandomValues(bytes: Uint8Array) {
          bytes.forEach((_, index) => { bytes[index] = index; });
          return bytes;
        },
      },
    });

    expect(newOperationId('calendar-rsvp')).toBe('calendar-rsvp-00010203-0405-4607-8809-0a0b0c0d0e0f');
  });
});
