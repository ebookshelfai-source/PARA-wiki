import { closeSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function atomicFile(target: string, bytes: string | Buffer, mode: number, replace: boolean) {
  const directory = mkdtempSync(join(dirname(target), ".wiki-write-"));
  const temporary = join(directory, "data");
  try {
    const fd = openSync(temporary, "wx", mode);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (replace) renameSync(temporary, target);
    else linkSync(temporary, target);
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary);
    rmdirSync(directory);
  }
}
