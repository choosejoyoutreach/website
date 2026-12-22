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
    assert.match(give, /<iframe title="Donation form" src="https:\/\/www\.zeffy\.com\/embed\/donation-form\/example\?embed-version=v2&amp;embedId=give"/);
    assert.match(give, /using the form above/);
    assert.match(give, /href="https:\/\/www\.zeffy\.com\/donation-form\/example"[^>]*><span>Prefer Apple Pay\?/);
    /* The security policy must let the form be framed, or the Give page shows an empty box, and Google Pay inside it needs the payment permission. */
    const headers = after.read('_headers');
    const frameSrc = headers.match(/frame-src ([^;\n]*)/)[1].split(' ');
    assert.ok(frameSrc.includes(new URL(giving.formUrl).origin), `frame-src doesn't allow ${new URL(giving.formUrl).origin}`);
    assert.match(give, /<iframe title="Donation form" [^>]*\ballow="payment \*"/);
    assert.doesNotMatch(headers, /Permissions-Policy:[^\n]*\bpayment=\(\)/, 'Permissions-Policy turns off payments, which Google Pay in the form needs');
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

test('the Give page script listens only to the giving form\u2019s own frame, and never turns a message into markup', () => {
  const js = readFileSync(join(ROOT, 'public', 'js', 'site.js'), 'utf8');
  assert.match(js, /if \(e\.origin !== 'https:\/\/www\.zeffy\.com' \|\| e\.source !== frame\.contentWindow\) return;/);
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.match(js, /data\.type === 'zeffy-embed:resized'/);
  /* Without the script, or if the form never reports its height, the frame keeps a height that fits most of checkout. */
  const css = readFileSync(join(ROOT, 'public', 'css', 'site.css'), 'utf8');
  assert.match(css, /\n\.give-card__embed iframe \{[^}]*height: 72rem;/);
  assert.match(css, /\n\.js \.give-card__embed:not\(\.is-unsized\) iframe \{ height: 36rem; \}/);
});
