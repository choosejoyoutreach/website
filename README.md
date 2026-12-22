# Choose Joy Outreach website

The public website of Choose Joy Outreach, live at https://choosejoyoutreach.org since 21 December 2026. It's plain HTML pages, built by one small script with no outside code. Cloudflare hosts it. One tiny program on Cloudflare (a "Worker") emails form messages to the ministry.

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
| Organisation details: name, EIN, email, mailing address, domain, giving links (see below) | `src/site.json` |
| Pages, one file each | `src/pages/` |
| Header, footer and shared blocks | `src/partials/` |
| Look and feel | `public/css/site.css` |
| Photos (sizes listed in `src/images.json`) | `public/images/photos/` |
| Form handler | `worker/form.js` |
| Cloudflare settings | `wrangler.jsonc` |
| Checks that run before anything is published | `tests/` |
| Monthly update proposals for Cloudflare's tool | `.github/dependabot.yml` |

**Giving links.** The Give page shows the ministry's Zeffy donation form, connected on 22 December 2026 through two settings under `giving` in `src/site.json`:

- `formUrl`: the form's embed address (`https://www.zeffy.com/en-US/embed/donation-form/…`). The site's security rules (`frame-src` in `build.mjs`) let a page show only Zeffy's `https://www.zeffy.com` and Cloudflare's spam check inside it, so the build stops on any form address that doesn't start with `https://www.zeffy.com/`.
- `pageUrl`: the form's full Zeffy page, not its `/embed/` address. The Give page links to it for Apple Pay, which Zeffy doesn't offer inside an embedded form.
- In Zeffy, leave "Redirect to your own thank-you page" off for this form. Zeffy opens that page inside the embedded form, and the security rules let only Zeffy's own pages load there (this site's pages refuse to be shown in any frame), so donors would see an error right after giving. Zeffy's own thank-you screen works.

If both are emptied, the Give, Questions and Privacy pages switch back to the wording for giving through Somebody Cares Malawi (`partnerUrl`).

The form's frame fits the form exactly. A short script in `src/pages/give.html` loads the form the way Zeffy's own embed script does. It adds `embed-version=v2` and an `embedId` to the form's address, so the form reports its height whenever it changes, and sets the frame to that height, accepting messages only from the form's own frame on `https://www.zeffy.com`. It brings the form back into view after each step and on the thank-you screen, and, like Zeffy's script, turns off express checkout on iPhones. The frame has the settings of Zeffy's v2 embed (`allowpaymentrequest`, and no `allow`), so Apple Pay can't run inside it (Safari needs `allow="payment"`); the "Prefer Apple Pay?" link above the form opens Zeffy's full page instead. So `formUrl` must have nothing after a `?` or `#`, and the build checks this. If the form hasn't reported a height within 10 seconds, the frame takes a fixed height (72rem, or 84rem on phones) and the form scrolls inside it until a report arrives. The script also marks the card live, which shows the form and its notes: if the script can't run, the form can't load either, so the card shows a note pointing to checks and donor-advised funds instead of an empty frame. This hangs on that script alone, not on `site.js`.

One limit is the same in Zeffy's own embed: if a donor's bank asks them to approve the payment, its box appears in the middle of the form, which on a phone can be well above the Donate button. A note under the form tells donors so.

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

A board member does the account steps, signed in to their own accounts. Every step that needs a password, a payment or an approval is theirs to do.

### GitHub

1. **Create the organization.** Profile picture → Settings → Organizations → New organization → Free. Use a ministry email address if there is one.
2. **Require two-step sign-in.** In the organization: Settings → Authentication security → "Require two-factor authentication for everyone in your organization".
3. **Add owners.** On the organization's page, open the People tab → Invite member, and choose the role Owner: a second board member, and the person who maintains the site. GitHub recommends never having fewer than two owners.
4. **Keep email addresses private.** Everyone who makes changes: profile picture → Settings → Emails → tick "Keep my email addresses private" and "Block command line pushes that expose my email". Commits are public, so they should carry GitHub's private noreply address.

