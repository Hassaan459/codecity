// src/main.js
//
// UI orchestration: landing vs explore mode, the repo form, panels, search,
// legend filtering, the file card, shareable ?repo= URLs and error states.
// All 3D work is delegated to the scene API from scene.js.

import { filterTree } from './file-view.js';
import { fetchRepoData } from './github.js';
import { computeLayout } from './layout.js';
import { createCityScene } from './scene.js';
import { createDemoTree } from './demo.js';
import { QUALITY_PRESETS, DEFAULT_QUALITY } from './quality.js';
import { formatBytes, formatNumber, parseRepoInput, LANGUAGES } from './utils.js';

const $ = (id) => document.getElementById(id);

const els = {
  stage: $('stage'),
  form: $('repo-form'),
  input: $('repo-input'),
  submit: $('generate-btn'),
  formError: $('form-error'),
  heroSlot: $('hero-form-slot'),
  topbarSlot: $('topbar-form-slot'),
  homeLink: $('home-link'),
  chips: [...document.querySelectorAll('.chip')],
  repoName: $('repo-name'),
  repoDesc: $('repo-desc'),
  statFiles: $('stat-files'),
  statDistricts: $('stat-districts'),
  statSize: $('stat-size'),
  statStars: $('stat-stars'),
  tallestBtn: $('tallest-btn'),
  tallestName: $('tallest-name'),
  truncatedNote: $('truncated-note'),
  findInput: $('find-input'),
  findCount: $('find-count'),
  legend: $('legend'),
  legendList: $('legend-list'),
  card: $('file-card'),
  cardClose: $('file-close'),
  cardSwatch: $('file-swatch'),
  cardLang: $('file-lang-name'),
  cardName: $('file-name'),
  cardPath: $('file-path'),
  cardSize: $('file-size'),
  cardZoom: $('file-zoom'),
  cardOpen: $('file-open'),
  btnReset: $('btn-reset'),
  btnRotate: $('btn-rotate'),
  btnLabels: $('btn-labels'),
  btnShot: $('btn-shot'),
  btnGraphics: $('btn-graphics'),
  graphicsPanel: $('graphics-panel'),
  graphicsList: $('graphics-list'),
  graphicsStatus: $('graphics-status'),
  hint: $('hint'),
  tooltip: $('tooltip'),
  tooltipName: $('tooltip-name'),
  tooltipMeta: $('tooltip-meta'),
  loader: $('loader'),
  loaderText: $('loader-text'),
  toast: $('toast'),
  toastText: $('toast-text'),
  toastClose: $('toast-close'),
};

const BASE_TITLE = document.title;

const state = {
  mode: 'landing',
  current: null, // { data, layout }
  requestId: 0,
  abort: null,
  labels: true,
  pinnedLangs: new Set(),
  query: '',
  matches: [],
  matchCursor: -1,
  selected: null,
  hintTimer: 0,
};

// --- Scene ------------------------------------------------------------------------

let city = null;
try {
  city = createCityScene(els.stage, { onHover: handleHover, onSelect: handleSelect, onInteract: handleInteract });
} catch (err) {
  console.error('CodeCity: WebGL unavailable', err);
  els.formError.textContent =
    "This browser couldn't start 3D graphics (WebGL). Try a recent Chrome, Firefox, Edge or Safari, or turn on hardware acceleration.";
  els.input.disabled = true;
  els.submit.disabled = true;
  els.chips.forEach((chip) => (chip.disabled = true));
}

// --- Graphics settings ----------------------------------------------------------
// Auto lets the scene lower its resolution when frames run slow; the other
// presets are fixed. The choice is remembered on this device.

const GRAPHICS_KEY = 'codecity.graphics';

function savedGraphics() {
  try {
    const value = localStorage.getItem(GRAPHICS_KEY);
    return value && Object.hasOwn(QUALITY_PRESETS, value) ? value : DEFAULT_QUALITY;
  } catch {
    return DEFAULT_QUALITY; // storage blocked (private mode, sandboxed frame)
  }
}

