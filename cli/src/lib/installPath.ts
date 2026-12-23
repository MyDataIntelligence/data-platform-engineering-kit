import { lstatSync } from "node:fs";
import { join } from "node:path";

/** Pack and manifest paths are relative POSIX paths, including on Windows. */
export function managedRelativePath(rel: string): boolean {
  return typeof rel === "string" && !/[\\:\0]/.test(rel) && rel.split("/").every((part) =>
    !!part && !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

/** Do not follow links within a managed directory, or the managed directory itself.
 * An explicitly configured client root may live behind a redirected home. */
export function managedPathProblem(dir: string, rel?: string, kind: "file" | "directory" = "file"): string | undefined {
  if (rel !== undefined && !managedRelativePath(rel)) return "invalid relative path in the installation";
  const parts = rel === undefined ? [] : rel.split("/");
  let path = dir;
  for (let i = 0; i <= parts.length; i++) {
    if (i) path = join(path, parts[i - 1]);
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) return undefined;
    if (st.isSymbolicLink() || (st.isFile() && st.nlink > 1)) return "linked file or directory; left alone";
    if (i === 0 || i < parts.length || kind === "directory") {
      if (!st.isDirectory()) return "managed directory is not a directory";
    } else if (!st.isFile()) return "not a regular file";
  }
  return undefined;
}
