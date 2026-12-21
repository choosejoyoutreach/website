/* Tests for the form handler. Run with: npm test (plain Node, no Cloudflare account needed). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleForm, composeEmail, oneLine, multiLine, isEmail, validate, verifyTurnstile, FORMS } from '../worker/form.js';

const ORIGIN = 'https://example.org';
const ENV = { TURNSTILE_SECRET: 'real-secret', FORM_TO: 'board@example.net, second@example.net', FORM_FROM: 'website@example.org', SITE_NAME: 'Choose Joy Outreach' };

function post(fields, { json = true, headers = {}, method = 'POST' } = {}) {
  const body = new URLSearchParams(fields).toString();
  return new Request(`${ORIGIN}/api/form`, {
    method,
    body: method === 'POST' ? body : undefined,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: ORIGIN,
      'Sec-Fetch-Site': 'same-origin',
      Referer: `${ORIGIN}/contact?topic=volunteer`,
      ...(json ? { Accept: 'application/json' } : {}),
      ...headers,
    },
  });
}

const CONTACT = { 'form-name': 'contact', 'bot-field': '', name: 'Jane Doe', email: 'jane@example.com', topic: 'Volunteering with us', message: 'Hello!\nCan I help?', updates: 'Yes', 'cf-turnstile-response': 'token-123' };

function deps({ human = true, sendFails = false, failFor = [] } = {}) {
  const calls = { verify: [], send: [] };
  return {
    calls,
    verifyTurnstile: async (args) => { calls.verify.push(args); return human ? { ok: true } : { ok: false, codes: ['invalid-input-response'] }; },
    sendEmail: async (msg) => { if (sendFails || failFor.includes(msg.to)) throw new Error('boom'); calls.send.push(msg); },
  };
}

/* Collect console.error (and console.warn) lines instead of printing them. */
async function quietErrors(fn, { warnings } = {}) {
  const lines = [];
  const original = { error: console.error, warn: console.warn };
  console.error = (...args) => lines.push(args.join(' '));
  console.warn = (...args) => (warnings ? warnings.push(args.join(' ')) : lines.push(args.join(' ')));
  try { await fn(); } finally { Object.assign(console, original); }
  return lines;
}

/* An error shaped like the ones Cloudflare's email binding throws. */
const cloudflareError = (code, message = 'refused') => Object.assign(new Error(message), { code });

test('a good contact message is checked by Turnstile and emailed to every recipient', async () => {
  const d = deps();
  const res = await handleForm(post(CONTACT), ENV, d);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(d.calls.verify.length, 1);
  assert.equal(d.calls.verify[0].action, 'contact');
  assert.equal(d.calls.verify[0].hostname, 'example.org');
  assert.equal(d.calls.verify[0].secret, 'real-secret');
  assert.deepEqual(d.calls.send.map((m) => m.to), ['board@example.net', 'second@example.net']);
  const msg = d.calls.send[0];
  assert.deepEqual(Object.keys(msg).sort(), ['from', 'replyTo', 'subject', 'text', 'to']);
  assert.deepEqual(msg.from, { email: 'website@example.org', name: 'Choose Joy Outreach website' });
  assert.equal(msg.to, 'board@example.net');
  assert.equal(msg.replyTo, 'jane@example.com');
  assert.equal(msg.subject, 'Website message: Volunteering with us (Jane Doe)');
  assert.match(msg.text, /Name: Jane Doe/);
  assert.match(msg.text, /Email updates: Yes, please add them to the updates list/);
  assert.match(msg.text, /Message:\nHello!\nCan I help\?/);
  assert.match(msg.text, /Reply to this email to answer Jane Doe directly\./);
  assert.match(msg.text, /Sent from https:\/\/example\.org\/contact on /);
  assert.doesNotMatch(msg.text, /\r/);
});

test('without JavaScript the browser is redirected to a page', async () => {
  const ok = await handleForm(post(CONTACT, { json: false }), ENV, deps());
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('Location'), '/thanks');
  const bad = await handleForm(post({ ...CONTACT, email: 'not-an-email' }, { json: false }), ENV, deps());
  assert.equal(bad.status, 303);
  assert.equal(bad.headers.get('Location'), '/message-not-sent');
});

test('the trip interest form sends its own fields', async () => {
  const d = deps();
  const res = await handleForm(post({ 'form-name': 'trip-interest', name: 'Sam Lee', email: 'sam@example.com', phone: '512 555 0100', home: 'Georgetown', message: '', 'cf-turnstile-response': 't' }), ENV, d);
  assert.equal(res.status, 200);
  const msg = d.calls.send[0];
  assert.equal(msg.subject, 'Malawi 2027 trip interest: Sam Lee');
  const body = msg.text;
  assert.match(body, /Phone: 512 555 0100/);
  assert.match(body, /City or home church: Georgetown/);
  assert.match(body, /\(left blank\)/);
  assert.match(body, /Email updates: No/);
  assert.equal(d.calls.verify[0].action, 'trip-interest');
});