// ?debug exposes the scene for testing from the console.
let layoutMs = 0;
if (city && new URLSearchParams(location.search).has('debug')) {
  window.codecity = city;
  const metrics = document.createElement('output');
  metrics.style.cssText = 'position:fixed;bottom:4px;left:4px;z-index:100;background:#070c16ed;color:white;padding:3px;font:11px monospace;pointer-events:none';
  document.body.append(metrics);
  let prevTime = performance.now();
  let prevFrames = city.stats().frames;
  setInterval(() => {
    const now = performance.now();
    const s = city.stats();
    const fps = (s.frames - prevFrames) * 1000 / (now - prevTime);
    metrics.textContent = [
      innerWidth + '×' + innerHeight, s.preset, s.pixelRatio.toFixed(2) + 'x',
      'load ' + Math.round(performance.getEntriesByType('navigation')[0]?.loadEventEnd || 0) + 'ms',
      'layout ' + Math.round(layoutMs) + 'ms', 'scene ' + Math.round(s.generationMs) + 'ms',
      fps.toFixed(1) + ' fps', s.calls + ' calls', s.triangles + ' tris',
      s.geometries + ' geometries', s.textures + ' textures',
    ].join(' · ');
    prevTime = now;
    prevFrames = s.frames;
  }, 3000);
}

let graphics = savedGraphics();
// Before the first city is built, so it starts with the right densities.
city?.setQuality(graphics);

for (const [key, preset] of Object.entries(QUALITY_PRESETS)) {
  const row = document.createElement('label');
  row.className = 'graphics__option';
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'graphics';
  input.value = key;
  input.checked = key === graphics;
  const name = document.createElement('span');
  name.className = 'graphics__name';
  name.textContent = preset.label;
  const note = document.createElement('span');
  note.className = 'graphics__note';
  note.textContent = preset.note;
  row.append(input, name, note);
  els.graphicsList.appendChild(row);
}

function showGraphicsStatus() {
  if (!city) return;
  const share = Math.round(city.resolutionShare() * 100);
  els.graphicsStatus.textContent =
    graphics === 'auto' ? `Sharpness now ${share}% of your screen, set automatically` : `Sharpness ${share}% of your screen`;
}

let graphicsTimer = 0;
function setGraphicsOpen(open) {
  els.graphicsPanel.hidden = !open;
  els.btnGraphics.setAttribute('aria-expanded', String(open));
  clearInterval(graphicsTimer);
  if (!open) return;
  showGraphicsStatus();
  // Auto may change the resolution while the panel is open.
  graphicsTimer = setInterval(showGraphicsStatus, 1000);
  els.graphicsList.querySelector('input:checked')?.focus({ preventScroll: true });
}

els.btnGraphics.addEventListener('click', () => {
  if (city?.explorationMode() !== 'orbit') city?.setExploration('orbit');
  setCameraOpen(false);
  setGraphicsOpen(els.graphicsPanel.hidden);
});

els.graphicsList.addEventListener('change', (event) => {
  const value = event.target.value;
  if (!city || !Object.hasOwn(QUALITY_PRESETS, value)) return;
  graphics = value;
  try {
    localStorage.setItem(GRAPHICS_KEY, value);
  } catch {
    // Not saved, but still applied for this visit.
  }
  const rebuilt = city.setQuality(value);
  if (rebuilt && state.current) {
    // The city was rebuilt with more or fewer trees, people and cars:
    // put back what the user had picked out.
    applyFilters();
    if (state.selected != null) city.select(state.selected);
  }
  showGraphicsStatus();
});

// Close when tapping or clicking anywhere else.
document.addEventListener('pointerdown', (event) => {
  if (els.graphicsPanel.hidden) return;
  if (els.graphicsPanel.contains(event.target) || els.btnGraphics.contains(event.target)) return;
  setGraphicsOpen(false);
});

const DEMO_SEED = 'codecity-demo';
const demoLayout = computeLayout(createDemoTree(), { seed: DEMO_SEED });

