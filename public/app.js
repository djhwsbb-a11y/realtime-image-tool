'use strict';
const $ = (id) => document.getElementById(id);
const els = {
  prompt: $('prompt'), negative: $('negative'), style: $('style'),
  width: $('width'), height: $('height'), steps: $('steps'),
  seed: $('seed'), lockSeed: $('lockSeed'), realtime: $('realtime'),
  provider: $('provider'), status: $('status'), result: $('result'),
  spinner: $('spinner'), history: $('history'), download: $('download'),
};

let controller = null;   // AbortController for the in-flight request
let debounceTimer = null;
let currentUrl = null;
const DEBOUNCE_MS = 700;

function payload() {
  return {
    prompt: els.prompt.value.trim() + els.style.value,
    negative: els.negative.value.trim(),
    width: Number(els.width.value),
    height: Number(els.height.value),
    steps: Number(els.steps.value),
    seed: Number(els.seed.value),
    provider: els.provider.value || undefined,
  };
}

async function generate() {
  if (!els.prompt.value.trim()) { els.status.textContent = 'Enter a prompt first.'; return; }
  if (!els.lockSeed.checked) els.seed.value = Math.floor(Math.random() * 2147483647);
  if (controller) controller.abort(); // latest keystroke wins
  controller = new AbortController();
  els.spinner.hidden = false;
  els.status.textContent = 'Generating…';
  const started = performance.now();
  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload()),
      signal: controller.signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    els.result.src = url;
    els.download.href = url;
    els.download.removeAttribute('aria-disabled');
    if (currentUrl) addToHistory(currentUrl);
    currentUrl = url;
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    els.status.textContent = `Done in ${secs}s · provider ${res.headers.get('X-Provider') || '?'} · seed ${res.headers.get('X-Seed') || els.seed.value} · cache ${res.headers.get('X-Cache') || '?'}`;
  } catch (err) {
    if (err.name !== 'AbortError') els.status.textContent = `Error: ${err.message}`;
  } finally {
    els.spinner.hidden = true;
  }
}

function addToHistory(url) {
  const button = document.createElement('button');
  button.type = 'button';
  button.title = 'Restore this image';
  const img = document.createElement('img');
  img.src = url;
  img.alt = 'Previous generation';
  button.appendChild(img);
  button.addEventListener('click', () => {
    els.result.src = url;
    els.download.href = url;
    els.download.removeAttribute('aria-disabled');
  });
  els.history.prepend(button);
  while (els.history.children.length > 24) els.history.lastChild.remove();
}

function schedule() {
  if (!els.realtime.checked) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(generate, DEBOUNCE_MS);
}

for (const el of [els.prompt, els.negative]) el.addEventListener('input', schedule);
for (const el of [els.style, els.provider, els.width, els.height, els.steps, els.seed]) el.addEventListener('change', schedule);
for (const name of ['width', 'height', 'steps']) {
  els[name].addEventListener('input', () => { $(name + 'Val').textContent = els[name].value; });
}
$('generate').addEventListener('click', generate);
$('randomSeed').addEventListener('click', () => { els.seed.value = Math.floor(Math.random() * 2147483647); generate(); });
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') generate(); });

const savedTheme = localStorage.getItem('theme');
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
$('theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
});

generate(); // first paint
