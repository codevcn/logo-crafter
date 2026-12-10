import { AppError } from "../errors/codes.js";
import { MAX_ICO_BYTES } from "../schemas/constants.js";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface IcoPngInput {
  size: 16 | 32 | 48;
  pngBuffer: Buffer;
}

export interface ParsedIcoEntry {
  width: number;
  height: number;
  colorCount: number;
  reserved: number;
  planes: number;
  bitCount: number;
  bytesInRes: number;
  imageOffset: number;
  pngIhdrWidth: number;
  pngIhdrHeight: number;
}

export interface ParsedIcoDocument {
  reserved: number;
  type: number;
  count: number;
  entries: ParsedIcoEntry[];
}

function readPngIhdrDimensions(pngBuffer: Buffer): { width: number; height: number } {
  if (pngBuffer.byteLength < 24 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new AppError("INTERNAL_ERROR", "ICO entry buffer is not a valid PNG signature.");
  }
  const ihdrTag = pngBuffer.subarray(12, 16).toString("ascii");
  if (ihdrTag !== "IHDR") {
    throw new AppError("INTERNAL_ERROR", "ICO entry PNG is missing IHDR header chunk.");
  }
  return {
    width: pngBuffer.readUInt32BE(16),
    height: pngBuffer.readUInt32BE(20),
  };
}

/**
 * Pure TypeScript multi-size PNG-in-ICO encoder (`D01`, `D03`).
 * Emits a little-endian ICONDIR (Type = 1, Count = N) with validated non-overlapping PNG payloads.
 */
export function buildMultiSizeIcoBuffer(inputs: readonly IcoPngInput[]): Buffer {
  if (inputs.length === 0) {
    throw new AppError("INTERNAL_ERROR", "ICO encoder requires at least one PNG entry.");
  }

  const headerBytes = 6;
  const dirEntryBytes = 16 * inputs.length;
  let nextOffset = headerBytes + dirEntryBytes;

  const validated = inputs.map((entry) => {
    const dims = readPngIhdrDimensions(entry.pngBuffer);
    if (dims.width !== entry.size || dims.height !== entry.size) {
      throw new AppError(
        "INTERNAL_ERROR",
        `ICO PNG payload size mismatch: expected ${entry.size}x${entry.size}, got ${dims.width}x${dims.height}.`,
      );
    }
    const startOffset = nextOffset;
    nextOffset += entry.pngBuffer.byteLength;
    return {
      size: entry.size,
      pngBuffer: entry.pngBuffer,
      startOffset,
      length: entry.pngBuffer.byteLength,
    };
  });

  if (nextOffset > MAX_ICO_BYTES) {
    throw new AppError(
      "INVALID_INPUT",
      `Generated favicon.ico (${nextOffset} bytes) exceeds ${MAX_ICO_BYTES}-byte limit.`,
    );
  }

  const out = Buffer.alloc(nextOffset);
  // ICONDIR (6 bytes)
  out.writeUInt16LE(0, 0); // Reserved
  out.writeUInt16LE(1, 2); // Type = 1 (ICO)
  out.writeUInt16LE(validated.length, 4); // Image count

  validated.forEach((item, idx) => {
    const entryOffset = headerBytes + idx * 16;
    const dimByte = item.size >= 256 ? 0 : item.size;
    out.writeUInt8(dimByte, entryOffset + 0); // Width
    out.writeUInt8(dimByte, entryOffset + 1); // Height
    out.writeUInt8(0, entryOffset + 2); // ColorCount (0 = >=256 colors)
    out.writeUInt8(0, entryOffset + 3); // Reserved
    out.writeUInt16LE(1, entryOffset + 4); // Color planes
    out.writeUInt16LE(32, entryOffset + 6); // Bits per pixel
    out.writeUInt32LE(item.length, entryOffset + 8); // BytesInRes
    out.writeUInt32LE(item.startOffset, entryOffset + 12); // ImageOffset
    item.pngBuffer.copy(out, item.startOffset);
  });

  return out;
}

/**
 * Parse and validate an ICO container + its embedded PNG IHDR dimensions for testing & audit checks.
 */
export function parseAndVerifyIcoBuffer(icoBuffer: Buffer): ParsedIcoDocument {
  if (icoBuffer.byteLength < 6) {
    throw new AppError("MALFORMED_IMAGE", "ICO buffer is truncated before ICONDIR header.");
  }
  const reserved = icoBuffer.readUInt16LE(0);
  const type = icoBuffer.readUInt16LE(2);
  const count = icoBuffer.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count <= 0) {
    throw new AppError("MALFORMED_IMAGE", "Invalid ICO ICONDIR header values.");
  }

  const dirEnd = 6 + count * 16;
  if (icoBuffer.byteLength < dirEnd) {
    throw new AppError("MALFORMED_IMAGE", "ICO buffer truncated inside ICONDIRENTRY table.");
  }

  const entries: ParsedIcoEntry[] = [];
  const intervals: Array<{ start: number; end: number }> = [];

  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const rawW = icoBuffer.readUInt8(off + 0);
    const rawH = icoBuffer.readUInt8(off + 1);
    const width = rawW === 0 ? 256 : rawW;
    const height = rawH === 0 ? 256 : rawH;
    const colorCount = icoBuffer.readUInt8(off + 2);
    const entryReserved = icoBuffer.readUInt8(off + 3);
    const planes = icoBuffer.readUInt16LE(off + 4);
    const bitCount = icoBuffer.readUInt16LE(off + 6);
    const bytesInRes = icoBuffer.readUInt32LE(off + 8);
    const imageOffset = icoBuffer.readUInt32LE(off + 12);

    if (
      imageOffset < dirEnd ||
      bytesInRes <= 24 ||
      imageOffset + bytesInRes > icoBuffer.byteLength
    ) {
      throw new AppError("MALFORMED_IMAGE", "ICO entry offset/size is out of bounds.");
    }
    for (const prev of intervals) {
      if (imageOffset < prev.end && prev.start < imageOffset + bytesInRes) {
        throw new AppError("MALFORMED_IMAGE", "ICO entries have overlapping payload ranges.");
      }
    }
    intervals.push({ start: imageOffset, end: imageOffset + bytesInRes });

    const payload = icoBuffer.subarray(imageOffset, imageOffset + bytesInRes);
    const ihdr = readPngIhdrDimensions(payload);
    if (ihdr.width !== width || ihdr.height !== height) {
      throw new AppError("MALFORMED_IMAGE", "ICO entry PNG IHDR dimensions disagree with directory.");
    }

    entries.push({
      width,
      height,
      colorCount,
      reserved: entryReserved,
      planes,
      bitCount,
      bytesInRes,
      imageOffset,
      pngIhdrWidth: ihdr.width,
      pngIhdrHeight: ihdr.height,
    });
  }

  return { reserved, type, count, entries };
}
