import type { TransferProgress, VerifiedGsiImage } from '../types/darwin';

export interface InspectedImageBundle {
  metadata: VerifiedGsiImage;
  flashableBlob: Blob | null;
}

/**
 * Pure real browser image verifier for .img, .img.gz (via DecompressionStream), and .img.xz header inspection.
 * Never fabricates checksums or architecture results.
 */
export async function inspectLocalGsiFile(
  file: File,
  onProgress?: (progress: TransferProgress) => void,
): Promise<InspectedImageBundle> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const isXz =
    head.length >= 6 &&
    head[0] === 0xfd &&
    head[1] === 0x37 &&
    head[2] === 0x7a &&
    head[3] === 0x58 &&
    head[4] === 0x5a &&
    head[5] === 0x00;
  const isGzip = head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;

  const compressionFormat: 'raw' | 'gzip' | 'xz' = isXz ? 'xz' : isGzip ? 'gzip' : 'raw';

  let availableStorageBytes: number | null = null;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      if (typeof est.quota === 'number' && typeof est.usage === 'number') {
        availableStorageBytes = Math.max(est.quota - est.usage, 0);
      }
    } catch {
      availableStorageBytes = null;
    }
  }

  // XZ decompression is implemented natively via org.tukaani.xz in Android Kotlin engine.
  // In browser mode we compute the real SHA-256 of the compressed XZ file and mark decompression as native-only.
  if (isXz) {
    onProgress?.({
      phase: 'verifying',
      bytesSent: 0,
      totalBytes: file.size,
      bytesPerSec: 0,
      chunkIndex: 1,
      chunkCount: 1,
      detail: 'Computing SHA-256 of compressed .xz file (full XZ decompression runs on Android Kotlin engine)',
    });
    const sha256Hex = await computeSha256OfBlob(file, onProgress);
    return {
      metadata: {
        displayName: file.name,
        compressionFormat: 'xz',
        imageFormat: 'unknown',
        compressedSizeBytes: file.size,
        stagedFileBytes: file.size,
        flashableLogicalBytes: file.size,
        sha256Hex,
        arm64Status: 'unverified',
        arm64Note:
          'XZ container verified by magic bytes (FD 37 7A 58 5A 00). Full streaming XZ decompression and inner ELF64 ARM64 inspection run in the native Android APK (org.tukaani.xz).',
        availableStorageBytes,
        decompressionSupportedInRuntime: false,
      },
      flashableBlob: null,
    };
  }

  let flashableBlob: Blob = file;
  if (isGzip) {
    if (typeof DecompressionStream === 'undefined') {
      const sha256Hex = await computeSha256OfBlob(file, onProgress);
      return {
        metadata: {
          displayName: file.name,
          compressionFormat: 'gzip',
          imageFormat: 'unknown',
          compressedSizeBytes: file.size,
          stagedFileBytes: file.size,
          flashableLogicalBytes: file.size,
          sha256Hex,
          arm64Status: 'unverified',
          arm64Note: 'GZIP container detected, but this browser lacks DecompressionStream("gzip").',
          availableStorageBytes,
          decompressionSupportedInRuntime: false,
        },
        flashableBlob: null,
      };
    }

    onProgress?.({
      phase: 'decompressing',
      bytesSent: 0,
      totalBytes: file.size,
      bytesPerSec: 0,
      chunkIndex: 1,
      chunkCount: 1,
      detail: 'Decompressing .img.gz via browser DecompressionStream',
    });

    const decompressedStream = file.stream().pipeThrough(new DecompressionStream('gzip'));
    const chunks: BlobPart[] = [];
    const reader = decompressedStream.getReader();
    let totalOut = 0;
    const start = performance.now();
    let lastEmit = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        totalOut += value.byteLength;
        const now = performance.now();
        if (now - lastEmit >= 150) {
          lastEmit = now;
          const elapsed = Math.max((now - start) / 1000, 0.001);
          onProgress?.({
            phase: 'decompressing',
            bytesSent: totalOut,
            totalBytes: 0,
            bytesPerSec: Math.round(totalOut / elapsed),
            chunkIndex: 1,
            chunkCount: 1,
            detail: `Decompressing GZIP (${formatMiB(totalOut)})`,
          });
        }
      }
    }
    flashableBlob = new Blob(chunks, { type: 'application/octet-stream' });
  }

  const sha256Hex = await computeSha256OfBlob(flashableBlob, onProgress);
  const { imageFormat, logicalBytes } = await inspectImageHeaders(flashableBlob);
  const { arm64Status, arm64Note } = await inspectArm64Markers(flashableBlob, imageFormat);

  return {
    metadata: {
      displayName: file.name,
      compressionFormat,
      imageFormat,
      compressedSizeBytes: file.size,
      stagedFileBytes: flashableBlob.size,
      flashableLogicalBytes: logicalBytes,
      sha256Hex,
      arm64Status,
      arm64Note,
      availableStorageBytes,
      decompressionSupportedInRuntime: true,
    },
    flashableBlob,
  };
}