let demoShownBefore = false;
function showDemoCity() {
  if (!city) return;
  city.setCity(demoLayout, { interactive: false, animate: true, seed: DEMO_SEED });
  city.setLabelsVisible(false);
  city.setAutoRotate(true);
  // Jump into place on first load; glide back when returning from a repo.
  city.frameCity(demoShownBefore);
  demoShownBefore = true;
}

// Give the detailed car models a moment to load (they're small), then show
// the demo; it goes ahead without them if they're slow.
let repoShown = false;
if (city) {
  Promise.race([city.ready, new Promise((resolve) => setTimeout(resolve, 2500))]).then(() => {
    if (!repoShown) showDemoCity();
  });
}

// --- Mode switching -----------------------------------------------------------

function setMode(mode) {
  state.mode = mode;
  document.body.classList.toggle('is-landing', mode === 'landing');
  document.body.classList.toggle('is-exploring', mode === 'explore');
  const slot = mode === 'landing' ? els.heroSlot : els.topbarSlot;
  if (els.form.parentElement !== slot) slot.appendChild(els.form);
}

function showLanding() {
  cancelRequest();
  setMode('landing');
  state.current = null;
  setCameraOpen(false);
  setGraphicsOpen(false);
  closeCard();
  hideTooltip();
  hideToast();
  clearFormError();
  document.title = BASE_TITLE;
  showDemoCity();
}

function enterExplore(data, layout, { preserveFileView = false, total = layout.buildings.length } = {}) {
  const file = preserveFileView && state.selected != null && state.current.layout.buildings[state.selected]?.path;
  if (!preserveFileView) {
    $('source-only').checked = false;
    for (const input of $('file-excludes').querySelectorAll('input')) input.checked = false;
  }
  state.current = { data, layout, total };
  state.folder = '';
  state.sourceIndex = -1;
  clearTimeout(findTimer);
  state.pinnedLangs.clear();
  state.query = '';
  state.matches = [];
  state.matchCursor = -1;
  els.findInput.value = '';
  els.findCount.textContent = '';
  closeCard();
  hideTooltip();
  hideToast();
  clearFormError();

  setMode('explore');
  els.input.value = data.fullName;
  document.title = `${data.fullName} as a city | CodeCity`;

  repoShown = true;
  city.setCity(layout, { interactive: true, animate: true, seed: data.fullName });
  city.setAutoRotate(false);
  setPressed(els.btnRotate, false);
  city.setLabelsVisible(state.labels);
  city.frameCity(true);

  renderRepoPanel(data, layout);
  renderLegend(layout);
  renderFileView();
  renderSuggestions();
  if (file) {
    const index = layout.buildings.findIndex(b => b.path === file);
    if (index !== -1) {
      city.select(index);
      openCard(index);
    }
  }
  showHint();
}

// --- Generating -------------------------------------------------------------------

function cancelRequest() {
  state.requestId += 1;
  state.abort?.abort();
  state.abort = null;
  setLoading(false);
}

async function generate(raw, { push = true } = {}) {
  if (!city) return;
  clearFormError();
  hideToast();

  const parsed = parseRepoInput(raw);
  if (!parsed) {
    showError(
      raw.trim()
        ? "That doesn't look like a repository. Use owner/name, like facebook/react, or paste its GitHub link."
        : 'Enter a repository as owner/name, like facebook/react.'
    );
    els.input.focus();
    return;
  }

  state.abort?.abort();
  const abort = new AbortController();
  state.abort = abort;
  const id = ++state.requestId;
  const { owner, repo } = parsed;

  setLoading(true, `Fetching ${owner}/${repo} from GitHub`);

  try {
    const data = await fetchRepoData(owner, repo, { signal: abort.signal });
    if (id !== state.requestId) return;

    const fileCount = data.tree.reduce((n, e) => n + (e.type === 'blob' ? 1 : 0), 0);
    setLoaderText(`Laying out ${formatNumber(fileCount)} files`);
    await nextPaint();
    if (id !== state.requestId) return;

    const layoutStart = performance.now();
    const layout = computeLayout(data.tree, { seed: data.fullName });
    layoutMs = performance.now() - layoutStart;
    if (!layout.buildings.length) {
      throw new Error(`${data.fullName} has no files CodeCity can draw.`);
    }

    enterExplore(data, layout);
    if (push) {
      const url = `${location.pathname}?repo=${encodeURIComponent(data.fullName).replace('%2F', '/')}`;
      history.pushState({ repo: data.fullName }, '', url);
    }
  } catch (err) {
    if (err.name === 'AbortError' || id !== state.requestId) return;
    console.error('CodeCity:', err);
    showError(err.message || 'Something went wrong while building that city. Try again.');
  } finally {
    if (id === state.requestId) {
      setLoading(false);
      state.abort = null;
    }
  }
}

