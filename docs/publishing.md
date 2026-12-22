# Sign-in, connected accounts and publishing

How the first usable loop works, and what has to be switched on for each piece.

## The loop

1. **Sign in.** Email and password through Supabase Auth (`/sign-up`, `/sign-in`), with "Continue with Google" behind `NEXT_PUBLIC_GOOGLE_SIGN_IN=1`. Every sign-up gets a creator workspace (foundation migration).
2. **Connect an account.** `/accounts` > Connect sends the creator to the network's own consent screen (`/api/connect/<network>`), with a random `state` and a PKCE verifier in a 10-minute httpOnly cookie. The callback checks the state, swaps the code for tokens, lists every account the tokens can post to, and stores each one. Tokens are encrypted with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`) before they reach the database, in `social_connection_tokens`, which no client role can read.
3. **Create a post.** `/compose` uploads files straight from the browser to the private `post-media` bucket under `<workspace_id>/`, checks the caption, title and media against every picked network's limits, and saves the post with one target per account. "Post now" schedules it for now and runs the worker right after the response.
4. **Publish.** The worker (`apps/web/src/lib/publishing/worker.ts`) runs every minute from `/api/cron/publish`. Each run fails targets stuck mid-publish, claims due targets (`claim_due_targets`, `for update skip locked`, so two runs never take the same one), refreshes tokens that are about to expire, publishes through the network's adapter, and polls targets the network is still processing.
5. **See what happened.** `/posts` and `/home` show each account's result: published with a link, still processing, retrying, or failed with the reason.

## Editing, settings and deleting an account

- **Edit.** A draft, or a scheduled post none of whose accounts has started going out, can be reopened at `/posts/<id>/edit`. Saving calls `save_post_edit`, which makes the whole change in one database transaction: it locks the post and its targets, refuses if anything has started going out (leaving the schedule untouched), and otherwise saves the content, files, accounts and schedule together. The worker's claim skips locked posts, so it never sees a half-changed one, and two saves of the same post run one after the other. A save from a copy that is out of date (another tab or teammate saved first) is refused with a prompt to reload, so it can't overwrite newer work or reattach removed files.
- **Settings.** `/settings` holds the profile name, a link to connected accounts, and Delete account, matching the labels the privacy policy and `/data-deletion` name.
- **Delete account.** Order matters: uploaded files first (if that fails, nothing else has changed), then each network's access is revoked (best effort), then the auth user is deleted and the database removes the workspaces, posts, connections and tokens by cascade. Needs `SUPABASE_SECRET_KEY`.

## Posting queue

Each connected account can have weekly posting times, set on `/queue`: a weekday and a clock time in the workspace's time zone (`workspaces.time_zone`, taken from the browser with the first posting time; the owner can change it).

"Add to queue" in the composer calls `queue_post`, which schedules the post for the next open posting time of its accounts. A queued post is an ordinary scheduled post, so editing, the calendar and the worker treat it like any other.

- A post goes out to all of its accounts at one time: the earliest upcoming posting time of any of them. A time is taken when a scheduled post at that exact time already goes to one of those accounts.
- Adds in one workspace run one after another, so two posts never get the same time.
- A cancelled or rescheduled post gives its time back. Changing the time zone moves the posting times, not posts already queued.
- When an edit switches a post to the queue, the edit is saved first and the queue step runs second. If the second step fails the post stays a draft and the message says so.

## Boost: repost what's working

`/boost` holds rules, one account each: when a post reaches a number of likes or comments, either comment under it with the creator's link, or post it again. A rule asks first (the catch waits on the page for "OK, do it") or acts by itself.

- Rules read the saved post numbers (`network_posts`), so they work where Analysis does: TikTok and YouTube. Commenting needs an adapter with `commentOnPost` (YouTube, with the `youtube.force-ssl` permission). Posting again needs a post Amplivid published, because only then do we hold the file; the new post gets its own copy of the files.
- A rule looks at posts from the last 30 days and catches at most 3 a day. `boost_actions` is unique on (rule, post), so a post is acted on once per rule.
- An action is claimed (`approved -> working`) before the network is asked, and a failure is final until the creator presses "Try again": a comment whose answer was lost may be live. One left `working` for 15 minutes fails the same way.
- `/api/cron/boost` reads fresh numbers and runs the rules for every workspace with a rule switched on. Schedule it every 30 minutes (the stats read allows one read per account per 10 minutes):

```sql
select cron.schedule('boost-rules', '*/30 * * * *', $$
  select net.http_post(
    url := 'https://amplivid.com/api/cron/boost',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    timeout_milliseconds := 300000
  );
$$);
```

