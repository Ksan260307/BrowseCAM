/**
 * Keeps the latest frame per camera as an object URL.
 *
 * Object URLs leak until revoked, and at 15 fps a leak is measured in
 * megabytes per minute -- so the previous URL is always revoked on replace.
 */

import { frameToBlob } from './protocol';

export interface FrameStoreDeps {
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  now?: () => number;
}

export interface FrameRecord {
  url: string;
  at: number;
  bytes: number;
}

export class FrameStore {
  private records = new Map<string, FrameRecord>();
  private readonly create: (blob: Blob) => string;
  private readonly revoke: (url: string) => void;
  private readonly now: () => number;

  constructor(deps: FrameStoreDeps = {}) {
    this.create = deps.createObjectURL ?? ((blob) => URL.createObjectURL(blob));
    this.revoke = deps.revokeObjectURL ?? ((url) => URL.revokeObjectURL(url));
    this.now = deps.now ?? (() => Date.now());
  }

  set(peerId: string, payload: Uint8Array): FrameRecord {
    const previous = this.records.get(peerId);
    const record: FrameRecord = {
      url: this.create(frameToBlob(payload)),
      at: this.now(),
      bytes: payload.length,
    };
    this.records.set(peerId, record);
    if (previous) this.revoke(previous.url);
    return record;
  }

  get(peerId: string): FrameRecord | undefined {
    return this.records.get(peerId);
  }

  urlFor(peerId: string): string | undefined {
    return this.records.get(peerId)?.url;
  }

  has(peerId: string): boolean {
    return this.records.has(peerId);
  }

  get size(): number {
    return this.records.size;
  }

  delete(peerId: string): void {
    const record = this.records.get(peerId);
    if (!record) return;
    this.revoke(record.url);
    this.records.delete(peerId);
  }

  /** Drop every camera that is no longer in the roster. */
  prune(keep: Iterable<string>): string[] {
    const keepSet = new Set(keep);
    const removed: string[] = [];
    for (const peerId of [...this.records.keys()]) {
      if (!keepSet.has(peerId)) {
        this.delete(peerId);
        removed.push(peerId);
      }
    }
    return removed;
  }

  clear(): void {
    for (const record of this.records.values()) this.revoke(record.url);
    this.records.clear();
  }

  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [peerId, record] of this.records) out[peerId] = record.url;
    return out;
  }
}
