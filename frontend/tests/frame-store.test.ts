import { describe, expect, it, vi } from 'vitest';

import { FrameStore } from '../src/lib/frame-store';
import { JPEG_BYTES } from './helpers';

function makeStore() {
  let counter = 0;
  const created: string[] = [];
  const revoked: string[] = [];
  const store = new FrameStore({
    createObjectURL: () => {
      const url = `blob:${++counter}`;
      created.push(url);
      return url;
    },
    revokeObjectURL: (url) => {
      revoked.push(url);
    },
    now: () => 1000,
  });
  return { store, created, revoked };
}

describe('FrameStore', () => {
  it('stores the latest frame per camera', () => {
    const { store } = makeStore();
    const record = store.set('cam-1', JPEG_BYTES);
    expect(store.urlFor('cam-1')).toBe(record.url);
    expect(record.bytes).toBe(JPEG_BYTES.length);
    expect(record.at).toBe(1000);
    expect(store.size).toBe(1);
  });

  it('revokes the previous URL on replace', () => {
    const { store, created, revoked } = makeStore();
    store.set('cam-1', JPEG_BYTES);
    store.set('cam-1', JPEG_BYTES);
    expect(created).toHaveLength(2);
    expect(revoked).toEqual([created[0]]);
    expect(store.size).toBe(1);
  });

  it('keeps cameras separate', () => {
    const { store } = makeStore();
    store.set('a', JPEG_BYTES);
    store.set('b', JPEG_BYTES);
    expect(store.size).toBe(2);
    expect(store.urlFor('a')).not.toBe(store.urlFor('b'));
  });

  it('reports membership', () => {
    const { store } = makeStore();
    expect(store.has('a')).toBe(false);
    store.set('a', JPEG_BYTES);
    expect(store.has('a')).toBe(true);
    expect(store.get('missing')).toBeUndefined();
  });

  it('revokes on delete', () => {
    const { store, revoked, created } = makeStore();
    store.set('a', JPEG_BYTES);
    store.delete('a');
    expect(revoked).toEqual(created);
    expect(store.size).toBe(0);
  });

  it('ignores deleting an unknown camera', () => {
    const { store, revoked } = makeStore();
    expect(() => store.delete('ghost')).not.toThrow();
    expect(revoked).toHaveLength(0);
  });

  it('prunes cameras that left the roster', () => {
    const { store, revoked } = makeStore();
    store.set('a', JPEG_BYTES);
    store.set('b', JPEG_BYTES);
    store.set('c', JPEG_BYTES);
    const removed = store.prune(['b']);
    expect(removed.sort()).toEqual(['a', 'c']);
    expect(store.size).toBe(1);
    expect(revoked).toHaveLength(2);
  });

  it('prunes nothing when the roster still holds every camera', () => {
    const { store } = makeStore();
    store.set('a', JPEG_BYTES);
    expect(store.prune(['a', 'b'])).toEqual([]);
    expect(store.size).toBe(1);
  });

  it('revokes everything on clear', () => {
    const { store, created, revoked } = makeStore();
    store.set('a', JPEG_BYTES);
    store.set('b', JPEG_BYTES);
    store.clear();
    expect(revoked.sort()).toEqual([...created].sort());
    expect(store.size).toBe(0);
  });

  it('exposes a plain snapshot for React state', () => {
    const { store } = makeStore();
    store.set('a', JPEG_BYTES);
    store.set('b', JPEG_BYTES);
    expect(Object.keys(store.snapshot()).sort()).toEqual(['a', 'b']);
  });

  it('falls back to the global URL API', () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:global');
    const store = new FrameStore();
    expect(store.set('a', JPEG_BYTES).url).toBe('blob:global');
    expect(create).toHaveBeenCalled();
  });
});
