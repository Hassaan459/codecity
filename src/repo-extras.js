import { githubFetch } from './github.js';

const historyCache = new Map();
const sourceCache = new Map();

function api(data, endpoint, signal) {
  return githubFetch(`https://api.github.com/repos/${data.fullName}/${endpoint}`,
    { owner: data.owner, repo: data.repo, signal });
}

export async function snapshot(data, daysAgo, signal) {
  const date = new Date();
  if (typeof daysAgo === 'number') date.setUTCDate(date.getUTCDate() - daysAgo);
  date.setUTCHours(23, 59, 59, 999);
  const revision = typeof daysAgo === 'string' && /^[a-f0-9]{40}$/.test(daysAgo) ? daysAgo : null;
  const key = `${data.fullName}/${data.branch}/${revision || date.toISOString()}`;
  if (historyCache.has(key)) return historyCache.get(key);
  const query = new URLSearchParams({ sha: data.branch, until: date.toISOString(), per_page: '1' });
  const [commit] = revision ? [await api(data, 'commits/' + revision, signal)] : await api(data, `commits?${query}`, signal);
  if (!commit) return null;
  const result = await api(data, `git/trees/${commit.commit.tree.sha}?recursive=1`, signal);
  const tree = result.tree.filter(e => e.type === 'blob').map(({ path, size, type }) => ({ path, size: size || 0, type }));
  if (!tree.length) throw new Error('This snapshot has no visible files.');
  const value = { ...data, revision: commit.sha, snapshotDate: commit.commit.committer.date,
    truncated: Boolean(result.truncated), tree };
  if (historyCache.size >= 8) historyCache.delete(historyCache.keys().next().value);
  historyCache.set(key, value);
  return value;
}

// Resolve literal, relative ECMAScript imports against the visible tree.
// Packages, aliases, CommonJS, and computed paths are outside this scan.
const extensions = ['.js', '.mjs', '.jsx', '.ts', '.tsx'];
export const supportedSource = path => extensions.some(ext => path.endsWith(ext));

export function resolveImports(source, path, paths) {
  const targets = new Set();
  const missing = new Set();
  const literals = /(?:^|[;\n])\s*(?:import\s+(?:[^;"']*?\bfrom\s*)?|export\s+[^;"']*?\bfrom\s*)["']([^"'\n]+)["']|\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/gm;
  const folder = path.split('/').slice(0, -1);
  for (const match of source.matchAll(literals)) {
    const name = match[1] || match[2];
    if (!name.startsWith('./') && !name.startsWith('../')) {
      missing.add(name);
      continue;
    }
    const parts = [...folder];
    for (const part of name.split('/')) {
      if (part === '..') {
        if (!parts.length) { parts.push('..'); break; }
        parts.pop();
      }
      else if (part !== '.') parts.push(part);
    }
    const base = parts.join('/');
    const candidates = [base, ...extensions.map(ext => base + ext), ...extensions.map(ext => base + '/index' + ext)];
    const replaced = base.replace(/\.(?:m?js|jsx)$/, '');
    if (base !== replaced) candidates.push(replaced + '.ts', replaced + '.tsx');
    const found = candidates.find(candidate => paths.has(candidate));
    if (found) targets.add(found);
    else missing.add(name);
  }
  return { targets: [...targets], unresolved: missing.size };
}

export async function fileImports(data, file, files, signal) {
  if (file.size > 180_000) throw new Error('The selected source file exceeds the 180 KB scan limit.');
  const path = file.path.split('/').map(encodeURIComponent).join('/');
  const ref = data.revision || data.branch;
  const key = `${data.fullName}/${ref}/${path}`;
  let source = sourceCache.get(key);
  if (source === undefined) {
    const response = await api(data, `contents/${path}?ref=${encodeURIComponent(ref)}`, signal);
    if (response.encoding !== 'base64') throw new Error('GitHub did not return readable source for this file.');
    source = new TextDecoder().decode(Uint8Array.from(atob(response.content), c => c.charCodeAt(0)));
    if (sourceCache.size >= 16) sourceCache.delete(sourceCache.keys().next().value);
    sourceCache.set(key, source);
  }
  return resolveImports(source, file.path, files);
}
