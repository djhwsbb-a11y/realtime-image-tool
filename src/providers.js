'use strict';
/**
 * Image generation providers.
 *
 * Every provider returns { buffer: Buffer, contentType: string }.
 * Providers are deliberately small adapters so new backends can be added
 * without touching the HTTP server or the frontend.
 */

const PROVIDERS = ['pollinations', 'a1111', 'comfyui'];

function clampDimension(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(1536, Math.max(256, Math.round(n)));
  return Math.round(clamped / 64) * 64; // diffusion models prefer multiples of 64
}

function normalizeRequest(body = {}) {
  const prompt = String(body.prompt || '').trim().slice(0, 2000);
  if (!prompt) throw Object.assign(new Error('prompt is required'), { status: 400 });
  const provider = PROVIDERS.includes(body.provider) ? body.provider : undefined;
  const seedRaw = Number(body.seed);
  return {
    prompt,
    negative: String(body.negative || '').trim().slice(0, 1000),
    width: clampDimension(body.width, 1024),
    height: clampDimension(body.height, 1024),
    steps: Math.min(60, Math.max(1, Math.round(Number(body.steps) || 25))),
    seed: Number.isFinite(seedRaw) && seedRaw >= 0 ? Math.floor(seedRaw) % 2147483647 : Math.floor(Math.random() * 2147483647),
    provider,
  };
}

function buildPollinationsUrl(req, model = process.env.POLLINATIONS_MODEL || 'flux') {
  const url = new URL(`https://image.pollinations.ai/prompt/${encodeURIComponent(req.prompt)}`);
  url.searchParams.set('width', String(req.width));
  url.searchParams.set('height', String(req.height));
  url.searchParams.set('seed', String(req.seed));
  url.searchParams.set('model', model);
  url.searchParams.set('nologo', 'true');
  return url.toString();
}

async function fetchOrThrow(url, options, signal) {
  const res = await fetch(url, { ...options, signal });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw Object.assign(new Error(`upstream ${res.status}: ${text.slice(0, 300)}`), { status: 502 });
  }
  return res;
}

async function generatePollinations(req, signal) {
  // The anonymous free tier is rate-limited per IP (about 1 image / 45s);
  // a free Pollinations token (POLLINATIONS_TOKEN) raises the limit a lot.
  const headers = process.env.POLLINATIONS_TOKEN
    ? { Authorization: `Bearer ${process.env.POLLINATIONS_TOKEN}` }
    : {};
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(buildPollinationsUrl(req), { headers, signal });
    if (res.ok) {
      return {
        buffer: Buffer.from(await res.arrayBuffer()),
        contentType: res.headers.get('content-type') || 'image/jpeg',
      };
    }
    const text = await res.text().catch(() => '');
    if ((res.status === 402 || res.status === 429) && attempt === 0) {
      await new Promise((r) => setTimeout(r, 4000)); // one retry after a short wait
      continue;
    }
    throw Object.assign(new Error(`upstream ${res.status}: ${text.slice(0, 300)}`), { status: 502 });
  }
}

async function generateA1111(req, signal) {
  const base = (process.env.A1111_URL || 'http://127.0.0.1:7860').replace(/\/$/, '');
  const res = await fetchOrThrow(`${base}/sdapi/v1/txt2img`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt: req.prompt,
      negative_prompt: req.negative,
      width: req.width,
      height: req.height,
      steps: req.steps,
      seed: req.seed,
      cfg_scale: 7,
      sampler_name: 'Euler a',
    }),
  }, signal);
  const data = await res.json();
  if (!data.images || !data.images[0]) throw Object.assign(new Error('A1111 returned no image'), { status: 502 });
  return { buffer: Buffer.from(data.images[0], 'base64'), contentType: 'image/png' };
}

function comfyWorkflow(req) {
  const checkpoint = process.env.COMFYUI_CHECKPOINT || 'v1-5-pruned-emaonly.safetensors';
  return {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: req.width, height: req.height, batch_size: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: req.prompt, clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: req.negative || 'blurry, low quality', clip: ['4', 1] } },
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: req.seed, steps: req.steps, cfg: 7, sampler_name: 'euler', scheduler: 'normal',
        denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0],
      },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'realtime', images: ['8', 0] } },
  };
}

async function generateComfyUI(req, signal) {
  const base = (process.env.COMFYUI_URL || 'http://127.0.0.1:8188').replace(/\/$/, '');
  const queued = await (await fetchOrThrow(`${base}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: comfyWorkflow(req) }),
  }, signal)).json();

  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (signal && signal.aborted) throw Object.assign(new Error('aborted'), { status: 499 });
    await new Promise((r) => setTimeout(r, 700));
    const history = await (await fetchOrThrow(`${base}/history/${queued.prompt_id}`, {}, signal)).json();
    const entry = history[queued.prompt_id];
    if (!entry) continue;
    for (const node of Object.values(entry.outputs || {})) {
      const image = node.images && node.images[0];
      if (image) {
        const params = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder || '', type: image.type || 'output' });
        const res = await fetchOrThrow(`${base}/view?${params}`, {}, signal);
        return { buffer: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') || 'image/png' };
      }
    }
    if (entry.status && entry.status.status_str === 'error') {
      throw Object.assign(new Error('ComfyUI workflow failed'), { status: 502 });
    }
  }
  throw Object.assign(new Error('ComfyUI timed out'), { status: 504 });
}

const GENERATORS = { pollinations: generatePollinations, a1111: generateA1111, comfyui: generateComfyUI };

async function generate(req, signal) {
  const provider = req.provider || (PROVIDERS.includes(process.env.PROVIDER) ? process.env.PROVIDER : 'pollinations');
  const result = await GENERATORS[provider](req, signal);
  return { ...result, provider };
}

module.exports = { PROVIDERS, normalizeRequest, clampDimension, buildPollinationsUrl, comfyWorkflow, generate };
