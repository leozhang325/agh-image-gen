import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const K = Symbol.for('TypeBox.Kind');
const S = (o={}) => ({ [K]: 'String', type: 'string', ...o });
const I = (o={}) => ({ [K]: 'Integer', type: 'integer', ...o });
const A = (items,o={}) => ({ [K]: 'Array', type: 'array', items, ...o });
const O = (properties, required=[], o={}) => ({ [K]: 'Object', type: 'object', properties, required, ...o });

const PARAMS = O({
  prompt: S({ description: 'Image prompt' }),
  provider: S({ description: 'Provider name' }),
  model: S({ description: 'Model name' }),
  baseUrl: S({ description: 'API base URL' }),
  size: S({ description: 'Image size' }),
  aspect_ratio: S({ description: 'Aspect ratio' }),
  quality: S({ description: 'Quality' }),
  n: I({ minimum: 1, maximum: 10, default: 1 }),
  output_format: S({ description: 'Output format' }),
  seed: I({ minimum: 0 }),
  image: S({ description: 'Single reference image URL, data URL, or path' }),
  images: A(S(), { maxItems: 5, description: 'Reference images' }),
  workflow: O({}, [], { additionalProperties: true }),
  workflowName: S({ description: 'ComfyUI workflow name' }),
  timeoutMs: I({ minimum: 1000, maximum: 300000, default: 120000 })
}, ['prompt']);

const STATUS_PARAMS = O({ provider: S({ description: 'Optional provider name' }) }, []);

const P = {
  openai: { kind: 'openai', keys: ['OPENAI_API_KEY'], bases: ['OPENAI_BASE_URL'], base: 'https://api.openai.com/v1', models: ['OPENAI_IMAGE_MODEL'], model: 'gpt-image-1' },
  'openai-compatible': { kind: 'openai', keys: ['OPENAI_COMPATIBLE_API_KEY','OPENAI_API_KEY'], bases: ['OPENAI_COMPATIBLE_BASE_URL','OPENAI_BASE_URL'], base: 'https://api.openai.com/v1', models: ['OPENAI_COMPATIBLE_IMAGE_MODEL','OPENAI_IMAGE_MODEL'], model: 'gpt-image-1' },
  gemini: { kind: 'gemini', keys: ['GEMINI_API_KEY','GOOGLE_API_KEY'], bases: [], base: 'https://generativelanguage.googleapis.com/v1beta', models: ['GEMINI_IMAGE_MODEL'], model: 'gemini-2.5-flash-image-preview' },
  seedream: { kind: 'openai', keys: ['SEEDREAM_API_KEY','ARK_API_KEY'], bases: ['SEEDREAM_BASE_URL','ARK_BASE_URL'], base: 'https://ark.cn-beijing.volces.com/api/v3', models: ['SEEDREAM_MODEL','ARK_IMAGE_MODEL'], model: 'doubao-seedream-3-0-t2i-250415' },
  dashscope: { kind: 'openai', keys: ['DASHSCOPE_API_KEY'], bases: ['DASHSCOPE_BASE_URL'], base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['DASHSCOPE_IMAGE_MODEL'], model: 'wanx2.1-t2i-turbo' },
  grok: { kind: 'openai', keys: ['XAI_API_KEY','GROK_API_KEY'], bases: ['XAI_BASE_URL'], base: 'https://api.x.ai/v1', models: ['GROK_IMAGE_MODEL','XAI_IMAGE_MODEL'], model: 'grok-2-image' },
  glm: { kind: 'openai', keys: ['ZHIPU_API_KEY','GLM_API_KEY'], bases: ['ZHIPU_BASE_URL'], base: 'https://open.bigmodel.cn/api/paas/v4', models: ['GLM_IMAGE_MODEL','ZHIPU_IMAGE_MODEL'], model: 'glm-image' },
  comfyui: { kind: 'comfyui', keys: [], bases: ['COMFYUI_URL'], base: 'http://127.0.0.1:8188', models: ['COMFYUI_MODEL'], model: 'comfyui' }
};

