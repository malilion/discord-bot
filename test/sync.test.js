import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseFeed } from '../src/sources/rss.js';
import { fetchThreads } from '../src/sources/threads.js';
import { fetchFacebook } from '../src/sources/facebook.js';
import { buildPayload } from '../src/discord.js';
import { shouldSync } from '../src/filter.js';

const RSS = `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>我的部落格</title>
<item>
  <title><![CDATA[10 個 AI 工具 & 使用心得]]></title>
  <link>https://blog.example.org/ai-tools</link>
  <guid>post-1</guid>
  <pubDate>Mon, 23 Nov 2026 08:00:00 GMT</pubDate>
  <content:encoded><![CDATA[<p>第一段</p><img src="https://img.example.org/a.png"><p>第二段</p>]]></content:encoded>
</item>
<item>
  <title>壞日期</title><link>https://blog.example.org/2</link>
  <pubDate>not a date</pubDate><description>&lt;b&gt;粗體&lt;/b&gt;</description>
</item>
</channel></rss>`;

const ATOM = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Blog</title>
<entry><title>Atom 文章</title><id>tag:x,1</id>
<link rel="alternate" href="https://atom.example.org/1"/>
<published>2026-11-20T10:00:00Z</published><summary>摘要</summary></entry>
</feed>`;

test('RSS 解析：CDATA、圖片、HTML、壞日期', () => {
  const [a, b] = parseFeed(RSS);
  assert.equal(a.id, 'rss:post-1');
  assert.equal(a.title, '10 個 AI 工具 & 使用心得');
  assert.equal(a.url, 'https://blog.example.org/ai-tools');
  assert.equal(a.image, 'https://img.example.org/a.png');
  assert.equal(a.author, '我的部落格');
  assert.match(a.text, /第一段\s+第二段/);
  assert.equal(a.publishedAt, '2026-11-23T08:00:00.000Z');
  assert.equal(b.publishedAt, undefined);
  assert.equal(b.text, '粗體');
  assert.equal(b.id, 'rss:https://blog.example.org/2'); // 沒 guid 用連結
});

test('Atom 解析', () => {
  const [e] = parseFeed(ATOM);
  assert.equal(e.url, 'https://atom.example.org/1');
  assert.equal(e.id, 'rss:tag:x,1');
  assert.equal(e.author, 'Atom Blog');
});

test('Threads：略過轉發、取圖片', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.match(String(url), /graph\.threads\.net/);
    return new Response(JSON.stringify({ data: [
      { id: '1', media_type: 'IMAGE', media_url: 'https://i/1.jpg', permalink: 'https://threads.net/p/1', text: '推薦工具\nhttps://tool.example.org', timestamp: '2026-11-24T01:00:00+0000', username: 'me' },
      { id: '2', media_type: 'REPOST_FACADE', permalink: 'x', timestamp: '2026-11-24T02:00:00+0000' },
    ] }));
  });
  const items = await fetchThreads({}, { THREADS_ACCESS_TOKEN: 't' });
  assert.equal(items.length, 1);
  assert.equal(items[0].image, 'https://i/1.jpg');
  assert.equal(items[0].author, '@me');
});

test('Facebook：略過無文字貼文、取附件連結', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ data: [
    { id: 'p_1', message: '好文分享', permalink_url: 'https://fb/1', created_time: '2026-11-24T00:00:00+0000', attachments: { data: [{ unshimmed_url: 'https://article.example.org', title: '文章標題' }] } },
    { id: 'p_2', permalink_url: 'https://fb/2', created_time: '2026-11-24T00:00:00+0000' },
  ] })));
  const items = await fetchFacebook({}, { FB_PAGE_ID: '1', FB_PAGE_ACCESS_TOKEN: 't' });
  assert.equal(items.length, 1);
  assert.equal(items[0].linkUrl, 'https://article.example.org');
});

test('Discord payload：第一行當標題、附連結欄位、擋 mention、論壇模式', () => {
  const item = { id: 'threads:1', source: 'threads', url: 'https://threads.net/p/1', text: '推薦工具 @everyone\n說明文字 https://tool.example.org', publishedAt: '2026-11-24T01:00:00Z' };
  const p = buildPayload(item, { label: 'Threads', color: '#000000' }, { username: 'Bot', forumChannel: true });
  const e = p.embeds[0];
  assert.equal(e.title, '🧵 推薦工具 @everyone');
  assert.equal(e.description, '說明文字 https://tool.example.org');
  assert.equal(e.fields[0].value, 'https://tool.example.org');
  assert.equal(e.color, 0);
  assert.deepEqual(p.allowed_mentions, { parse: [] });
  assert.equal(p.thread_name, '推薦工具 @everyone');
});

test('Discord payload：長度限制', () => {
  const p = buildPayload({ source: 'rss', title: 'a'.repeat(400), text: 'b'.repeat(5000) }, {}, {});
  assert.ok([...p.embeds[0].title].length <= 256);
  assert.ok([...p.embeds[0].description].length <= 1500);
  assert.equal(p.thread_name, undefined);
});

test('過濾規則', () => {
  const base = { source: 'threads', text: '今天天氣好' };
  assert.equal(shouldSync(base, {}), true);
  assert.equal(shouldSync({ ...base, text: '心得 #不同步' }, { excludeKeywords: ['#不同步'] }), false);
  assert.equal(shouldSync(base, { includeKeywords: ['#工具'] }), false);
  assert.equal(shouldSync({ ...base, text: '#工具 好用' }, { includeKeywords: ['#工具'] }), true);
  assert.equal(shouldSync(base, { requireLink: true }), false);
  assert.equal(shouldSync({ ...base, text: 'see https://x.org' }, { requireLink: true }), true);
  assert.equal(shouldSync({ source: 'rss', text: '' }, { requireLink: true }), true);
});

import { pickTags } from '../src/tags.js';
import { buildReplyPayload } from '../src/discord.js';

test('自動標籤：來源 + 關鍵字分類，英文用字邊界，沒命中走 fallback，最多 5 個', () => {
  const cfg = {
    source: { threads: 'S' },
    rules: [
      { id: 'AI', keywords: ['ai', 'claude'] },
      { id: 'UI', keywords: ['設計', 'figma'] },
      { id: 'OSS', keywords: ['github'] },
      { id: 'CODE', keywords: ['react'] },
      { id: 'GAME', keywords: ['遊戲'] },
    ],
    fallback: 'MISC',
  };
  assert.deepEqual(pickTags({ source: 'threads', text: '用 Claude 做 Figma 設計' }, cfg), ['S', 'AI', 'UI']);
  assert.deepEqual(pickTags({ source: 'threads', text: '寄 email 給你' }, cfg), ['S', 'MISC']); // email 不算 ai
  assert.deepEqual(pickTags({ source: 'threads', text: 'AI 設計 github react 遊戲' }, cfg), ['S', 'AI', 'UI', 'OSS', 'CODE']);
  assert.deepEqual(pickTags({ source: 'rss', text: 'x' }, undefined), []);
});

test('留言 payload：作者名、圖片、空內容、擋 mention', () => {
  const p = buildReplyPayload({ username: 'amy', text: '好文 @everyone', image: 'https://i/1.jpg' });
  assert.equal(p.username, '@amy · Threads');
  assert.equal(p.content, '好文 @everyone\nhttps://i/1.jpg');
  assert.deepEqual(p.allowed_mentions, { parse: [] });
  assert.equal(buildReplyPayload({ username: 'x', text: '', url: 'https://t/1' }).content, '（附件）https://t/1');
});

import { pickCategories, buildCategoryPost, shouldPostCategory, CATEGORIES } from '../src/radar.js';

test('雷達：每個類別每天只發一次，台北 9 點後；首次立刻發', () => {
  const cfg = { postAfterHour: 9 };
  const at = (iso) => new Date(iso);
  assert.equal(shouldPostCategory(cfg, {}, 'news', at('2026-11-24T00:00:00Z')), true);
  assert.equal(shouldPostCategory(cfg, { posted: { news: '2026-11-24' } }, 'news', at('2026-11-24T05:00:00Z')), false);
  assert.equal(shouldPostCategory(cfg, { posted: { news: '2026-11-23' } }, 'news', at('2026-11-23T23:30:00Z')), false);
  assert.equal(shouldPostCategory(cfg, { posted: { news: '2026-11-23' } }, 'news', at('2026-11-24T01:10:00Z')), true);
  assert.equal(shouldPostCategory(cfg, { posted: { news: '2026-11-24' } }, 'tools', at('2026-11-24T05:00:00Z')), true); // 各類別獨立
});

test('雷達：依來源分到正確類別，學習資源與新聞分開', () => {
  const now = Date.parse('2026-11-24T04:00:00Z');
  const s = pickCategories({
    ai: { items: [
      { title: 'Model launch', link: 'n1', source: 'TechCrunch', type: 'media', score: 2, pubDate: '2026-11-24T02:00:00Z' },
      { title: 'Lab post', link: 'o1', source: 'OpenAI', type: 'lab', score: 1, pubDate: '2026-11-24T01:00:00Z' },
      { title: 'Research', link: 'r1', source: 'Google Research', type: 'lab', score: 1, pubDate: '2026-11-23T01:00:00Z' },
      { title: 'Essay', link: 'e1', source: 'Latent Space', type: 'media', score: 9, pubDate: '2026-11-23T01:00:00Z' },
    ] },
    dev: { items: [
      { title: 'repo', link: 'g1', source: 'GitHub 今日趨勢', type: 'github' },
      { title: 'TIL', link: 't1', source: 'Simon Willison', type: 'blogs', pubDate: '2026-11-24T00:00:00Z' },
      { title: '1.0', link: 'v1', source: 'Codex', type: 'releases', pubDate: '2026-11-23T20:00:00Z' },
    ] },
    papers: { items: [{ title: 'P', link: 'p1', type: 'daily', rank: 1, upvotes: 3 }] },
    events: { items: [] },
  }, now);
  const links = (k) => s[k].flatMap((x) => x.items.map((i) => i.link));
  assert.deepEqual(links('news'), ['n1']);          // 深度文章不算新聞
  assert.deepEqual(links('official'), ['o1']);      // 研究部落格不算官方動態
  assert.deepEqual(links('research'), ['r1', 'e1']);
  assert.deepEqual(links('tutorials'), ['t1']);
  assert.deepEqual(links('tools'), ['g1']);
  assert.deepEqual(links('releases'), ['v1']);
  assert.deepEqual(links('papers'), ['p1']);
});

test('雷達：貼文帶標籤、已發過的連結不重複、沒新內容就不發', () => {
  const cat = CATEGORIES.find((c) => c.key === 'papers');
  const sections = [{ title: '論文', items: [{ title: 'A [x]', link: 'a' }, { title: 'B', link: 'b' }], max: 5 }];
  const cfg = { baseUrl: 'https://radar/', tags: { papers: ['T1', 'T2'] } };
  const now = new Date('2026-11-24T04:00:00Z');
  const post = buildCategoryPost(cat, sections, new Set(['a']), cfg, now);
  assert.equal(post.payload.thread_name, '📄 熱門論文｜11/24（二）');
  assert.deepEqual(post.payload.applied_tags, ['T1', 'T2']);
  assert.deepEqual(post.links, ['b']);
  assert.equal(post.payload.embeds[0].description, '• [B](b)');
  assert.equal(buildCategoryPost(cat, sections, new Set(['a', 'b']), cfg, now), null);
});

import { findDuplicate } from '../src/filter.js';

test('跨平台去重：同一段文字、節錄、不同內容、太短、時間差太多', () => {
  const t = '2026-11-24T01:00:00Z';
  const threads = [{ text: '推薦一個超好用的 AI 工具 Raycast，可以用快捷鍵叫出 ChatGPT 幫你翻譯和整理筆記 https://raycast.com', publishedAt: t }];
  const same = { text: '推薦一個超好用的AI工具 Raycast，可以用快捷鍵叫出ChatGPT幫你翻譯和整理筆記！\nhttps://raycast.com/?utm=fb', publishedAt: '2026-11-24T03:00:00Z' };
  const longer = { text: `${threads[0].text}\n\n補充：免費方案就夠用了，Pro 版多了 AI 功能。`, publishedAt: t };
  const other = { text: '今天來聊聊怎麼用 GitHub Actions 自動部署網站，免費又省事', publishedAt: t };
  const short = { text: '早安', publishedAt: t };
  const late = { ...same, publishedAt: '2026-11-30T01:00:00Z' };
  assert.ok(findDuplicate(same, threads));
  assert.ok(findDuplicate(longer, threads));
  assert.equal(findDuplicate(other, threads), null);
  assert.equal(findDuplicate(short, [{ text: '早安', publishedAt: t }]), null);
  assert.equal(findDuplicate(late, threads), null);
});

import { parseYoutubeFeed } from '../src/sources/youtube.js';

const YT = `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
<title>我的頻道</title>
<entry><id>yt:video:abc123DEF45</id><yt:videoId>abc123DEF45</yt:videoId><title>Claude Code 實測 &amp; 心得</title>
<link rel="alternate" href="https://www.youtube.com/watch?v=abc123DEF45"/><published>2026-11-20T10:00:00+00:00</published>
<media:group><media:title>x</media:title><media:description>第一行介紹
https://example.org/tool
第三行
第四行不會出現</media:description></media:group></entry>
<entry><id>yt:video:short000001</id><yt:videoId>short000001</yt:videoId><title>一分鐘小技巧</title>
<link rel="alternate" href="https://www.youtube.com/shorts/short000001"/><published>2026-11-21T10:00:00+00:00</published></entry>
</feed>`;

test('YouTube：解析影片、Shorts、Discord 內文只預覽影片', () => {
  const [v, s] = parseYoutubeFeed(YT);
  assert.equal(v.id, 'youtube:abc123DEF45');
  assert.equal(v.title, 'Claude Code 實測 & 心得');
  assert.equal(v.image, 'https://i.ytimg.com/vi/abc123DEF45/hqdefault.jpg');
  assert.equal(s.isShort, true);
  assert.equal(s.url, 'https://www.youtube.com/watch?v=short000001');
  const p = buildPayload(v, {}, { forumChannel: true, tags: { source: { youtube: 'YT' } } });
  assert.equal(p.thread_name, 'Claude Code 實測 & 心得');
  assert.equal(p.content, '第一行介紹\n<https://example.org/tool>\n第三行\n\n▶️ https://www.youtube.com/watch?v=abc123DEF45');
  assert.deepEqual(p.applied_tags, ['YT']);
  assert.equal(p.embeds, undefined);
  assert.equal(buildPayload(s, {}, { forumChannel: true }).thread_name, '🩳 一分鐘小技巧');
});

import { parseCodexResets, parseCodexScheduled, parseCodexWatch } from '../src/sources/codex.js';

test('Codex 重置：解析 API、一般／累積重置、tag 身分組、預設非論壇', () => {
  const items = parseCodexResets({ data: [
    { id: '1', reset_type: 'regular', announced_at: '2026-12-03T07:47:17.000Z', text: 'reset is done @everyone', source: { type: 'x_post', author: 'thsottiaux', url: 'https://x.com/t/1' } },
    { id: 'observed-2', reset_type: 'banked', announced_at: '2026-11-26T07:26:16.000Z', text: 'Banked', source: { type: 'observed' } },
    { id: '3' }, // 缺日期略過
  ] });
  assert.equal(items.length, 2);
  const [a, b] = items;
  assert.equal(a.id, 'codex:1');
  assert.equal(a.author, '@thsottiaux');
  assert.equal(b.url, 'https://codex-resets.com/');

  const p = buildPayload(a, { color: '#10A37F', mentionRoleId: '42' }, { username: 'Bot', forumChannel: false });
  assert.equal(p.embeds[0].title, '🔄 Codex 額度已重置');
  assert.equal(p.embeds[0].url, 'https://x.com/t/1');
  assert.equal(p.content, '<@&42>');
  assert.deepEqual(p.allowed_mentions, { parse: [], roles: ['42'] });
  assert.equal(p.thread_name, undefined);

  const q = buildPayload(b, {}, { forumChannel: true });
  assert.match(q.embeds[0].title, /Banked/);
  assert.equal(q.content, undefined);
  assert.deepEqual(q.allowed_mentions, { parse: [] });
  assert.equal(q.thread_name, '🏦 Codex 累積重置（Banked reset）已上線｜2026-11-26');
});

test('Codex 排程重置：讀 /status、時間換成台灣時間、過期不發', () => {
  const status = { data: { scheduled_reset: {
    id: '99', status: 'scheduled', reset_type: 'regular', announced_at: '2026-12-19T05:41:43.000Z',
    scheduled_for: '2026-12-20T00:00:00.000Z', text: 'Reset landing tomorrow by 4pm PST.',
    source: { type: 'x_post', author: 'thsottiaux', url: 'https://x.com/t/99' },
  } } };
  const before = new Date('2026-12-19T13:00:00Z');
  const [it] = parseCodexScheduled(status, before);
  assert.equal(it.id, 'codex:scheduled:99');
  assert.equal(it.resetType, 'scheduled');
  assert.equal(it.scheduledFor, '2026-12-20T00:00:00.000Z');

  const p = buildPayload(it, { mentionRoleId: '42' }, { forumChannel: false });
  assert.equal(p.embeds[0].title, '📅 Codex 重置已排程');
  assert.equal(p.embeds[0].fields[0].name, '⏰ 預計重置時間');
  assert.match(p.embeds[0].fields[0].value, /2026\/12\/20（日）08:00（台灣時間）/);
  assert.match(p.embeds[0].fields[0].value, /<t:1797724800:R>/);
  assert.equal(p.content, '<@&42>');

  // 預計時間已過、沒有預告、或狀態不是 scheduled 都不發
  assert.deepEqual(parseCodexScheduled(status, new Date('2026-12-20T00:00:01Z')), []);
  assert.deepEqual(parseCodexScheduled({ data: { scheduled_reset: null } }), []);
  assert.deepEqual(parseCodexScheduled({ data: { scheduled_reset: { ...status.data.scheduled_reset, status: 'landed' } } }, before), []);

  // 沒給時間：照發，註明尚未確定
  const [noTime] = parseCodexScheduled({ data: { scheduled_reset: { ...status.data.scheduled_reset, scheduled_for: null } } }, before);
  assert.match(buildPayload(noTime).embeds[0].fields[0].value, /尚未給出確切時間/);
});

test('Codex Reset Watch：解析 active_watch、台灣時間、升級再發、過期不發', () => {
  const watch = {
    level: 'elevated', reset_chance_percent: 60, forecast_window: 'next 24 hours',
    observed_at: '2026-12-19T05:00:00.000Z', expires_at: '2026-12-20T04:00:00.000Z', text: 'maybe soon',
    source: { type: 'x_post', author: 'thsottiaux', url: 'https://x.com/thsottiaux/status/123' },
  };
  const now = new Date('2026-12-19T13:00:00Z');
  const [a] = parseCodexWatch({ data: { active_watch: watch } }, now);
  assert.equal(a.id, 'codex:watch:123:elevated');
  assert.equal(a.chance, 60);

  const p = buildPayload(a, {}, { forumChannel: false });
  assert.equal(p.embeds[0].title, '👀 Codex Reset Watch：可能快要重置了');
  const f = Object.fromEntries(p.embeds[0].fields.map((x) => [x.name, x.value]));
  assert.equal(f['🎯 重置機率'], '60%');
  assert.match(f['⏰ 可能重置時間'], /2026\/12\/20（日）12:00 前（台灣時間）/);
  assert.match(f['⏰ 可能重置時間'], /官方說法：next 24 hours/);
  assert.match(p.embeds[0].description, /不代表一定會重置/);

  // 升到 strong：id 不同，會再發一次
  const [b] = parseCodexWatch({ data: { active_watch: { ...watch, level: 'strong', reset_chance_percent: null } } }, now);
  assert.equal(b.id, 'codex:watch:123:strong');
  assert.equal(b.chance, undefined);
  const q = buildPayload(b);
  assert.equal(q.embeds[0].title, '👀 Codex Reset Watch：很可能即將重置');
  assert.ok(!q.embeds[0].fields.some((x) => x.name === '🎯 重置機率'));

  // 過期、沒有 watch 都不發
  assert.deepEqual(parseCodexWatch({ data: { active_watch: watch } }, new Date('2026-12-20T04:00:01Z')), []);
  assert.deepEqual(parseCodexWatch({ data: { active_watch: null } }), []);
});

import { parseAgyResets, parseAgyWatch } from '../src/sources/agy.js';

test('Agy 重置：解析 RSS、已完成／排期已兌現、發到一般文字頻道', () => {
  const xml = `<rss><channel><title>x</title>
