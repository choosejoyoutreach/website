#!/usr/bin/env node
/*
  Choose Joy Outreach website build. No dependencies: Node 18 or newer.

    node build.mjs                      review build: draft bar, forms in preview mode, missing details highlighted
    node build.mjs --production         production build: stops if any launch detail is still missing
    node build.mjs --deploy             what Cloudflare publishes: the production build once site.json "live" is true,
                                        until then the review build, hidden from search engines
    node build.mjs --out <folder>       choose the output folder (default: review/, or dist/ for --production and --deploy)

  A --deploy build also uses clean addresses (/give rather than /give.html, which is how Cloudflare serves
  the pages) and writes _headers (security headers) and robots.txt for the host. When Cloudflare builds a
  pull request (WORKERS_CI_BRANCH is set and is not "main"), the forms are shown in preview mode: preview
  links run without the live site's secrets, so they could not send anyway, and the page says so.

  Source
    src/site.json         organisation details and settings: change them here, once
    src/images.json       photo sizes (written by the image script)
    src/layout.html       the frame every page shares: head, header, footer, scripts
    src/partials/*.html   reusable blocks, included with {{> name}}
    src/pages/*.html      one file per page; line 1 is <!--page {...settings as JSON...} -->
                          (page settings: title, description, nav, bodyClass, and "noindex": true for utility pages)
    public/               copied as-is: css, js, images

  Template language (deliberately tiny)
    {{site.key}}  {{site.giving.formUrl}}    a value from site.json
    {{page.key}}                             a value from the page's own settings
    {{year}}                                 the current year
    {{> name}}                               the contents of src/partials/name.html
    {{img name="scm-x" alt="..." sizes="..." class="..." priority}}    a responsive photo
    <!--if:flag--> ... <!--/if:flag-->       keep the block only when the flag is on
    <!--ifnot:flag--> ... <!--/ifnot:flag--> keep the block only when the flag is off
  Flags: review, production, deploy, email, ein, address, baseUrl, givingForm, formsLive, turnstile
*/
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname, relative, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/^\uFEFF/, '');
const site = JSON.parse(read('src/site.json'));
const images = JSON.parse(read('src/images.json'));

const deploy = argv.includes('--deploy');
const production = argv.includes('--production') || (deploy && site.live === true);
const outAt = argv.indexOf('--out');
const outArg = outAt >= 0 ? argv[outAt + 1] : null;
if (outAt >= 0 && (!outArg || outArg.startsWith('--'))) {
  console.error('Give --out a folder, for example: --out dist');
  process.exit(1);
}
const OUT = outArg ? resolve(process.cwd(), outArg) : join(ROOT, production || deploy ? 'dist' : 'review');
/* The build empties OUT before writing, so OUT must never be the project, a folder above it, or one of its sources. */
const inside = (parent, child) => {
  const r = relative(parent, child);
  return r === '' || !(r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r));
};
if (inside(OUT, ROOT) || ['src', 'public', 'worker', 'tests', '.github', '.git', 'node_modules'].some((d) => inside(join(ROOT, d), OUT))) {
  console.error(`Refusing to build into ${OUT}: the build empties that folder first, and it holds the project's own files. Give --out a separate folder.`);
  process.exit(1);
}
/* Only an earlier build may be emptied. A file, or a folder of anything else, is someone's work. */
if (existsSync(OUT) && (!statSync(OUT).isDirectory() || (readdirSync(OUT).length > 0 && !existsSync(join(OUT, 'css', 'site.css'))))) {
  console.error(`Refusing to build into ${OUT}: it is a file, or a folder that doesn't hold an earlier build. Give --out a new or empty folder.`);
  process.exit(1);
}

/* Workers Builds names the branch it is building. Anything but main is a pull-request preview. */
const PRODUCTION_BRANCH = 'main';
const previewBranch = !!process.env.WORKERS_CI_BRANCH && process.env.WORKERS_CI_BRANCH !== PRODUCTION_BRANCH;

const missing = new Set();
const problems = [];