async function computeSha256OfBlob(
  blob: Blob,
  onProgress?: (progress: TransferProgress) => void,
): Promise<string> {
  // crypto.subtle.digest requires buffering up to practical memory limit (~512 MiB).
  // For multi-gigabyte raw images in the browser, we use a pure streaming SHA-256 implementation.
  if (blob.size <= 256 * 1024 * 1024 && typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    onProgress?.({
      phase: 'verifying',
      bytesSent: 0,
      totalBytes: blob.size,
      bytesPerSec: 0,
      chunkIndex: 1,
      chunkCount: 1,
      detail: 'Computing real SHA-256 digest via WebCrypto',
    });
    const buf = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    const arr = new Uint8Array(digest);
    return Array.from(arr)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  // Streaming pure-JS SHA-256 fallback for large >256 MiB images so the browser tab never OOMs
  const hasher = new StreamingSha256();
  const reader = blob.stream().getReader();
  let read = 0;
  const start = performance.now();
  let lastEmit = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      hasher.update(value);
      read += value.byteLength;
      const now = performance.now();
      if (now - lastEmit >= 160 || read === blob.size) {
        lastEmit = now;
        const elapsed = Math.max((now - start) / 1000, 0.001);
        onProgress?.({
          phase: 'verifying',
          bytesSent: read,
          totalBytes: blob.size,
          bytesPerSec: Math.round(read / elapsed),
          chunkIndex: 1,
          chunkCount: 1,
          detail: 'Computing streaming SHA-256 digest',
        });
      }
    }
  }
  return hasher.hex();
}

async function inspectImageHeaders(blob: Blob): Promise<{
  imageFormat: VerifiedGsiImage['imageFormat'];
  logicalBytes: number;
}> {
  if (blob.size >= 28) {
    const dv = new DataView(await blob.slice(0, 28).arrayBuffer());
    const magic = dv.getUint32(0, true);
    if (magic === 0xed26ff3a) {
      const blkSz = dv.getUint32(12, true);
      const totalBlks = dv.getUint32(16, true);
      const expanded = blkSz * totalBlks;
      return {
        imageFormat: 'android_sparse',
        logicalBytes: expanded > 0 ? expanded : blob.size,
      };
    }
    if (magic === 0x73717368) {
      return { imageFormat: 'squashfs', logicalBytes: blob.size };
    }
  }

  if (blob.size >= 0x404) {
    const dv = new DataView(await blob.slice(0x400, 0x404).arrayBuffer());
    if (dv.getUint32(0, true) === 0xe0f5e1e2) {
      return { imageFormat: 'erofs', logicalBytes: blob.size };
    }
  }

  if (blob.size >= 0x43a) {
    const dv = new DataView(await blob.slice(0x438, 0x43a).arrayBuffer());
    if (dv.getUint16(0, true) === 0xef53) {
      return { imageFormat: 'ext4', logicalBytes: blob.size };
    }
  }

  return { imageFormat: 'unknown', logicalBytes: blob.size };
}

