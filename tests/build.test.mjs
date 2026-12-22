/* Tests for the build: the Cloudflare (--deploy) build must be clean, safe and hidden from search engines before
   launch, and a launch build must refuse to run until every launch detail is real. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/* Builds run as if on a computer, not inside a Cloudflare build or its local server, unless a test says otherwise. */
const ENV = { ...process.env, WORKERS_CI_BRANCH: '', WRANGLER_COMMAND: '' };

/* A throwaway copy of the project (inside an extra folder), so a test can change site.json or wrangler.jsonc,
   or point --out somewhere dangerous, without touching the real files. */
function project({ site = {}, formFrom, allowedSenders } = {}) {
  const outer = mkdtempSync(join(tmpdir(), 'cjo-project-'));
  const dir = join(outer, 'project');
  mkdirSync(dir);
  for (const p of ['build.mjs', 'wrangler.jsonc', 'src', 'public']) cpSync(join(ROOT, p), join(dir, p), { recursive: true });
  const sitePath = join(dir, 'src', 'site.json');
  writeFileSync(sitePath, JSON.stringify({ ...JSON.parse(readFileSync(sitePath, 'utf8')), ...site }, null, 2));
  if (formFrom !== undefined) {
    /* The email binding's allowed sender follows FORM_FROM unless a test sets it (null removes it). */
    const senders = allowedSenders === undefined ? [formFrom] : allowedSenders;
    const w = join(dir, 'wrangler.jsonc');
    let text = readFileSync(w, 'utf8').replace(/("FORM_FROM"\s*:\s*)"[^"]*"/, `$1"${formFrom}"`);
    text = senders === null
      ? text.replace(/,\s*"allowed_sender_addresses"\s*:\s*\[[^\]]*\]/, '')
      : text.replace(/("allowed_sender_addresses"\s*:\s*)\[[^\]]*\]/, `$1${JSON.stringify(senders)}`);
    writeFileSync(w, text);
  }
  const run = (args, env = {}) => {
    try {
      const log = execFileSync(process.execPath, [join(dir, 'build.mjs'), ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...ENV, ...env } });
      return { ok: true, log };
    } catch (err) {
      return { ok: false, log: `${err.stdout || ''}${err.stderr || ''}` };
    }
  };
  return { dir, outer, run, read: (f) => readFileSync(join(dir, 'dist', f), 'utf8'), cleanup: () => rmSync(outer, { recursive: true, force: true }) };
}

/* The site as it stands before launch. Tests use this, not the real src/site.json, so they still pass after launch. */
const PRELAUNCH = { live: false, forms: 'preview', baseUrl: '' };

const LAUNCH = {
  ein: '00-0000000',
  email: 'hello@example.org',
  mailingAddress: 'PO Box 1, Georgetown, TX 78627',
  baseUrl: 'https://example.org',
  turnstileSiteKey: '0x4AAAAAAAexample',
  forms: 'live',
  live: true,
};

test('the review build is unchanged: .html links, no host files', () => {
  const p = project({ site: PRELAUNCH });
  try {
    const r = p.run(['--out', 'dist']);
    assert.ok(r.ok, r.log);
    assert.match(r.log, /\(review\)/);
    assert.match(p.read('index.html'), /href="give\.html"/);
    assert.match(p.read('index.html'), /href="\.\.\/index\.html">Launch plan/);
    assert.equal(existsSync(join(p.dir, 'dist', '_headers')), false);
    assert.equal(existsSync(join(p.dir, 'dist', 'robots.txt')), false);
  } finally { p.cleanup(); }
});

/* The not-found page is shown at any address, so every link starts from the site root, except the skip link,
   which must stay on the page (a <base> element would send it to the home page). */