function nextPaint() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function setLoading(isLoading, text = '') {
  els.form.classList.toggle('is-loading', isLoading);
  els.submit.disabled = isLoading;
  els.input.readOnly = isLoading;
  els.chips.forEach((chip) => (chip.disabled = isLoading));
  els.loader.hidden = !isLoading;
  if (isLoading) setLoaderText(text);
}

function setLoaderText(text) {
  els.loaderText.textContent = text;
}

// --- Errors -----------------------------------------------------------------------

function showError(message) {
  if (state.mode === 'landing') {
    els.formError.textContent = message;
    els.form.classList.add('has-error');
  } else {
    els.toastText.textContent = message;
    els.toast.hidden = false;
  }
}

function clearFormError() {
  els.formError.textContent = '';
  els.form.classList.remove('has-error');
}

function hideToast() {
  els.toast.hidden = true;
}

// --- Repo panel ---------------------------------------------------------------------

function renderRepoPanel(data, layout) {
  els.repoName.textContent = data.fullName;
  els.repoName.href = data.htmlUrl;
  els.repoDesc.textContent = data.description;
  const branch = $('repo-branch');
  branch.textContent = data.branch;
  branch.href = `${data.htmlUrl}/tree/${encodeURIComponent(data.branch)}`;
  els.statFiles.textContent = formatNumber(layout.buildings.length);
  els.statDistricts.textContent = formatNumber(layout.districts.length);
  els.statSize.textContent = formatBytes(layout.buildings.reduce((sum, b) => sum + b.size, 0));
  els.statStars.textContent = compactNumber(data.stars);
  els.truncatedNote.hidden = !data.truncated;

  let tallest = 0;
  layout.buildings.forEach((b, i) => {
    if (b.size > layout.buildings[tallest].size) tallest = i;
  });
  els.tallestBtn.dataset.index = String(tallest);
  els.tallestName.textContent = layout.buildings[tallest].path;
  els.tallestBtn.title = layout.buildings[tallest].path;
}

function compactNumber(n) {
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);
}

// --- Legend & filtering -------------------------------------------------------------

function renderLegend(layout) {
  const counts = new Map();
  for (const b of layout.buildings) counts.set(b.lang, (counts.get(b.lang) || 0) + 1);
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]);

  els.legendList.replaceChildren(
    ...entries.map(([lang, count]) => {
      const info = LANGUAGES[lang] || LANGUAGES.other;
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'legend__item';
      button.dataset.lang = lang;
      button.setAttribute('aria-pressed', 'false');
      button.title = `Show only ${info.label.toLowerCase()}`;

      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      swatch.style.setProperty('--swatch', info.color);
      const label = document.createElement('span');
      label.className = 'legend__label';
      label.textContent = info.label;
      const num = document.createElement('span');
      num.className = 'legend__count';
      num.textContent = formatNumber(count);

      button.append(swatch, label, num);
      li.append(button);
      return li;
    })
  );
  els.legend.classList.remove('is-filtered');
}

