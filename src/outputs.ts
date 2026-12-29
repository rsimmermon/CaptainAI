import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';

export interface OutputFile {
  id: string;
  name: string;
  root: string;
  relativePath: string;
}

// Resolve again at open time because a worker can replace a file or a parent directory.
export function outputPath(root: string, filename: string) {
  if (!filename || /[\x00-\x1f]/.test(filename) || /^(?:\\\\|\/\/)/.test(filename) ||
      filename.replace(/^[a-z]:[\\/]/i, '').includes(':')) throw Error('Invalid output path.');
  const base = realpathSync(root);
  if (relative(root, base)) throw Error('The workspace location has changed.');
  const inside = (path: string) => {
    const rel = relative(base, path);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) ||
        rel.split(sep).some(part => part.startsWith('.'))) throw Error('Choose a file in the workspace.');
  };
  const candidate = resolve(base, filename);
  inside(candidate);
  const file = realpathSync(candidate);
  inside(file);
  if (!statSync(file).isFile()) throw Error('Output is not a file.');
  return file;
}

export function reportedOutputs(root: string, paths: unknown) {
  const files = new Map<string, OutputFile>();
  const missing: string[] = [];
  if (Array.isArray(paths)) for (const path of paths) {
    if (typeof path !== 'string' || !path.trim()) continue;
    try {
      const file = outputPath(root, path);
      files.set(file, { id: randomUUID(), name: basename(file), root, relativePath: relative(realpathSync(root), file) });
    } catch { missing.push(path); }
  }
  return { files: [...files.values()], missing };
}
