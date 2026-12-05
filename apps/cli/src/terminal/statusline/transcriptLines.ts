import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const CHUNK_BYTES = 65_536;

/** Returns true to stop the scan. */
type LineVisitor = (line: string) => boolean;

function withFile(path: string, read: (fd: number) => void): void {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return;
  }
  try {
    read(fd);
  } catch {
    // A transcript that can't be read is treated like one without the lines asked for.
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Ignore close errors.
    }
  }
}

/**
 * Calls `visit` with each non-empty line of a file, last line first. The file is read from its end
 * in chunks, so only the part after the line where `visit` returns true is read.
 */
export function scanFileLinesBackward(path: string, visit: LineVisitor): void {
  withFile(path, (fd) => {
    let pos = fstatSync(fd).size;
    // Pieces of the line being assembled, in file order; its start lies in an earlier chunk.
    let pending: Buffer[] = [];
    while (pos > 0) {
      const len = Math.min(CHUNK_BYTES, pos);
      pos -= len;
      const chunk = Buffer.allocUnsafe(len);
      let filled = 0;
      while (filled < len) {
        const n = readSync(fd, chunk, filled, len - filled, pos + filled);
        if (n <= 0) return;
        filled += n;
      }
      let end = len;
      let nl = chunk.lastIndexOf(0x0a, end - 1);
      while (nl !== -1) {
        const line = Buffer.concat([chunk.subarray(nl + 1, end), ...pending]).toString('utf8');
        pending = [];
        end = nl;
        if (line && visit(line)) return;
        nl = end > 0 ? chunk.lastIndexOf(0x0a, end - 1) : -1;
      }
      if (end > 0) pending.unshift(chunk.subarray(0, end));
    }
    if (pending.length > 0) {
      const line = Buffer.concat(pending).toString('utf8');
      if (line) visit(line);
    }
  });
}

/** Calls `visit` with each non-empty line of a file, first line first, until it returns true. */
export function scanFileLinesForward(path: string, visit: LineVisitor): void {
  withFile(path, (fd) => {
    let pos = 0;
    let pending: Buffer[] = [];
    for (;;) {
      const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
      const n = readSync(fd, chunk, 0, CHUNK_BYTES, pos);
      if (n <= 0) break;
      pos += n;
      const view = chunk.subarray(0, n);
      let start = 0;
      let nl = view.indexOf(0x0a, start);
      while (nl !== -1) {
        const line = Buffer.concat([...pending, view.subarray(start, nl)]).toString('utf8');
        pending = [];
        start = nl + 1;
        if (line && visit(line)) return;
        nl = view.indexOf(0x0a, start);
      }
      if (start < n) pending.push(view.subarray(start));
    }
    if (pending.length > 0) {
      const line = Buffer.concat(pending).toString('utf8');
      if (line) visit(line);
    }
  });
}