function assertNotFoundLinks(notFound) {
  assert.doesNotMatch(notFound, /<base\b/);
  assert.match(notFound, /href="\/give"/);
  assert.match(notFound, /href="\/css\/site\.css"/);
  assert.match(notFound, /src="\/js\/site\.js"/);
  assert.match(notFound, /class="skip-link" href="#main"/);
  assert.doesNotMatch(notFound, /\s(?:href|src|action)="(?![/#]|https?:|mailto:)/, 'the not-found page still has a relative link');
}

test('the deploy build before launch: clean links, security headers, kept out of search', () => {
  const p = project({ site: PRELAUNCH });
  try {
    const r = p.run(['--deploy', '--out', 'dist']);
    assert.ok(r.ok, r.log);
    const b = { log: r.log, out: join(p.dir, 'dist'), page: p.read };
    assert.match(b.log, /\(review, for Cloudflare\)/);
    assert.match(b.log, /Still to add before launch: Domain to add/);
    for (const file of readdirSync(b.out).filter((f) => f.endsWith('.html'))) {
      const html = b.page(file);
      assert.doesNotMatch(html, /\s(?:href|action)="[\w-]+\.html/, `${file} still links to a .html address`);
      assert.doesNotMatch(html, /\.\.\/index\.html/, `${file} links to the shared draft's launch plan`);
      assert.match(html, /<meta name="robots" content="noindex">/, `${file} is not marked noindex`);
    }
    const home = b.page('index.html');
    assert.match(home, /href="give"/);
    assert.match(home, /href="contact\?topic=volunteer#message"/);
    assert.match(b.page('give.html'), /href="\.\/"/);
    assertNotFoundLinks(b.page('404.html'));
    assert.match(b.page('thanks.html'), /<meta name="robots" content="noindex">/);
    /* Crawlers must be let in, or they never see the noindex and could still list a linked address. */
    const robots = readFileSync(join(b.out, 'robots.txt'), 'utf8');
    assert.match(robots, /^User-agent: \*\nAllow: \/$/m);
    assert.doesNotMatch(robots, /Disallow: \//);

    const headers = readFileSync(join(b.out, '_headers'), 'utf8');
    assert.match(headers, /^\/\*\n  Content-Security-Policy: default-src 'self';/);
    assert.match(headers, /X-Robots-Tag: noindex/);
    assert.match(headers, /frame-ancestors 'none'/);
    assert.match(headers, /frame-src https:\/\/challenges\.cloudflare\.com https:\/\/\*\.challenges\.cloudflare\.com/);
    const inline = home.match(/<script>([\s\S]*?)<\/script>/)[1];
    const hash = createHash('sha256').update(inline, 'utf8').digest('base64');
    assert.ok(headers.includes(`'sha256-${hash}'`), 'the inline script hash is in the policy');
    for (const line of headers.split('\n')) assert.ok(line.length <= 2000, 'Cloudflare allows at most 2,000 characters per _headers line');
  } finally { p.cleanup(); }
});

test('the production build refuses to run with launch details missing', () => {
  const p = project({ site: PRELAUNCH });
  try {
    const r = p.run(['--production', '--out', 'dist']);
    assert.equal(r.ok, false, r.log);
    assert.match(r.log, /Production build stopped/);
  } finally { p.cleanup(); }
});

test('a launch build with every detail in place goes live and can be found', () => {
  const p = project({ site: LAUNCH, formFrom: 'website@example.org' });
  try {
    const r = p.run(['--deploy', '--out', 'dist']);
    assert.ok(r.ok, r.log);
    assert.match(r.log, /\(production, for Cloudflare\)/);
    const robots = p.read('robots.txt');
    assert.match(robots, /Allow: \//);
    assert.match(robots, /Sitemap: https:\/\/example\.org\/sitemap\.xml/);
    const sitemap = p.read('sitemap.xml');
    assert.match(sitemap, /<loc>https:\/\/example\.org\/give<\/loc>/);
    assert.doesNotMatch(sitemap, /thanks|404|message-not-sent/);
    assert.doesNotMatch(p.read('_headers'), /X-Robots-Tag/);
    const home = p.read('index.html');
    assert.doesNotMatch(home, /name="robots"|class="review-bar/);
    assert.match(home, /data-forms="live"/);
    assert.match(p.read('contact.html'), /data-sitekey="0x4AAAAAAAexample"/);
    assert.match(p.read('thanks.html'), /<meta name="robots" content="noindex">/);
    assertNotFoundLinks(p.read('404.html'));
  } finally { p.cleanup(); }
});

test('the giving pages describe the partner\u2019s page until our giving form is connected, then the form', () => {
  /* Wording that only fits before launch, or only once the giving form is connected. */
  const FORM_ONLY = /appear here at|The form will let you|Until then|Choose “Monthly”|Every gift made on our giving page|our giving platform|using the form above|choice of fund|Gifts are received by/;
  /* Both halves set the giving links themselves, so the test doesn't depend on what src/site.json says today. */
  const interim = { formUrl: '', pageUrl: '', partnerUrl: 'https://somebodycaresmalawi.com/landing/' };
  const before = project({ site: { ...LAUNCH, giving: interim }, formFrom: 'website@example.org' });
  try {
    const r = before.run(['--deploy', '--out', 'dist']);
    assert.ok(r.ok, r.log);
    for (const page of ['give.html', 'faq.html', 'privacy.html']) {
      const html = before.read(page);
      assert.doesNotMatch(html, FORM_ONLY, `${page} describes a giving form that isn't connected yet`);
      assert.match(html, /TrustBridge Global/, `${page} doesn't say who receives online gifts`);
    }
    assert.match(before.read('give.html'), /href="https:\/\/somebodycaresmalawi\.com\/landing\/"/);
  } finally { before.cleanup(); }

  const giving = { formUrl: 'https://www.zeffy.com/embed/donation-form/example', pageUrl: 'https://www.zeffy.com/donation-form/example', partnerUrl: 'https://somebodycaresmalawi.com/landing/' };
  const after = project({ site: { ...LAUNCH, giving }, formFrom: 'website@example.org' });
  try {
    const r = after.run(['--deploy', '--out', 'dist']);
    assert.ok(r.ok, r.log);
    const give = after.read('give.html');
    /* The same frame settings as Zeffy's own embed; the page's script sets the address. */
    assert.match(give, /<iframe title="Donation form" data-src="https:\/\/www\.zeffy\.com\/embed\/donation-form\/example\?embed-version=v2&amp;embedId=give" allowpaymentrequest allowtransparency="true"><\/iframe>/);
    assert.match(give, /using the form above/);
    assert.match(give, /href="https:\/\/www\.zeffy\.com\/donation-form\/example"[^>]*><span>Prefer Apple Pay\?/);
    /* The security policy must let the form be framed and the page's script run, or the Give page shows an empty box. */
    const headers = after.read('_headers');
    const frameSrc = headers.match(/frame-src ([^;\n]*)/)[1].split(' ');
    assert.ok(frameSrc.includes(new URL(giving.formUrl).origin), `frame-src doesn't allow ${new URL(giving.formUrl).origin}`);
    for (const [, script] of give.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      assert.ok(headers.includes(`'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`), 'a Give page script is missing from the security policy');
    }
    /* allowpaymentrequest, like Zeffy's own frame, delegates payments only if the site declares no payment rule:
       any payment allowlist without Zeffy, payment=(self) included, turns them off inside the form. */
    assert.doesNotMatch(headers, /Permissions-Policy:[^\n]*\bpayment=/, 'Permissions-Policy limits payments inside the giving form');
    assert.match(after.read('faq.html'), /Choose “Monthly” on our giving page/);
    assert.match(after.read('privacy.html'), /our giving platform, Zeffy/);
    for (const page of ['give.html', 'faq.html', 'privacy.html']) {
      const html = after.read(page);
      assert.doesNotMatch(html, /TrustBridge Global/, `${page} still sends online gifts to the partner`);
      /* Zeffy's terms forbid wording meant to discourage its optional contribution. */
      assert.doesNotMatch(html, /enter(?:&nbsp;|\s)0|To skip it/, `${page} tells donors how to skip Zeffy's contribution`);
      /* Our Zeffy form has no choice of fund, so no page may promise one. */
      assert.doesNotMatch(html, /choice of fund|where your gift(?:&nbsp;|\s)goes|purpose of your gift/, `${page} promises a choice of fund the form doesn't offer`);
    }
  } finally { after.cleanup(); }
});

test('the build stops if the giving form is not a Zeffy address, or its full page is missing', () => {
  const cases = [
    { giving: { formUrl: 'https://example.org/embed/form', pageUrl: 'https://example.org/form' }, error: /"giving\.formUrl" must be a Zeffy address/ },
    { giving: { formUrl: 'http://www.zeffy.com/embed/donation-form/example', pageUrl: 'https://www.zeffy.com/donation-form/example' }, error: /"giving\.formUrl" must be a Zeffy address/ },
    { giving: { formUrl: 'https://www.zeffy.com/embed/donation-form/example?lang=fr', pageUrl: 'https://www.zeffy.com/donation-form/example' }, error: /"giving\.formUrl" must be a Zeffy address/ },
    { giving: { formUrl: 'https://www.zeffy.com/embed/donation-form/example#top', pageUrl: 'https://www.zeffy.com/donation-form/example' }, error: /"giving\.formUrl" must be a Zeffy address/ },
    { giving: { formUrl: 'https://www.zeffy.com.evil.example/embed/donation-form/example', pageUrl: 'https://www.zeffy.com/donation-form/example' }, error: /"giving\.formUrl" must be a Zeffy address/ },
    { giving: { formUrl: 'https://www.zeffy.com/embed/donation-form/example ', pageUrl: 'https://www.zeffy.com/donation-form/example' }, error: /"giving\.formUrl" must be a Zeffy address.*\(it is "https:\/\/www\.zeffy\.com\/embed\/donation-form\/example "\)/ },
    { giving: { formUrl: 'https://www.zeffy.com/embed/donation-form/example', pageUrl: 'https://www.zeffy.com/embed/donation-form/example' }, error: /"giving\.pageUrl" must be/ },
    { giving: { formUrl: 'https://www.zeffy.com/embed/donation-form/example', pageUrl: '' }, error: /"giving\.pageUrl" must be/ },
  ];
  for (const { giving, error } of cases) {
    const p = project({ site: { ...LAUNCH, giving: { partnerUrl: 'https://somebodycaresmalawi.com/landing/', ...giving } }, formFrom: 'website@example.org' });
    try {
      const r = p.run(['--deploy', '--out', 'dist']);
      assert.equal(r.ok, false, `${giving.formUrl} | ${giving.pageUrl}: ${r.log}`);
      assert.match(r.log, error);
    } finally { p.cleanup(); }
  }
});

test('the local example settings work with the email binding\u2019s sender lock', () => {
  const example = readFileSync(join(ROOT, '.dev.vars.example'), 'utf8');
  const wrangler = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const list = (wrangler.match(/"allowed_sender_addresses"\s*:\s*\[([^\]]*)\]/) || [])[1] || '';
  const senders = [...list.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  const from = (example.match(/^FORM_FROM=(.*)$/m) || [])[1];
  if (from !== undefined) assert.ok(senders.includes(from.trim()), `.dev.vars.example sets FORM_FROM=${from}, which the email binding won't send from`);
  const configured = (wrangler.match(/"FORM_FROM"\s*:\s*"([^"]*)"/) || [])[1];
  assert.ok(senders.includes(configured), 'wrangler.jsonc FORM_FROM is on the allowed sender list');
});

test('a launch build stops when a launch detail is missing or still a placeholder', () => {
  for (const [label, change, words] of [
    ['no domain', { site: { ...LAUNCH, baseUrl: '' }, formFrom: 'website@example.org' }, /Domain to add/],
    ['a domain with a slash at the end', { site: { ...LAUNCH, baseUrl: 'https://example.org/' }, formFrom: 'website@example.org' }, /"baseUrl" must look like/],
    ['a Turnstile test key', { site: { ...LAUNCH, turnstileSiteKey: '1x00000000000000000000AA' }, formFrom: 'website@example.org' }, /Cloudflare test key/],
    ['no sending address', { site: LAUNCH, formFrom: '' }, /"FORM_FROM" is not a sending address/],
    ['an email binding that may not send from FORM_FROM', { site: LAUNCH, formFrom: 'website@example.org', allowedSenders: ['Website@example.org'] }, /"allowed_sender_addresses" must list "website@example\.org"/],
    ['an email binding with no sender lock', { site: LAUNCH, formFrom: 'website@example.org', allowedSenders: null }, /"allowed_sender_addresses" must list/],
    ['forms still in preview', { site: { ...LAUNCH, forms: 'preview' }, formFrom: 'website@example.org' }, /"forms" is still "preview"/],
  ]) {
    const p = project(change);
    try {
      const r = p.run(['--deploy', '--out', 'dist']);
      assert.equal(r.ok, false, `${label}: the build should stop`);
      assert.match(r.log, words, label);
      assert.match(r.log, /Production build stopped/, label);
    } finally { p.cleanup(); }
  }
});

test('a Turnstile test key works on the local server but never in a build that publishes', () => {
  const p = project({ site: { ...LAUNCH, turnstileSiteKey: '1x00000000000000000000AA' }, formFrom: 'website@example.org' });
  try {
    const dev = p.run(['--deploy', '--out', 'dist'], { WRANGLER_COMMAND: 'dev' });
    assert.ok(dev.ok, dev.log);
    for (const command of ['deploy', 'versions upload', '']) {
      const r = p.run(['--deploy', '--out', 'dist'], { WRANGLER_COMMAND: command });
      assert.equal(r.ok, false, `WRANGLER_COMMAND="${command}" should refuse the test key`);
      assert.match(r.log, /Cloudflare test key/);
    }
  } finally { p.cleanup(); }
});

test('pull-request previews show the forms in preview mode, and main gets live forms', () => {
  const p = project({ site: LAUNCH, formFrom: 'website@example.org' });
  try {
    const preview = p.run(['--deploy', '--out', 'dist'], { WORKERS_CI_BRANCH: 'update-faq' });
    assert.ok(preview.ok, preview.log);
    assert.match(preview.log, /Branch "update-faq" is a preview/);
    const contact = p.read('contact.html');
    assert.match(contact, /data-forms="preview"/);
    assert.doesNotMatch(contact, /challenges\.cloudflare\.com\/turnstile/);

    const main = p.run(['--deploy', '--out', 'dist'], { WORKERS_CI_BRANCH: 'main' });
    assert.ok(main.ok, main.log);
    assert.match(p.read('contact.html'), /data-forms="live"/);
    assert.match(p.read('contact.html'), /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  } finally { p.cleanup(); }
});

test('page settings and the site name are escaped in the page head', () => {
  const p = project({ site: { name: 'Choose "Joy" & <Co>' } });
  try {
    const r = p.run(['--out', 'dist']);
    assert.ok(r.ok, r.log);
    const head = p.read('thanks.html').split('</head>')[0];
    assert.match(head, /<title>[^<]*Choose &quot;Joy&quot; &amp; &lt;Co&gt;<\/title>/);
    assert.doesNotMatch(head, /"Joy"/);
  } finally { p.cleanup(); }
});

test('the build refuses to empty the project, a folder above it, or its sources', () => {
  const p = project();
  try {
    const targets = ['.', 'src', 'public', '..', join('src', 'pages')];
    if (process.platform === 'win32') targets.push('SRC', 'Public');
    for (const out of targets) {
      const r = p.run(['--out', out]);
      assert.equal(r.ok, false, `--out ${out} should be refused`);
      assert.match(r.log, /Refusing to build into/, `--out ${out}`);
    }
    for (const args of [['--out'], ['--out', ''], ['--out', '--deploy']]) {
      const r = p.run(args);
      assert.equal(r.ok, false, `${JSON.stringify(args)} should be refused`);
      assert.match(r.log, /Give --out a folder/);
    }
    /* Files, and folders of other work such as the shared draft, are refused too. */
    mkdirSync(join(p.dir, 'artifact'));
    writeFileSync(join(p.dir, 'artifact', 'index.html'), 'the launch plan');
    for (const out of ['artifact', 'build.mjs', 'wrangler.jsonc', 'package.json']) {
      if (out === 'package.json') writeFileSync(join(p.dir, out), '{}');
      const r = p.run(['--out', out]);
      assert.equal(r.ok, false, `--out ${out} should be refused`);
      assert.match(r.log, /Refusing to build into/, `--out ${out}`);
    }
    assert.equal(readFileSync(join(p.dir, 'artifact', 'index.html'), 'utf8'), 'the launch plan');
    /* An empty folder, or an earlier build, is fine. */
    for (let i = 0; i < 2; i++) assert.ok(p.run(['--out', 'dist']).ok, 'building twice into the same folder works');
    assert.ok(existsSync(join(p.dir, 'src', 'pages', 'index.html')), 'the sources are still there');
    assert.ok(existsSync(join(p.dir, 'build.mjs')), 'the project is still there');
    assert.ok(existsSync(join(p.dir, 'wrangler.jsonc')), 'the settings are still there');
  } finally { p.cleanup(); }
});

test('the Give page loads the giving form like Zeffy\u2019s own embed, and only the form\u2019s frame can size it', () => {
  const giving = { formUrl: 'https://www.zeffy.com/embed/donation-form/example', pageUrl: 'https://www.zeffy.com/donation-form/example', partnerUrl: 'https://somebodycaresmalawi.com/landing/' };
  const p = project({ site: { ...LAUNCH, giving }, formFrom: 'website@example.org' });
  let give;
  try {
    const r = p.run(['--deploy', '--out', 'dist']);
    assert.ok(r.ok, r.log);
    give = p.read('give.html');
  } finally { p.cleanup(); }
  const script = [...give.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('zeffy-embed:'));
  assert.ok(script, 'the Give page has its giving-form script');
  /* Nothing a message carries may become markup or code. */
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  const dataSrc = give.match(/<iframe title="Donation form" data-src="([^"]+)"/)[1].replace(/&amp;/g, '&');
  /* In a browser the script only finds the frame if it comes after it, and it should run before the notes it hides
     are shown. Apple Pay donors see their link before they start. */
  const at = (s) => give.indexOf(s);
  assert.ok(at('Prefer Apple Pay?') < at('<div class="give-card__embed">'), 'the Apple Pay link comes before the form');
  assert.ok(at('<div class="give-card__embed">') < at('<iframe title="Donation form"') && at('<iframe title="Donation form"') < at(script), 'the giving script follows the frame');
  assert.ok(at(script) < at('give-card__nojs') && at(script) < at('If your bank asks'), 'the giving script comes before the notes it switches');

  /* Runs the script against a stand-in page, and returns what it did. */
  const load = (userAgent) => {
    const formWindow = {};
    const did = { scrolls: [], classes: [], card: [] };
    let listener, timer, top = 500;
    const frame = { style: {}, contentWindow: formWindow, src: '', getAttribute: (name) => (name === 'data-src' ? dataSrc : null) };
    const embed = {
      querySelector: (s) => (s === 'iframe' ? frame : null),
      getBoundingClientRect: () => ({ top }),
      scrollIntoView: (options) => did.scrolls.push(options.block),
      classList: { add: (name) => did.classes.push(name) },
      closest: (s) => (s === '.give-card' ? { classList: { add: (name) => did.card.push(name) } } : null),
    };
    const header = { getBoundingClientRect: () => ({ bottom: 80 }) };
    const document = { querySelector: (s) => (s === '.give-card__embed' ? embed : s === '.site-header' ? header : null) };
    const window = {
      addEventListener: (type, fn) => { if (type === 'message') listener = fn; },
      setTimeout: (fn, ms) => { timer = { fn, ms }; },
    };
    runInNewContext(script, { window, document, navigator: { userAgent } });
    const post = (data, { origin = 'https://www.zeffy.com', source = formWindow } = {}) => listener({ origin, source, data });
    return { frame, did, post, timer: () => timer, setTop: (t) => { top = t; } };
  };

  /* Zeffy's own embed turns express checkout off on iPhones only. */
  const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
  const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  assert.equal(dataSrc, 'https://www.zeffy.com/embed/donation-form/example?embed-version=v2&embedId=give');
  assert.equal(load(iPhone).frame.src, dataSrc + '&disableExpressCheckout=true');
  assert.equal(load(mac).frame.src, dataSrc);
  assert.equal(load(android).frame.src, dataSrc);
  /* Loading the form marks the card live, which shows the form and its notes and hides the no-JavaScript note. */
  assert.deepEqual(load(mac).did.card, ['is-live']);

  /* Only the form's own frame, on Zeffy's address, can set the height, and only to a sensible number. */
  const form = load(mac);
  form.post({ type: 'zeffy-embed:resized', height: 900 }, { origin: 'https://www.zeffy.com.evil.example' });
  form.post({ type: 'zeffy-embed:resized', height: 900 }, { source: {} });
  for (const height of [0, -5, 10000, 'tall', null, Infinity]) form.post({ type: 'zeffy-embed:resized', height });
  for (const data of [null, 'zeffy-embed:resized', 7, { type: 7 }]) form.post(data);
  assert.equal(form.frame.style.height, undefined);
  form.post({ type: 'zeffy-embed:resized', height: 486.4 });
  assert.equal(form.frame.style.height, '487px');
  /* Once a height has arrived, the 10-second fallback does nothing. */
  assert.equal(form.timer().ms, 10000);
  form.timer().fn();
  assert.deepEqual(form.did.classes, []);
  /* The page scrolls back to the form only when its top is hidden: to its start for a new step or the thank-you
     screen, centred for the thank-you animation. The donor needn't have focus in the frame. */
  form.post({ type: 'zeffy-embed:step-changed', step: 'payment' });
  assert.deepEqual(form.did.scrolls, []);
  form.setTop(-600);
  form.post({ type: 'zeffy-embed:step-changed', step: 'payment' });
  form.post({ type: 'zeffy-embed:thank-you-animation-shown' });
  form.post({ type: 'zeffy-embed:thank-you-page-shown' });
  form.post({ type: 'zeffy-embed:step-changed', step: 'payment' }, { origin: 'https://evil.example' });
  assert.deepEqual(form.did.scrolls, ['start', 'center', 'start']);

  /* With no height report, the frame takes its taller fixed height after 10 seconds; "connected" alone doesn't count. */
  const quiet = load(mac);
  quiet.post({ type: 'zeffy-embed:connected' });
  quiet.timer().fn();
  assert.deepEqual(quiet.did.classes, ['is-unsized']);

  /* The CSS: the frame starts about as tall as the first step; the fallback height fits most of checkout. If the
     script can't run, the empty frame and the notes about the form are hidden and the card says why. This hangs on
     the Give page's own script only, so an error in site.js (which removes the js class) can't hide a working form. */
  const css = readFileSync(join(ROOT, 'public', 'css', 'site.css'), 'utf8');
  assert.match(css, /\n\.give-card__embed iframe \{[^}]*height: 72rem;/);
  assert.match(css, /\n\.give-card\.is-live \.give-card__embed:not\(\.is-unsized\) iframe \{ height: 36rem; \}/);
  assert.match(css, /\n\.give-card:not\(\.is-live\) \.give-card__embed, \.give-card:not\(\.is-live\) \.give-card__live, \.give-card\.is-live \.give-card__nojs \{ display: none; \}/);
  assert.doesNotMatch(css, /\.js\)? \.give-card__embed|\.js \.give-card/, 'the giving form must not depend on the js class');
  assert.match(give, /<p class="note give-card__nojs">Our giving form needs JavaScript, which isn\u2019t running in this browser\./);
  assert.match(give, /<a class="link-arrow give-card__live" href="https:\/\/www\.zeffy\.com\/donation-form\/example"/);
  assert.match(give, /<p class="note give-card__live">Our giving form is run by Zeffy/);
  assert.doesNotMatch(give, /<noscript>/);
});

test('anchors and focused fields stay clear of the fixed header, counted once', () => {
  const css = readFileSync(join(ROOT, 'public', 'css', 'site.css'), 'utf8');
  assert.match(css, /\nhtml \{[^}]*scroll-padding-top: calc\(var\(--header-h\) \+ env\(safe-area-inset-top, 0px\) \+ 1rem\);/);
  assert.match(css, /\n\[id\] \{ scroll-margin-top: \.5rem; \}/);
  /* Without JavaScript the header wraps to two rows on phones (151px), so the padding there must clear that. */
  assert.match(css, /html:not\(\.js\) \{ scroll-padding-top: calc\(10\.5rem \+ env\(safe-area-inset-top, 0px\)\); \}/);
  /* The padding already clears the header: a margin that adds it again would leave a gap twice as tall. */
  assert.doesNotMatch(css, /scroll-margin-top: calc\(var\(--header-h\)/);
});

test('the stewardship figure says where the rest goes, without the card fees Zeffy gifts don\u2019t carry', () => {
  const giving = { formUrl: 'https://www.zeffy.com/embed/donation-form/example', pageUrl: 'https://www.zeffy.com/donation-form/example', partnerUrl: 'https://somebodycaresmalawi.com/landing/' };
  const p = project({ site: { ...LAUNCH, giving }, formFrom: 'website@example.org' });
  try {
    const r = p.run(['--deploy', '--out', 'dist']);
    assert.ok(r.ok, r.log);
    for (const page of ['index.html', 'give.html', 'faq.html', 'who-we-are.html']) {
      const html = p.read(page);
      assert.doesNotMatch(html, /credit card fees|withheld/, `${page} still says card fees are withheld`);
      assert.match(html, /About 95–97%/, `${page} lost the figure`);
      assert.match(html, /bank and transfer fees and basic(?:&nbsp;|\s)administration/, `${page} doesn't say where the rest goes`);
    }
  } finally { p.cleanup(); }
});
