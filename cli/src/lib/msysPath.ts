import { existsSync } from "node:fs";
import { withoutTrailing } from "./trailing.js";

/**
 * Git Bash (MSYS) on Windows rewrites an argument that starts with one slash into a path under its own install folder
 * before dpek starts: `/Team/Home` arrives as `C:/Program Files/Git/Team/Home`, `--path=/src` as
 * `--path=C:/Program Files/Git/src`. A wiki page or a path in a repository is never a file of Git itself, so that folder
 * goes again: once, where the arguments enter, for every command. Where Git Bash is installed comes from the shell
 * (EXEPATH, SHELL), else from the value itself: the folder above it that holds Git Bash's own files.
 */

type Exists = (path: string) => boolean;

const slashes = (p: string) => withoutTrailing(p.replace(/\\/g, "/"), "/");

/** The install folder of Git Bash as the shell names it (forward slashes); undefined when the shell does not say. */
export function msysRoot(env: NodeJS.ProcessEnv): string | undefined {
  const exe = env.EXEPATH?.trim();
  if (exe) return slashes(exe).replace(/\/(?:usr\/bin|mingw(?:32|64)\/bin|bin|cmd)$/i, "");
  const shell = /^([A-Za-z]:[\\/].*?)[\\/](?:usr[\\/])?bin[\\/]\w*sh(?:\.exe)?$/i.exec(env.SHELL?.trim() ?? "");
  return shell ? slashes(shell[1]) : undefined;
}

/** The folder above a rewritten value that is a Git Bash install: it holds usr/bin/msys-2.0.dll. No process, a few lookups. */
function rootAbove(value: string, exists: Exists): string | undefined {
  const parts = value.split("/");
  for (let i = 2; i < parts.length; i++) {
    const dir = parts.slice(0, i).join("/");
    if (exists(`${dir}/usr/bin/msys-2.0.dll`)) return dir;
  }
  return undefined;
}

/** A flag that takes a file or a folder of this PC: an existing one under Git's folder is meant as it stands. */
const FILE_FLAG = /^--?(?:[a-z-]+-)?(?:file|out|dir|folder|root|cwd)$/i;

/**
 * The arguments as the user typed them. Only in Git Bash (MSYSTEM is set), only a value in the form Git Bash writes
 * (drive, forward slashes) that lies under its install folder; a link, a path elsewhere and `//Team/Home` stay.
 */
export function undoMsysArgs(argv: string[], env: NodeJS.ProcessEnv, exists: Exists = existsSync): string[] {
  if (!env.MSYSTEM || !argv.some((a) => /(?:^|=)[A-Za-z]:\//.test(a))) return argv;
  let root = msysRoot(env);
  const one = (value: string, flag: string | undefined): string => {
    if (!/^[A-Za-z]:\//.test(value)) return value;
    root ??= rootAbove(value, exists);
    if (!root || value.slice(0, root.length).toLowerCase() !== root.toLowerCase()) return value;
    const rest = value.slice(root.length);
    if (rest && !rest.startsWith("/")) return value;
    if (flag && FILE_FLAG.test(flag) && exists(value)) return value;
    return rest || "/";
  };
  return argv.map((a, i) => {
    const eq = /^(--?[\w-]+)=([\s\S]*)$/.exec(a);
    if (!eq) return one(a, argv[i - 1]);
    const value = one(eq[2], eq[1]);
    return value === eq[2] ? a : `${eq[1]}=${value}`;
  });
}
