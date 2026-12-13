/** Shared pure normalization, tokenization, and path/glob matching helpers for Knox domain modules. */

export function normalizeList(items?: string[]): string[] {
  if (!items) return [];
  return Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));
}

export function normalizePaths(paths?: string[]): string[] {
  if (!paths) return [];
  return Array.from(
    new Set(
      paths
        .map((p) => p.trim().replace(/\\/g, '/'))
        .filter(Boolean),
    ),
  );
}

export function tokenize(text: string, minLength = 2): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((token) => token.length >= minLength);
}

/**
 * Checks whether `filePath` matches `pattern` as a glob (`**`, `*`, `?`) or
 * directory/file path on a `/` segment boundary (e.g. `src/app` matches
 * `src/app/index.ts`, not `src/apple.ts`).
 */
export function matchesPathPrefix(filePath: string, pattern: string): boolean {
  const file = filePath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const rawPattern = pattern.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!file || !rawPattern) return false;

  if (/[*?]/.test(rawPattern)) {
    const regex = globToRegExp(rawPattern);
    return regex.test(file);
  }

  return file === rawPattern || file.startsWith(`${rawPattern}/`);
}

function globToRegExp(glob: string): RegExp {
  let regexStr = '^';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i]!;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 2;
        } else {
          regexStr += '.*';
          i += 1;
        }
      } else {
        regexStr += '[^/]*';
      }
    } else if (ch === '?') {
      regexStr += '[^/]';
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr);
}
