import { fetchJson } from '../util.js';

/**
 * Codex 額度重置通知（codex-resets.com 免費公開 API，不需要 key）
 * GET /api/v1/resets → { data: [{ id, reset_type, announced_at, text, source: { type, author, url } }] }
 * reset_type: regular（一般重置）、banked（累積重置）
 * GET /api/v1/status → { data: { scheduled_reset: { id, status, reset_type, announced_at, scheduled_for, text, source } | null } }
 * scheduled_reset 是官方預告的下一次重置（網站上的「Reset scheduled」）
 * active_watch: { level: elevated|strong, reset_chance_percent, forecast_window, observed_at, expires_at, text, source } | null
 * 是 Tibo 暗示快要重置、但還沒給時間時的「Reset Watch」，網站顯示成「Possible reset by <expires_at>」
 */
export async function fetchCodexResets(cfg = {}) {
  const base = (cfg.apiBase || 'https://codex-resets.com').replace(/\/+$/, '');
  const items = parseCodexResets(await fetchJson(`${base}/api/v1/resets`));
  if (cfg.scheduled === false && cfg.watch === false) return items;
  try {
    const status = await fetchJson(`${base}/api/v1/status`);
    if (cfg.scheduled !== false) items.push(...parseCodexScheduled(status));
    if (cfg.watch !== false) items.push(...parseCodexWatch(status));
  } catch (err) {
    // 預告抓不到不影響一般重置通知
    console.warn(`! codex: 讀取排程重置／Reset Watch 失敗（${err.message}）`);
  }
  return items;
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

/** 只取還沒到時間的預告；預計時間已過就不再通知（之後會有「已重置」那則） */
export function parseCodexScheduled(json, now = new Date()) {
  const r = json?.data?.scheduled_reset;
  if (!r?.id || !r.announced_at || (r.status && r.status !== 'scheduled')) return [];
  const at = r.scheduled_for ? new Date(r.scheduled_for) : null;
  const scheduledFor = at && !Number.isNaN(at.getTime()) ? at.toISOString() : undefined;
  if (scheduledFor && at.getTime() <= now.getTime()) return [];
  return [{
    id: `codex:scheduled:${r.id}`,
    source: 'codex',
    resetType: 'scheduled',
    scheduledResetType: r.reset_type || 'regular',
    scheduledFor,
    text: (r.text || '').trim(),
    url: r.source?.url || 'https://codex-resets.com/',
    author: r.source?.author ? `@${r.source.author}` : undefined,
    publishedAt: new Date(r.announced_at).toISOString(),
  }];
}

/**
 * Reset Watch：沒有 id，用來源貼文（或觀察時間）加上等級當 id
 * 同一則暗示從 elevated 升到 strong 會再發一次；已過期的不發
 */
export function parseCodexWatch(json, now = new Date()) {
  const w = json?.data?.active_watch;
  const observed = new Date(w?.observed_at);
  if (!w || Number.isNaN(observed.getTime())) return [];
  const exp = new Date(w.expires_at);
  const expiresAt = Number.isNaN(exp.getTime()) ? undefined : exp.toISOString();
  if (expiresAt && exp.getTime() <= now.getTime()) return [];
  const level = w.level === 'strong' ? 'strong' : 'elevated';
  const key = w.source?.url?.match(/status\/(\d+)/)?.[1] || observed.toISOString();
  const chance = Number.isInteger(w.reset_chance_percent) ? w.reset_chance_percent : undefined;
  return [{
    id: `codex:watch:${key}:${level}`,
    source: 'codex',
    resetType: 'watch',
    watchLevel: level,
    chance,
    forecastWindow: typeof w.forecast_window === 'string' ? w.forecast_window.trim() || undefined : undefined,
    expiresAt,
    text: (w.text || '').trim(),
    url: w.source?.url || 'https://codex-resets.com/',
    author: w.source?.author ? `@${w.source.author}` : undefined,
    publishedAt: observed.toISOString(),
  }];
}
