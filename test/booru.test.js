// Booru batch download, URL resolver, rating normalization, queue and SSRF protection tests.
import assert from 'node:assert/strict';
import {
  BOORU_SITES, BOORU_DEFAULT_SITE, BOORU_MAX_LIMIT, isSafeBooruRating, normalizeBooruRating,
  parseBooruPosts, parseBooruUrl, cleanBooruPackLabel, authHeaderForSite,
  resolveImageUrl, lookupBooruMd5, createDownloadJob, restoreJobs, runDownloadJob, BooruQueue,
} from '../src/shared/booru.js';
import { isPublicHttpUrl, isPrivateIp } from '../src/main/safe-fetch.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (e) { console.error('  ✗', name); throw e; }
}
const MD5 = '0123456789abcdef0123456789abcdef';
const post = (over = {}) => ({ id: 1, rating: 's', file_url: 'https://static1.e621.net/data/01/23/a.jpg', md5: MD5, tags: 'sky clouds', ...over });

console.log('Booru downloads & SSRF safety');

await test('all major booru sites supported including e621, gelbooru, danbooru, rule34', () => {
  const ids = BOORU_SITES.map((s) => s.id);
  for (const want of ['e621', 'gelbooru', 'danbooru', 'rule34', 'safebooru', 'e926', 'yandere', 'konachan']) {
    assert.ok(ids.includes(want), `missing ${want}`);
  }
  assert.equal(BOORU_DEFAULT_SITE, 'e621');
  assert.equal(BOORU_MAX_LIMIT, 1000);
});

await test('per-site rating normalization distinguishes sfw / nsfw / nsfl', () => {
  assert.ok(isSafeBooruRating('safebooru', 'general') && isSafeBooruRating('gelbooru', 'general'));
  assert.ok(isSafeBooruRating('danbooru', 'g') && !isSafeBooruRating('danbooru', 's'));
  assert.ok(isSafeBooruRating('e621', 's') && !isSafeBooruRating('e621', 'e'));
  assert.equal(normalizeBooruRating('e621', 's', ['forest']), 'sfw');
  assert.equal(normalizeBooruRating('e621', 'e', ['forest']), 'nsfw');
  assert.equal(normalizeBooruRating('e621', 'q', ['forest']), 'nsfw');
  assert.equal(normalizeBooruRating('danbooru', 's', ['forest']), 'nsfw');
  assert.equal(normalizeBooruRating('e621', 'e', ['gore']), 'nsfl');
});

await test('parses nested tags, arrays, video extensions and sources', () => {
  const [p] = parseBooruPosts('e621', {
    posts: [{
      id: 5, rating: 'e',
      file: { url: 'https://static1.e621.net/a.webm', md5: MD5, ext: 'webm' },
      tags: { general: ['forest'], species: ['wolf'], meta: ['animated', 'highres'] },
      sources: ['https://example.com/src'],
    }],
  });
  assert.equal(p.rating, 'nsfw');
  assert.ok(p.isVideo && p.tags.includes('wolf') && p.tags.includes('meta:highres') && p.tags.includes('meta:animated'));
  assert.equal(p.source, 'https://example.com/src');
  assert.equal(parseBooruPosts('danbooru', { id: 7, rating: 'g', tag_string_general: 'river', large_file_url: 'https://x.test/1.png' })[0].tags[0], 'river');
  assert.deepEqual(parseBooruPosts('unknown', [post()]), []);
});

await test('URL parsing recognizes all supported booru hosts, post IDs, search tags and MD5', () => {
  assert.deepEqual([parseBooruUrl('https://e621.net/posts/77?q=x').site, parseBooruUrl('https://e621.net/posts/77?q=x').postId], ['e621', '77']);
  assert.deepEqual([parseBooruUrl('https://gelbooru.com/index.php?page=post&s=view&id=42').site, parseBooruUrl('https://gelbooru.com/index.php?page=post&s=view&id=42').postId], ['gelbooru', '42']);
  assert.equal(parseBooruUrl('https://danbooru.donmai.us/posts/9').site, 'danbooru');
  assert.equal(parseBooruUrl('https://rule34.xxx/index.php?page=post&s=view&id=123').site, 'rule34');
  assert.equal(parseBooruUrl('https://safebooru.org.evil.test/index.php?id=1').site, null);
  assert.equal(parseBooruUrl('javascript:alert(1)'), null);
  assert.equal(parseBooruUrl(`https://pics.test/${MD5}.jpg`).md5, MD5);
  assert.equal(cleanBooruPackLabel('https://e621.net/posts?tags=seraziel+-male'), 'seraziel');
  assert.equal(cleanBooruPackLabel('wolf forest -monochrome rating:s order:score'), 'wolf forest');
});

await test('resolveImageUrl resolves booru posts and direct URLs cleanly', async () => {
  const api = (answer) => async () => answer;
  const r = await resolveImageUrl(api(null), 'https://pics.test/cat.jpg');
  assert.deepEqual([r.imageUrl, r.post], ['https://pics.test/cat.jpg', null]);
  const e6link = 'https://e621.net/posts/1';
  const r2 = await resolveImageUrl(api({ post: post({ rating: 'e' }) }), e6link);
  assert.equal(r2.imageUrl, post().file_url);
  assert.equal(r2.post.rating, 'nsfw');
  // Direct image link on a booru host falls back to downloading the image directly even if API returns null
  const r3 = await resolveImageUrl(api(null), 'https://img3.gelbooru.com/images/aa/x.jpg');
  assert.equal(r3.imageUrl, 'https://img3.gelbooru.com/images/aa/x.jpg');
  await assert.rejects(resolveImageUrl(api(null), 'not a url'), /link/);
});

