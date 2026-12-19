import { decodeEntities, stripHtml, fetchJson } from '../util.js';

/**
 * Agy（Antigravity／反重力）額度重置通知：agyreset.com 的公開 RSS（不需要 key、不吃 API 限流額度）
 * <category> 第一個是事件類型：reset_completed（已完成重置）、reset_scheduled（排期已兌現）
 */
export async function fetchAgyResets(cfg = {}) {
  const base = (cfg.apiBase || 'https://agyreset.com').replace(/\/+$/, '');
  const lang = cfg.lang || 'zh-HK';
  const res = await fetch(`${base}/rss/reset.xml?lang=${encodeURIComponent(lang)}`, {
    headers: { 'User-Agent': 'discord-resource-sync/1.0' },
  });
  if (!res.ok) throw new Error(`agyreset RSS 回傳 HTTP ${res.status}`);
  const items = parseAgyResets(await res.text());
  if (cfg.watch === false) return items;
  // 重置預警只有另一個網站 agyresets.com（多一個 s）有；已完成／排程重置仍以 agyreset.com 為準，避免重複
  const watchBase = (cfg.watchApiBase || 'https://agyresets.com').replace(/\/+$/, '');
  try {
    items.push(...parseAgyWatch(await fetchJson(`${watchBase}/api/v1/status`)));
  } catch (err) {
    console.warn(`! agy: 讀取 agyresets.com 重置預警失敗（${err.message}）`);
  }
  return items;
}

/**
 * agyresets.com 的重置預警（active_watch）：依經驗規則判斷「可能快重置了」，不提供機率
 * { level: elevated|strong, reason: model_launch|load|incident|promise, observed_at, expires_at,
 *   track_record_counts: { since, watches, with_reset, median_hours_to_reset }, text, source }
 * 沒有 id：用來源貼文 id 加等級當 id，升到 strong 會再發一次；已結束的不發
 */
export function parseAgyWatch(json, now = new Date()) {
  const w = json?.data?.active_watch;
  const observed = new Date(w?.observed_at);
  if (!w || Number.isNaN(observed.getTime())) return [];
  const exp = new Date(w.expires_at);
  const expiresAt = Number.isNaN(exp.getTime()) ? undefined : exp.toISOString();
  if (expiresAt && exp.getTime() <= now.getTime()) return [];
  const level = w.level === 'strong' ? 'strong' : 'elevated';
  const key = w.source?.url?.match(/status\/(\d+)/)?.[1] || observed.toISOString();
  const tr = w.track_record_counts;
  return [{
    id: `agy:watch:${key}:${level}`,
    source: 'agy',
    resetType: 'watch',
    watchLevel: level,
    watchReason: w.reason,
    trackRecord: Number.isInteger(tr?.watches) && tr.watches > 0
      ? { since: tr.since, watches: tr.watches, withReset: tr.with_reset, medianHours: tr.median_hours_to_reset ?? undefined }
      : undefined,
    expiresAt,
    text: (w.text || '').trim(),
    url: w.source?.url || 'https://agyresets.com/zh-TW',
    author: w.source?.author ? `@${w.source.author}` : undefined,
    publishedAt: observed.toISOString(),
  }];
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decodeEntities(m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')) : '';
}

export function parseAgyResets(xml) {
  return [...String(xml).matchAll(/<item[\s>][\s\S]*?<\/item>/gi)]
    .map((m) => m[0])
    .map((b) => {
      const guid = tag(b, 'guid').trim();
      const date = new Date(tag(b, 'pubDate').trim());
      if (!guid || Number.isNaN(date.getTime())) return null;
      const cats = [...b.matchAll(/<category[^>]*>([\s\S]*?)<\/category>/gi)].map((c) => decodeEntities(c[1]).trim());
      return {
        id: `agy:${guid}`,
        source: 'agy',
        resetType: cats[0] || 'reset_completed',
        title: stripHtml(tag(b, 'title')),
        text: stripHtml(tag(b, 'description')).replace(/;\s*/g, '\n'),
        url: tag(b, 'link').trim() || 'https://agyreset.com/',
        author: tag(b, 'dc:creator').trim() || undefined,
        publishedAt: date.toISOString(),
      };
    })
    .filter(Boolean);
}
