// Загрузка картинок с арт-сайтов: берём только то, что сам сайт пометил безопасным. Сеть не нужна - ответы подставные.
import assert from 'node:assert/strict';
import {
  BOORU_SITES, isSafeBooruRating, isRefusedHost, parseBooruPosts, parseBooruUrl, cleanBooruPackLabel,
  resolveImageUrl, lookupBooruMd5, createDownloadJob, restoreJobs, runDownloadJob, BooruQueue,
} from '../src/shared/booru.js';
import { isPublicHttpUrl, isPrivateIp } from '../src/main/safe-fetch.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); } catch (e) { console.error('  ✗', name); throw e; }
}
const MD5 = '0123456789abcdef0123456789abcdef';
const post = (over = {}) => ({ id: 1, rating: 'general', file_url: 'https://safebooru.org/images/1/a.jpg', md5: MD5, tags: 'sky clouds', ...over });

console.log('Загрузка с арт-сайтов');

await test('рейтинг понимается отдельно для каждого сайта, неизвестный - значит нельзя', () => {
  assert.ok(isSafeBooruRating('safebooru', 'general') && isSafeBooruRating('safebooru', 'Safe'));
  assert.ok(isSafeBooruRating('danbooru', 'g') && !isSafeBooruRating('danbooru', 's'), '«s» на Danbooru - не безопасный');
  assert.ok(isSafeBooruRating('e926', 's') && !isSafeBooruRating('e926', 'g'));
  for (const { id } of BOORU_SITES) {
    for (const r of ['q', 'e', 'questionable', 'explicit', 'sensitive', '', null, undefined, 0, {}, 'any', 'constructor']) assert.equal(isSafeBooruRating(id, r), false, `${id} ${r}`);
  }
  assert.equal(isSafeBooruRating('constructor', 'g'), false);
});

await test('пост без рейтинга или с сомнительными тегами помечается непригодным', () => {
  assert.equal(parseBooruPosts('safebooru', [post()])[0].safe, true);
  for (const bad of [{ rating: undefined }, { rating: 'questionable' }, { tags: 'sky nsfw' }, { tags: 'sky nude' }]) {
    assert.equal(parseBooruPosts('safebooru', [post(bad)])[0].safe, false, JSON.stringify(bad));
  }
  // плохой тег после ста обычных тоже виден
  assert.equal(parseBooruPosts('safebooru', [post({ tags: Array.from({ length: 100 }, (_, i) => 'tag' + i).join(' ') + ' explicit' })])[0].safe, false);
  assert.deepEqual(parseBooruPosts('unknown', [post()]), []);
});

await test('разные форматы ответа: вложенные теги, список, один пост', () => {
  const [p] = parseBooruPosts('e926', { posts: [{ id: 5, rating: 's', file: { url: 'https://static1.e926.net/a.webm', md5: MD5, ext: 'webm' }, tags: { general: ['forest'], species: ['wolf'], meta: ['animated', 'highres'] }, sources: ['https://example.com/src'] }] });
  assert.ok(p.safe && p.isVideo && p.tags.includes('wolf') && p.tags.includes('meta:highres') && p.tags.includes('meta:animated'));
  assert.equal(p.source, 'https://example.com/src');
  assert.equal(parseBooruPosts('danbooru', { id: 7, rating: 'g', tag_string_general: 'river', large_file_url: 'https://x.test/1.png' })[0].tags[0], 'river');
  assert.deepEqual(parseBooruPosts('safebooru', null), []);
});

