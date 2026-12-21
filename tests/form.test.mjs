/* Tests for the form handler. Run with: npm test (plain Node, no Cloudflare account needed). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleForm, composeEmail, headerText, oneLine, multiLine, isEmail, validate, verifyTurnstile, FORMS } from '../worker/form.js';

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

/* Collect console.error lines instead of printing them. */
async function quietErrors(fn) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(' '));
  try { await fn(); } finally { console.error = original; }
  return lines;
}

const decodeBody = (raw) => Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');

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
  const raw = d.calls.send[0].raw;
  assert.match(raw, /^From: "Choose Joy Outreach website" <website@example\.org>\r\n/);
  assert.match(raw, /\r\nTo: <board@example\.net>\r\n/);
  assert.match(raw, /\r\nReply-To: <jane@example\.com>\r\n/);
  assert.match(raw, /\r\nSubject: Website message: Volunteering with us \(Jane Doe\)\r\n/);
  const body = decodeBody(raw);
  assert.match(body, /Name: Jane Doe/);
  assert.match(body, /Email updates: Yes, please add them to the updates list/);
  assert.match(body, /Message:\r\nHello!\r\nCan I help\?/);
  assert.match(body, /Sent from https:\/\/example\.org\/contact on /);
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
  const raw = d.calls.send[0].raw;
  assert.match(raw, /Subject: Malawi 2027 trip interest: Sam Lee\r\n/);
  const body = decodeBody(raw);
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
  assert.match(decodeBody(d.calls.send[0].raw), /x{32}\r\nx{32}/);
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
  const headers = d2.calls.send[0].raw.split('\r\n\r\n')[0];
  assert.doesNotMatch(headers, /\r\nBcc:/i);
  assert.doesNotMatch(headers, /\r\nCc:/i);
  assert.match(headers, /Subject: Website message: x Cc: a@b\.co \(Eve Bcc: victim@example\.com\)/);
});

test('non-English names are encoded correctly in the subject', () => {
  const values = { name: 'Zoë Ñúñez 李', email: 'z@example.com', topic: 'Giving', message: 'Merci', updates: false };
  const raw = composeEmail({ form: FORMS.contact, values, from: 'website@example.org', fromName: 'Site', to: 'a@example.net', page: ORIGIN, date: new Date('2026-12-20T18:00:00Z'), id: 'fixed' });
  const subject = raw.match(/\r\nSubject: ([\s\S]*?)\r\n(?! )/)[1];
  const decoded = subject.split('\r\n ').map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');
  assert.equal(decoded, 'Website message: Giving (Zoë Ñúñez 李)');
  for (const word of subject.split('\r\n ')) assert.ok(word.length <= 75, `encoded word too long: ${word.length}`);
  assert.match(raw, /\r\nDate: Sun, 20 Dec 2026 18:00:00 \+0000\r\n/);
  assert.match(raw, /\r\nMessage-ID: <fixed@example\.org>\r\n/);
  assert.match(decodeBody(raw), /Dec 20, 2026, 12:00\u202fPM Central time|Dec 20, 2026, 12:00 PM Central time/);
});

test('header text helpers', () => {
  assert.equal(headerText('Plain words'), 'Plain words');
  assert.ok(headerText('é'.repeat(100)).split('\r\n ').every((w) => w.length <= 75));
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
