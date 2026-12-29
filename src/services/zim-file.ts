import { createHash } from "crypto";
import { open } from "fs/promises";

const ZIM_MAGIC = 72173914;

/** Size of the part of the header these functions need */
export const ZIM_HEADER_SIZE = 80;

export function isZimHeader(header: Buffer): boolean {
  return header.length >= 4 && header.readUInt32LE(0) === ZIM_MAGIC;
}

/** Read the UUID kiwix-serve identifies a book by. Null if it is no ZIM file. */
export async function readZimId(filePath: string): Promise<string | null> {
  const file = await open(filePath);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(24), 0, 24, 0);
    if (bytesRead < 24 || !isZimHeader(buffer)) return null;
    return buffer
      .toString("hex", 8, 24)
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  } finally {
    await file.close();
  }
}

/**
 * Compare a file with the MD5 checksum every ZIM file ends with. This reads the
 * whole file, so it is only for downloads that come without a checksum.
 */
export async function isIntactZim(
  filePath: string,
  signal: AbortSignal,
  onProgress: (bytesDone: number) => void
): Promise<boolean> {
  const file = await open(filePath);
  try {
    const { size } = await file.stat();
    const header = Buffer.alloc(ZIM_HEADER_SIZE);
    await file.read(header, 0, ZIM_HEADER_SIZE, 0);
    const end = Number(header.readBigUInt64LE(72));
    if (!isZimHeader(header) || end + 16 !== size) return false;

    const hash = createHash("md5");
    const buffer = Buffer.alloc(1024 * 1024);
    for (let position = 0; position < end && !signal.aborted; ) {
      const length = Math.min(buffer.length, end - position);
      const { bytesRead } = await file.read(buffer, 0, length, position);
      if (bytesRead === 0) return false;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
      onProgress(position);
    }

    const expected = Buffer.alloc(16);
    await file.read(expected, 0, 16, end);
    return hash.digest().equals(expected);
  } finally {
    await file.close();
  }
}
