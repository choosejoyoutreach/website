/*
  Choose Joy Outreach · website form handler.

  The contact form and the Malawi trip interest form post here (POST /api/form). The handler checks the
  message, asks Cloudflare Turnstile whether a person sent it, and emails it to the ministry's inbox with
  Reply-To set to the sender, so answering is one click.

  This file has no Cloudflare-only imports, so the tests in tests/ can run it in plain Node.
  worker/index.js connects it to Cloudflare Email Sending, which writes the email's headers, signs it for our
  domain and delivers it.

  Settings
    Secrets, set in the Cloudflare dashboard (the Worker → Settings → Variables and Secrets):
      TURNSTILE_SECRET  the Turnstile widget's secret key
      FORM_TO           where messages go: one address, or several separated by commas. Each must be a verified
                        destination address in this Cloudflare account (Email Routing → Destination addresses).
    Plain settings, kept in wrangler.jsonc "vars". Every deploy resets plain settings to the values in that file,
    so change them there, never in the dashboard:
      FORM_FROM         the sending address on our own domain, for example website@<our domain>. It must match
                        "allowed_sender_addresses" on the email binding in wrangler.jsonc exactly.
      SITE_NAME         shown as the sender's name
  Until TURNSTILE_SECRET, FORM_TO and FORM_FROM are all set, the handler tells visitors their message didn't send
  rather than accept it and lose it. The production build also refuses to run while FORM_FROM is empty.
*/

const MAX_BYTES = 64 * 1024;
const TIME_ZONE = 'America/Chicago';
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/* Cloudflare's published Turnstile test secrets. The always-pass one accepts a fixed dummy token that anyone can
   copy, so test secrets count only on a developer's own computer. Their answers carry a placeholder hostname and
   no action, so those two checks are skipped for them there. */
const TEST_SECRETS = new Set([
  '1x0000000000000000000000000000000AA',
  '2x0000000000000000000000000000000AA',
  '3x0000000000000000000000000000000AA',
]);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/* The fields each form may send. Anything else in the post is ignored. */
export const FORMS = {
  contact: {
    intro: 'New message from the website contact form.',
    fields: {
      name: { label: 'Name', required: 'Please add your name.', max: 120 },
      email: { label: 'Email', required: 'Please add your email address.', max: 254, email: true },
      topic: { label: 'Topic', max: 80 },
      message: { label: 'Message', required: 'Please write a message.', max: 5000, multiline: true },
      updates: { label: 'Email updates', flag: true },
    },
    subject: (v) => `Website message: ${v.topic || 'A general question'} (${v.name})`,
  },
  'trip-interest': {
    intro: 'New interest in the Malawi 2027 trip, from the website.',
    fields: {
      name: { label: 'Name', required: 'Please add your name.', max: 120 },
      email: { label: 'Email', required: 'Please add your email address.', max: 254, email: true },
      phone: { label: 'Phone', max: 40 },
      home: { label: 'City or home church', max: 160 },
      message: { label: 'How they would like to serve, or what they would like to know', max: 5000, multiline: true },
      updates: { label: 'Email updates', flag: true },
    },
    subject: (v) => `Malawi 2027 trip interest: ${v.name}`,
  },
};

const SAY = {
  method: 'This address only accepts form messages.',
  origin: 'This form can only be sent from our website.',
  tooBig: 'That message is too long. Please shorten it and send it again.',
  unreadable: 'Sorry, we couldn\u2019t read that message. Please try again.',
  unknownForm: 'Sorry, we didn\u2019t recognise that form. Please reload the page and try again.',
  badEmail: 'Please check your email address.',
  noToken: 'Please wait a moment for the spam check to finish, then send again.',
  botCheck: 'We couldn\u2019t confirm the spam check. Please reload the page and try again.',
  notSent: 'Sorry, your message didn\u2019t send. Please try again in a moment.',
};

/* One line of text: no control characters (so nothing can sneak into an email header), single spaces. */
export function oneLine(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/* A paragraph or more: keeps line breaks and tabs, drops other control characters. */
export function multiLine(value, max) {
  return String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]+/g, '').trim().slice(0, max);
}

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/;
export const isEmail = (s) => s.length <= 254 && EMAIL.test(s);