test('the honeypot field drops the message quietly', async () => {
  const d = deps();
  const res = await handleForm(post({ ...CONTACT, 'bot-field': 'http://spam.example' }), ENV, d);
  assert.equal(res.status, 200);
  assert.equal(d.calls.verify.length, 0);
  assert.equal(d.calls.send.length, 0);
});

test('missing or wrong fields get a plain-language answer and send nothing', async () => {
  for (const [fields, words] of [
    [{ ...CONTACT, name: '   ' }, /add your name/],
    [{ ...CONTACT, email: 'jane@' }, /check your email/],
    [{ ...CONTACT, message: '' }, /write a message/],
    [{ ...CONTACT, message: 'x'.repeat(5001) }, /too long/],
    [{ ...CONTACT, 'form-name': 'newsletter' }, /didn\u2019t recognise/],
    [{ ...CONTACT, 'form-name': 'constructor' }, /didn\u2019t recognise/],
    [{ ...CONTACT, 'cf-turnstile-response': '' }, /spam check to finish/],
  ]) {
    const d = deps();
    const res = await handleForm(post(fields), ENV, d);
    assert.ok(res.status >= 400, `status ${res.status} for ${JSON.stringify(fields).slice(0, 60)}`);
    const out = await res.json();
    assert.equal(out.ok, false);
    assert.match(out.message, words);
    assert.equal(d.calls.send.length, 0);
  }
});

test('a failed Turnstile check is refused', async () => {
  const d = deps({ human: false });
  const res = await handleForm(post(CONTACT), ENV, d);
  assert.equal(res.status, 403);
  assert.equal(d.calls.send.length, 0);
});

test('posts from other sites are refused', async () => {
  const d = deps();
  const a = await handleForm(post(CONTACT, { headers: { Origin: 'https://evil.example' } }), ENV, d);
  assert.equal(a.status, 403);
  const b = await handleForm(post(CONTACT, { headers: { 'Sec-Fetch-Site': 'cross-site' } }), ENV, d);
  assert.equal(b.status, 403);
  assert.equal(d.calls.verify.length, 0);
});

test('only POST, only form bodies, and nothing huge', async () => {
  const get = await handleForm(post(CONTACT, { method: 'GET' }), ENV, deps());
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('Allow'), 'POST');
  const jsonBody = await handleForm(new Request(`${ORIGIN}/api/form`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: ORIGIN } }), ENV, deps());
  assert.equal(jsonBody.status, 415);
  const huge = await handleForm(post({ ...CONTACT, message: 'x'.repeat(70000) }), ENV, deps());
  assert.equal(huge.status, 413);
});

test('the handler refuses to run until it is configured', async () => {
  for (const env of [{ ...ENV, TURNSTILE_SECRET: '' }, { ...ENV, FORM_TO: '' }, { ...ENV, FORM_FROM: '' }, { ...ENV, FORM_TO: 'not an address' }]) {
    const d = deps();
    const res = await handleForm(post(CONTACT), env, d);
    assert.equal(res.status, 503);
    assert.equal(d.calls.send.length, 0);
  }
});

test('a sending failure is reported, not hidden', async () => {
  let res;
  const logged = await quietErrors(async () => { res = await handleForm(post(CONTACT), ENV, deps({ sendFails: true })); });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).ok, false);
  assert.equal(logged.length, 2);
});

test('one inbox that fails does not stop the others or tell the visitor it failed', async () => {
  for (const [bad, good] of [['second@example.net', 'board@example.net'], ['board@example.net', 'second@example.net']]) {
    const d = deps({ failFor: [bad] });
    let res;
    const logged = await quietErrors(async () => { res = await handleForm(post(CONTACT), ENV, d); });
    assert.equal(res.status, 200);
    assert.deepEqual(d.calls.send.map((m) => m.to), [good]);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /inbox [12] of 2 failed/);
  }
});

