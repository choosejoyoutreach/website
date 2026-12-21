# Choose Joy Outreach website

The public website of Choose Joy Outreach. It's plain HTML pages, built by one small script with no outside code. Cloudflare hosts it. One tiny program on Cloudflare (a "Worker") emails form messages to the ministry.

What it costs: GitHub and Cloudflare are free at this size. Page views are unlimited, the Worker runs only for form messages, and the spam check and email forwarding are free. The only bill is the domain, about $11 a year.

## How a change reaches the website

1. The change is made on its own branch, and a pull request is opened on GitHub.
2. Cloudflare builds that branch and comments on the pull request with a **preview link**. The live site doesn't change yet. Forms on a preview link say they're a preview and send nothing.
3. A board member opens the preview and checks the changed pages on a phone and a computer, then approves the pull request. With the `main` rule switched on (see setup), GitHub won't merge a change until someone other than its author approves it.
4. The pull request is merged into `main`. Cloudflare publishes it, usually within two minutes.
5. If something looks wrong, use **Revert** on the merged pull request. You can also go back to the previous version in the Cloudflare dashboard (the Worker → Deployments).

## Where things are

| What | Where |
|---|---|
| Organisation details: name, EIN, email, mailing address, domain, giving links | `src/site.json` |
| Pages, one file each | `src/pages/` |
| Header, footer and shared blocks | `src/partials/` |
| Look and feel | `public/css/site.css` |
| Photos (sizes listed in `src/images.json`) | `public/images/photos/` |
| Form handler | `worker/form.js` |
| Cloudflare settings | `wrangler.jsonc` |
| Checks that run before anything is published | `tests/` |

## Commands

You need Node.js 22 or newer. Run `npm install` once to get Cloudflare's tool.

| Command | What it does |
|---|---|
| `npm test` | Checks the form handler and the build |
| `npm run build` | Review build into `review/`, with missing details highlighted |
| `npm run build:deploy` | Exactly what Cloudflare builds, into `dist/` |
| `npm run dev` | Runs the site with Cloudflare's local server at http://localhost:8787. Copy `.dev.vars.example` to `.dev.vars` first. To try the forms, put Cloudflare's test key `1x00000000000000000000AA` in `turnstileSiteKey`, and before launch also set `"forms": "live"`. Don't commit that change: Cloudflare's builds refuse test keys. Messages are saved as files, not sent. |
| `npm run check` | Asks Cloudflare's tool to check the settings without publishing anything |

## One-time setup

A board member does this once, signed in to their own accounts. It takes about an hour. Every step that needs a password, a payment or an approval is theirs to do.

### GitHub

1. **Create the organization.** Profile picture → Settings → Organizations → New organization → Free. Use a ministry email address if there is one.
2. **Require two-step sign-in.** In the organization: Settings → Authentication security → "Require two-factor authentication for everyone in your organization".
3. **Add a second owner.** Settings → People → Invite member, role Owner. GitHub recommends never having fewer than two owners.
4. **Create the repository.** The person who maintains the site creates it from the site folder, which also uploads the site: `gh repo create <organization>/website --public --source . --remote origin --push`. Its default branch must be `main`. The build treats every other branch as a preview, and preview forms send nothing.
5. **Protect `main`.** In the repository: Settings → Rules → Rulesets → New ruleset → New branch ruleset.
   - Name: `Protect main`. Set Enforcement status to **Active**, since it starts as Disabled.
   - Target branches: Add target → Include default branch.
   - Keep "Restrict deletions" and "Block force pushes" on.
   - Turn on "Require a pull request before merging", with 1 required approval and "Dismiss stale pull request approvals when new commits are pushed".
   - Leave "Require approval of the most recent reviewable push" off. With only two people, it can leave a change that nobody is allowed to approve.
   - Leave the bypass list empty.

   GitHub enforces rulesets free of charge only on **public** repositories. A private repository needs the GitHub Team plan, at $4 per person per month. Without either, approvals are a habit rather than a lock.

