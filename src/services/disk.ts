import { mkdir, statfs } from "fs/promises";

export interface DiskSpace {
  total: number; // bytes
  used: number; // bytes
  available: number; // bytes
  percentUsed: number;
}

export async function getDiskSpace(path: string): Promise<DiskSpace> {
  await mkdir(path, { recursive: true });

  const fs = await statfs(path);
  const total = fs.blocks * fs.bsize;
  const used = (fs.blocks - fs.bfree) * fs.bsize;
  const available = fs.bavail * fs.bsize;
  const usable = used + available;

  return {
    total,
    used,
    available,
    percentUsed: usable > 0 ? Math.ceil((used / usable) * 100) : 0,
  };
}

export function hasEnoughSpace(available: number, required: number): boolean {
  // Require at least 1GB buffer beyond the file size
  const buffer = 1024 * 1024 * 1024; // 1GB
  return available >= required + buffer;
}

export function formatBytes(bytes: number): string {
  if (!(bytes >= 1)) return "0 B";

  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.min(
    Math.floor(Math.log(bytes) / Math.log(k)),
    sizes.length - 1
  );

  const value = bytes / Math.pow(k, i);
  return `${parseFloat(value.toFixed(value < 100 ? 1 : 0))} ${sizes[i]}`;
}
