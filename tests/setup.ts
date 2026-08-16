import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

// jsdom implements neither object URLs nor media playback, and both sit on the
// path of nearly every component here, so they are stubbed once.
let objectUrlCounter = 0;

if (typeof URL.createObjectURL !== "function") {
  Object.defineProperty(URL, "createObjectURL", {
    writable: true,
    value: () => `blob:browsecam/${++objectUrlCounter}`,
  });
}

if (typeof URL.revokeObjectURL !== "function") {
  Object.defineProperty(URL, "revokeObjectURL", {
    writable: true,
    value: () => undefined,
  });
}

if (typeof HTMLMediaElement.prototype.play !== "function") {
  Object.defineProperty(HTMLMediaElement.prototype, "play", {
    writable: true,
    value: () => Promise.resolve(),
  });
}

if (typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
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

// `srcObject` is not implemented in jsdom; components assign it directly.
if (!("srcObject" in HTMLMediaElement.prototype)) {
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
    writable: true,
    value: null,
  });
}

// jsdom has no canvas backend. A minimal 2D context keeps the QR rendering and
// analysis paths exercised instead of throwing "Not implemented" on every draw.
Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
  writable: true,
  value(this: HTMLCanvasElement) {
    return {
      canvas: this,
      fillStyle: "#000",
      fillRect: () => undefined,
      drawImage: () => undefined,
      getImageData: (
        _x: number,
        _y: number,
        width: number,
        height: number,
      ) => ({
        data: new Uint8ClampedArray(Math.max(0, width * height * 4)),
        width,
        height,
      }),
    };
  },
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});