### The repository

The maintainer creates it from the site folder, as public, which also uploads the site:
`gh repo create <organization>/website --public --source . --remote origin --push`. Its default branch must be `main`: the build treats every other branch as a preview, and preview forms send nothing.

The maintainer then switches on these settings. An owner can check them in the repository's Settings:

| Where in Settings | Setting |
|---|---|
| General → Features | Wikis, Issues and Projects off. Pull requests: **Collaborators only**, so people outside the organization can't open them. |
| General → Pull Requests | Squash merging only, so each change is one step in the history. Branches are deleted automatically once merged. |
| Actions → General | GitHub Actions disabled. The site doesn't use it, and Dependabot still runs without it. |
| Advanced Security | Secret Protection and Push protection on, so passwords and keys can't be uploaded by mistake. Dependency graph, Dependabot alerts and Dependabot security updates on. Private vulnerability reporting on. |
| Rules → Rulesets | `Protect main`, below. |

**Protect `main`.** To check it, or to set it up by hand: Settings → Rules → Rulesets → New ruleset → New branch ruleset.

- Name: `Protect main`. Set Enforcement status to **Active**, since it starts as Disabled.
- Target branches: Add target → Include default branch.
- Keep "Restrict deletions" and "Block force pushes" on.
- Turn on "Require a pull request before merging", with 1 required approval and "Dismiss stale pull request approvals when new commits are pushed".
- Leave "Require approval of the most recent reviewable push" off. With only two people, it can leave a change that nobody is allowed to approve.
- Leave the bypass list empty.

This rule is free because the repository is public. On a private repository, GitHub enforces it only on paid plans (GitHub Team is $4 per person per month).

Once a month Dependabot proposes updates to Cloudflare's tool, waiting a week after each release so a bad one is caught first (`.github/dependabot.yml`). Merge or close each proposal: one left open for 90 days pauses Dependabot.

### Cloudflare

1. **Use the account that holds the domain.** choosejoyoutreach.org is registered in a Cloudflare account, and its email is set up there. Create the Worker in that same account: Custom Domains and email sending work only for domains in the Worker's own account. Turn on two-step sign-in. Under Manage Account → Members, add a second board member with the role **Super Administrator - All Privileges**, so someone else can manage billing and members too, and ask them to turn on two-step sign-in.
2. **Connect the repository.** Workers & Pages → Create application → GitHub. Sign in to GitHub, authorize "Cloudflare Workers and Pages", and install it on the organization with **Only select repositories**, choosing this one. Only an organization owner can install it. Let Cloudflare create the build token. The token belongs to whoever connects the repository, so if that person leaves the Cloudflare account, builds stop until someone else creates a new one (the Worker → Settings → Build → API token).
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
6. **Make sure the domain renews.** Domain Registration → Manage domains: Auto-renew should be on for choosejoyoutreach.org, which otherwise expires on 24 July 2027. The account's primary payment method must be a card or PayPal: Apple Pay can't renew automatically, and account credit can't pay for domains. Check that the domain's contact email address is verified, because an unverified domain is suspended and both the site and email stop.

### The domain's email (already set up)

As public DNS showed on 20 December 2026:

- **Email Routing** is on, so mail to info@choosejoyoutreach.org is forwarded to the inbox the board chose.
- **Email Sending** is set up, so the website can send form messages as website@choosejoyoutreach.org, signed for the domain.
- **DMARC** is `p=reject`: mail claiming to come from the domain is refused unless Cloudflare sent it. Don't add a second `_dmarc` record. It also means nobody can send as info@ from Gmail or another provider until that provider is set up for the domain.

## Before launch

The site launched on 21 December 2026. This section and the next are kept as a record, and as the steps to follow if the set-up ever has to be rebuilt.

Until launch day, Cloudflare publishes the **review draft**:

- Gold notes mark the details still to add. The build lists them too.
- A draft bar runs along the bottom.
- Every page is marked noindex, so search engines don't list it.
- The forms say they're a preview, and they send nothing.

## Launching

**In Cloudflare (a board member):**

1. **Spam check.** Turnstile → Add widget: name `Website`, hostname `choosejoyoutreach.org` (this also covers www), mode Managed. Send the **site key** to the maintainer; it's public. Keep the **secret key** private.
2. **Where messages go.** Form messages go to the same inbox that info@ forwards to (Email Service → Email Routing → Routing rules shows which). On Cloudflare's free plan the website can send only to verified destination addresses, and info@ itself isn't one, so it sends straight to that inbox. Check that the inbox shows as Verified under Email Routing → Destination addresses. If info@ is ever pointed somewhere else, change `FORM_TO` to match.
3. **Secrets.** In the Worker → Settings → Variables and Secrets, add two secrets:
   - `TURNSTILE_SECRET`: the widget's secret key.
   - `FORM_TO`: the inbox from step 2. Separate several with commas. It's a secret so that personal addresses stay out of this public repository.
4. **HTTPS.** SSL/TLS → Edge Certificates → turn on Always Use HTTPS, and set Minimum TLS Version to TLS 1.2 (done on 21 December 2026). TLS 1.0 and 1.1 are retired, and every current browser uses 1.2 or newer.
5. **Email preview off.** Email Service → Email Sending → choosejoyoutreach.org → Settings → turn off "Enable email preview". It's on by default, and it keeps a full copy of every form message for about seven days, readable by anyone who can open the account.

**The launch pull request (the maintainer).** The launch build stops while anything is missing or still a placeholder, so its check stays red until everything is ready.

1. In `src/site.json`, fill in `ein`, `mailingAddress` and `turnstileSiteKey`, then set `"forms": "live"` and `"live": true`. (`baseUrl` and `email` are already filled in.)
2. In `wrangler.jsonc`, add the domain and its www version under `"routes"`, as the comment in the file shows, and leave `"workers_dev": true` for now. When it's merged, Cloudflare creates both addresses and their certificates.
3. Once both addresses load, a second pull request sets `"workers_dev": false`, so the workers.dev address stops serving the live site. Doing both at once could leave the site with no working address for a while if the domain step failed.

**After it's live:**

- Send a test message through both forms. In Cloudflare, Email Sending → Activity log should list each one as Delivered. In the inbox, "Show original" should show `dkim=pass` and `dmarc=pass`.
- Check that **Email preview** is still off (step 5 above).
- Create a redirect rule from the template "Redirect from WWW to root". Change its request URL to `http*://www.*` and its target to `https://${2}`, so plain http:// addresses are caught too. Every page already tells search engines which address is the main one.
- Turn on Web Analytics for the domain in Cloudflare. It uses no cookies, and the site's security rules already allow it. If no visits show up after a day, add Cloudflare's snippet to `src/layout.html`.
- **Never mark a website message as spam.** After a spam report Cloudflare can stop sending to that inbox for good. If form messages stop arriving, look in Email Sending → Activity log and Suppressions, and remove the inbox from Suppressions.

## Rules for this repository

- Never put passwords, keys, tokens or personal phone numbers and emails here. Cloudflare keeps the two secrets.
- Passport, medical and emergency-contact details for trips never go on the website or in this repository.
- The GitHub organization and the Cloudflare account belong to the ministry. Each has at least two administrators, and every administrator uses two-step sign-in.
- The repository is public. Anyone can read everything in it, including its full history and every pull request comment, so discuss private matters by email or in board meetings.
- Only give write access to people you trust. Cloudflare builds every branch pushed here, using the ministry's build token.
- Commit with your GitHub noreply address (`git config user.email`), never a personal one.
- Anyone can view and copy the photos here on GitHub, just as on the website. Add only photos the ministry may publish.
- There's no license file, so the code and words stay the ministry's. GitHub's terms still let anyone view the repository and copy it within GitHub.