## Never twice, never lost

- A target moves `scheduled -> publishing -> processing -> published | failed`. Only the service role can move it; creators can only schedule, unschedule or cancel the post, and a trigger mirrors that onto targets that haven't gone out.
- Rate limits and network outages retry with backoff, up to 3 attempts. Anything else fails at once.
- The request that makes a post live (LinkedIn's create post, YouTube's upload, TikTok's last chunk) is different: if its answer is lost or is a server error, the post may be live, so it fails as `outcome_unknown` and is never retried automatically. Outages before that point still retry.
- Each claimed target is handled on its own. If one can't be prepared (say, its media link can't be signed), it is retried later and the rest of the batch still goes out. A processing post whose token refresh fails briefly stays processing, so it is never sent twice.
- A target stuck in `publishing` for 15 minutes means the worker died mid-call. The network may or may not have the post, so it fails as `outcome_unknown` instead of retrying, and the creator checks before posting again.
- Each target carries an idempotency key that adapters pass to networks that support one. None of TikTok, YouTube or LinkedIn takes one today, which is why the rules above exist.
- A post that has gone out can no longer be edited; it can be removed from Amplivid.

This replaces the pgmq queue in `docs/spikes/scheduling-queue.md` with the same state machine claimed directly with `skip locked`: no second system to keep in sync, and the claim itself is the exactly-once guarantee.

## Setup checklist

### Supabase

1. Apply the migrations in `supabase/migrations/` in order (tables, RLS, the `post-media` bucket and its policies, then `save_post_edit`).
2. Auth > URL Configuration: Site URL `https://amplivid.com`; add redirect URLs `https://amplivid.com/auth/callback`, `http://localhost:3000/auth/callback` and the Vercel preview pattern.
3. Auth > SMTP: the built-in sender only allows a few emails an hour. Set up a custom SMTP sender before inviting testers.
4. Google sign-in (optional): Auth > Providers > Google with a Google Cloud OAuth client, then set `NEXT_PUBLIC_GOOGLE_SIGN_IN=1`.
5. Storage: the Free plan caps uploads at 50 MB, so the composer does too. Raising it needs the Pro plan.
6. The scheduled jobs. They run from Vercel: `apps/web/vercel.json` lists each route under `crons`, and Vercel calls it on the production deployment with `Authorization: Bearer $CRON_SECRET`, so the secret lives in one place. Add a line there for a new job. The Supabase route below (pg_cron + pg_net) does the same from the database and is kept as the fallback; do not run both for the same route.

   The publish cron from Supabase (store the secret in Vault first):

```sql
select vault.create_secret('<CRON_SECRET>', 'cron_secret');
```

```sql
select cron.schedule('publish-worker', '* * * * *', $$
  select net.http_post(
    url := 'https://amplivid.com/api/cron/publish',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    timeout_milliseconds := 300000
  );
$$);
```

### Vercel environment variables

All of `.env.example` under "Web server only". `SUPABASE_SECRET_KEY`, `TOKEN_ENCRYPTION_KEY` and `CRON_SECRET` are secrets. Keep a copy of `TOKEN_ENCRYPTION_KEY` somewhere safe: without it every stored connection has to be made again.

### Growth Planner

Home is the planner. It shows the week's posting goal with the streak of weeks that met it, a month calendar of scheduled and published posts with the campaigns running on each day, and the next ideas to post.

- **Campaigns** (`/campaigns`) have a name, a goal in the creator's words, a start and end date and a colour. A post or an idea can belong to one. Archiving hides a campaign from the calendar and pickers; deleting it keeps its posts and ideas, without a campaign.
- **Ideas** (`/ideas`) are one-line notes, optionally in a campaign. "Turn into a post" opens the composer with the idea as the caption and marks the idea as used once the post is saved.
- **Weekly goal** is `workspaces.weekly_post_goal` (default 3, owner can change it). A post counts for the week its first account finished publishing.

Dates on the planner are in the creator's own time zone and weeks start on Monday, so the goal and calendar are worked out in the browser (`apps/web/src/lib/planner.ts`). The database keeps a post or idea from pointing at another workspace's campaign: the foreign keys include `workspace_id`.

### AI writing

"Write with AI" under the caption box asks Claude for three caption options, shaped for the networks picked and short enough for all of them. It shows only when `ANTHROPIC_API_KEY` is set (a secret). The creator's description and draft go to the Anthropic API; nothing else about the post or the account does.