await test('ссылки: узнаются только точные адреса сайтов', () => {
  assert.deepEqual([parseBooruUrl('https://safebooru.org/index.php?page=post&s=view&id=42').site, parseBooruUrl('https://safebooru.org/index.php?page=post&s=view&id=42').postId], ['safebooru', '42']);
  assert.equal(parseBooruUrl('https://e926.net/posts/77?q=x').postId, '77');
  assert.equal(parseBooruUrl('https://safebooru.donmai.us/posts/9').site, 'danbooru');
  assert.equal(parseBooruUrl('https://safebooru.org.evil.test/index.php?id=1').site, null);
  assert.equal(parseBooruUrl('javascript:alert(1)'), null);
  assert.equal(parseBooruUrl(`https://pics.test/${MD5}.jpg`).md5, MD5);
  for (const h of ['gelbooru.com', 'img3.gelbooru.com', 'e621.net', 'static1.e621.net', 'danbooru.donmai.us', 'cdn.donmai.us', 'api.rule34.xxx', 'yande.re', 'konachan.com']) assert.ok(isRefusedHost(h), h);
  for (const h of ['safebooru.org', 'e926.net', 'static1.e926.net', 'safebooru.donmai.us', 'konachan.net', 'example.com']) assert.ok(!isRefusedHost(h), h);
  assert.equal(cleanBooruPackLabel('wolf forest -monochrome rating:g order:score'), 'wolf forest');
  assert.equal(cleanBooruPackLabel('https://safebooru.org/index.php?page=post&s=list&tags=sunset+-dark'), 'sunset');
});

await test('добавить по ссылке: обычная картинка - без лишних запросов, пост - только безопасный', async () => {
  const asked = [];
  const api = (answer) => async (u) => { asked.push(u); return answer; };
  const r = await resolveImageUrl(api(null), 'https://pics.test/cat.jpg');
  assert.deepEqual([r.imageUrl, r.post, asked.length], ['https://pics.test/cat.jpg', null, 0]);
  await assert.rejects(resolveImageUrl(api(null), 'https://img3.gelbooru.com/images/aa/x.jpg'), /not supported/);
  const link = 'https://safebooru.org/index.php?page=post&s=view&id=1';
  assert.equal((await resolveImageUrl(api([post()]), link)).imageUrl, post().file_url);
  await assert.rejects(resolveImageUrl(api([post({ rating: 'questionable' })]), link), /not rated safe/);
  await assert.rejects(resolveImageUrl(api([post({ rating: undefined })]), link), /not rated safe/);
  await assert.rejects(resolveImageUrl(api(null), link), /not rated safe/);
  // прямая ссылка на файл поддерживаемого сайта без номера поста: рейтинг узнать нельзя
  await assert.rejects(resolveImageUrl(api(null), 'https://safebooru.org/images/1/a.jpg'), /not rated safe/);
  await assert.rejects(resolveImageUrl(api(null), 'просто текст'), /link/);
});

await test('поиск по MD5 верит только совпавшему хешу', async () => {
  assert.equal(await lookupBooruMd5(async () => [post({ md5: 'f'.repeat(32) })], MD5), null);
  assert.equal((await lookupBooruMd5(async () => [post()], MD5)).site, 'safebooru');
  assert.equal(await lookupBooruMd5(async () => { throw new Error('не должно спрашивать'); }, 'не хеш'), null);
});

const fakeIo = (pages, extra = {}) => {
  const got = [];
  return {
    got, stale: () => false, fetchJson: async (u) => pages[(/(?:page|pid)=(\d+)&?$/.exec(u) || [])[1] ?? 0] ?? [],
    fetchBytes: async (u) => Buffer.from(u), knownMd5: () => new Set(), packFor: (j) => j.packId, save: () => {}, saveJobs: () => {}, emit: () => {},
    add: async (b, meta) => { got.push({ url: String(b), ...meta }); return { status: 'added', item: { md5: String(b) } }; }, ...extra,
  };
};

await test('очередь скачивает только безопасное, как бы ни был записан старый job', async () => {
  const page = [
    post({ id: 1 }),
    post({ id: 2, rating: 'explicit', md5: 'a'.repeat(32), file_url: 'https://x.test/2.jpg' }),
    post({ id: 3, rating: undefined, md5: 'b'.repeat(32), file_url: 'https://x.test/3.jpg' }),
    post({ id: 4, tags: 'sky dark', md5: 'c'.repeat(32), file_url: 'https://x.test/4.jpg' }),
    post({ id: 5, md5: 'd'.repeat(32), file_url: 'https://x.test/5.svg' }),
  ];
  const io = fakeIo({ 0: page });
  const job = { ...createDownloadJob('j', { tags: 'sky -dark', limit: 50 }), ratingFilter: 'nsfw' };
  await runDownloadJob(job, io);
  assert.deepEqual(io.got.map((x) => x.url), ['https://safebooru.org/images/1/a.jpg']);
  assert.deepEqual([job.status, job.downloaded, job.skippedFilter], ['done', 1, 4]);
  assert.equal(io.got[0].sidecar.rating, 'sfw');
});

