// @ts-expect-error -- vitest runs in node environment
import { readFileSync } from 'node:fs';
// @ts-expect-error -- vitest runs in node environment
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('Graphite Vault theme & Forge CSP', () => {
  it('defines Graphite Vault dark tokens in src/styles/theme.css without external CDN URLs', () => {
    const themeCss = readFileSync(`${ROOT}/src/styles/theme.css`, 'utf8') as string;
    const indexCss = readFileSync(`${ROOT}/src/index.css`, 'utf8') as string;
    const indexHtml = readFileSync(`${ROOT}/index.html`, 'utf8') as string;

    expect(indexCss).toContain('./styles/theme.css');
    expect(themeCss).toContain('--background');
    expect(themeCss).toContain('--sidebar');
    expect(themeCss).toContain('--card');
    expect(themeCss).toContain('--border');
    expect(themeCss).toContain('--primary');
    expect(themeCss).toContain('color-scheme: dark');

    // Forge CSP requires zero external CDN fonts or scripts
    expect(themeCss).not.toMatch(/https?:\/\//i);
    expect(indexCss).not.toMatch(/https?:\/\//i);
    expect(indexHtml).not.toMatch(/https?:\/\//i);
  });
});
