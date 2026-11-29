# Launch runbook: Render to AWS, with deploys from GitHub

This is the order to do things in. Click-by-click detail for the AWS console steps is in `docs/deploy-aws.md` (section numbers are given). The Render copy is done by `deploy/aws/migrate-from-render.sh`.

**Before anything else.** If the Render database is on Render's *free* plan, Render deletes free databases about 30 days after they were created (with a short grace period). Open the Render dashboard, your database, and look at the date shown. If it is close, run the migration rehearsal (Part C) first, so you hold a copy on AWS.

## What it costs, and whether $100 is enough

One small server runs the app, the database and the web server. No load balancer, no managed database, no NAT gateway (those cause surprise bills).

| Item | About, per month |
|---|---|
| Server, EC2 `t3.small` (2 GB memory) | 17 US dollars |
| Fixed public IP address | 3.65 |
| 20 GB disk | 2 |
| Backups in S3 (a few GB, old ones expire) | under 0.50 |
| Data out to the internet | 0 for this size (the first 100 GB a month is free) |
| **Total** | **about 23 US dollars** |

So **$100 of credit lasts about four months**, and finishing the onboarding activities in the AWS console (Billing, Credits) adds up to $100 more, which brings it to about eight months. Prices are from third-party sites for the Ireland region; confirm in the AWS pricing calculator.

Free plan caveat: a Free plan account closes after 6 months, or when the credits run out, whichever is first. Before that, switch to the **Paid plan** (Billing, Account plan) so the server keeps running. Your credits carry over.

If you want to spend less:
- `t3.micro` (1 GB) is about 8 dollars cheaper, but a database plus app on 1 GB is tight. Try it only if the app log never shows memory trouble.
- `t4g.small` (ARM) is about 20 percent cheaper than `t3.small`. The install scripts support it; it has not been tried on this system.
- Do not add a load balancer, RDS, a NAT gateway or a second server.
- Once credits are gone and you are staying: a 1-year Savings Plan for the server saves about a third, but you commit to paying for the year.

## Part A. Set up AWS (about 45 minutes)

1. **Region.** Top right of the console: pick **Europe (Ireland) `eu-west-1`** and use it for everything. (There is no "project" in AWS; everything lives in the account and region.)
2. **Protect the account** (guide section 3): authenticator app on the root user, a zero-spend budget and a monthly 5-dollar budget, and read the Free Tier page.
3. **Backup bucket** (section 4a): S3, create bucket `triop-backups-<yourname>-2026`, keep public access blocked, add the lifecycle rule that deletes objects after 35 days.
4. **Server permission** (section 4b): IAM policy `triop-backup-access` and role `triop-server-role`. The server uses the role, so no AWS keys are stored on it.
5. **Launch the server** (section 5): EC2, Ubuntu 24.04, `t3.small`, 20 GiB disk, security group `triop-sg` (SSH 22 from My IP only, 80 and 443 from anywhere), IAM instance profile `triop-server-role`, new key pair (keep the `.pem` safe).
6. **Fixed address** (section 5): allocate an Elastic IP and attach it to the server.
7. **Domain name (recommended).** Ask whoever manages `triconna.com` to create an **A record**, for example `ops.triconna.com`, pointing at the Elastic IP. A permanent name means issued documents (QR codes, emails) never point at an address you later change. Without one, the installer uses a free `<ip>.sslip.io` name that still gets HTTPS.

## Part B. Install the app on the server (about 30 minutes)

1. Connect: `ssh -i triop-key.pem ubuntu@<elastic-ip>`
2. Get the code (guide 6b). A public repository: `git clone https://github.com/alexokoji/Tri-OP-System.git`. A private one: make a read-only **deploy key** exactly as 6b shows (this same key is what lets the server fetch updates later).
3. Prepare the server, then log out and back in:
   ```
   cd Tri-OP-System/deploy/aws
   sudo bash bootstrap.sh
   exit
   ```