await test('MD5 lookup verifies returned hash matches', async () => {
  assert.equal(await lookupBooruMd5(async () => [post({ md5: 'f'.repeat(32) })], MD5), null);
  assert.equal((await lookupBooruMd5(async () => [post()], MD5, 'e621')).site, 'e621');
  assert.equal(await lookupBooruMd5(async () => { throw new Error('should not query'); }, 'badhash'), null);
});

const fakeIo = (pages, extra = {}) => {
  const got = [];
  return {
    got, stale: () => false, fetchJson: async (u) => pages[(/(?:page|pid)=(\d+)/.exec(u) || [])[1] ?? 1] ?? [],
    fetchBytes: async (u) => Buffer.from(u), knownMd5: () => new Set(), packFor: (j) => j.packId, save: () => {}, saveJobs: () => {}, emit: () => {},
    add: async (b, meta) => { got.push({ url: String(b), ...meta }); return { status: 'added', item: { md5: String(b) } }; }, ...extra,
  };
};

await test('queue respects ratingFilter: any / sfw / nsfw and tag exclusions', async () => {
  const page = [
    post({ id: 1, rating: 's', md5: '1'.repeat(32), file_url: 'https://x.test/1.jpg' }),
    post({ id: 2, rating: 'e', md5: '2'.repeat(32), file_url: 'https://x.test/2.jpg' }),
    post({ id: 3, rating: 'e', tags: 'sky dark', md5: '3'.repeat(32), file_url: 'https://x.test/3.jpg' }),
  ];
  // any -> downloads both sfw and nsfw, still excludes -dark
  const ioAny = fakeIo({ 1: page });
  const jAny = createDownloadJob('j1', { site: 'e621', tags: 'sky -dark', ratingFilter: 'any', limit: 50 });
  await runDownloadJob(jAny, ioAny);
  assert.deepEqual(ioAny.got.map((x) => [x.url, x.sidecar.rating]), [
    ['https://x.test/1.jpg', 'sfw'],
    ['https://x.test/2.jpg', 'nsfw'],
  ]);
  // nsfw -> downloads only explicit
  const ioNsfw = fakeIo({ 1: page });
  const jNsfw = createDownloadJob('j2', { site: 'e621', tags: 'sky -dark', ratingFilter: 'nsfw', limit: 50 });
  await runDownloadJob(jNsfw, ioNsfw);
  assert.deepEqual(ioNsfw.got.map((x) => x.url), ['https://x.test/2.jpg']);
  // sfw -> downloads only safe
  const ioSfw = fakeIo({ 1: page });
  const jSfw = createDownloadJob('j3', { site: 'e621', tags: 'sky -dark', ratingFilter: 'sfw', limit: 50 });
  await runDownloadJob(jSfw, ioSfw);
  assert.deepEqual(ioSfw.got.map((x) => x.url), ['https://x.test/1.jpg']);
});

await test('createDownloadJob parses search URLs, preserves rating tags and credentials never hit disk', () => {
  const j = createDownloadJob('j', { tags: 'https://e621.net/posts?tags=seraziel+-male', limit: 5000 });
  assert.deepEqual([j.site, j.tags, j.excludeTags, j.limit], ['e621', 'seraziel', 'male', 1000]);
  assert.ok(authHeaderForSite('e621', { login: 'u', apiKey: 'k' }).startsWith('Basic '));
  const restored = restoreJobs([{ id: 'a', kind: 'download', site: 'rule34', tags: 'x', status: 'queued', ratingFilter: 'nsfw', credentials: { apiKey: 'secret' } }]);
  assert.equal(restored[0].status, 'paused');
  assert.equal(restored[0].ratingFilter, 'nsfw');
  assert.ok(!('credentials' in restored[0]));
});

await test('queue runs one job at a time, pauses, resumes and closes cleanly on profile switch', async () => {
  let stored = null; const events = [];
  let release; const gate = new Promise((r) => { release = r; });
  const io = fakeIo({ 1: [post()] }, { fetchBytes: async (u) => { await gate; return Buffer.from(u); }, item: () => null, storeJobs: (j) => { stored = j; }, onChange: (m) => { if (m.event) events.push(m.event.type); } });
  const q = new BooruQueue(io);
  const a = q.addDownload({ site: 'e621', tags: 'sky', limit: 1 }), b = q.addDownload({ site: 'e621', tags: 'sea', limit: 1 });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(q.state().jobs.map((j) => j.status), ['running', 'queued']);
  assert.ok(q.pause(b.id));
  release();
  await new Promise((r) => setTimeout(r, 800));
  assert.deepEqual(q.state().jobs.map((j) => j.status), ['done', 'paused']);
  assert.deepEqual(events, ['item_added', 'job_done']);
  assert.equal(stored.length, 2);
  assert.equal(q.find(a.id).downloaded, 1);
  q.close();
  assert.equal(q.find(b.id).status, 'paused');
});

await test('SSRF protection blocks localhost and private/LAN addresses', () => {
  for (const u of ['http://localhost/x', 'http://127.0.0.1/', 'http://[::1]/', 'http://10.1.2.3/', 'http://192.168.0.1/', 'http://172.20.0.1/', 'http://169.254.169.254/', 'http://100.100.1.1/', 'http://router.lan/', 'http://router/', 'http://0x7f.1/', 'file:///etc/passwd', 'ftp://x.test/', 'not a link']) assert.equal(isPublicHttpUrl(u), false, u);
  for (const u of ['https://example.com/a.jpg', 'http://8.8.8.8/', 'https://[2606:4700::1111]/']) assert.equal(isPublicHttpUrl(u), true, u);
  assert.ok(isPrivateIp('::ffff:127.0.0.1') && !isPrivateIp('1.1.1.1'));
});

console.log(`\nВсе тесты пройдены: ${passed}`);
