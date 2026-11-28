import fs from "node:fs";

/**
 * 读取文件/文件夹的稳定身份(NTFS 文件 ID / inode)。
 * 重命名、同卷移动后保持不变的指纹,用于跟踪签名归属。
 */
export function fileIdentity(abs) {
  try {
    const stat = fs.statSync(abs, { bigint: true });
    return { ino: String(stat.ino), dev: String(stat.dev), birthtimeMs: String(stat.birthtimeMs || 0n) };
  } catch {
    return null;
  }
}

export function identityKey(identity) {
  if (!identity || !identity.ino) return null;
  if (typeof identity.ino === "number" && !Number.isSafeInteger(identity.ino)) return null;
  return `${identity.dev}:${identity.ino}`;
}

export function identityMatches(expected, actual) {
  if (!expected || !actual) return false;
  // Legacy numeric IDs may have been rounded by JavaScript. Do not trust them.
  if (typeof expected.ino === "number" && !Number.isSafeInteger(expected.ino)) return false;
  return identityKey(expected) === identityKey(actual) &&
    (!expected.birthtimeMs || String(expected.birthtimeMs) === String(actual.birthtimeMs));
}