### Cloudflare

1. **Create the account** with a ministry email address, turn on two-step sign-in, and add a second administrator under Manage Account → Members.
2. **Connect the repository.** Workers & Pages → Create application → GitHub. Sign in to GitHub, authorize "Cloudflare Workers and Pages", and install it on the organization with **Only select repositories**, choosing this one. Only an organization owner can install it.
3. **Build settings:**

   | Setting | Value |
   |---|---|
   | Worker name | `choose-joy-outreach`. It must match `name` in `wrangler.jsonc`. |
   | Build command | `npm test && npm run build:deploy` |
   | Deploy command | `npx wrangler deploy` (the default) |
   | Preview command | `npx wrangler preview` (the default) |
   | Root directory | leave empty |

4. **Save and Deploy.** The review draft appears at `choose-joy-outreach.<account name>.workers.dev`.
5. **Branch control.** In the Worker's Settings → Build → Branch control, check that the production branch is `main` and tick "Enable Preview Builds". From then on every pull request gets a preview link.

## Before launch

Until launch day, Cloudflare publishes the **review draft**:

- Gold notes mark the details still to add. The build lists them too.
- A draft bar runs along the bottom.
- Every page is marked noindex, so search engines don't list it.
- The forms say they're a preview, and they send nothing.

## Launching

**In Cloudflare (a board member):**

1. **Domain.** Buy the domain through Cloudflare (the Worker's Domains tab, or Domains → Register), in the ministry's legal name.
2. **Email.** Turn on Email Routing for the domain (under Email Service). Create the public address, for example `hello@` followed by the domain, and forward it to the board's inbox. Verify each receiving inbox by clicking the link in Cloudflare's email.
3. **DMARC.** Email Routing doesn't add a DMARC record. Add exactly one, a TXT record named `_dmarc` with the value `v=DMARC1; p=none`, so mail from the domain is trusted.
4. **Spam check.** Turnstile → Add widget, mode Managed, hostname: the domain. Adding the domain also covers www and other subdomains.
5. **Secrets.** In the Worker → Settings → Variables and Secrets, add two secrets:
   - `TURNSTILE_SECRET`: the widget's secret key.
   - `FORM_TO`: the verified inbox that receives form messages. Separate several with commas.

**One pull request.** The launch build stops while anything is missing or still a placeholder, so its check stays red until everything is ready.

1. In `src/site.json`, fill in:
   - `ein`
   - `email`
   - `mailingAddress`
   - `baseUrl`, for example `https://example.org`, with no slash at the end
   - `turnstileSiteKey`: the widget's site key, which is public

   Then set `"forms": "live"` and `"live": true`.
2. In `wrangler.jsonc`:
   - Set `FORM_FROM` to an address on the domain, for example `website@` followed by the domain.
   - Add the domain and its www version under `"routes"`, as the comment in the file shows. A Custom Domain covers only its exact name, so www needs its own entry.
   - Set `"workers_dev": false`, so the workers.dev address stops serving the live site.

**After it's live:**

- Send a test message through both forms.
- Optional: in Cloudflare, create a redirect rule from the template "Redirect from WWW to root", so www addresses switch to the main one. Every page already tells search engines which address is the main one.
- Turn on Web Analytics for the domain in Cloudflare. It uses no cookies, and the site's security rules already allow it. If no visits show up after a day, add Cloudflare's snippet to `src/layout.html`.

## Rules for this repository

- Never put passwords, keys, tokens or personal phone numbers and emails here. Cloudflare keeps the two secrets.
- Passport, medical and emergency-contact details for trips never go on the website or in this repository.
- The GitHub organization and the Cloudflare account belong to the ministry. Each has at least two administrators, and every administrator uses two-step sign-in.
- If the repository is public, everything in it, including pull request comments, is public too. Discuss private matters by email or in board meetings.
