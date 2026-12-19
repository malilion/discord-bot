import { firstUrl, hexToInt, sleep, splitTitle, truncate } from './util.js';
import { pickTags } from './tags.js';

const SOURCE_EMOJI = { threads: '🧵', facebook: '📘', rss: '📝', youtube: '🎬', codex: '🔄', agy: '🔄' };

/** 把統一格式的貼文轉成 Discord webhook payload */
export function buildPayload(item, sourceCfg = {}, discordCfg = {}) {
  if (item.source === 'youtube') return buildVideoPayload(item, discordCfg);
  if (item.source === 'codex') return buildCodexPayload(item, sourceCfg, discordCfg);
  if (item.source === 'agy') return buildAgyPayload(item, sourceCfg, discordCfg);
  let title = item.title;
  let body = item.text ?? '';
  if (!title) ({ title, body } = splitTitle(body));
  if (!title) title = `${sourceCfg.label ?? item.source} 新貼文`;

  const link = item.linkUrl || (item.source !== 'rss' ? firstUrl(item.text) : null);
  const fields = [];
  if (link && link !== item.url) {
    fields.push({ name: '🔗 連結', value: truncate(item.linkTitle ? `[${item.linkTitle}](${link})` : link, 1024) });
  }

  const embed = {
    title: truncate(`${SOURCE_EMOJI[item.source] ?? ''} ${title}`.trim(), 256),
    url: item.url || undefined,
    // RSS 文章只放摘要（點標題看全文）；社群貼文通常不長，保留較多
    description: body ? truncate(body, item.source === 'rss' ? 300 : 1500) : undefined,
    color: hexToInt(sourceCfg.color),
    author: item.author ? { name: truncate(item.author, 256) } : undefined,
    fields: fields.length ? fields : undefined,
    image: item.image ? { url: item.image } : undefined,
    footer: { text: `來自 ${sourceCfg.label ?? item.source}` },
    timestamp: item.publishedAt,
  };

  const payload = {
    username: discordCfg.username || undefined,
    avatar_url: discordCfg.avatarUrl || undefined,
    embeds: [embed],
    allowed_mentions: { parse: [] }, // 不要讓貼文裡的 @everyone 真的 tag 到人
  };
  // 論壇頻道：每篇是一個貼文（討論串），帶上分類標籤，方便篩選與留言
  if (discordCfg.forumChannel) {
    payload.thread_name = truncate(title, 100);
    const tags = pickTags(item, discordCfg.tags);
    if (tags.length) payload.applied_tags = tags;
  }
  return payload;
}

/**
 * YouTube 影片：內文只放影片網址，讓 Discord 顯示可以直接播放的預覽；
 * 說明欄取前幾行，裡面的連結用 <> 包起來，避免多出其他預覽
 */
function buildVideoPayload(item, discordCfg = {}) {
  const intro = (item.text ?? '')
    .split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join('\n')
    .replace(/(https?:\/\/[^\s<>]+)/g, '<$1>');
  const content = `${intro ? `${truncate(intro, 600)}\n\n` : ''}▶️ ${item.url}`;
  const payload = {
    username: discordCfg.username || undefined,
    avatar_url: discordCfg.avatarUrl || undefined,
    content: truncate(content, 2000),
    allowed_mentions: { parse: [] },
  };
  if (discordCfg.forumChannel) {
    payload.thread_name = truncate(`${item.isShort ? '🩳 ' : ''}${item.title || 'YouTube 新影片'}`, 100);
    const tags = pickTags(item, discordCfg.tags);
    if (tags.length) payload.applied_tags = tags;
  }
  return payload;
}

const CODEX_TYPES = {
  regular: '🔄 Codex 額度已重置',
  banked: '🏦 Codex 累積重置（Banked reset）已上線',
  scheduled: '📅 Codex 重置已排程',
  watch: '👀 Codex Reset Watch：可能快要重置了',
};

const WATCH_LEVEL = { elevated: '🟡 有跡象（elevated）', strong: '🟠 跡象明確（strong）' };