/* Check one form's fields. Returns the cleaned values, or the first problem in words a visitor understands. */
export function validate(form, data) {
  const values = {};
  for (const [key, spec] of Object.entries(form.fields)) {
    const raw = data.get(key);
    if (spec.flag) { values[key] = raw != null && String(raw) !== ''; continue; }
    const text = String(raw ?? '');
    if (text.length > spec.max * 2) return { error: SAY.tooBig };
    values[key] = spec.multiline ? multiLine(text, spec.max) : oneLine(text, spec.max);
    /* Browsers send each line break as two characters (CRLF); count it once, as it will be emailed. */
    if (spec.multiline && text.replace(/\r\n?/g, '\n').trim().length > spec.max) return { error: SAY.tooBig };
    if (spec.required && !values[key]) return { error: spec.required };
    if (spec.email && values[key] && !isEmail(values[key])) return { error: SAY.badEmail };
  }
  return { values };
}

/* Ask Turnstile whether a person filled in the form. */
export async function verifyTurnstile({ secret, token, ip, idempotencyKey, action, hostname, fetchImpl = fetch }) {
  const testing = TEST_SECRETS.has(secret);
  if (testing && !LOCAL_HOSTS.has(hostname)) return { ok: false, codes: ['test-secret-outside-local-dev'] };
  const body = new FormData();
  body.append('secret', secret);
  body.append('response', token);
  if (ip) body.append('remoteip', ip);
  if (idempotencyKey) body.append('idempotency_key', idempotencyKey);
  let out;
  try {
    const res = await fetchImpl(SITEVERIFY, { method: 'POST', body, signal: AbortSignal.timeout(8000) });
    out = await res.json();
  } catch (err) {
    return { ok: false, codes: ['siteverify-unreachable'] };
  }
  if (!out || out.success !== true) return { ok: false, codes: (out && out['error-codes']) || [] };
  if (!testing) {
    if (action && out.action !== action) return { ok: false, codes: ['action-mismatch'] };
    if (hostname && out.hostname !== hostname) return { ok: false, codes: ['hostname-mismatch'] };
  }
  return { ok: true };
}

export function formatWhen(date) {
  return `${new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, dateStyle: 'medium', timeStyle: 'short' }).format(date)} Central time`;
}

/* The email, in the shape Cloudflare Email Sending takes. Cloudflare writes the Date, Message-ID and MIME headers
   and encodes the text, so nothing here builds raw headers. Without replyTo, the message says how to answer instead. */
export function composeEmail({ form, values, from, fromName, to, replyTo, page, date = new Date() }) {
  const lines = [form.intro, ''];
  for (const [key, spec] of Object.entries(form.fields)) {
    if (spec.flag) {
      lines.push(`${spec.label}: ${values[key] ? 'Yes, please add them to the updates list' : 'No'}`);
    } else if (spec.multiline) {
      lines.push('', `${spec.label}:`, values[key] || '(left blank)', '');
    } else if (values[key]) {
      lines.push(`${spec.label}: ${values[key]}`);
    }
  }
  lines.push(
    '',
    replyTo
      ? `Reply to this email to answer ${values.name} directly.`
      : `Their email address couldn\u2019t be set up for one-click replies. Check it, then write to ${values.name} directly.`,
    `Sent from ${page} on ${formatWhen(date)}.`,
  );
  const message = {
    from: { email: from, name: fromName },
    to,
    subject: form.subject(values),
    text: lines.join('\n').replace(/\n{3,}/g, '\n\n'),
  };
  if (replyTo) message.replyTo = replyTo;
  return message;
}

/* One line for the log: Cloudflare's error code (such as E_RECIPIENT_SUPPRESSED) and its message. */
const describe = (err) => (err && typeof err === 'object' ? [err.code || err.name, err.message].filter(Boolean).join(': ') : String(err));

/* Read the request body, but stop as soon as it passes max bytes, so a huge upload (with no Content-Length, or a
   false one) can't fill the Worker's memory. Returns null when the body is too big. */
async function readCapped(request, max) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function respond(wantsJson, ok, status, message) {
  if (wantsJson) {
    return new Response(JSON.stringify(ok ? { ok: true } : { ok: false, message }), {
      status: ok ? 200 : status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE },
    });
  }
  /* Without JavaScript the browser follows this to a page that says what happened. */
  return new Response(null, { status: 303, headers: { Location: ok ? '/thanks' : '/message-not-sent', ...NO_STORE } });
}