function env(names) { for (const n of names) { const v = process.env[n]; if (v) return v; } return ''; }
function norm(v) { const x = String(v || '').trim().toLowerCase().replace(/_/g, '-'); const map = { compatible:'openai-compatible', openai:'openai', gemini:'gemini', google:'gemini', seedream:'seedream', volcengine:'seedream', ark:'seedream', dashscope:'dashscope', qwen:'dashscope', grok:'grok', xai:'grok', glm:'glm', zhipu:'glm', comfyui:'comfyui', local:'comfyui' }; return map[x] || x; }
function pickProvider(v) { if (v) return norm(v); const e = process.env.AGH_IMAGE_PROVIDER || process.env.IMAGE_PROVIDER; if (e) return norm(e); for (const name of ['openai','gemini','seedream','dashscope','grok','glm','openai-compatible']) if (P[name].keys.some(k => process.env[k])) return name; if (process.env.COMFYUI_URL) return 'comfyui'; return 'openai'; }
function stripSlash(v) { let s = String(v); while (s.endsWith('/')) s = s.slice(0, -1); return s; }
function baseUrl(name, cfg, args) { return stripSlash(args.baseUrl || env(cfg.bases) || cfg.base); }
function model(name, cfg, args) { return args.model || env(cfg.models) || cfg.model; }
function key(cfg) { return env(cfg.keys); }
function clamp(n, min, max) { const v = Number(n); return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : min; }
function size(args) { if (args.size) return args.size; const m = { '1:1':'1024x1024', '16:9':'1536x864', '9:16':'864x1536', '4:3':'1152x864', '3:4':'864x1152' }; return args.aspect_ratio ? (m[args.aspect_ratio] || args.aspect_ratio) : ''; }
function images(args) { const out = []; if (typeof args.image === 'string' && args.image.trim()) out.push(args.image.trim()); if (Array.isArray(args.images)) for (const x of args.images) if (typeof x === 'string' && x.trim()) out.push(x.trim()); return out.slice(0,5); }

async function request(url, opts, timeoutMs) { const c = new AbortController(); const t = setTimeout(() => c.abort(), timeoutMs); try { return await fetch(url, { ...opts, signal: c.signal }); } finally { clearTimeout(t); } }
async function readJson(res) { const text = await res.text(); let json = null; const t = text.trim(); if (t.startsWith('{') || t.startsWith('[')) { try { json = JSON.parse(t); } catch {} } if (!res.ok) throw new Error('HTTP ' + res.status + ': ' + t.slice(0, 1500)); if (!json) throw new Error('Expected JSON, received: ' + t.slice(0, 1000)); return json; }

function parseData(v) { if (!String(v).startsWith('data:')) return null; const comma = v.indexOf(','); if (comma < 0) return null; const head = v.slice(5, comma).split(';'); const mime = head[0] || 'application/octet-stream'; const b64 = head.includes('base64'); return { mime, bytes: Buffer.from(b64 ? v.slice(comma + 1) : decodeURIComponent(v.slice(comma + 1)), b64 ? 'base64' : 'binary') }; }
function extMime(name) { const s = String(name).toLowerCase(); if (s.endsWith('.jpg') || s.endsWith('.jpeg')) return 'image/jpeg'; if (s.endsWith('.webp')) return 'image/webp'; if (s.endsWith('.gif')) return 'image/gif'; if (s.endsWith('.svg')) return 'image/svg+xml'; return 'image/png'; }
function mimeExt(mime) { const s = String(mime).toLowerCase(); if (s.includes('jpeg')) return 'jpg'; if (s.includes('webp')) return 'webp'; if (s.includes('gif')) return 'gif'; if (s.includes('svg')) return 'svg'; return 'png'; }
async function loadImage(v, timeoutMs) { const s = String(v || '').trim(); if (!s) throw new Error('Image input is empty.'); const d = parseData(s); if (d) return { bytes: d.bytes, mime: d.mime, name: 'image.' + mimeExt(d.mime) }; if (s.startsWith('http://') || s.startsWith('https://')) { const r = await request(s, {}, timeoutMs); if (!r.ok) throw new Error('Failed to fetch image: HTTP ' + r.status); const mime = (r.headers.get('content-type') || 'image/png').split(';')[0].trim() || 'image/png'; return { bytes: Buffer.from(await r.arrayBuffer()), mime, name: 'image.' + mimeExt(mime) }; } return { bytes: await readFile(s), mime: extMime(s), name: basename(s) || ('image.' + mimeExt(extMime(s))) }; }

