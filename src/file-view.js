import { getLanguage } from './utils.js';

const nonSource = new Set(['docs', 'config', 'media', 'other']);
const generatedFolders = new Set(['dist', 'build', 'coverage', '__pycache__', 'generated', '.next']);
const vendorFolders = new Set(['node_modules', 'vendor', 'vendors', 'third_party', 'third-party', 'bower_components']);
const lockfiles = /(?:\.lock$|^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb|go\.sum|composer\.lock|packages\.lock\.json)$)/i;
const binaries = /\.(?:dll|exe|so(?:\.\d+)*|dylib|class|pyc|wasm|bin|a|o|zip|gz|tgz|7z|jar|whl|iso|dmg|apk)$/i;

export function filterTree(tree, { sourceOnly, excludes }) {
  return tree.filter(entry => {
    if (entry.type !== 'blob') return false;
    const parts = entry.path.toLowerCase().split('/');
    const name = parts.pop();
    const language = getLanguage(name);
    if (sourceOnly && (nonSource.has(language) || lockfiles.test(name))) return false;
    if (excludes.has('vendor') && parts.some(part => vendorFolders.has(part))) return false;
    if (excludes.has('generated') &&
        (parts.some(part => generatedFolders.has(part)) || /\.min\.(?:js|css)$|\.map$|\.generated\./.test(name))) return false;
    if (excludes.has('lockfiles') && lockfiles.test(name)) return false;
    if (excludes.has('media') && language === 'media') return false;
    return !excludes.has('binaries') || !binaries.test(name);
  });
}