/*
  The whole request, start to finish. deps.verifyTurnstile and deps.sendEmail are passed in so tests can
  stand in for Cloudflare. Returns JSON when the page's script asks for it, otherwise a redirect.
*/
export async function handleForm(request, env, deps) {
  const wantsJson = (request.headers.get('Accept') || '').includes('application/json');
  const fail = (status, message) => respond(wantsJson, false, status, message);

  if (request.method !== 'POST') {
    return new Response(SAY.method, { status: 405, headers: { Allow: 'POST', 'Content-Type': 'text/plain; charset=utf-8', ...NO_STORE } });
  }
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return fail(403, SAY.origin);
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite && !['same-origin', 'none'].includes(fetchSite)) return fail(403, SAY.origin);
  if (Number(request.headers.get('Content-Length') || 0) > MAX_BYTES) return fail(413, SAY.tooBig);
  if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)\b/i.test(request.headers.get('Content-Type') || '')) return fail(415, SAY.unreadable);

  let data;
  try {
    const raw = await readCapped(request, MAX_BYTES);
    if (!raw) return fail(413, SAY.tooBig);
    data = await new Response(raw, { headers: { 'Content-Type': request.headers.get('Content-Type') } }).formData();
  } catch {
    return fail(400, SAY.unreadable);
  }

  const formName = String(data.get('form-name') || '');
  const form = Object.hasOwn(FORMS, formName) ? FORMS[formName] : null;
  if (!form) return fail(400, SAY.unknownForm);

  /* The hidden "leave this empty" field: people never see it, simple bots fill it in. Say thanks and drop it. */
  if (String(data.get('bot-field') || '').trim()) return respond(wantsJson, true, 200);

  const checked = validate(form, data);
  if (checked.error) return fail(400, checked.error);

  const recipients = String(env.FORM_TO || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!env.TURNSTILE_SECRET || !env.FORM_FROM || !recipients.length || !recipients.every(isEmail) || !isEmail(env.FORM_FROM)) {
    console.error('form handler: TURNSTILE_SECRET, FORM_TO and FORM_FROM must all be set');
    return fail(503, SAY.notSent);
  }

  const token = String(data.get('cf-turnstile-response') || '');
  if (!token) return fail(400, SAY.noToken);
  const human = await deps.verifyTurnstile({
    secret: env.TURNSTILE_SECRET,
    token,
    ip: request.headers.get('CF-Connecting-IP') || '',
    idempotencyKey: crypto.randomUUID(),
    action: formName,
    hostname: url.hostname,
  });
  if (!human.ok) {
    console.warn(`form handler: Turnstile said no (${(human.codes || []).join(', ') || 'no reason given'})`);
    return fail(403, SAY.botCheck);
  }

  const referer = request.headers.get('Referer') || '';
  const page = referer.startsWith(`${url.origin}/`) ? oneLine(referer.split(/[?#]/)[0], 300) : url.origin;
  const base = { form, values: checked.values, from: env.FORM_FROM, fromName: `${env.SITE_NAME || 'Website'} website`, page };
  let replyTo = checked.values.email;
  const sendTo = async (to) => {
    if (replyTo) {
      try {
        return await deps.sendEmail(composeEmail({ ...base, to, replyTo }));
      } catch (err) {
        if (!err || err.code !== 'E_VALIDATION_ERROR') throw err;
      }
      /* Cloudflare checks addresses more strictly than the form does. If it refused the visitor's address as the
         reply address, send without one (the address is still in the message) and leave it off for the other inboxes. */
      await deps.sendEmail(composeEmail({ ...base, to, replyTo: '' }));
      replyTo = '';
      console.warn('form handler: Cloudflare refused the visitor\u2019s address as a reply address, so it was left off');
      return undefined;
    }
    return deps.sendEmail(composeEmail({ ...base, to, replyTo: '' }));
  };

  /* Each inbox gets its own copy. One that can't be reached (say, an address not yet verified in this Cloudflare
     account, or one Cloudflare has paused after a bounce or a spam report) is logged, and the visitor is told the
     message failed only if no inbox got it, so a retry never duplicates. */
  let sent = 0;
  for (const [i, to] of recipients.entries()) {
    try {
      await sendTo(to);
      sent++;
    } catch (err) {
      console.error(`form handler: sending to inbox ${i + 1} of ${recipients.length} failed: ${describe(err)}`);
    }
  }
  if (!sent) return fail(502, SAY.notSent);
  console.log(`form handler: sent a ${formName} message to ${sent} of ${recipients.length} inboxes`);
  return respond(wantsJson, true, 200);
}