async function inspectArm64Markers(
  blob: Blob,
  imageFormat: VerifiedGsiImage['imageFormat'],
): Promise<{ arm64Status: VerifiedGsiImage['arm64Status']; arm64Note: string }> {
  const scanLimit = Math.min(blob.size, 32 * 1024 * 1024);
  const bytes = new Uint8Array(await blob.slice(0, scanLimit).arrayBuffer());

  let sawArm64Elf = false;
  let sawX86Elf = false;

  for (let i = 0; i + 20 < bytes.length; i++) {
    if (
      bytes[i] === 0x7f &&
      bytes[i + 1] === 0x45 &&
      bytes[i + 2] === 0x4c &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 2
    ) {
      const eMachine = bytes[i + 18] | (bytes[i + 19] << 8);
      if (eMachine === 0xb7) sawArm64Elf = true;
      if (eMachine === 0x3e) sawX86Elf = true;
    }
  }

  const decoder = new TextDecoder('latin1');
  const text = decoder.decode(bytes);
  const sawArm64Prop =
    text.includes('ro.product.cpu.abi=arm64-v8a') || text.includes('ro.system.product.cpu.abilist=arm64-v8a');
  const sawX86Prop = text.includes('ro.product.cpu.abi=x86_64') || text.includes('ro.product.cpu.abi=x86');

  if (sawX86Prop || (sawX86Elf && !sawArm64Elf)) {
    return {
      arm64Status: 'non_arm64',
      arm64Note: 'Detected x86/x86_64 ABI property or ELF64 machine header in image.',
    };
  }
  if (sawArm64Prop && sawArm64Elf) {
    return {
      arm64Status: 'confirmed',
      arm64Note: 'Verified ro.product.cpu.abi=arm64-v8a and AArch64 ELF64 (0xB7) binaries inside first 32 MiB.',
    };
  }
  if (sawArm64Prop || sawArm64Elf) {
    return {
      arm64Status: 'indicated',
      arm64Note: sawArm64Prop
        ? 'Found arm64-v8a ABI marker inside image metadata window.'
        : 'Found AArch64 ELF64 (0xB7) executable header inside image.',
    };
  }
  if (imageFormat === 'android_sparse') {
    return {
      arm64Status: 'unverified',
      arm64Note: 'Android sparse image container detected; full inner filesystem scan requires expanding sparse chunks. Verify source ABI.',
    };
  }
  return {
    arm64Status: 'unverified',
    arm64Note: 'No explicit AArch64 ELF64 or ro.product.cpu.abi marker found in first 32 MiB. Confirm architecture from source release notes.',
  };
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

// Compact FIPS 180-4 streaming SHA-256 for multi-gigabyte images
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

class StreamingSha256 {
  private h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private block = new Uint8Array(64);
  private blockLen = 0;
  private totalBytes = 0;
  private w = new Uint32Array(64);

  public update(data: Uint8Array): void {
    let offset = 0;
    this.totalBytes += data.length;
    while (offset < data.length) {
      const take = Math.min(64 - this.blockLen, data.length - offset);
      this.block.set(data.subarray(offset, offset + take), this.blockLen);
      this.blockLen += take;
      offset += take;
      if (this.blockLen === 64) {
        this.compress(this.block);
        this.blockLen = 0;
      }
    }
  }

  public hex(): string {
    const bitLen = this.totalBytes * 8;
    const padLen = this.blockLen < 56 ? 56 - this.blockLen : 120 - this.blockLen;
    const pad = new Uint8Array(padLen + 8);
    pad[0] = 0x80;
    const dv = new DataView(pad.buffer);
    dv.setUint32(padLen, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(padLen + 4, bitLen >>> 0, false);
    this.update(pad);

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) outView.setUint32(i * 4, this.h[i], false);
    return Array.from(out)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  private compress(chunk: Uint8Array): void {
    const dv = new DataView(chunk.buffer, chunk.byteOffset, 64);
    const w = this.w;
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = this.h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h[0] = (this.h[0] + a) >>> 0;
    this.h[1] = (this.h[1] + b) >>> 0;
    this.h[2] = (this.h[2] + c) >>> 0;
    this.h[3] = (this.h[3] + d) >>> 0;
    this.h[4] = (this.h[4] + e) >>> 0;
    this.h[5] = (this.h[5] + f) >>> 0;
    this.h[6] = (this.h[6] + g) >>> 0;
    this.h[7] = (this.h[7] + h) >>> 0;
  }
}

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}
