// src/github.js
//
// Talks to the public GitHub REST API to pull down a repo's metadata and
// full file tree. Results are cached for the browser session so revisiting a
// repo doesn't spend another two requests of the 60/hour anonymous limit.

const GITHUB_API = 'https://api.github.com';
const CACHE_PREFIX = 'codecity:v2:';

/**
 * @returns {Promise<{
 *   owner: string, repo: string, fullName: string, branch: string,
 *   description: string, stars: number, htmlUrl: string,
 *   truncated: boolean,
 *   tree: Array<{path: string, type: string, size?: number}>
 * }>}
 */
export async function fetchRepoData(owner, repo, { signal, onFiles } = {}) {
  if (!owner || !repo) {
    throw new Error('Enter a repository as owner/name, for example facebook/react.');
  }

  const cacheKey = `${CACHE_PREFIX}${owner}/${repo}`.toLowerCase();
  const cached = readCache(cacheKey);
  if (cached) return cached;

  const repoInfo = await githubFetch(`${GITHUB_API}/repos/${owner}/${repo}`, { owner, repo, signal });
  const branch = repoInfo.default_branch;
  if (!branch) {
    throw new Error(`GitHub didn't report a default branch for ${owner}/${repo}.`);
  }

  onFiles?.();
  const treeData = await githubFetch(
    `${GITHUB_API}/repos/${repoInfo.full_name}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { owner, repo, signal, isTree: true }
  );

  if (!Array.isArray(treeData.tree)) {
    throw new Error(`GitHub sent back a file list for ${owner}/${repo} that CodeCity can't read.`);
  }

  const tree = treeData.tree
    .filter((e) => e.type === 'blob' || e.type === 'tree')
    .map((e) => ({ path: e.path, type: e.type, size: e.size || 0 }));

  if (!tree.some((e) => e.type === 'blob')) {
    throw new Error(`${repoInfo.full_name} has no files on its ${branch} branch, so there's nothing to build.`);
  }

  const result = {
    owner: repoInfo.owner?.login || owner,
    repo: repoInfo.name || repo,
    fullName: repoInfo.full_name || `${owner}/${repo}`,
    branch,
    description: repoInfo.description || '',
    stars: repoInfo.stargazers_count || 0,
    htmlUrl: repoInfo.html_url || `https://github.com/${owner}/${repo}`,
    truncated: Boolean(treeData.truncated),
    tree,
  };

  writeCache(cacheKey, result);
  return result;
}

export async function githubFetch(url, { owner, repo, signal, isTree = false }) {
  let response;
  // Retry once on a network failure: brief blips are common on mobile and
  // shouldn't send the visitor back to an error message.
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(url, { headers: { Accept: 'application/vnd.github+json' }, signal });
      break;
    } catch (networkError) {
      if (networkError.name === 'AbortError') throw networkError;
      if (attempt >= 1) throw new Error("Couldn't reach GitHub. Check your connection and try again.");
      await new Promise((resolve) => setTimeout(resolve, 700));
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    }
  }

  if (response.ok) return response.json();

  let body = null;
  try {
    body = await response.json();
  } catch {
    // Non-JSON error body; fall back to status-based messages below.
  }
  const apiMessage = typeof body?.message === 'string' ? body.message : '';

  if (response.status === 404) {
    throw new Error(
      isTree
        ? `${owner}/${repo} doesn't have any files yet.`
        : `There's no public repository called ${owner}/${repo}. Check the spelling, or note that private repositories can't be shown.`
    );
  }

  if (response.status === 409) {
    throw new Error(`${owner}/${repo} is empty, so there's nothing to build yet.`);
  }

  if (response.status === 403 || response.status === 429) {
    const remaining = response.headers.get('x-ratelimit-remaining');
    const isRateLimit = remaining === '0' || /rate limit/i.test(apiMessage);
    if (isRateLimit) {
      const reset = Number(response.headers.get('x-ratelimit-reset'));
      const when = reset
        ? ` You can try again at ${new Date(reset * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`
        : ' Try again in a little while.';
      throw new Error(`GitHub limits anonymous visitors to 60 requests an hour, and that limit has been reached.${when}`);
    }
    throw new Error(`GitHub refused the request${apiMessage ? `: ${apiMessage}` : '.'}`);
  }

  if (response.status >= 500) {
    throw new Error('GitHub is having trouble right now. Try again in a minute.');
  }

  throw new Error(`GitHub returned an error (${response.status})${apiMessage ? `: ${apiMessage}` : '.'}`);
}

// --- Session cache -----------------------------------------------------------

function readCache(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const data = JSON.parse(raw);
    // Tree is stored compactly as [path, isBlob, size] tuples.
    data.tree = data.tree.map(([path, isBlob, size]) => ({ path, type: isBlob ? 'blob' : 'tree', size }));
    return data;
  } catch {
    return null;
  }
}

function writeCache(key, result) {
  try {
    const compact = {
      ...result,
      tree: result.tree.map((e) => [e.path, e.type === 'blob' ? 1 : 0, e.size]),
    };
    sessionStorage.setItem(key, JSON.stringify(compact));
  } catch {
    // Quota exceeded for very large repos: skip caching, nothing else breaks.
  }
}