els.legendList.addEventListener('click', (event) => {
  const button = event.target.closest('.legend__item');
  if (!button) return;
  const lang = button.dataset.lang;
  if (state.pinnedLangs.has(lang)) state.pinnedLangs.delete(lang);
  else state.pinnedLangs.add(lang);
  for (const item of els.legendList.querySelectorAll('.legend__item')) {
    item.setAttribute('aria-pressed', String(state.pinnedLangs.has(item.dataset.lang)));
  }
  els.legend.classList.toggle('is-filtered', state.pinnedLangs.size > 0);
  applyFilters();
});

// Hovering a legend row previews that file type without committing to it.
els.legendList.addEventListener('pointerover', (event) => {
  const button = event.target.closest('.legend__item');
  if (!button || !state.current || state.pinnedLangs.size || state.query || state.folder) return;
  const set = new Set();
  state.current.layout.buildings.forEach((b, i) => b.lang === button.dataset.lang && set.add(i));
  city.setHighlight(set);
});
els.legendList.addEventListener('pointerleave', () => applyFilters());

function applyFilters() {
  if (!state.current) return;
  const { buildings } = state.current.layout;
  const q = state.query;
  const langs = state.pinnedLangs;

  if (!q && !langs.size && !state.folder) {
    state.matches = [];
    city.setHighlight(null);
    els.findCount.textContent = '';
    state.matchCursor = -1;
    renderSuggestions();
    return;
  }

  const set = new Set();
  const matches = [];
  buildings.forEach((b, i) => {
    if (state.folder && !b.path.startsWith(state.folder + '/')) return;
    if (langs.size && !langs.has(b.lang)) return;
    if (q && !b.path.toLowerCase().includes(q)) return;
    set.add(i);
    matches.push(i);
  });

  // Best matches first: exact file-name hits, then shorter paths.
  if (q) {
    matches.sort((a, b) => {
      const rank = index => {
        const name = buildings[index].name.toLowerCase();
        return name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : 3;
      };
      const an = rank(a), bn = rank(b);
      return an - bn || buildings[a].path.length - buildings[b].path.length;
    });
  }

  state.matches = matches;
  state.matchCursor = -1;
  city.setHighlight(set);
  els.findCount.textContent = q ? (matches.length ? formatNumber(matches.length) : 'None') : '';
  renderSuggestions();
}

const suggestions = $('file-suggestions');
function renderSuggestions() {
  const shown = state.query && document.activeElement === els.findInput ? state.matches.slice(0, 6) : [];
  suggestions.replaceChildren(...shown.map((index, row) => {
    const option = document.createElement('li');
    option.id = 'file-option-' + row;
    option.dataset.index = String(index);
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(row === state.matchCursor));
    option.textContent = state.current.layout.buildings[index].path;
    return option;
  }));
  suggestions.hidden = !shown.length;
  els.findInput.setAttribute('aria-expanded', String(!suggestions.hidden));
  if (shown.length && state.matchCursor >= 0) {
    els.findInput.setAttribute('aria-activedescendant', 'file-option-' + state.matchCursor);
  } else els.findInput.removeAttribute('aria-activedescendant');
}

function focusFile(index) {
  if (index == null || index < 0) return;
  city.select(index);
  openCard(index);
  city.focusBuilding(index);
}

let findTimer = 0;
function syncQuery() {
  clearTimeout(findTimer);
  const query = els.findInput.value.trim().toLowerCase();
  if (state.query === query) return;
  state.query = query;
  applyFilters();
}

els.findInput.addEventListener('input', () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(syncQuery, 100);
});
els.findInput.addEventListener('focus', renderSuggestions);
els.findInput.addEventListener('blur', renderSuggestions);
suggestions.addEventListener('pointerdown', event => event.preventDefault());
suggestions.addEventListener('click', event => {
  const option = event.target.closest('[data-index]');
  if (!option) return;
  focusFile(Number(option.dataset.index));
  els.findInput.blur();
});
els.findInput.addEventListener('keydown', event => {
  if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') {
    els.findInput.value = '';
    syncQuery();
    els.findInput.blur();
    return;
  }
  syncQuery();
  if (!state.query || !state.matches.length) return;
  const length = Math.min(6, state.matches.length);
  if (event.key === 'Enter') {
    focusFile(state.matches[Math.max(0, state.matchCursor)]);
    els.findInput.blur();
    return;
  }
  state.matchCursor = state.matchCursor < 0 ? (event.key === 'ArrowUp' ? length - 1 : 0)
    : (state.matchCursor + (event.key === 'ArrowUp' ? -1 : 1) + length) % length;
  renderSuggestions();
});