const get = (obj, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), obj);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const flags = {
  review: !production,
  production,
  deploy,
  email: !!site.email,
  ein: !!site.ein,
  address: !!site.mailingAddress,
  baseUrl: !!site.baseUrl,
  givingForm: !!get(site, 'giving.formUrl'),
  formsLive: site.forms !== 'preview' && !previewBranch,
  turnstile: !!site.turnstileSiteKey,
};
/* The checks below follow what site.json asks for, so a preview branch is held to the same launch rules. */
const formsOn = site.forms !== 'preview';
if (production && !formsOn) problems.push('site.json "forms" is still "preview": set it to "live" once the form handler is deployed.');
if (formsOn && !site.formsEndpoint) problems.push('site.json "formsEndpoint" is empty: forms need somewhere to send.');
if (formsOn && !flags.turnstile) problems.push('site.json "turnstileSiteKey" is empty: live forms need Cloudflare Turnstile to keep out spam.');
/* The domain only appears inside if:baseUrl blocks, so it would never be noticed as missing: list it here. */
if (!flags.baseUrl) missing.add('baseUrl');
if (flags.baseUrl && !/^https:\/\/[^/\s?#]+$/.test(site.baseUrl)) problems.push('site.json "baseUrl" must look like https://example.org, with no slash at the end.');
/* The Give page frames the giving form. The security policy (frame-src in headersFile) lets a page frame only
   Zeffy and Cloudflare's spam check, so a form anywhere else would show an empty box. The page adds Zeffy's embed
   settings to the address (see give.html), so the address must not have its own. The page also links to Zeffy's
   full page for Apple Pay, which embedded Zeffy forms don't offer, so that link must not be the embed address. */
if (flags.givingForm && !/^https:\/\/www\.zeffy\.com\/[^\s"'<>?#]+$/.test(get(site, 'giving.formUrl'))) problems.push(`site.json "giving.formUrl" must be a Zeffy address starting https://www.zeffy.com/, with no spaces and nothing after a ? or # (it is ${JSON.stringify(get(site, 'giving.formUrl'))}): the security policy blocks any other giving form, and the Give page adds Zeffy's settings for sizing the form itself. If the ministry changes giving platforms, update this check and frame-src in build.mjs.`);
if (flags.givingForm && !/^https:\/\/(?![^?#]*\/embed\/)[^\s"'<>]+$/.test(get(site, 'giving.pageUrl') || '')) problems.push('site.json "giving.pageUrl" must be the giving form\'s full https:// page, not its /embed/ address: the Give page links to it for Apple Pay, which embedded forms don\'t offer.');
/* Cloudflare's public test keys pass any visitor, so they must never reach the live site. Cloudflare's local
   server ("npm run dev", which sets WRANGLER_COMMAND=dev) may use them: it publishes nothing. */
const localServer = process.env.WRANGLER_COMMAND === 'dev';
if (production && !localServer && /^[123]x0{20}[A-F]{2}$/.test(site.turnstileSiteKey || '')) problems.push('site.json "turnstileSiteKey" is a Cloudflare test key: use the real key from the Turnstile widget.');
/* The form handler sends from wrangler.jsonc's FORM_FROM, and the email binding may send only from the addresses in
   its "allowed_sender_addresses". Unless the two match exactly, every message would fail. */
if (production) {
  const wrangler = read('wrangler.jsonc').replace(/^\s*\/\/.*$/gm, '');
  const from = (wrangler.match(/"FORM_FROM"\s*:\s*"([^"]*)"/) || [])[1] || '';
  const allowed = (wrangler.match(/"allowed_sender_addresses"\s*:\s*\[([^\]]*)\]/) || [])[1];
  const senders = allowed === undefined ? [] : [...allowed.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (!/^[^\s@"<>]+@[^\s@"<>]+\.[a-z]{2,}$/i.test(from)) problems.push('wrangler.jsonc "FORM_FROM" is not a sending address yet: set it to an address on our domain, for example website@ followed by the domain.');
  else if (!senders.includes(from)) problems.push(`wrangler.jsonc: the email binding's "allowed_sender_addresses" must list "${from}", exactly as FORM_FROM has it.`);
}

/* {{> partial}}: included before anything else, so partials can use every other feature. */
function includePartials(html, depth = 0) {
  if (depth > 6) throw new Error('partials nested too deeply');
  return html.replace(/\{\{>\s*([\w-]+)\s*\}\}/g, (_, name) => includePartials(read(`src/partials/${name}.html`), depth + 1));
}

/* <!--if:flag--> blocks. Innermost first, so blocks can nest. */
function applyConditionals(html) {
  let prev;
  do {
    prev = html;
    html = html.replace(/<!--(if|ifnot):(\w+)-->((?:(?!<!--(?:if|ifnot):)[\s\S])*?)<!--\/\1:\2-->/g, (_, kind, flag, body) => {
      if (!(flag in flags)) throw new Error(`unknown flag "${flag}"`);
      const on = kind === 'if' ? flags[flag] : !flags[flag];
      return on ? body : '';
    });
  } while (html !== prev);
  return html;
}

/* {{img ...}}: a photo with every size we have, so phones download the small one. */
function expandImages(html, pageName) {
  return html.replace(/\{\{img\s+([^}]*)\}\}/g, (_, attrText) => {
    const attrs = {};
    attrText.replace(/([\w-]+)(?:="([^"]*)")?/g, (m, k, v) => { attrs[k] = v === undefined ? true : v; return m; });
    const info = images[attrs.name];
    if (!info) { problems.push(`${pageName}: unknown photo "${attrs.name}"`); return ''; }
    if (typeof attrs.alt !== 'string') problems.push(`${pageName}: photo "${attrs.name}" has no alt text`);
    const variants = info.variants.filter((w) => !attrs.max || w <= Number(attrs.max));
    const src = (w) => `images/photos/${attrs.name}-${w}.jpg`;
    const fallback = variants.includes(1400) ? 1400 : variants[variants.length - 1];
    const parts = [
      `src="${src(fallback)}"`,
      `srcset="${variants.map((w) => `${src(w)} ${w}w`).join(', ')}"`,
      `sizes="${attrs.sizes || '100vw'}"`,
      `width="${info.width}" height="${info.height}"`,
      `alt="${esc(attrs.alt || '')}"`,
    ];
    if (attrs.class) parts.push(`class="${attrs.class}"`);
    if (attrs.priority) parts.push('fetchpriority="high"'); else parts.push('loading="lazy"');
    parts.push('decoding="async"');
    return `<img ${parts.join(' ')}>`;
  });
}

/* {{site.x}} {{page.x}} {{year}}. A missing launch detail becomes a highlighted note in a review build. */
function applyTokens(html, page) {
  return html.replace(/\{\{\s*(site|page)\.([\w.]+)\s*\}\}|\{\{\s*year\s*\}\}/g, (m, scope, path) => {
    if (!scope) return String(new Date().getFullYear());
    if (scope === 'page') {
      const v = get(page, path);
      if (v == null) throw new Error(`${page.file}: page setting "${path}" is not set`);
      return esc(v);
    }
    const v = get(site, path);
    if (v === undefined) throw new Error(`unknown site setting "${path}"`);
    if (v === '' || v === null) {
      missing.add(path);
      const label = (site.toAdd && site.toAdd[path]) || `${path} to add`;
      return `<span class="tbd" title="To be added before launch">${esc(label)}</span>`;
    }
    return esc(v);
  });
}

/* Cloudflare serves give.html at /give and redirects /give.html there, so a deploy build links to the
   clean address and saves every visitor a redirect. Only plain page links change: "give.html#ways"
   becomes "give#ways" and "index.html" becomes "./". Review builds keep the .html links, which work
   straight from the folder and in the shared draft. */
function cleanLinks(html) {
  return html.replace(/(\s(?:href|action)=")([\w-]+)\.html((?:\?[^"#]*)?(?:#[^"]*)?)"/g, (_, attr, name, rest) => `${attr}${name === 'index' ? './' : name}${rest}"`);
}

/* "give" becomes "/give", "./" becomes "/" and "css/site.css" becomes "/css/site.css". Full addresses, root paths,
   #fragments and ?queries stay as they are. Used on the not-found page, which a host shows at any address. */
function rootRelative(html) {
  const fix = (url) => (url === '' || /^([a-z][a-z0-9+.-]*:|[/#?])/i.test(url) ? url : `/${url.replace(/^\.\//, '')}`);
  return html
    .replace(/(\s(?:href|src|action|poster)=")([^"]*)"/g, (_, attr, url) => `${attr}${fix(url)}"`)
    .replace(/(\s(?:image)?srcset=")([^"]*)"/g, (_, attr, list) => `${attr}${list.split(',').map((part) => part.trim().replace(/^\S+/, fix)).join(', ')}"`);
}

function render(pageFile) {
  const raw = read(`src/pages/${pageFile}`);
  const head = raw.match(/^<!--page\s+([\s\S]*?)-->\s*/);
  if (!head) throw new Error(`${pageFile}: the first line must be a <!--page {...} --> settings comment`);
  const page = JSON.parse(head[1]);
  page.file = pageFile;
  page.path = pageFile === 'index.html' ? '' : deploy ? pageFile.replace(/\.html$/, '') : pageFile;
  page.fullTitle = page.title ? `${page.title} | ${site.name}` : `${site.name} | Serving with joy, near and far`;
  page.bodyClass = page.bodyClass || '';
  page.formsMode = flags.formsLive ? 'live' : 'preview';
  /* Review drafts never send anything: site.js stops the submit and thanks.html is only a fallback. */
  page.formAction = flags.formsLive ? site.formsEndpoint : 'thanks.html';
  let html = read('src/layout.html').replace('{{content}}', raw.slice(head[0].length));
  html = includePartials(html);
  html = applyConditionals(html);
  html = expandImages(html, pageFile);
  html = applyTokens(html, page);
  if (page.nav) html = html.replace(new RegExp(`data-nav="${page.nav}"`, 'g'), `data-nav="${page.nav}" aria-current="page"`);
  /* Notes for whoever edits the source stay in the source. */
  html = html.replace(/<!--[\s\S]*?-->\s*/g, '');
  /* Utility pages (thank-you, not found) stay out of search results. Review builds already say noindex everywhere. */
  if (page.noindex && !flags.review) html = html.replace('</title>', '</title>\n<meta name="robots" content="noindex">');
  if (deploy) html = cleanLinks(html);
  /* A host shows the not-found page at any address, so its links must start from the site root. Each link is
     rewritten instead of adding <base href="/">, which would also send the "Skip to content" link (#main) to the home page. */
  if ((production || deploy) && pageFile === '404.html') html = rootRelative(html);
  return html;
}

function copyDir(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const a = join(from, name), b = join(to, name);
    if (statSync(a).isDirectory()) copyDir(a, b); else copyFileSync(a, b);
  }
}

/* Every internal link must reach a real page, file or section. Clean addresses (give, ./) count as their .html page. */
function checkLinks(outputs) {
  const ids = new Map();
  for (const [file, html] of outputs) ids.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  const pageFor = (path) => {
    if (path === './' || path === '/') return 'index.html';
    if (!path.includes('.') && !path.endsWith('/') && existsSync(join(OUT, `${path.replace(/^\//, '')}.html`))) return `${path.replace(/^\//, '')}.html`;
    return path.replace(/^\//, '');
  };
  for (const [file, html] of outputs) {
    for (const m of html.matchAll(/\s(?:href|src|action)="([^"]+)"/g)) {
      const url = m[1];
      if (/^(https?:|mailto:|tel:|data:)/.test(url)) continue;
      if (url.startsWith('../')) { if (!production) continue; problems.push(`${file}: link outside the site: ${url}`); continue; }
      const [pathAndQuery, frag] = url.split('#');
      const path = pathAndQuery.split('?')[0];
      if (flags.formsLive && path === site.formsEndpoint) continue; /* the form handler is the Worker, not a file */
      const target = path === '' ? file : pageFor(path);
      if (path && !existsSync(join(OUT, target))) { problems.push(`${file}: broken link or file: ${url}`); continue; }
      if (frag && target.endsWith('.html') && !(ids.get(target) || new Set()).has(frag)) problems.push(`${file}: no section "#${frag}" in ${target}`);
    }
    for (const m of html.matchAll(/\ssrcset="([^"]+)"/g)) {
      for (const part of m[1].split(',')) {
        const p = part.trim().split(/\s+/)[0];
        if (!existsSync(join(OUT, p))) problems.push(`${file}: missing image ${p}`);
      }
    }
    /* The social preview image is named by full address, so check the file behind it too. */
    for (const m of html.matchAll(/<meta property="og:image" content="([^"]+)"/g)) {
      const base = (site.baseUrl || '').replace(/\/$/, '');
      const p = m[1].startsWith(base) ? m[1].slice(base.length).replace(/^\//, '') : null;
      if (p && !existsSync(join(OUT, p))) { problems.push(`${file}: missing social preview image ${p}`); break; }
    }
  }
}

/* _headers: security headers for every response Cloudflare serves from the assets.
   The policy allows only what the site uses: Google Fonts, Cloudflare Turnstile (spam protection on
   the forms), Cloudflare Web Analytics, and the Zeffy giving form. Inline scripts are allowed by hash. */
function headersFile(outputs) {
  const hashes = new Set();
  for (const html of outputs.values()) {
    for (const m of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
      hashes.add(`'sha256-${createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
    }
  }
  const csp = [
    "default-src 'self'",
    `script-src 'self' ${[...hashes].join(' ')} https://challenges.cloudflare.com https://static.cloudflareinsights.com`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "style-src-elem 'self' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    /* Turnstile announced extra challenge hosts (hagen., brunhild.) in 2026; the wildcard keeps them working. */
    "frame-src https://challenges.cloudflare.com https://*.challenges.cloudflare.com https://www.zeffy.com",
    "connect-src 'self' https://challenges.cloudflare.com https://*.challenges.cloudflare.com https://cloudflareinsights.com",
    "form-action 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
  const lines = [
    '/*',
    `  Content-Security-Policy: ${csp}`,
    '  Strict-Transport-Security: max-age=31536000',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=()',
  ];
  if (!production) lines.push('  X-Robots-Tag: noindex');
  lines.push('', '/images/*', '  Cache-Control: public, max-age=86400', '');
  return lines.join('\n');
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
copyDir(join(ROOT, 'public'), OUT);

const outputs = new Map();
for (const file of readdirSync(join(ROOT, 'src/pages')).filter((f) => f.endsWith('.html')).sort()) {
  const html = render(file);
  writeFileSync(join(OUT, file), html);
  outputs.set(file, html);
}

const UTILITY_PAGES = ['404.html', 'thanks.html', 'message-not-sent.html'];
if (production) {
  const base = (site.baseUrl || '').replace(/\/$/, '');
  const urls = [...outputs.keys()].filter((f) => !UTILITY_PAGES.includes(f))
    .map((f) => `  <url><loc>${base}/${f === 'index.html' ? '' : f.replace(/\.html$/, '')}</loc></url>`);
  writeFileSync(join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  writeFileSync(join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml\n`);
} else if (deploy) {
  /* Before launch the hosted copy is a draft for the board. Every page says noindex (a meta tag and the
     X-Robots-Tag header). Search engines only obey that if they may fetch the page, so nothing is blocked here:
     a robots.txt block would hide the noindex, and a linked address could still be listed. */
  writeFileSync(join(OUT, 'robots.txt'), '# Review draft: every page is marked noindex, which search engines can only read if they may fetch it.\nUser-agent: *\nAllow: /\n');
}
if (deploy) writeFileSync(join(OUT, '_headers'), headersFile(outputs));

checkLinks(outputs);

const rel = relative(process.cwd(), OUT) || '.';
console.log(`Built ${outputs.size} pages (${production ? 'production' : 'review'}${deploy ? ', for Cloudflare' : ''}) into ${rel}${sep}`);
if (previewBranch && formsOn) console.log(`Branch "${process.env.WORKERS_CI_BRANCH}" is a preview: its forms say they are a preview and send nothing.`);
if (missing.size) console.log(`${production ? 'Missing' : 'Still to add before launch'}: ${[...missing].map((k) => (site.toAdd && site.toAdd[k]) || k).join('; ')}`);
for (const p of problems) console.log(`PROBLEM: ${p}`);
if (production && (missing.size || problems.length)) {
  console.error('Production build stopped: fix the items above.');
  process.exit(1);
}
if (problems.length) process.exitCode = 1;
