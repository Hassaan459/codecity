// src/demo.js
//
// Generates a plausible-looking synthetic file tree, used only as the
// decorative skyline behind the landing screen before any repo is loaded.
// Folders have real subfolders so the demo shows neighbourhoods too.

import { mulberry32 } from './utils.js';

const FOLDERS = [
  { name: 'src', count: 170, exts: ['ts', 'ts', 'tsx', 'tsx', 'css', 'json'], subs: ['components', 'hooks', 'pages', 'lib', 'styles'] },
  { name: 'packages/core', count: 110, exts: ['ts', 'ts', 'js', 'md'], subs: ['runtime', 'compiler', 'shared'] },
  { name: 'server', count: 80, exts: ['go', 'go', 'go', 'yaml', 'sql'], subs: ['api', 'store', 'auth'] },
  { name: 'engine', count: 70, exts: ['rs', 'rs', 'rs', 'toml'], subs: ['render', 'physics'] },
  { name: 'docs', count: 56, exts: ['md', 'md', 'mdx', 'png', 'svg'], subs: ['guide', 'api'] },
  { name: 'tests', count: 60, exts: ['ts', 'js', 'snap', 'json'], subs: ['unit', 'e2e'] },
  { name: 'scripts', count: 18, exts: ['sh', 'py', 'js'], subs: [] },
  { name: 'native', count: 44, exts: ['cpp', 'h', 'c', 'h'], subs: ['platform', 'gpu'] },
  { name: 'web/styles', count: 24, exts: ['scss', 'css'], subs: [] },
  { name: 'assets', count: 30, exts: ['png', 'svg', 'woff2', 'jpg'], subs: ['icons', 'fonts'] },
  { name: 'tools/cli', count: 34, exts: ['py', 'py', 'toml'], subs: ['commands'] },
  { name: 'examples', count: 26, exts: ['html', 'js', 'css'], subs: [] },
];

export function createDemoTree(seed = 7) {
  const rand = mulberry32(seed);
  const tree = [];

  for (const folder of FOLDERS) {
    tree.push({ path: folder.name, type: 'tree' });
    for (let i = 0; i < folder.count; i++) {
      const ext = folder.exts[Math.floor(rand() * folder.exts.length)];
      // A few files sit at the folder's top level; the rest in subfolders.
      const sub = folder.subs.length && rand() > 0.2 ? `${folder.subs[Math.floor(rand() * folder.subs.length)]}/` : '';
      // Skewed size distribution: mostly small files, a few towers.
      const size = Math.floor(Math.exp(4 + rand() * rand() * 9.5));
      tree.push({ path: `${folder.name}/${sub}file${i}.${ext}`, type: 'blob', size });
    }
  }

  for (const name of ['README.md', 'package.json', 'LICENSE', '.gitignore', 'tsconfig.json', 'Dockerfile']) {
    tree.push({ path: name, type: 'blob', size: Math.floor(200 + rand() * 9000) });
  }

  return tree;
}