const folderPicker = $('folder-picker');
function renderFileView() {
  const { layout, total, data } = state.current;
  const count = layout.buildings.length;
  $('file-view-note').textContent = count === total ? '' : `${formatNumber(count)} of ${formatNumber(total)} ${data.truncated ? 'available ' : ''}files shown`;
  const folders = new Set();
  const counts = new Map();
  const sources = new Set(filterTree(data.tree, { sourceOnly: true, excludes: new Set() }).map(entry => entry.path));
  layout.buildings.forEach((b, i) => {
    counts.set(b.lang, (counts.get(b.lang) || 0) + 1);
    let end = b.path.lastIndexOf('/');
    while (end > 0) {
      folders.add(b.path.slice(0, end));
      end = b.path.lastIndexOf('/', end - 1);
    }
    if (sources.has(b.path) && (state.sourceIndex < 0 || b.size > layout.buildings[state.sourceIndex].size)) state.sourceIndex = i;
  });
  folderPicker.replaceChildren(new Option('Whole city', ''), ...[...folders].sort().map(path => new Option(path, path)));
  $('source-focus').disabled = state.sourceIndex < 0;
  $('file-mix').textContent = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([lang, n]) => `${LANGUAGES[lang].label} ${Math.round(100 * n / count)}%`).join(' · ');
}

function updateFileView(event) {
  if (!state.current) return;
  const { data, total } = state.current;
  const sourceOnly = $('source-only').checked;
  const excludes = new Set([...$('file-excludes').querySelectorAll(':checked')].map(input => input.value));
  const tree = filterTree(data.tree, { sourceOnly, excludes });
  if (!tree.length) {
    event.target.checked = !event.target.checked;
    $('file-view-note').textContent = 'That filter would hide every file. The current city is still visible.';
    return;
  }
  const layout = computeLayout(tree, { seed: data.fullName });
  enterExplore(data, layout, { preserveFileView: true, total });
}

$('source-only').addEventListener('change', updateFileView);
$('file-excludes').addEventListener('change', updateFileView);
$('source-focus').addEventListener('click', () => focusFile(state.sourceIndex));
folderPicker.addEventListener('change', () => {
  state.folder = folderPicker.value;
  applyFilters();
  if (state.folder) city.focusFiles(state.current.layout.buildings
    .flatMap((b, i) => b.path.startsWith(state.folder + '/') ? [i] : []), state.folder);
  else city.frameCity(true);
});

// --- Hover tooltip --------------------------------------------------------------------

function handleHover(index, x, y) {
  if (index == null || !state.current) {
    hideTooltip();
    return;
  }
  const b = state.current.layout.buildings[index];
  const folder = b.path.includes('/') ? b.path.slice(0, b.path.lastIndexOf('/')) : 'repository root';
  els.tooltipName.textContent = b.name;
  els.tooltipMeta.textContent = `${formatBytes(b.size)} in ${folder}`;
  els.tooltip.hidden = false;

  const w = els.tooltip.offsetWidth;
  const h = els.tooltip.offsetHeight;
  let left = x + 16;
  let top = y + 18;
  if (left + w > window.innerWidth - 8) left = x - w - 12;
  if (top + h > window.innerHeight - 8) top = y - h - 12;
  els.tooltip.style.transform = `translate(${Math.max(8, left)}px, ${Math.max(8, top)}px)`;
}

function hideTooltip() {
  els.tooltip.hidden = true;
}

// --- File card --------------------------------------------------------------------------