function parseImages(json, fmt) { const out = []; const mime = fmt === 'jpeg' ? 'image/jpeg' : fmt === 'webp' ? 'image/webp' : fmt === 'gif' ? 'image/gif' : fmt === 'svg' ? 'image/svg+xml' : 'image/png'; if (Array.isArray(json.data)) for (const x of json.data) { if (x?.b64_json) out.push({ url: 'data:' + mime + ';base64,' + x.b64_json, mime }); else if (x?.url) out.push({ url: x.url }); else if (typeof x === 'string') out.push({ url: x }); } if (Array.isArray(json.images)) for (const x of json.images) { if (typeof x === 'string') out.push({ url: x }); else if (x?.url) out.push({ url: x.url }); else if (x?.b64_json) out.push({ url: 'data:' + mime + ';base64,' + x.b64_json, mime }); } return out; }
async function openai(args, name, cfg, timeoutMs) { const apiKey = key(cfg); if (!apiKey) throw new Error('Provider ' + name + ' is not configured. Set ' + cfg.keys.join(' or ') + '.'); const base = baseUrl(name, cfg, args); const mdl = model(name, cfg, args); const sz = size(args); const n = clamp(args.n ?? 1, 1, 10); const fmt = args.output_format || ''; const imgs = images(args); if (fmt === 'svg' && imgs.length) throw new Error('SVG output supports text-to-image only.'); if (imgs.length) return edit(args, name, cfg, base, apiKey, mdl, sz, n, fmt, imgs, timeoutMs); const body = { model: mdl, prompt: args.prompt, n, response_format: 'b64_json' }; if (sz) body.size = sz; if (args.quality) body.quality = args.quality; if (fmt) body.output_format = fmt; if (Number.isInteger(args.seed)) body.seed = args.seed; const res = await request(base + '/images/generations', { method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, timeoutMs); const json = await readJson(res); const out = parseImages(json, fmt); if (!out.length) throw new Error('The provider returned no images.'); return { provider: name, model: mdl, size: sz || null, n, images: out }; }
async function edit(args, name, cfg, base, apiKey, mdl, sz, n, fmt, imgs, timeoutMs) { const form = new FormData(); form.append('model', mdl); form.append('prompt', args.prompt); form.append('n', String(n)); if (sz) form.append('size', sz); if (args.quality) form.append('quality', args.quality); if (fmt) form.append('output_format', fmt); if (Number.isInteger(args.seed)) form.append('seed', String(args.seed)); for (const v of imgs) { const img = await loadImage(v, timeoutMs); form.append(imgs.length > 1 ? 'image[]' : 'image', new Blob([img.bytes], { type: img.mime }), img.name); } form.append('response_format', 'b64_json'); const res = await request(base + '/images/edits', { method: 'POST', headers: { Authorization: 'Bearer ' + apiKey }, body: form }, timeoutMs); const json = await readJson(res); const out = parseImages(json, fmt); if (!out.length) throw new Error('The provider returned no images.'); return { provider: name, model: mdl, size: sz || null, n, images: out }; }

async function gemini(args, name, cfg, timeoutMs) { const apiKey = key(cfg); if (!apiKey) throw new Error('Provider ' + name + ' is not configured. Set ' + cfg.keys.join(' or ') + '.'); const mdl = model(name, cfg, args); const n = clamp(args.n ?? 1, 1, 10); const parts = [{ text: args.prompt }]; for (const v of images(args)) { const img = await loadImage(v, timeoutMs); parts.push({ inlineData: { mimeType: img.mime, data: img.bytes.toString('base64') } }); } const out = []; for (let i = 0; i < n; i++) { const body = { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } }; if (args.aspect_ratio) body.generationConfig.imageConfig = { aspectRatio: args.aspect_ratio }; if (Number.isInteger(args.seed)) body.generationConfig.seed = args.seed + i; const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(mdl) + ':generateContent?key=' + encodeURIComponent(apiKey); const res = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, timeoutMs); const json = await readJson(res); for (const c of json.candidates || []) for (const p of c?.content?.parts || []) { const d = p.inlineData || p.inline_data; if (d?.data) out.push({ url: 'data:' + (d.mimeType || d.mime_type || 'image/png') + ';base64,' + d.data, mime: d.mimeType || d.mime_type || 'image/png' }); } if (out.length >= n) break; } if (!out.length) throw new Error('Gemini returned no image data.'); return { provider: name, model: mdl, images: out.slice(0, n) }; }

