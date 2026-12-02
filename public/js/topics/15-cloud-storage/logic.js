// Topic 15 logic: splitting files into blocks, block-level deduplication and
// delta sync, version history, and first-writer-wins conflict handling.

import { hash32, hashHex } from '../../core/hash.js';

/* ---------- Chunking ---------- */

/** Cut text into blocks of exactly `size` characters (the last may be shorter). */
export function fixedChunks(text, size) {
  if (!(size >= 1)) throw new Error('Block size must be at least 1');
  const chunks = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

/**
 * Content-defined chunking: a block ends wherever a hash of the last few
 * characters hits a chosen pattern, so boundaries move with the content.
 * An insertion then only disturbs the blocks around it.
 */
export function contentChunks(text, { average = 32, window = 6 } = {}) {
  if (!(average >= 2)) throw new Error('Average block size must be at least 2');
  const min = Math.max(window, Math.floor(average / 4));
  const max = average * 4;
  const chunks = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const length = i - start + 1;
    if (length < min) continue;
    const boundary = hash32(text.slice(i - window + 1, i + 1)) % average === 0;
    if (boundary || length >= max) {
      chunks.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

export const CHUNKERS = {
  fixed: { name: 'Fixed-size blocks', split: (text, size) => fixedChunks(text, size) },
  content: { name: 'Content-defined blocks', split: (text, size) => contentChunks(text, { average: size }) },
};

/** A short fingerprint for a block. (A real system uses a cryptographic hash such as SHA-256.) */
export function fingerprint(chunk) {
  return `${hashHex(chunk)}${hashHex(chunk, 1)}-${chunk.length}`;
}

/* ---------- Block store with deduplication and versions ---------- */

export class BlockStore {
  constructor() {
    this.blocks = new Map();   // fingerprint -> { size, refs }
    this.files = new Map();    // file id -> [versions], each { number, fingerprints, size }
  }

  get physicalBytes() {
    let total = 0;
    for (const block of this.blocks.values()) total += block.size;
    return total;
  }

  /** Bytes all stored versions would take if nothing were shared. */
  get logicalBytes() {
    let total = 0;
    for (const versions of this.files.values()) for (const version of versions) total += version.size;
    return total;
  }

  /**
   * Save a new version of a file given its blocks. Only blocks whose
   * fingerprint the store has not seen are uploaded.
   * Returns per-block status and the byte counts for this save.
   */
  saveVersion(fileId, chunks) {
    const versions = this.files.get(fileId) ?? [];
    const status = [];
    let uploadedBytes = 0;
    const fingerprints = chunks.map((chunk) => {
      const id = fingerprint(chunk);
      const existing = this.blocks.get(id);
      if (existing) {
        existing.refs += 1;
        status.push({ size: chunk.length, uploaded: false });
      } else {
        this.blocks.set(id, { size: chunk.length, refs: 1 });
        uploadedBytes += chunk.length;
        status.push({ size: chunk.length, uploaded: true });
      }
      return id;
    });
    const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const version = { number: versions.length + 1, fingerprints, size };
    this.files.set(fileId, [...versions, version]);
    return { version: version.number, blocks: status, uploadedBytes, totalBytes: size, reusedBlocks: status.filter((b) => !b.uploaded).length };
  }

  versionCount(fileId) {
    return this.files.get(fileId)?.length ?? 0;
  }

  /**
   * Keep only the newest `keep` versions of a file and free blocks that
   * nothing references any more. Returns the bytes reclaimed.
   */
  pruneVersions(fileId, keep) {
    const versions = this.files.get(fileId) ?? [];
    const removed = versions.slice(0, Math.max(0, versions.length - keep));
    let reclaimed = 0;
    for (const version of removed) {
      for (const id of version.fingerprints) {
        const block = this.blocks.get(id);
        block.refs -= 1;
        if (block.refs === 0) { reclaimed += block.size; this.blocks.delete(id); }
      }
    }
    this.files.set(fileId, versions.slice(removed.length));
    return reclaimed;
  }
}

/* ---------- Sync conflicts ---------- */

/** The server side of sync for one file: accepts a change only if it was made on top of the current version. */
export class SyncServer {
  constructor(content = '') {
    this.version = 1;
    this.content = content;
    this.conflictCopies = [];
  }

  /**
   * A client that last synced at `baseVersion` submits new content.
   * First writer wins. A later writer whose base is out of date is told there
   * is a conflict and its content is kept as a separate conflicted copy.
   */
  commit(client, baseVersion, content) {
    if (baseVersion === this.version) {
      this.version += 1;
      this.content = content;
      return { ok: true, version: this.version };
    }
    const name = `conflicted copy from ${client} (based on version ${baseVersion})`;
    this.conflictCopies.push({ name, content });
    return { ok: false, conflict: true, serverVersion: this.version, conflictCopy: name };
  }
}

/* ---------- Arithmetic ---------- */

/** Bytes uploaded for an edit that touches `changedBlocks` blocks, with and without delta sync. */
export function deltaSync({ fileBytes, blockBytes, changedBlocks, compressionRatio = 1 }) {
  const blocks = Math.ceil(fileBytes / blockBytes);
  const changed = Math.min(changedBlocks, blocks);
  const delta = (changed * blockBytes) / compressionRatio;
  const full = fileBytes / compressionRatio;
  return { blocks, deltaBytes: Math.min(delta, full), fullBytes: full, saving: 1 - Math.min(delta, full) / full };
}