function handleSelect(index) {
  if (index == null) closeCard({ deselect: false });
  else openCard(index);
}

function openCard(index) {
  if (!state.current) return;
  const { data, layout } = state.current;
  const b = layout.buildings[index];
  const info = LANGUAGES[b.lang] || LANGUAGES.other;
  state.selected = index;

  els.cardSwatch.style.setProperty('--swatch', info.color);
  els.cardLang.textContent = info.label;
  els.cardName.textContent = b.name;
  els.cardPath.textContent = b.path;
  $('file-district').textContent = `District · ${layout.districts[b.district]?.name || 'Repository root'}`;
  els.cardSize.textContent = b.size >= 1024 ? `${formatBytes(b.size)} (${formatNumber(b.size)} bytes)` : `${formatNumber(b.size)} bytes`;
  const encodedPath = b.path.split('/').map(encodeURIComponent).join('/');
  els.cardOpen.href = `${data.htmlUrl}/blob/${encodeURIComponent(data.branch)}/${encodedPath}`;

  // Restart the entrance animation when switching between files.
  els.card.hidden = true;
  void els.card.offsetWidth;
  els.card.hidden = false;
  hideTooltip();
}

function closeCard({ deselect = true } = {}) {
  state.selected = null;
  els.card.hidden = true;
  if (deselect) city?.select(null);
}

els.cardClose.addEventListener('click', () => closeCard());
els.cardZoom.addEventListener('click', () => {
  if (state.selected != null) city.focusBuilding(state.selected);
});

els.tallestBtn.addEventListener('click', () => {
  const i = Number(els.tallestBtn.dataset.index);
  if (Number.isNaN(i)) return;
  city.select(i);
  openCard(i);
  city.focusBuilding(i);
});

// --- View tools ---------------------------------------------------------------------------

function setPressed(button, value) {
  button.setAttribute('aria-pressed', String(value));
}

els.btnReset.addEventListener('click', () => {
  state.folder = '';
  folderPicker.value = '';
  applyFilters();
  city.frameCity(true);
});

els.btnRotate.addEventListener('click', () => {
  if (city.explorationMode() !== 'orbit') city.setExploration('orbit');
  const next = !city.isAutoRotating();
  city.setAutoRotate(next);
  setPressed(els.btnRotate, next);
});

els.btnLabels.addEventListener('click', () => {
  state.labels = !state.labels;
  city.setLabelsVisible(state.labels);
  setPressed(els.btnLabels, state.labels);
});

els.btnShot.addEventListener('click', () => {
  const url = city.screenshot();
  const link = document.createElement('a');
  const name = state.current ? state.current.data.fullName.replace('/', '-') : 'city';
  link.download = `codecity-${name}.png`;
  link.href = url;
  link.click();
});

const cameraPanel = $('explore-tools');
const cameraToggle = $('btn-explore');
const cameraMode = $('explore-mode');
const moveTools = $('move-tools');
const exitExploration = $('exit-exploration');
const cameraStatus = $('camera-status');

function setCameraOpen(open) {
  cameraPanel.hidden = !open;
  cameraToggle.setAttribute('aria-expanded', String(open));
}