<item><title>Antigravity 已完成重置</title><link>https://agyreset.com/zh-hk/history/1</link><guid isPermaLink="false">tag:agyreset.com,2026:reset:1</guid><pubDate>Sat, 05 Dec 2026 22:05:13 GMT</pubDate><description>類型: 全局重置; 範圍: 全部套餐; 置信度: 99%</description><dc:creator>Varun Mohan</dc:creator><category>reset_completed</category><category>global</category></item>
<item><title>Antigravity 重置排期已兌現</title><link>https://agyreset.com/zh-hk/history/2</link><guid>tag:2</guid><pubDate>Mon, 23 Nov 2026 20:49:51 GMT</pubDate><description>d</description><category>reset_scheduled</category></item>
<item><title>沒日期</title><guid>tag:3</guid></item></channel></rss>`;
  const items = parseAgyResets(xml);
  assert.equal(items.length, 2);
  const [a, b] = items;
  assert.equal(a.id, 'agy:tag:agyreset.com,2026:reset:1');
  assert.equal(a.resetType, 'reset_completed');
  assert.equal(a.publishedAt, '2026-12-05T22:05:13.000Z');

  const p = buildPayload(a, { color: '#4285F4', mentionRoleId: '42' }, { forumChannel: false });
  assert.equal(p.embeds[0].title, '🔄 Antigravity 已完成重置');
  assert.equal(p.embeds[0].description, '類型: 全局重置\n範圍: 全部套餐\n置信度: 99%');
  assert.equal(p.embeds[0].footer.text, '資料來源：agyreset.com');
  assert.equal(p.content, '<@&42>');
  assert.equal(p.thread_name, undefined);

  assert.match(buildPayload(b, {}, {}).embeds[0].title, /^📅 /);
});

test('Agy 重置預警：解析 agyresets.com active_watch、台灣時間、升級再發、過期不發', () => {
  const watch = {
    level: 'elevated', reason: 'model_launch', reset_chance_percent: null,
    observed_at: '2026-12-18T17:44:19Z', expires_at: '2026-12-22T17:44:19Z', rule: 'r', track_record: 't',
    track_record_counts: { since: '2026-05-01T00:00:00Z', watches: 8, with_reset: 7, median_hours_to_reset: 29.1, only_watch_at: null },
    text: 'Gemini Helium is now available @everyone',
    source: { type: 'x_post', author: '_mohansolo', url: 'https://x.com/_mohansolo/status/2133981701261189459' },
  };
  const now = new Date('2026-12-19T13:00:00Z');
  const [a] = parseAgyWatch({ data: { active_watch: watch } }, now);
  assert.equal(a.id, 'agy:watch:2133981701261189459:elevated');
  assert.equal(a.source, 'agy');

  const p = buildPayload(a, { mentionRoleId: '7' }, { forumChannel: false });
  const e = p.embeds[0];
  assert.equal(e.title, '👀 Antigravity 重置預警：可能快要重置了');
  assert.equal(e.footer.text, '資料來源：agyresets.com');
  assert.match(e.description, /\[AGY Resets\]\(https:\/\/agyresets\.com\/zh-TW\)/);
  const f = Object.fromEntries(e.fields.map((x) => [x.name, x.value]));
  assert.equal(f['💡 原因'], '新模型上線，但發布貼文沒有宣布重置');
  assert.equal(f['📊 過去紀錄'], '自 2026 年 5 月以來，先前 8 次同類預警中有 7 次出現重置，從預警開始到重置的中位數約 29 小時');
  assert.match(f['⏰ 預警結束時間'], /2026\/12\/23（三）01:44（台灣時間）/);
  assert.deepEqual(p.allowed_mentions, { parse: [], roles: ['7'] });

  const [b] = parseAgyWatch({ data: { active_watch: { ...watch, level: 'strong', track_record_counts: { watches: 0 } } } }, now);
  assert.equal(b.id, 'agy:watch:2133981701261189459:strong');
  const q = buildPayload(b);
  assert.equal(q.embeds[0].title, '👀 Antigravity 重置預警：很可能即將重置');
  assert.ok(!q.embeds[0].fields.some((x) => x.name === '📊 過去紀錄'));

  assert.deepEqual(parseAgyWatch({ data: { active_watch: watch } }, new Date('2026-12-22T17:44:20Z')), []);
  assert.deepEqual(parseAgyWatch({ data: { active_watch: null } }), []);
});
