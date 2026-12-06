import { decodeEntities, stripHtml } from '../util.js';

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
  return parseAgyResets(await res.text());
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
