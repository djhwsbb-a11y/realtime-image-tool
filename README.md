# Realtime Image Tool

Type a prompt and watch the image update as you type. A tiny, zero-dependency
Node.js app for realtime AI image generation in the browser — no build step,
no `npm install`, no API key required to get started.

![Realtime Image Tool UI](docs/screenshot.png)

## Features

- **Realtime generation** — debounced requests while you type; in-flight
  requests are aborted when you keep typing, so the latest prompt always wins.
- **Three providers, one UI**
  - [Pollinations](https://pollinations.ai) — free, no key, works out of the box.
  - [AUTOMATIC1111](https://github.com/AUTOMATIC1111/stable-diffusion-webui) — your local Stable Diffusion (`--api` flag).
  - [ComfyUI](https://github.com/comfyanonymous/ComfyUI) — your local ComfyUI with any checkpoint.
- **Controls** — style presets, width/height/steps sliders, seed lock or
  random seed, negative prompt (local providers), provider switcher.
- **History & download** — click any previous generation to restore it,
  download the current image.
- **Fast repeats** — an in-memory LRU cache makes the same prompt + seed instant.
- **Dark/light theme**, responsive layout, keyboard shortcut (`Ctrl+Enter`).

## Quick start

Requires Node.js 18 or newer.

```bash
git clone https://github.com/djhwsbb-a11y/realtime-image-tool.git
cd realtime-image-tool
npm start
# open http://localhost:3000
```

That's it — the default Pollinations provider needs no key and no GPU.

## Using a local GPU instead

Point the server at your own Stable Diffusion setup:

```bash
# AUTOMATIC1111 (start it with --api first)
PROVIDER=a1111 A1111_URL=http://127.0.0.1:7860 npm start

# ComfyUI
PROVIDER=comfyui COMFYUI_URL=http://127.0.0.1:8188 \
  COMFYUI_CHECKPOINT=your-model.safetensors npm start
```

You can also switch providers per-request from the UI dropdown.

## Configuration

| Environment variable   | Default                  | Description                              |
| ---------------------- | ------------------------ | ---------------------------------------- |
| `PORT`                 | `3000`                   | HTTP port                                |
| `PROVIDER`             | `pollinations`           | `pollinations`, `a1111`, or `comfyui`    |
| `POLLINATIONS_MODEL`   | `flux`                   | Pollinations model name                  |
| `POLLINATIONS_TOKEN`   | _(unset)_                | Optional Pollinations token; raises the free rate limit |
| `A1111_URL`            | `http://127.0.0.1:7860`  | AUTOMATIC1111 base URL                   |
| `COMFYUI_URL`          | `http://127.0.0.1:8188`  | ComfyUI base URL                         |
| `COMFYUI_CHECKPOINT`   | `v1-5-pruned-emaonly.safetensors` | Checkpoint filename in ComfyUI |

## API

The frontend talks to a small JSON API you can use from your own scripts:

```bash
curl -X POST http://localhost:3000/api/generate \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"a lighthouse at dusk","seed":42,"width":1024,"height":1024}' \
  --output lighthouse.jpg
```

- `POST /api/generate` — body: `prompt` (required), `negative`, `width`,
  `height`, `steps`, `seed`, `provider`. Returns image bytes with
  `X-Provider`, `X-Seed`, and `X-Cache` headers.
- `GET /api/health` — `{ ok, provider, cacheSize }`.

## Project layout

```
src/server.js      HTTP server: static files, /api/generate, cache, rate limit
src/providers.js   Provider adapters (Pollinations / A1111 / ComfyUI)
public/            Frontend (vanilla HTML/CSS/JS, no build step)
test/              node:test unit tests
```

## Development

```bash
npm test        # run unit tests
npm start       # run the server
```

Adding a provider: implement an async function in `src/providers.js` that
takes the normalized request and an `AbortSignal` and returns
`{ buffer, contentType }`, then register it in `GENERATORS` and `PROVIDERS`.

## Notes

- Generated images are subject to the terms of the provider you use.
- Pollinations' anonymous free tier allows roughly 1 image per 45 seconds
  per IP, so heavy realtime typing will hit its limit; set
  `POLLINATIONS_TOKEN` (free at pollinations.ai) or use a local
  AUTOMATIC1111/ComfyUI provider for true realtime speed on your own GPU.
- The server has a generous per-IP rate limit (120 requests/minute) and an
  in-memory cache; it is designed for personal/local use. Put a reverse
  proxy with auth in front of it before exposing it to the internet.

## License

[MIT](LICENSE)