cameraToggle.addEventListener('click', () => {
  setGraphicsOpen(false);
  setCameraOpen(cameraPanel.hidden);
  if (!cameraPanel.hidden) cameraMode.focus();
  else if (city.explorationMode() !== 'orbit') city.setExploration('orbit');
});
city?.onExplorationChange(mode => {
  cameraMode.value = mode;
  moveTools.hidden = !['walk', 'fly'].includes(mode);
  exitExploration.hidden = mode === 'orbit';
  $('fly-instructions').hidden = mode !== 'fly';
  for (const direction of ['up', 'down']) {
    moveTools.querySelector(`[data-move="${direction}"]`).hidden = mode !== 'fly';
  }
  cameraStatus.textContent = mode === 'tour' ? 'City tour in progress. Escape returns to orbit.' : '';
  if (mode !== 'orbit') {
    city.setAutoRotate(false);
    setPressed(els.btnRotate, false);
    els.hint.classList.add('is-gone');
    closeCard();
    document.querySelector('.file-view').open = false;
  }
});
cameraMode.addEventListener('change', () => {
  if (!city?.setExploration(cameraMode.value)) {
    const requested = cameraMode.value;
    cameraMode.value = city?.explorationMode() || 'orbit';
    cameraStatus.textContent = requested === 'tour'
      ? 'The tour needs motion. Reduced motion is enabled on this device.'
      : 'A clear street entrance could not be found for this city.';
  } else if (!exitExploration.hidden) {
    exitExploration.focus();
  }
});
exitExploration.addEventListener('click', () => {
  city.setExploration('orbit');
  cameraMode.focus();
});
$('move-speed').addEventListener('change', event => {
  city?.setMoveSpeed(Number(event.target.value));
  exitExploration.focus();
});
for (const button of moveTools.querySelectorAll('[data-move]')) {
  const direction = button.dataset.move;
  button.addEventListener('pointerdown', event => {
    button.setPointerCapture(event.pointerId);
    city?.moveDirection(direction, true);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
    button.addEventListener(type, () => city?.moveDirection(direction, false));
  }
  for (const [type, pressed] of [['keydown', true], ['keyup', false]]) {
    button.addEventListener(type, event => {
      if (![' ', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      city?.moveDirection(direction, pressed);
    });
  }
}

// --- Hint -----------------------------------------------------------------------------------

function showHint() {
  els.hint.textContent = 'Drag to orbit, right-drag to pan, scroll to zoom. Click a building to see its file.';
  els.hint.classList.remove('is-gone');
  clearTimeout(state.hintTimer);
  state.hintTimer = setTimeout(() => els.hint.classList.add('is-gone'), 9000);
}

function handleInteract() {
  if (state.mode !== 'explore') return;
  clearTimeout(state.hintTimer);
  state.hintTimer = setTimeout(() => els.hint.classList.add('is-gone'), 1500);
}

// --- Events ---------------------------------------------------------------------------------

els.form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (els.form.classList.contains('is-loading')) return;
  generate(els.input.value);
});

els.input.addEventListener('input', () => {
  if (els.form.classList.contains('has-error')) clearFormError();
});

for (const chip of els.chips) {
  chip.addEventListener('click', () => {
    els.input.value = chip.dataset.repo;
    generate(chip.dataset.repo);
  });
}

els.homeLink.addEventListener('click', (event) => {
  event.preventDefault();
  history.pushState({}, '', location.pathname);
  showLanding();
});

els.toastClose.addEventListener('click', hideToast);

window.addEventListener('popstate', () => {
  const repo = new URLSearchParams(location.search).get('repo');
  if (repo) {
    els.input.value = repo;
    generate(repo, { push: false });
  } else {
    showLanding();
  }
});

document.addEventListener('keydown', (event) => {
  // Text boxes only: a focused radio button (graphics panel) isn't typing.
  const typing = event.target instanceof HTMLInputElement && !['radio', 'checkbox'].includes(event.target.type);
  if (event.key === 'Escape' && city && city.explorationMode() !== 'orbit') {
    city.setExploration('orbit');
    cameraMode.focus();
    return;
  }
  if (event.key === 'Escape' && !typing) {
    if (!cameraPanel.hidden) {
      setCameraOpen(false);
      cameraToggle.focus();
      return;
    }
    if (!els.graphicsPanel.hidden) {
      setGraphicsOpen(false);
      els.btnGraphics.focus();
      return;
    }
    if (!els.card.hidden) closeCard();
    hideToast();
  }
  if (event.key === '/' && !typing && state.mode === 'explore') {
    event.preventDefault();
    els.findInput.focus();
  }
});

// Open straight into a city when the URL names one (shareable links).
const initialRepo = new URLSearchParams(location.search).get('repo');
if (initialRepo && city) {
  els.input.value = initialRepo;
  generate(initialRepo, { push: false });
}
