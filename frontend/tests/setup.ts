import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// jsdom implements neither object URLs nor Blob.arrayBuffer; both are central
// to the frame pipeline, so they are stubbed once here.
let objectUrlCounter = 0;
const objectUrls = new Set<string>();

if (typeof URL.createObjectURL !== 'function') {
  Object.defineProperty(URL, 'createObjectURL', {
    writable: true,
    value: () => {
      const url = `blob:browsecam/${++objectUrlCounter}`;
      objectUrls.add(url);
      return url;
    },
  });
}

if (typeof URL.revokeObjectURL !== 'function') {
  Object.defineProperty(URL, 'revokeObjectURL', {
    writable: true,
    value: (url: string) => {
      objectUrls.delete(url);
    },
  });
}

if (typeof Blob.prototype.arrayBuffer !== 'function') {
  Object.defineProperty(Blob.prototype, 'arrayBuffer', {
    writable: true,
    value(this: Blob) {
      return Promise.resolve(new ArrayBuffer(this.size));
    },
  });
}

if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

afterEach(() => {
  cleanup();
  objectUrls.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});