const discordTime = (iso, style) => `<t:${Math.floor(Date.parse(iso) / 1000)}:${style}>`;

const TW_WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];

/** ISO 時間 → 「2026/12/20（日）08:00」台灣時間（UTC+8，無夏令時間） */
export function formatTaiwanTime(iso) {
  const t = new Date(Date.parse(iso) + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}/${p(t.getUTCMonth() + 1)}/${p(t.getUTCDate())}（${TW_WEEKDAY[t.getUTCDay()]}）${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`;
}

/**
 * Codex 額度重置通知：一則訊息一個 embed；可設定 mentionRoleId 讓指定身分組收到通知
 * 預設發到一般文字頻道，sources.codex.forumChannel: true 時改開論壇貼文
 */
function buildCodexPayload(item, sourceCfg = {}, discordCfg = {}) {
  let title = CODEX_TYPES[item.resetType] ?? `🔄 Codex 額度重置（${item.resetType}）`;
  if (item.resetType === 'scheduled' && item.scheduledResetType === 'banked') title = '📅 Codex 累積重置（Banked reset）已排程';
  if (item.resetType === 'watch' && item.watchLevel === 'strong') title = '👀 Codex Reset Watch：很可能即將重置';
  const payload = buildResetPayload(item, title, 'codex-resets.com', sourceCfg, discordCfg);
  if (item.resetType === 'scheduled') {
    const when = item.scheduledFor
      ? `**${formatTaiwanTime(item.scheduledFor)}（台灣時間）**\n${discordTime(item.scheduledFor, 'R')}`
      : '官方尚未給出確切時間';
    payload.embeds[0].fields = [{ name: '⏰ 預計重置時間', value: when }];
  }
  if (item.resetType === 'watch') {
    const fields = [{ name: '📶 訊號強度', value: WATCH_LEVEL[item.watchLevel] ?? item.watchLevel, inline: true }];
    if (item.chance !== undefined) fields.push({ name: '🎯 重置機率', value: `${item.chance}%`, inline: true });
    const by = item.expiresAt
      ? `**${formatTaiwanTime(item.expiresAt)} 前（台灣時間）**\n${discordTime(item.expiresAt, 'R')}`
      : '尚未確定';
    fields.push({ name: '⏰ 可能重置時間', value: item.forecastWindow ? `${by}\n官方說法：${truncate(item.forecastWindow, 200)}` : by });
    payload.embeds[0].fields = fields;
    payload.embeds[0].description = [payload.embeds[0].description, '_這只是官方暗示，不代表一定會重置；真的重置時會再通知。_'].filter(Boolean).join('\n\n');
  }
  return payload;
}

const AGY_WATCH_REASON = {
  model_launch: '新模型上線，但發布貼文沒有宣布重置',
  load: '服務負載過高',
  incident: '服務出現事故',
  promise: '官方暗示會重置',
};

/** Agy（Antigravity）額度重置通知，標題沿用 agyreset.com 的事件標題；預警來自 agyresets.com */
function buildAgyPayload(item, sourceCfg = {}, discordCfg = {}) {
  if (item.resetType === 'watch') return buildAgyWatchPayload(item, sourceCfg, discordCfg);
  const icon = item.resetType === 'reset_scheduled' ? '📅' : '🔄';
  return buildResetPayload(item, `${icon} ${item.title || 'Antigravity 額度重置'}`, 'agyreset.com', sourceCfg, discordCfg);
}

function buildAgyWatchPayload(item, sourceCfg, discordCfg) {
  const title = item.watchLevel === 'strong' ? '👀 Antigravity 重置預警：很可能即將重置' : '👀 Antigravity 重置預警：可能快要重置了';
  const payload = buildResetPayload(item, title, 'agyresets.com', sourceCfg, discordCfg);
  const embed = payload.embeds[0];
  const fields = [{ name: '📶 訊號強度', value: WATCH_LEVEL[item.watchLevel] ?? item.watchLevel, inline: true }];
  if (item.watchReason) fields.push({ name: '💡 原因', value: AGY_WATCH_REASON[item.watchReason] ?? item.watchReason, inline: true });
  const tr = item.trackRecord;
  if (tr) {
    const t = tr.since ? new Date(Date.parse(tr.since) + 8 * 3600 * 1000) : null;
    const since = t && !Number.isNaN(t.getTime()) ? `自 ${t.getUTCFullYear()} 年 ${t.getUTCMonth() + 1} 月以來，` : '';
    const median = tr.medianHours != null ? `，從預警開始到重置的中位數約 ${Math.round(tr.medianHours)} 小時` : '';
    fields.push({ name: '📊 過去紀錄', value: `${since}先前 ${tr.watches} 次同類預警中有 ${tr.withReset} 次出現重置${median}` });
  }
  fields.push({
    name: '⏰ 預警結束時間',
    value: item.expiresAt
      ? `**${formatTaiwanTime(item.expiresAt)}（台灣時間）**\n${discordTime(item.expiresAt, 'R')}，或發生重置時提前結束`
      : '尚未確定',
  });
  embed.fields = fields;
  embed.description = [
    embed.description,
    '_這個訊號只是根據經驗做的判斷，不提供機率；真的重置時會再通知。_\n資料來源：[AGY Resets](https://agyresets.com/zh-TW)',
  ].filter(Boolean).join('\n\n');
  return payload;
}

function buildResetPayload(item, title, site, sourceCfg, discordCfg) {
  const role = /^\d+$/.test(String(sourceCfg.mentionRoleId ?? '')) ? String(sourceCfg.mentionRoleId) : null;
  const embed = {
    title,
    url: item.url || undefined,
    description: item.text ? truncate(item.text, 1500) : undefined,
    color: hexToInt(sourceCfg.color),
    author: item.author ? { name: truncate(item.author, 256) } : undefined,
    footer: { text: `資料來源：${site}` },
    timestamp: item.publishedAt,
  };
  const payload = {
    username: sourceCfg.username || discordCfg.username || undefined,
    avatar_url: discordCfg.avatarUrl || undefined,
    content: role ? `<@&${role}>` : undefined,
    embeds: [embed],
    // 只允許 tag 設定好的身分組，內文裡的 @everyone 不會生效
    allowed_mentions: role ? { parse: [], roles: [role] } : { parse: [] },
  };
  if (discordCfg.forumChannel) {
    payload.thread_name = truncate(`${title}｜${item.publishedAt.slice(0, 10)}`, 100);
    const tags = pickTags(item, discordCfg.tags);
    if (tags.length) payload.applied_tags = tags;
  }
  return payload;
}

/** 把一則 Threads 留言轉成論壇貼文裡的一則訊息 */
export function buildReplyPayload(reply) {
  const name = reply.username ? `@${reply.username}` : 'Threads 留言';
  let content = reply.text?.trim() || '';
  if (reply.image) content += `${content ? '\n' : ''}${reply.image}`;
  if (!content) content = reply.url ? `（附件）${reply.url}` : '（沒有文字內容）';
  return {
    // webhook 名稱不能含 "discord"，也限 80 字
    username: truncate(`${name} · Threads`.replace(/discord/gi, 'd1scord'), 80),
    content: truncate(content, 2000),
    allowed_mentions: { parse: [] },
  };
}

export async function postToDiscord(webhookUrl, payload, { retries = 3, threadId } = {}) {
  const url = new URL(webhookUrl);
  url.searchParams.set('wait', 'true');
  if (threadId) url.searchParams.set('thread_id', threadId);

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      // 避免連發撞到 webhook 速率限制（約 5 則 / 2 秒）
      const remaining = Number(res.headers.get('x-ratelimit-remaining'));
      const resetAfter = Number(res.headers.get('x-ratelimit-reset-after'));
      if (remaining === 0 && resetAfter > 0) await sleep(resetAfter * 1000);
      return res.json();
    }
    if (res.status === 429 && attempt < retries) {
      const data = await res.json().catch(() => ({}));
      await sleep(((data.retry_after ?? 2) * 1000) + 250);
      continue;
    }
    if (res.status >= 500 && attempt < retries) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    throw new Error(`Discord webhook HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}
