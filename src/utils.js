// src/utils.js
//
// Small shared helpers with no dependencies on layout/scene/DOM state.

/**
 * Formats a byte count as a human-readable string (e.g. "4.2 MB").
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';

  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  const decimals = unitIndex === 0 ? 0 : value < 10 ? 1 : 0;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

/** 12345 -> "12,345" */
export function formatNumber(n) {
  return Number(n || 0).toLocaleString('en-US');
}

/**
 * Accepts the many ways people paste a repository and returns
 * { owner, repo } or null if it can't be understood.
 *
 *   facebook/react
 *   https://github.com/facebook/react
 *   github.com/facebook/react/tree/main/packages
 *   git@github.com:facebook/react.git
 */
export function parseRepoInput(raw) {
  if (!raw) return null;
  let value = String(raw).trim();

  value = value
    .replace(/^git@github\.com:/i, '')
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '')
    .replace(/[?#].*$/, '');

  const parts = value.split('/').filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  const valid = /^[A-Za-z0-9_.-]+$/;
  if (!valid.test(owner) || !valid.test(repo)) return null;

  return { owner, repo };
}

// --- Languages -------------------------------------------------------------
// Buildings are tinted by the kind of file they are. Colours were picked to
// stay distinguishable from each other under the scene's dusk lighting.

export const LANGUAGES = {
  typescript: { label: 'TypeScript', color: '#4f8df5' },
  javascript: { label: 'JavaScript', color: '#e6c84f' },
  python: { label: 'Python', color: '#3fb39a' },
  rust: { label: 'Rust', color: '#dd7a4c' },
  go: { label: 'Go', color: '#55c6e0' },
  jvm: { label: 'Java / Kotlin', color: '#cf5f55' },
  c: { label: 'C / C++', color: '#9481e6' },
  csharp: { label: 'C#', color: '#72b04c' },
  ruby: { label: 'Ruby', color: '#d64a72' },
  php: { label: 'PHP', color: '#8b92de' },
  swift: { label: 'Swift', color: '#f29055' },
  styles: { label: 'Stylesheets', color: '#de74bd' },
  markup: { label: 'HTML & templates', color: '#e3a35f' },
  docs: { label: 'Docs & text', color: '#b6c0d4' },
  config: { label: 'Config & data', color: '#7d8aa6' },
  shell: { label: 'Shell scripts', color: '#9bd17a' },
  media: { label: 'Images & media', color: '#5fc79a' },
  other: { label: 'Other files', color: '#646f86' },
};

const EXTENSION_TO_LANGUAGE = {};
function register(lang, exts) {
  for (const ext of exts) EXTENSION_TO_LANGUAGE[ext] = lang;
}
register('typescript', ['ts', 'tsx', 'mts', 'cts']);
register('javascript', ['js', 'jsx', 'mjs', 'cjs']);
register('python', ['py', 'pyi', 'pyx', 'ipynb']);
register('rust', ['rs']);
register('go', ['go']);
register('jvm', ['java', 'kt', 'kts', 'scala', 'groovy', 'gradle', 'clj']);
register('c', ['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'hxx', 'm', 'mm', 'cu', 'zig']);
register('csharp', ['cs', 'fs', 'vb', 'csproj', 'sln']);
register('ruby', ['rb', 'erb', 'gemspec', 'rake']);
register('php', ['php', 'phtml', 'blade']);
register('swift', ['swift', 'dart']);
register('styles', ['css', 'scss', 'sass', 'less', 'styl', 'pcss']);
register('markup', ['html', 'htm', 'vue', 'svelte', 'astro', 'hbs', 'ejs', 'pug', 'njk', 'liquid', 'jinja', 'twig']);
register('docs', ['md', 'mdx', 'txt', 'rst', 'adoc', 'tex', 'org']);
register('config', [
  'json', 'jsonc', 'json5', 'yml', 'yaml', 'toml', 'xml', 'ini', 'cfg', 'conf', 'lock', 'env',
  'properties', 'plist', 'csv', 'tsv', 'sql', 'graphql', 'gql', 'proto', 'snap',
]);
register('shell', ['sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd', 'nix']);
register('media', [
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp', 'avif', 'mp4', 'webm', 'mov',
  'mp3', 'wav', 'ogg', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'pdf', 'glb', 'gltf', 'obj',
]);

const FILENAME_TO_LANGUAGE = {
  dockerfile: 'config',
  makefile: 'shell',
  license: 'docs',
  readme: 'docs',
  changelog: 'docs',
  '.gitignore': 'config',
  '.gitattributes': 'config',
  '.editorconfig': 'config',
  '.npmrc': 'config',
  '.prettierrc': 'config',
  '.eslintrc': 'config',
};

/** Returns a LANGUAGES key for a file name. */
export function getLanguage(filename) {
  const lower = filename.toLowerCase();
  if (FILENAME_TO_LANGUAGE[lower]) return FILENAME_TO_LANGUAGE[lower];
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return 'other';
  return EXTENSION_TO_LANGUAGE[lower.slice(dot + 1)] || 'other';
}

/** Tiny deterministic PRNG so demo cities and window patterns are stable. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic 32-bit string hash. */
export function hashString(str) {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