Each workspace gets 40 requests a day (UTC), counted in `public.ai_usage` by `public.record_ai_request` before the request goes out. Change `AI_DAILY_LIMIT` in `apps/web/src/lib/ai/captions.ts` to move the limit. One request costs well under a cent.

### Feeds to posts

"Post from your blog or changelog" (`/shipped/feeds`) follows up to 5 RSS or Atom feeds per workspace. Entries already in a feed when it is added are remembered and never posted. `/api/cron/feeds` (same `CRON_SECRET` bearer token as the publish worker, meant to run hourly) checks the feeds that are due; "Check now" on the page does the same for one feed.

- Each new entry becomes one post per network for the accounts picked on the feed: a draft, or in queue mode the next open posting time for networks that take text posts. TikTok, YouTube and Instagram need a picture or video, so theirs are always drafts.
- The words come from the AI writer (one request per entry, counted against the workspace's daily allowance). With AI off or the allowance used, the post is the entry's title and link.
- At most 3 entries per check and 6 per feed per day turn into posts. An entry is claimed by inserting its `feed_items` row, so two checks at once never post it twice.
- The feed address is the creator's to choose, so the download only talks to public https websites: no IP addresses, no custom ports, every redirect re-checked, names that resolve to private addresses refused, 10 seconds and 2 MB at most (`apps/web/src/lib/feed-fetch.ts`). The name is resolved once for the check and again by the request itself; a site that changes its answer in between is not defended against.

### Developer apps

| Network | Env vars | Redirect URI to register |
| --- | --- | --- |
| TikTok | `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | `https://amplivid.com/api/connect/tiktok/callback` |
| YouTube | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `https://amplivid.com/api/connect/youtube/callback` |
| LinkedIn | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | `https://amplivid.com/api/connect/linkedin/callback` |
| Instagram | `META_APP_ID`, `META_APP_SECRET`, `INSTAGRAM_CONFIG_ID` | `https://amplivid.com/api/connect/instagram/callback` |
| Facebook | `META_APP_ID`, `META_APP_SECRET` | `https://amplivid.com/api/connect/facebook/callback` |

Instagram and Facebook come from one Meta app. `META_APP_ID` and `META_APP_SECRET` are the app's own id and secret (App settings, Basic). `INSTAGRAM_CONFIG_ID` is the id of the Facebook Login for Business configuration made for Instagram (under Instagram, "API setup with Unified login"); it is not a secret. New Meta apps cannot use the older "Instagram login" setup.

Add the `http://localhost:3000/...` versions too for local testing where the console allows it. A network shows "Connect" only when all of its values are set; otherwise `/accounts` says it is waiting on developer app approval.

### Instagram and Facebook

- **Instagram** connects the professional (business or creator) accounts a person shares from their Meta business portfolio, through Meta's Unified Login, and posts photos (JPEG), image carousels of 2 to 10, Reels and stories. Instagram fetches the file from our signed storage link, so a link has to outlive Instagram's processing (links last an hour). A Reel shows as processing until Instagram finishes with it, then the worker publishes it on its next run.
- **Facebook** connects the Pages a person manages (one login, every Page they can create content on) and posts text, links, photos, multi-photo posts and videos to a Page. A short video goes up as a normal Page video for now; Reels are not built.
- Facebook uses a 60-day access token and no refresh token. The worker renews it from about day 10 on, whenever the Page next posts (`refreshMarginMs` on the adapter). A Page that does not post for 60 days has to be reconnected.
- Instagram's token belongs to the person's business portfolio. Whether it expires is set on the login configuration in the Meta app; we do not renew one that does, so an expired token means reconnecting. A person needs a Meta business portfolio that holds their Instagram account to connect.
- Neither has a revoke call we use: none is built for Instagram, and Facebook's would also cut off a person's other connected Pages. Disconnecting deletes our copy of the token; the person removes Amplivid in the network's own settings.
- Requested permissions: `instagram_basic`, `instagram_content_publish` (set on the Instagram login configuration, not sent by us); `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. The insights permissions named in the privacy policy are not requested until stats are built.
- Until Meta approves the app (App Review, with business verification), only people with a role on the Meta app can connect.

## What is verified

- Database rules, claims and races: `supabase/tests/posting.test.ts` against Postgres.
- Worker decisions (publish, retry, give up, reconnect, processing): `apps/web/src/lib/publishing/worker.test.ts` with a fake adapter.
- Token encryption, OAuth state and PKCE: unit tests in `apps/web/src/lib`.
- Each network adapter against the documented API shapes with a fake `fetch`: `packages/publishers/src/adapters/*.test.ts`.

Not verified until the developer apps exist: a real connect and a real post on each network.