4. Install, **without** a new company or demo data (the real ones come from Render in Part C):
   ```
   cd Tri-OP-System/deploy/aws
   ./install.sh --migrating ops.triconna.com     # or just ./install.sh --migrating, to use the free sslip.io name
   ```
5. Turn on backups: `nano .env`, set `BACKUP_BUCKET=<your bucket name>`, then `./backup.sh` once and confirm the `db/`, `files/` and `env/` folders appear in the bucket.
6. Save a copy of `.env` in a password manager (`cat .env`). It holds `DATA_ENCRYPTION_KEY`.

## Part C. Move the Render data (rehearsal, then cut-over)

Everything on Render is copied: users and passwords, clients, sales, accounting, HR, settings. Nothing is demo data, and the AWS side starts empty.

**Rehearsal (people keep using Render):**
1. In the Render dashboard, database, **Networking / Access Control**: allow the AWS server's Elastic IP (or `0.0.0.0/0` for the time of the copy).
2. Copy three things from Render: the **External Database URL** (database, Connections), `DATA_ENCRYPTION_KEY` and `TRIPAY_WEBHOOK_SECRET` (web service, Environment).
3. On the AWS server: `./migrate-from-render.sh`. Paste the three values when asked. It copies, loads, compares the row counts of every table, and restarts the app. This takes minutes for a database this size.
4. Open the AWS address and sign in with an existing Render account. Check clients, sales, accounting totals and that people can sign in.

**Cut-over day:**
1. Tell staff the system is read-only for a short time. In Render, **suspend** the web service (not the database).
2. Run `./migrate-from-render.sh` again (it replaces the AWS copy with a fresh one). Confirm it says every table matches.
3. Copy the other settings from Render's Environment tab into the AWS `.env` (email, SMS, Tri-Pay base URL and API key, WhatsApp, Google), then `docker compose up -d`. Compare with `.env.example` for the names.
4. **Two-factor.** Render ran with `MFA_ENFORCE=false`. A new AWS install defaults to `true`, so executives, finance, HR and admin staff are asked to set up an authenticator app on their first sign-in. That is recommended for real data; to keep it as on Render, set `MFA_ENFORCE=false` in `.env` and run `docker compose up -d`.
5. Give the new address to the Tri-Pay team (webhooks, API base) and to whoever runs the website integration. Tell staff.
6. **Uploaded files:** the database only holds the file records. If Render stored files on its own disk they are gone on free plans after every redeploy; copy whatever you can still download. If Render used S3, tell me and the server is pointed at that bucket.
7. Keep Render untouched (suspended) for two weeks as a fallback, then delete it. Keep the `render-*.dump` file in `~/backups` and download one copy to your own computer.

## Part D. Deploying from GitHub, so you never pull by hand

The server watches GitHub. This needs no logins from GitHub into the server and no stored secrets.

- **Switch automatic deploys on (once):** `cd Tri-OP-System/deploy/aws && ./autodeploy.sh on`
  Every 5 minutes the server checks the `master` branch. When there is something new it **backs up the database first**, installs it, and waits for the app to answer. If the new version does not start, it **goes back to the previous version by itself** and writes what happened to `~/backups/deploy.log`.
- **So, the normal flow is:** you (or I) push to `master` on GitHub. Within about 5 to 10 minutes it is live. No pull request is needed unless you want one.
- **Deploy by hand, right now:** `./update.sh` (same safety: backup, then update, then rollback on failure).
- **Pause automatic deploys:** `./autodeploy.sh off`. Look at them: `./autodeploy.sh status`.
- **Careful:** with automatic deploys on, whatever reaches `master` goes live. Keep unfinished work on another branch until it is ready.
- **A database change can't be undone by a code rollback.** The app's database updates only move forward, and the backup taken just before is the way back (`./restore.sh`, guide section 8).

## Part E. After launch

- `./status.sh` any time for health, memory, disk and the last backups.
- Do one **test restore** within the first week (guide section 8).
- Create a second Super Administrator, each with an authenticator app.
- Look at the AWS Billing page weekly for the first month: how much of the $100 is used per week should be about 5 to 6 dollars.
