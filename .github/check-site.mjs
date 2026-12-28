import { argv } from 'node:process';
import { pathToFileURL } from 'node:url';

const languages = ['en', 'cs', 'de', 'es', 'it'];
const texts = ['about', 'privacy', 'terms', 'delete-account'];
const readJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const readable = languages.flatMap((language) => texts.map((page) => (language === 'en' ? page : `${language}/${page}`)));

export async function checkSite(origin, { address = origin, server = true, staging = false, version } = {}) {
  const faults = [];
  const must = (good, text) => good || faults.push(text);
  const get = async (path) => {
    const response = await fetch(`${origin}/${path}`, { redirect: 'manual', signal: AbortSignal.timeout(20000) });
    return { status: response.status, type: response.headers.get('content-type') ?? '', header: (name) => response.headers.get(name) ?? '', text: await response.text() };
  };
  const page = async (path, status, listed) => {
    const answer = await get(path);
    const one = (pattern) => pattern.exec(answer.text)?.[1] ?? '';
    const name = `/${path}`;
    must(answer.status === status, `${name}: the status is ${answer.status}, not ${status}`);
    must(answer.type.startsWith('text/html'), `${name}: the type is ${answer.type}`);
    must(one(/<title>(.+?)<\/title>/).length > 10, `${name}: the title is missing`);
    must(answer.text.includes('<meta charset') && answer.text.indexOf('<meta charset') < 1000, `${name}: the character set comes too late`);
    must(/<html lang="\w\w">/.test(answer.text), `${name}: the language is missing`);
    const hidden = /<meta name="robots" content="noindex/.test(answer.text) || answer.header('x-robots-tag').includes('noindex');
    must(hidden === (staging || !listed), `${name}: ${hidden ? 'the page is hidden from search engines' : 'a search engine can list the page'}`);
    if (!listed) return answer;
    const length = one(/<meta name="description" content="(.+?)"/).length;
    must(length >= 80 && length <= 165, `${name}: the description has ${length} characters`);
    must(one(/<link rel="canonical" href="(.+?)"/) === `${address}/${path}`, `${name}: the address in the page is wrong`);
    must(one(/<meta property="og:image" content="(.+?)"/) === `${address}/assets/extra/share.jpg`, `${name}: the shared picture is missing`);
    return answer;
  };

  const start = await page('', 200, true);
  let program = '';
  for (const file of [...start.text.matchAll(/(?:src|href)="([^"]+\.(?:js|css|webmanifest|png|woff2))"/g)].map((match) => match[1])) {
    const answer = await fetch(new URL(file, `${origin}/`), { signal: AbortSignal.timeout(20000) });
    must(answer.status === 200, `${file}: the status is ${answer.status}`);
    if (file.endsWith('.js')) program += await answer.text();
  }
  must(!version || program.includes(version), `/: the program in the page is not of the version ${version}`);
  must(program.length < 670_000, `/: the program in the page has ${program.length} characters, so the start is slow`);
  await Promise.all([
    ...readable.map(async (path) => {
      const { text } = await page(path, 200, true);
      must(text.split('<h1').length === 2, `/${path}: the page needs one main heading`);
      must(text.split('rel="alternate"').length === languages.length + 2, `/${path}: a link to a language is missing`);
      const data = /<script type="application\/ld\+json">(.+?)<\/script>/.exec(text)?.[1];
      must(!path.endsWith('about') || readJson(data)?.['@graph']?.length === 2, `/${path}: the data for machines are missing`);
    }),
    page('village', 200, false),
    page('no-such-page', 404, false),
  ]);
  const robots = await get('robots.txt');
  must(robots.status === 200 && robots.type.startsWith('text/plain') && robots.text.includes(`Sitemap: ${address}/sitemap.xml`), '/robots.txt: the way to the site map is missing');
  const map = await get('sitemap.xml');
  const listed = [...map.text.matchAll(/<loc>(.+?)<\/loc>/g)].map((match) => match[1]);
  must(listed.join() === [`${address}/`, ...texts.flatMap((name) => readable.filter((path) => path.endsWith(name)).map((path) => `${address}/${path}`))].join(), '/sitemap.xml: the list of the pages is wrong');
  must((await get('llms.txt')).text.startsWith('# WeKings'), '/llms.txt is missing');
  const manifest = await get('site.webmanifest');
  must(manifest.status === 200 && readJson(manifest.text)?.icons?.length === 2, '/site.webmanifest is wrong');
  const share = await get('assets/extra/share.jpg');
  must(share.status === 200 && share.type === 'image/jpeg', `/assets/extra/share.jpg: the status is ${share.status}, the type is ${share.type}`);
  if (server) {
    const answer = await get('api/health');
    const health = readJson(answer.text);
    must(answer.status === 200 && health?.apiVersion > 0, `/api/health: the server of the game does not answer (status ${answer.status}, type ${answer.type || 'unknown'})`);
    must(!health || !version || health.version === version, `/api/health: the version is ${health?.version}, not ${version}`);
    must(!health || health.staging === staging, `/api/health: the world is ${staging ? 'not ' : ''}a test world`);
    must((await get('api/state')).status === 401, '/api/state: a stranger gets no 401');
    must(start.header('content-security-policy').includes("default-src 'self'"), '/: the content security policy is missing');
    must(start.header('x-content-type-options') === 'nosniff', '/: the header nosniff is missing');
  }
  return faults;
}

if (import.meta.url === pathToFileURL(argv[1]).href) {
  const [origin, ...options] = argv.slice(2);
  if (!origin) throw new Error('Use: node scripts/check-site.mjs <address> [--pages] [--staging] [--version <version>] [--address <address in the pages>]');
  const valueOf = (name) => (options.includes(name) ? options[options.indexOf(name) + 1] : undefined);
  const settings = { server: !options.includes('--pages'), staging: options.includes('--staging'), version: valueOf('--version'), address: valueOf('--address') };
  const faults = await checkSite(origin.replace(/\/$/, ''), settings).catch((error) => [`The address does not answer: ${error.cause?.message ?? error.message}`]);
  for (const fault of faults) console.error(fault);
  console.log(faults.length ? `${origin} has ${faults.length} ${faults.length === 1 ? 'fault' : 'faults'}.` : `${origin} is good.`);
  process.exitCode = faults.length ? 1 : 0;
}
