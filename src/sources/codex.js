import { fetchJson } from '../util.js';

/**
 * Codex 額度重置通知（codex-resets.com 免費公開 API，不需要 key）
 * GET /api/v1/resets → { data: [{ id, reset_type, announced_at, text, source: { type, author, url } }] }
 * reset_type: regular（一般重置）、banked（累積重置）
 */
export async function fetchCodexResets(cfg = {}) {
  const base = (cfg.apiBase || 'https://codex-resets.com').replace(/\/+$/, '');
  const json = await fetchJson(`${base}/api/v1/resets`);
  return parseCodexResets(json);
}

export function parseCodexResets(json) {
  const list = Array.isArray(json?.data) ? json.data : [];
  return list
    .filter((r) => r?.id && r.announced_at)
    .map((r) => ({
      id: `codex:${r.id}`,
      source: 'codex',
      resetType: r.reset_type || 'regular',
      text: (r.text || '').trim(),
      url: r.source?.url || 'https://codex-resets.com/',
      author: r.source?.author ? `@${r.source.author}` : undefined,
      publishedAt: new Date(r.announced_at).toISOString(),
    }));
}