test('a huge body with no Content-Length is cut off early, before anything is checked', async () => {
  let pulled = 0;
  const chunk = new TextEncoder().encode(`message=${'x'.repeat(16 * 1024 - 8)}`);
  const body = new ReadableStream({
    pull(controller) {
      if (pulled >= 20 * 1024 * 1024) return controller.close();
      pulled += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  const req = new Request(`${ORIGIN}/api/form`, { method: 'POST', body, duplex: 'half', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ORIGIN, Accept: 'application/json' } });
  assert.equal(req.headers.get('Content-Length'), null);
  const d = deps();
  const res = await handleForm(req, ENV, d);
  assert.equal(res.status, 413);
  assert.ok(pulled < 512 * 1024, `read ${pulled} bytes before stopping`);
  assert.equal(d.calls.verify.length, 0);
});

test('line breaks count once toward the message limit', async () => {
  /* 150 lines: 4,949 characters as typed and emailed, 5,098 as the browser sends them (CRLF). */
  const message = Array.from({ length: 150 }, () => 'x'.repeat(32)).join('\r\n');
  const d = deps();
  const res = await handleForm(post({ ...CONTACT, message }), ENV, d);
  assert.equal(res.status, 200);
  assert.match(d.calls.send[0].text, /x{32}\nx{32}/);
  const tooLong = await handleForm(post({ ...CONTACT, message: `${'y'.repeat(4999)}\r\nyy` }), ENV, deps());
  assert.equal(tooLong.status, 400);
});

test('nothing a visitor types can add an email header', async () => {
  const d = deps();
  const res = await handleForm(post({ ...CONTACT, name: 'Eve\r\nBcc: victim@example.com', topic: 'x\nCc: a@b.co', email: 'eve@example.com\r\nBcc: x@y.co' }), ENV, d);
  /* The address with a line break is not a valid address, so it is refused outright. */
  assert.equal(res.status, 400);
  const d2 = deps();
  await handleForm(post({ ...CONTACT, name: 'Eve\r\nBcc: victim@example.com', topic: 'x\nCc: a@b.co' }), ENV, d2);
  const msg = d2.calls.send[0];
  assert.deepEqual(Object.keys(msg).sort(), ['from', 'replyTo', 'subject', 'text', 'to'], 'no cc, bcc or extra headers');
  assert.equal(msg.subject, 'Website message: x Cc: a@b.co (Eve Bcc: victim@example.com)');
  assert.doesNotMatch(msg.subject, /[\r\n]/);
});

test('non-English names reach the subject as typed, and the time is in Central time', () => {
  const values = { name: 'Zoë Ñúñez 李', email: 'z@example.com', topic: 'Giving', message: 'Merci', updates: false };
  const msg = composeEmail({ form: FORMS.contact, values, from: 'website@example.org', fromName: 'Site', to: 'a@example.net', replyTo: 'z@example.com', page: ORIGIN, date: new Date('2026-12-20T18:00:00Z') });
  assert.equal(msg.subject, 'Website message: Giving (Zoë Ñúñez 李)');
  assert.match(msg.text, /Dec 20, 2026, 12:00\u202fPM Central time|Dec 20, 2026, 12:00 PM Central time/);
  const noReply = composeEmail({ form: FORMS.contact, values, from: 'website@example.org', fromName: 'Site', to: 'a@example.net', replyTo: '', page: ORIGIN });
  assert.equal('replyTo' in noReply, false);
  assert.match(noReply.text, /couldn\u2019t be set up for one-click replies/);
});

test('if Cloudflare refuses the visitor\u2019s address as a reply address, the message still goes out without it', async () => {
  const sent = [];
  let attempts = 0;
  const d = deps();
  d.sendEmail = async (msg) => {
    attempts++;
    if (msg.replyTo) throw cloudflareError('E_VALIDATION_ERROR', 'invalid reply_to');
    sent.push(msg);
  };
  const warnings = [];
  let res;
  const logged = await quietErrors(async () => { res = await handleForm(post(CONTACT), ENV, d); }, { warnings });
  assert.equal(res.status, 200);
  assert.deepEqual(sent.map((m) => m.to), ['board@example.net', 'second@example.net']);
  assert.ok(sent.every((m) => !('replyTo' in m) && /jane@example\.com/.test(m.text) && /one-click replies/.test(m.text)));
  assert.equal(attempts, 3, 'the second inbox is not tried with the refused address again');
  assert.equal(logged.length, 0);
  assert.equal(warnings.length, 1);
});

test('other sending errors are not retried, and their Cloudflare code is logged', async () => {
  let attempts = 0;
  const d = deps();
  d.sendEmail = async () => { attempts++; throw cloudflareError('E_RECIPIENT_SUPPRESSED', 'recipient is suppressed'); };
  let res;
  const logged = await quietErrors(async () => { res = await handleForm(post(CONTACT), ENV, d); });
  assert.equal(res.status, 502);
  assert.equal(attempts, 2);
  assert.match(logged[0], /inbox 1 of 2 failed: E_RECIPIENT_SUPPRESSED: recipient is suppressed/);
  const validation = deps();
  let tries = 0;
  validation.sendEmail = async () => { tries++; throw cloudflareError('E_VALIDATION_ERROR'); };
  await quietErrors(async () => { res = await handleForm(post(CONTACT), ENV, validation); });
  assert.equal(res.status, 502);
  assert.equal(tries, 4, 'with and without the reply address, once per inbox, then it gives up');
});

test('the Worker hands Cloudflare a plain message object, and passes other addresses on', async () => {
  const { default: worker } = await import('../worker/index.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ success: true, action: 'contact', hostname: 'example.org' }));
  try {
    const sent = [];
    const env = { ...ENV, SEND_EMAIL: { send: async (m) => { sent.push(m); return { messageId: 'id-1' }; } } };
    const res = await worker.fetch(post(CONTACT), env);
    assert.equal(res.status, 200);
    assert.equal(sent.length, 2);
    assert.equal(Object.getPrototypeOf(sent[0]), Object.prototype, 'a plain object, not a wrapper');
    assert.deepEqual(Object.keys(sent[0]).sort(), ['from', 'replyTo', 'subject', 'text', 'to']);
    assert.deepEqual(sent[0].from, { email: 'website@example.org', name: 'Choose Joy Outreach website' });
    assert.equal(sent[0].to, 'board@example.net');
    assert.equal(sent[0].replyTo, 'jane@example.com');
    assert.match(sent[0].text, /Message:\nHello!/);
    let missing;
    await quietErrors(async () => { missing = await worker.fetch(post(CONTACT), ENV); });
    assert.equal(missing.status, 502, 'without the email binding the visitor is told it failed');
  } finally {
    globalThis.fetch = realFetch;
  }
  const other = await worker.fetch(new Request(`${ORIGIN}/api/other`), {});
  assert.equal(other.status, 404);
  const page = await worker.fetch(new Request(`${ORIGIN}/give`), { ASSETS: { fetch: async () => new Response('a page') } });
  assert.equal(await page.text(), 'a page');
});

test('text helpers', () => {
  assert.equal(oneLine(' a\r\n b\t c ', 100), 'a b c');
  assert.equal(oneLine('abcdef', 3), 'abc');
  assert.equal(multiLine('a\r\nb\u0007c', 100), 'a\nbc');
  assert.ok(isEmail('first.last+tag@sub.example.org'));
  for (const bad of ['a@b', 'a b@c.org', 'a@b.c', '<a@b.org>', 'a@b.org\n', '']) assert.equal(isEmail(bad), false, bad);
});

test('validate keeps only known fields', () => {
  const data = new URLSearchParams({ name: 'A', email: 'a@example.com', message: 'hi', extra: 'ignored' });
  const { values } = validate(FORMS.contact, data);
  assert.deepEqual(Object.keys(values).sort(), ['email', 'message', 'name', 'topic', 'updates']);
});

test('verifyTurnstile checks the action and hostname for real keys', async () => {
  const answer = (out) => async () => new Response(JSON.stringify(out));
  const base = { secret: 'real', token: 't', action: 'contact', hostname: 'example.org' };
  assert.deepEqual(await verifyTurnstile({ ...base, fetchImpl: answer({ success: true, action: 'contact', hostname: 'example.org' }) }), { ok: true });
  assert.equal((await verifyTurnstile({ ...base, fetchImpl: answer({ success: true, action: 'other', hostname: 'example.org' }) })).ok, false);
  assert.equal((await verifyTurnstile({ ...base, fetchImpl: answer({ success: true, action: 'contact', hostname: 'evil.example' }) })).ok, false);
  assert.equal((await verifyTurnstile({ ...base, fetchImpl: answer({ success: false, 'error-codes': ['timeout-or-duplicate'] }) })).ok, false);
  assert.equal((await verifyTurnstile({ ...base, fetchImpl: async () => { throw new Error('offline'); } })).ok, false);
});

test('Cloudflare test secrets work only on a developer\u2019s own computer', async () => {
  const testSecret = '1x0000000000000000000000000000000AA';
  const placeholder = async () => new Response(JSON.stringify({ success: true, hostname: 'example.com', action: '' }));
  for (const hostname of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal((await verifyTurnstile({ secret: testSecret, token: 'XXXX.DUMMY.TOKEN.XXXX', action: 'contact', hostname, fetchImpl: placeholder })).ok, true, hostname);
  }
  let asked = false;
  const live = await verifyTurnstile({ secret: testSecret, token: 'XXXX.DUMMY.TOKEN.XXXX', action: 'contact', hostname: 'example.org', fetchImpl: async () => { asked = true; return placeholder(); } });
  assert.deepEqual(live, { ok: false, codes: ['test-secret-outside-local-dev'] });
  assert.equal(asked, false, 'Siteverify is not even asked');
});