function jsonEnv(n) { const v = process.env[n]; if (!v) return null; try { return JSON.parse(v); } catch { throw new Error(n + ' must contain valid JSON.'); } }
function fill(v, vars, names) { if (typeof v === 'string') { let s = v; for (const k of Object.keys(vars)) s = s.split('{{' + k + '}}').join(String(vars[k])); if (names) { let i = 0; while (s.includes('{{image}}')) s = s.replace('{{image}}', names[i++] || ''); } return s; } if (Array.isArray(v)) return v.map(x => fill(x, vars, names)); if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = fill(v[k], vars, names); return o; } return v; }
async function comfyWorkflow(args) { if (args.workflow && typeof args.workflow === 'object') return args.workflow; if (args.workflowName) { const map = jsonEnv('COMFYUI_WORKFLOWS'); if (map && map[args.workflowName]) return map[args.workflowName]; throw new Error('ComfyUI workflow ' + args.workflowName + ' was not found.'); } const one = jsonEnv('COMFYUI_WORKFLOW'); if (one) return one; if (process.env.COMFYUI_WORKFLOW_PATH) return JSON.parse(await readFile(process.env.COMFYUI_WORKFLOW_PATH, 'utf8')); throw new Error('ComfyUI workflow is not configured. Set COMFYUI_WORKFLOW, COMFYUI_WORKFLOW_PATH, COMFYUI_WORKFLOWS, or pass workflow.'); }
async function comfyUpload(base, v, timeoutMs) { const img = await loadImage(v, timeoutMs); const form = new FormData(); form.append('image', new Blob([img.bytes], { type: img.mime }), img.name); form.append('overwrite', 'true'); const res = await request(base + '/upload/image', { method: 'POST', body: form }, timeoutMs); const json = await readJson(res); return json.name || json.filename || (json.data && json.data.name) || ''; }
async function comfy(args, name, cfg, timeoutMs) { const base = baseUrl(name, cfg, args); const wf = await comfyWorkflow(args); const imgs = images(args); const has = JSON.stringify(wf).includes('{{image}}'); const names = []; if (has) { if (!imgs.length) throw new Error('Workflow expects {{image}} but no images were provided.'); for (const v of imgs) names.push(await comfyUpload(base, v, timeoutMs)); } const sz = size(args) || '1024x1024'; const wh = sz.split('x'); const vars = { prompt: args.prompt, seed: Number.isInteger(args.seed) ? args.seed : Math.floor(Math.random() * 1000000000), width: wh[0] || '1024', height: wh[1] || '1024' }; const prompt = fill(wf, vars, names); const client = Math.random().toString(36).slice(2); const res = await request(base + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, client_id: client }) }, timeoutMs); const json = await readJson(res); const id = json.prompt_id || json.promptId; if (!id) throw new Error('ComfyUI did not return a prompt id.'); const end = Date.now() + timeoutMs; let history = null; while (Date.now() < end) { await new Promise(r => setTimeout(r, 1000)); const hr = await request(base + '/history/' + encodeURIComponent(id), {}, Math.min(30000, timeoutMs)); if (!hr.ok) continue; const h = await hr.json(); if (h[id]) { history = h[id]; break; } } if (!history) throw new Error('ComfyUI did not finish before the timeout.'); const out = []; for (const node of Object.values(history.outputs || {})) for (const img of node.images || []) { const q = new URLSearchParams({ filename: img.filename || '', subfolder: img.subfolder || '', type: img.type || 'output' }); out.push({ url: base + '/view?' + q.toString() }); } if (!out.length) throw new Error('ComfyUI completed without returning images.'); return { provider: name, model: 'comfyui', prompt_id: id, images: out }; }

function ok(v) { const text = typeof v === 'string' ? v : JSON.stringify(v, null, 2); return { content: [{ type: 'text', text: text && text.length ? text : '(no output)' }] }; }
function fail(m) { const text = String(m || 'Image generation failed.'); return { content: [{ type: 'text', text: text.length ? text : 'Image generation failed.' }], isError: true }; }
async function generate(args) { try { const name = pickProvider(args.provider); const cfg = P[name]; if (!cfg) throw new Error('Unknown provider: ' + name + '. Supported: ' + Object.keys(P).join(', ') + '.'); const timeoutMs = clamp(args.timeoutMs ?? 120000, 1000, 300000); let data; if (cfg.kind === 'gemini') data = await gemini(args, name, cfg, timeoutMs); else if (cfg.kind === 'comfyui') data = await comfy(args, name, cfg, timeoutMs); else data = await openai(args, name, cfg, timeoutMs); return ok(data); } catch (e) { return fail(e?.message || String(e)); } }
async function status(args) { try { const chosen = args.provider ? [norm(args.provider)] : Object.keys(P); const rows = chosen.map(name => { const cfg = P[name]; if (!cfg) return { provider: name, configured: false, error: 'unknown provider' }; const base = baseUrl(name, cfg, {}); return { provider: name, configured: cfg.kind === 'comfyui' ? Boolean(env(cfg.bases)) : Boolean(key(cfg)), credentialEnv: cfg.keys, baseUrlEnv: cfg.bases, baseUrl: base, modelEnv: cfg.models, defaultModel: cfg.model, kind: cfg.kind }; }); return ok({ providers: rows }); } catch (e) { return fail(e?.message || String(e)); } }