await test('запрос: рейтинг из тегов выбрасывается, чужие сайты не принимаются', () => {
  const j = createDownloadJob('j', { tags: 'sky rating:explicit -rating:safe -dark', limit: 9999, site: 'safebooru' });
  assert.deepEqual([j.tags, j.excludeTags, j.limit], ['sky', 'dark', 500]);
  for (const site of ['rule34', 'e621', 'gelbooru', '__proto__']) assert.throws(() => createDownloadJob('j', { tags: 'sky', site }), /not supported/);
  assert.throws(() => createDownloadJob('j', { tags: 'https://gelbooru.com/index.php?tags=sky' }), /not supported/);
  assert.throws(() => createDownloadJob('j', { tags: 'rating:explicit' }), /at least one/);
});

await test('сохранённая очередь: незаконченное - на паузе, убранные сайты не запускаются', async () => {
  const jobs = restoreJobs([
    { id: 'a', kind: 'download', site: 'rule34', tags: 'x', status: 'queued', ratingFilter: 'nsfw' },
    { id: 'b', kind: 'download', site: 'safebooru', tags: 'sky', status: 'running', _req: 'pause' }, null, 5, { kind: 'tag' },
  ]);
  assert.deepEqual(jobs.map((j) => j.status), ['error', 'paused']);
  assert.ok(!('ratingFilter' in jobs[0]) && !('_req' in jobs[1]));
  const q = new BooruQueue({ ...fakeIo({}), storeJobs: () => {} }, jobs);
  assert.equal(q.resume('a'), false);
  const old = { id: 'z', kind: 'download', site: 'gelbooru', tags: 'x', limit: 5, page: 1, downloaded: 0 };
  await runDownloadJob(old, fakeIo({ 0: [post()] }));
  assert.equal(old.status, 'error');
});

await test('очередь: по одному, пауза, продолжение, смена профиля', async () => {
  let stored = null; const events = [];
  let release; const gate = new Promise((r) => { release = r; });
  const io = fakeIo({ 0: [post()] }, { fetchBytes: async (u) => { await gate; return Buffer.from(u); }, item: () => null, storeJobs: (j) => { stored = j; }, onChange: (m) => { if (m.event) events.push(m.event.type); } });
  const q = new BooruQueue(io);
  const a = q.addDownload({ tags: 'sky', limit: 1 }), b = q.addDownload({ tags: 'sea', limit: 1 });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(q.state().jobs.map((j) => j.status), ['running', 'queued']);
  assert.ok(q.pause(b.id));
  release();
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(q.state().jobs.map((j) => j.status), ['done', 'paused']);
  assert.deepEqual(events, ['item_added', 'job_done']);
  assert.equal(stored.length, 2);
  assert.equal(q.find(a.id).downloaded, 1);
  q.close();
  assert.equal(q.find(b.id).status, 'paused');
});

await test('адреса: в домашнюю сеть и на свой же компьютер не ходим', () => {
  for (const u of ['http://localhost/x', 'http://127.0.0.1/', 'http://[::1]/', 'http://10.1.2.3/', 'http://192.168.0.1/', 'http://172.20.0.1/', 'http://169.254.169.254/', 'http://100.100.1.1/', 'http://router.lan/', 'http://router/', 'http://0x7f.1/', 'file:///etc/passwd', 'ftp://x.test/', 'не ссылка']) assert.equal(isPublicHttpUrl(u), false, u);
  for (const u of ['https://example.com/a.jpg', 'http://8.8.8.8/', 'https://[2606:4700::1111]/']) assert.equal(isPublicHttpUrl(u), true, u);
  assert.ok(isPrivateIp('::ffff:127.0.0.1') && !isPrivateIp('1.1.1.1'));
});

console.log(`\nВсе тесты пройдены: ${passed}`);