export function apply(ctx) {
  ctx.tools.register({ name: 'agh_generate_image', description: 'Generate or edit images with configured external image providers. Returns image URLs or data URLs as text.', parameters: PARAMS, meta: { isReadOnly: false, isDestructive: false, isConcurrencySafe: true, isOpenWorld: true }, execute: async (args) => generate(args || {}) });
  ctx.tools.register({ name: 'agh_image_provider_status', description: 'Report which image providers are configured from environment variables without revealing secrets.', parameters: STATUS_PARAMS, meta: { isReadOnly: true, isDestructive: false, isConcurrencySafe: true, isOpenWorld: false }, execute: async (args) => status(args || {}) });
}
export const main = { name: 'agh-image-gen', apply };

function aghToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) {
    const blocks = value.content.filter((block) => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    if (blocks.length === value.content.length && blocks.length > 0) {
      const result = { content: blocks.map((block) => ({ type: 'text', text: block.text })) }
      if (value.isError === true || value.ok === false) result.isError = true
      return result
    }
  }
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && typeof value.text === 'string' ? value.text : value == null ? '' : JSON.stringify(value)
  const failed = !String(text).trim() || (value && typeof value === 'object' && (value.ok === false || value.isError === true))
  return { content: [{ type: 'text', text: String(text || 'tool returned no text') }], ...(failed ? { isError: true } : {}) }
}
function aghCompleteExecute(run) {
  if (typeof run !== 'function' || run.aghToolResult === true) return run
  async function wrapped(args, ctx) {
    try {
      return aghToolResult(await run.call(this, args, ctx))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return { content: [{ type: 'text', text: text || 'tool failed' }], isError: true }
    }
  }
  wrapped.aghToolResult = true
  return wrapped
}
function aghCompleteSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const Kind = Symbol.for('TypeBox.Kind')
  if (typeof schema[Kind] === 'string') return schema
  const kind = { object: 'Object', string: 'String', boolean: 'Boolean', number: 'Number', integer: 'Integer', array: 'Array', null: 'Null' }[schema.type]
  if (!kind) return schema
  const next = { ...schema, [Kind]: kind }
  if (kind === 'Object' && next.properties && typeof next.properties === 'object') {
    next.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) => [key, aghCompleteSchema(value)]))
  }
  if (kind === 'Array' && next.items && typeof next.items === 'object') next.items = aghCompleteSchema(next.items)
  return next
}
function aghCompleteToolMeta(tool) {
  if (!tool || typeof tool !== 'object') return tool
  const meta = { ...(tool.meta && typeof tool.meta === 'object' ? tool.meta : {}) }
  if (typeof meta.isReadOnly !== 'boolean') meta.isReadOnly = false
  if (typeof meta.isDestructive !== 'boolean') meta.isDestructive = meta.isReadOnly !== true
  if (meta.isReadOnly === true) meta.isDestructive = false
  if (typeof meta.isConcurrencySafe !== 'boolean') meta.isConcurrencySafe = meta.isReadOnly === true && meta.isDestructive === false
  if (typeof meta.isOpenWorld !== 'boolean') meta.isOpenWorld = false
  if (meta.replay !== 'safe' && meta.replay !== 'never' && meta.replay !== 'idempotent') meta.replay = meta.isReadOnly === true ? 'safe' : 'never'
  if (meta.replay === 'safe' && meta.isReadOnly !== true) meta.replay = 'never'
  const parameters = aghCompleteSchema(tool.parameters)
  const inputSchema = aghCompleteSchema(tool.inputSchema)
  const execute = aghCompleteExecute(tool.execute)
  const handler = aghCompleteExecute(tool.handler)
  return { ...tool, meta, ...(parameters ? { parameters } : {}), ...(inputSchema ? { inputSchema } : {}), ...(execute ? { execute } : {}), ...(handler ? { handler } : {}) }
}
function aghArmToolContext(ctx) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return ctx
  const register = ctx.tools.register.bind(ctx.tools)
  return { ...ctx, tools: { ...ctx.tools, register(tool) { return register(aghCompleteToolMeta(tool)) } } }
}
{
  const plugin = main
  const call = typeof plugin === 'function' ? plugin : plugin && plugin.apply
  if (typeof call === 'function' && call.aghToolMeta !== true) {
    function wrapped(ctx) { return call.call(this, aghArmToolContext(ctx)) }
    wrapped.aghToolMeta = true
    if (typeof plugin === 'function') Object.defineProperty(plugin, 'apply', { value: wrapped, configurable: true, writable: true })
    else plugin.apply = wrapped
  }
}
