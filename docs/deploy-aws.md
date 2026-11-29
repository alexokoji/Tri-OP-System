# Putting Tri-OP on AWS, step by step

This guide puts the whole system (interface, server and database) on **one small AWS server** that you control, with a free HTTPS address, nightly backups, and a clear way to move it to Triconna's own AWS account later.

Plan for about **90 minutes** the first time. You do not need to know AWS. Every step says what to click or type and what you should see afterwards.

**Contents**

1. [What you get, and what it costs](#1-what-you-get-and-what-it-costs)
   (moving an existing Render system: see [6f](#6f-moving-the-live-system-from-render-copy-the-database-across))
2. [Before you start](#2-before-you-start)
3. [Protect your account from charges](#3-protect-your-account-from-charges)
4. [Create the backup bucket and the server's permission](#4-create-the-backup-bucket-and-the-servers-permission)
5. [Launch the server](#5-launch-the-server)
6. [Install Tri-OP on the server](#6-install-tri-op-on-the-server)
7. [Check it works and share it with the client](#7-check-it-works-and-share-it-with-the-client)
8. [Day-to-day: updates, backups, restore, monitoring](#8-day-to-day-updates-backups-restore-monitoring)
9. [When something goes wrong](#9-when-something-goes-wrong)
10. [Moving to Triconna's AWS at the end of November](#10-moving-to-triconnas-aws-at-the-end-of-november)
11. [Switching off completely (no more charges)](#11-switching-off-completely-no-more-charges)
12. [What has and has not been tested](#12-what-has-and-has-not-been-tested)

---

## 1. What you get, and what it costs

```
 browser ──HTTPS──▶  Caddy (certificate, port 80/443)
                        │
                        ▼
                    Tri-OP app (port 3000, inside the server only)
                        │
                        ▼
                    PostgreSQL 16 (inside the server only, data on its disk)
```

All three run as containers (Docker Compose) on one EC2 server. Files people upload are kept on the server's disk. Every night the database, the uploaded files and the settings file are copied to a private S3 bucket.

### Will AWS charge you?

**I cannot promise a zero bill, and nobody honestly can.** What decides it is the kind of AWS account you have, and AWS has changed its free offer recently. Check which of these is yours (Billing and Cost Management, then **Free Tier** in the left menu, shows exactly what applies to your account):

| Your AWS account | What to expect (as published by AWS and third-party summaries when I checked; confirm in your console) |
|---|---|
| **Created on or after 15 July 2025** | You get starting credits (about 100 US dollars, plus up to 100 more for finishing a few setup activities) valid for 6 months. If you chose the **Free plan** at sign-up, AWS stops the account instead of billing you when credits or six months run out, so you cannot receive a surprise bill. If you chose the **Paid plan**, charges beyond the credits are billed. |
| **Created before 15 July 2025** | The older free tier: 12 months from the sign-up date with 750 hours a month of a small server, 30 GB of disk and 5 GB of S3 storage. If your account is older than 12 months, nothing is free any more and you pay normal prices. |

The setup in this guide is built to stay inside those allowances: **one** small server, **one** small disk, **no** load balancer, **no** managed database, **no** NAT gateway. Those last three are the usual causes of surprise bills.

**If nothing were free**, the same setup would cost roughly **12 to 15 US dollars a month** (server about 8, public IP address about 3.65, disk about 2). That is the worst case for a month of testing, and the budget alert in step 3 tells you before it grows.

---

## 2. Before you start

You need:

- An AWS account you can sign in to, with a card on it (AWS requires one even for free plans).
- A computer with a terminal: Mac or Linux Terminal, or **PowerShell** on Windows 10/11 (it has `ssh` built in).
- Access to the GitHub repository `alexokoji/Tri-OP-System` (you need to be able to open **Settings** on it).
- Optional: a domain name you can add a DNS record to (for example `ops.yourcompany.com`). Without one, the guide uses a free address of the form `3-250-10-20.sslip.io` that still gets a proper HTTPS certificate.

Pick a region once and use it for everything. Choose **Europe (Ireland) `eu-west-1`** or **Europe (Frankfurt) `eu-central-1`**. They are the nearest regions without extra sign-up. Africa (Cape Town) must be switched on first and costs more, so leave it for the Triconna account if they want it. The region name is shown at the top right of the AWS console.

---

## 3. Protect your account from charges

Do this before creating anything.

1. **Lock the account.** Sign in as the root user, click your account name (top right), **Security credentials**, **Multi-factor authentication (MFA)**, **Assign MFA device**, and add an authenticator app.
2. **Turn on the free-tier and billing emails.** Click your account name, **Billing and Cost Management**, **Billing preferences**. Tick **Receive AWS Free Tier alerts** and **Receive CloudWatch billing alerts** if offered, enter your email, and save.
3. **Create a zero-spend budget.** Billing and Cost Management, **Budgets**, **Create budget**, **Use a template (simplified)**, **Zero spend budget**, enter your email, **Create budget**. You are emailed as soon as anything costs more than a few cents.
4. **Create a monthly cost budget as a second net.** Same place, **Monthly cost budget**, amount **5** US dollars, your email.
5. **Open the Free Tier page** (Billing and Cost Management, **Free Tier**) and read which plan you are on. Keep that page for later: it shows how much of each allowance you have used.

> If AWS offers you the **Free plan** while you create or review your account, and Triconna testing fits inside it, choose it. It is the only option that makes a surprise bill impossible.

---

## 4. Create the backup bucket and the server's permission

### 4a. The bucket

1. Open **S3**, then **Create bucket**.
2. **Bucket name:** something unique, for example `triop-backups-yourname-2026`. Write it down.
3. **Region:** the same one you chose in step 2.
4. Leave **Block all public access** ticked, and leave the default encryption on.
5. **Create bucket**.
6. Open the bucket, **Management** tab, **Create lifecycle rule**: name `expire-old-backups`, apply to all objects (tick the acknowledgement), tick **Expire current versions of objects**, **35** days. Save. This keeps the bucket small and inside the free allowance.

### 4b. The permission (an IAM role) so the server can write to that bucket only

1. Open **IAM**, **Policies**, **Create policy**, **JSON** tab. Replace the contents with this (change `YOUR-BUCKET` in both places):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": "arn:aws:s3:::YOUR-BUCKET" },
       { "Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject"], "Resource": "arn:aws:s3:::YOUR-BUCKET/*" }
     ]
   }
   ```

   **Next**, name it `triop-backup-access`, **Create policy**.
2. **Roles**, **Create role**, **AWS service**, use case **EC2**, **Next**. Tick the `triop-backup-access` policy. **Next**, name the role `triop-server-role`, **Create role**.

The server uses this role to sign in to S3, so **no AWS keys are ever stored on it**.

---

## 5. Launch the server

1. Open **EC2**, **Launch instance**.
2. **Name:** `triop-test`.
3. **Application and OS Images:** **Ubuntu**, choose **Ubuntu Server 24.04 LTS**, 64-bit (x86). It must say **Free tier eligible**.
4. **Instance type:** `t3.micro` (1 GB memory). Use whichever type the console marks **Free tier eligible**. If the Free plan lets you pick `t3.small` (2 GB), prefer it: it is more comfortable and still free there. Never pick a larger type for testing.
5. **Key pair:** **Create new key pair**, name `triop-key`, type **RSA**, format **.pem**. The file downloads; keep it safe, you cannot download it again. On Mac/Linux run `chmod 400 ~/Downloads/triop-key.pem`.
6. **Network settings, Edit:**
   - VPC and subnet: leave the defaults. **Auto-assign public IP: Enable.**
   - **Create security group** named `triop-sg` with exactly these three rules:
     | Type | Port | Source |
     |---|---|---|
     | SSH | 22 | **My IP** |
     | HTTP | 80 | Anywhere (`0.0.0.0/0`) |
     | HTTPS | 443 | Anywhere (`0.0.0.0/0`) |
   - Port 80 must stay open to the world even though people use HTTPS: the free certificate is issued and renewed through it.
7. **Configure storage:** **20** GiB, `gp3`. (The free allowance is 30 GB.)
8. **Advanced details:** set **IAM instance profile** to `triop-server-role`. Leave everything else.
9. **Launch instance**. Wait until **Instance state** says *Running* and **Status check** says *2/2 checks passed*.

### Give it a fixed address (Elastic IP)

Without this the public address changes every time the server stops and starts, which breaks the HTTPS name.

1. EC2, **Elastic IPs**, **Allocate Elastic IP address**, **Allocate**.
2. Select it, **Actions**, **Associate Elastic IP address**, pick the `triop-test` instance, **Associate**.
3. Write the address down (for example `3.250.10.20`). From now on that is the server's address.

> **Cost note.** AWS charges a small hourly fee for every public IPv4 address (about 3.65 US dollars a month) whether it is an Elastic IP or not. An Elastic IP that is **not attached to a running server** is charged too. Never leave one unattached; step 11 releases it.

---

## 6. Install Tri-OP on the server

### 6a. Connect

On your computer (replace the path and address):

```bash
ssh -i ~/Downloads/triop-key.pem ubuntu@3.250.10.20
```

Answer `yes` to the question. You should see a prompt starting `ubuntu@ip-…`. (If the connection times out, your own internet address changed: edit the `triop-sg` SSH rule and set the source to **My IP** again. Or use **EC2, select the instance, Connect, EC2 Instance Connect** to get a terminal in the browser.)

### 6b. Download the code

If the repository is **public**, run:

```bash
git clone https://github.com/alexokoji/Tri-OP-System.git
```

If it is **private**, give the server read-only access with a deploy key:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/triop_deploy -N "" -C triop-server
cat ~/.ssh/triop_deploy.pub
```

Copy the line it prints. On GitHub open the repository, **Settings, Deploy keys, Add deploy key**, paste it, give it a title, leave **Allow write access unticked**, **Add key**. Back on the server:

```bash
GIT_SSH_COMMAND='ssh -i ~/.ssh/triop_deploy -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new' git clone git@github.com:alexokoji/Tri-OP-System.git
git -C Tri-OP-System config core.sshCommand 'ssh -i ~/.ssh/triop_deploy -o IdentitiesOnly=yes'
```

### 6c. Prepare the server (once)

```bash
cd Tri-OP-System/deploy/aws
sudo bash bootstrap.sh
```

This adds 2 GB of swap (so a 1 GB server can build the app), installs Docker, Git and the AWS command line. It takes a few minutes and ends with `== Done`. Then **log out and back in** so the Docker permission applies:

```bash
exit
ssh -i ~/Downloads/triop-key.pem ubuntu@3.250.10.20
```

### 6d. Install

```bash
cd Tri-OP-System/deploy/aws
./install.sh
```

What it does: creates `.env` with new random secrets, works out your address as `3-250-10-20.sslip.io`, builds the app (5 to 10 minutes on a small server; this is normal), starts everything, and installs the nightly backup job. At the end it prints the address.

- **With your own domain:** first create a DNS **A record** pointing the name (for example `ops.yourcompany.com`) to the Elastic IP, wait a few minutes, then run `./install.sh ops.yourcompany.com`.
- **What the installer asks:** it installs a **clean system** with a normal sign-in form and no demo data. When the app is running it asks for the company name, a short code (for example `TRC`) and the **first Super Administrator's** name and email. It prints a one-time password for that person.
- **Only for showing off made-up data:** `./install.sh --demo` fills the system with demo data and lists demo logins on the sign-in screen. Do not use it for the real client test.

The first sign-in: open the address, enter that email and password, set up an authenticator app when asked (two-factor is required for administrators), and change the password. From then on the Super Administrator creates everyone else under **Admin console, Users, Add user**: choose their roles, department and manager, and the app shows a temporary password to give them. Create a **second** Super Administrator straight away, so one lost phone cannot lock you out.

### 6e. Turn on backups to S3

```bash
nano .env
```

Set `BACKUP_BUCKET=` to your bucket name (just the name, not `s3://`). Save with `Ctrl+O`, `Enter`, `Ctrl+X`. Then test it once:

```bash
./backup.sh
```

You should see `copied to s3://your-bucket` and `backup finished`. Open the bucket in the S3 console and confirm the `db/`, `files/` and `env/` folders exist.

> **Save a copy of `.env` in a password manager now** (`cat .env`). It holds `DATA_ENCRYPTION_KEY`, which protects salary, ID and bank details. Without it a backup cannot be read.

---

## 6f. Moving the live system from Render (copy the database across)

Use this when the system is already running on Render and you want its data on AWS. Do it **after** steps 1 to 6c, but install with the migrating switch so no new company or administrator is created:

```bash
cd Tri-OP-System/deploy/aws
./install.sh --migrating            # or ./install.sh --migrating ops.yourcompany.com
./migrate-from-render.sh
```

It asks for three things, typed without echo so they stay out of your history:

1. **Render's external database URL.** Render dashboard, your database, **Connections**, **External Database URL**. In the same page, under **Networking / Access Control**, allow this server's address (the Elastic IP) for the duration of the copy.
2. **`DATA_ENCRYPTION_KEY` from Render.** Your web service, **Environment**. Without the same key, salary, ID and bank details cannot be read on AWS.
3. **`TRIPAY_WEBHOOK_SECRET` from Render** (optional). Carrying it across means Tri-Pay does not have to be given a new secret.

What it does, in order: connects to Render and reads its PostgreSQL version; copies the database with `pg_dump` (a file in `~/backups`, kept); loads it into this server (the same code path as `./restore.sh`); puts the Render keys in `.env`; rewrites the company's public address in the database to this server's address (so links, QR codes and emails point to AWS); restarts the app; and finally compares the **row count of every table** on Render and on AWS and tells you if anything differs. If Render runs a newer PostgreSQL than this server's default (16), it offers to rebuild this server's still-empty database on the same version first.

Run it twice: once as a **rehearsal** (people keep using Render; open the AWS address and check the data), then on cut-over day stop writes on Render (suspend its web service), run it again for a fresh copy, check the row counts say they match, and point the website, Tri-Pay and staff to the new address. Each run replaces this server's database, so it is safe to repeat.

What it does **not** move: uploaded files (the database only keeps their records; see the note the script prints), and settings that live in Render's Environment tab (email, SMS, Tri-Pay URL and key, WhatsApp, Google). Copy those into `.env` and run `docker compose up -d`.

---

## 7. Check it works and share it with the client

1. Open the address printed by the installer, for example `https://3-250-10-20.sslip.io/app/`. The first load can take up to a minute while the certificate is issued; refresh once if you see a warning.
2. You see a normal **sign-in form** (email and password), with no list of demo users. Sign in as the Super Administrator, then open **Admin console, Users, Add user** and create a test user for yourself. Sign in as that user in a private window to see their view.
3. Open `/docs` on the same address to see the API documentation, and `/health` to see `"status":"ok"`.
4. Run `./status.sh` on the server: all three containers should say *running* / *healthy*, and `Health:` should print the JSON.

### Who can see the test site?

The address is on the public internet, but nobody can get past the sign-in form without an account the Super Administrator created, and administrators need an authenticator app as well. If you want to narrow it further, in the `triop-sg` security group change the **HTTPS 443** source from Anywhere to the client's and your office addresses. Keep port **80** open (the certificate needs it).

Giving the client access: create their accounts under **Admin console, Users**, choosing the roles they should see (the app shows a temporary password to pass on).

---

## 8. Day-to-day: updates, backups, restore, monitoring

All commands run on the server in `Tri-OP-System/deploy/aws`.

| I want to… | Run |
|---|---|
| See health, memory, disk, last backups | `./status.sh` |
| Install a new version of the code | `./update.sh` (takes a backup first, pulls, rebuilds, restarts, and goes back by itself if the new version does not start) |
| Have new versions install by themselves after each push to GitHub | `./autodeploy.sh on` (checks every 5 minutes; `off` to stop, `status` to look). See `docs/aws-launch-runbook.md` |
| Take a backup now | `./backup.sh` |
| Read the app's log | `docker compose logs -f --tail=100 app` (Ctrl+C to stop) |
| Restart the app | `docker compose restart app` |
| Restart everything | `docker compose up -d` |
| Start completely empty again | `./wipe-data.sh --real`, then `./first-install.sh --help` (asks you to type the server name; takes a backup first) |

After a server reboot everything starts by itself.

### Restore a backup

1. Get the files: they are in `~/backups` on the server, or in S3 (`aws s3 cp s3://YOUR-BUCKET/db/triop-<date>.dump .` and `aws s3 cp s3://YOUR-BUCKET/files/files-<date>.tgz .`).
2. Make sure `.env` holds the **same `DATA_ENCRYPTION_KEY`** as when the backup was taken (`env/env-latest` in the bucket is the copy).
3. Run `./restore.sh triop-<date>.dump files-<date>.tgz`. Type `RESTORE` when asked. It replaces the database and files, restarts the app, and waits until it is healthy.

**Do one test restore before go-live.** A backup you have never restored is a hope, not a backup.

### Monitoring

- `./status.sh` is the quick look. Disk above 80 percent or memory with almost no *available* means it is time to look.
- In the AWS console, EC2, select the instance, **Monitoring** tab shows CPU. For an email when the server stops responding, create a CloudWatch alarm on **StatusCheckFailed** with an email notification (free for a handful of alarms).
- Review the Free Tier page and your Budgets email once a week during the test month.

---

## 9. When something goes wrong

| Symptom | Likely cause and fix |
|---|---|
| Browser says the connection is not private, or cannot connect | The certificate is not issued yet. Wait two minutes and check `docker compose logs caddy`. Common causes: port 80 or 443 missing in the security group; the DNS record does not point to the Elastic IP yet; for `sslip.io`, the shared certificate limit was reached. In that case use your own domain, or a free `duckdns.org` name, and run `./install.sh that.name`. |
| `./install.sh` says Docker is not usable | Log out and back in after `bootstrap.sh`. |
| The build is "Killed" or very slow | Not enough memory. Check `swapon --show` shows `/swapfile`. If not, run `sudo bash bootstrap.sh` again. On a `t3.micro` the first build takes up to 10 minutes. |
| `./status.sh` shows the app *unhealthy* or *restarting* | `docker compose logs --tail=100 app`. A message about a missing setting means `.env` is incomplete. `Out of memory` means the server is too small: stop it, change its type to `t3.small` (EC2, Actions, Instance settings, Change instance type; the Elastic IP stays), start it. |
| The site was working and then the address stopped answering | The server was stopped and started and the Elastic IP is not attached (step 5), or you are on a free plan that stopped the account. Check EC2 and the Billing page. |
| Cannot SSH in | Your own address changed: set the SSH rule source to **My IP** again. |
| Disk is full | `df -h /` then `docker system prune -f`. Old backups in `~/backups` beyond the newest seven are already removed. If it keeps happening, grow the disk (EC2, Volumes, Modify). |
| Backup says `Unable to locate credentials` or `AccessDenied` | The `triop-server-role` is not attached (EC2, select instance, Actions, Security, Modify IAM role) or the bucket name in the policy or `.env` is mistyped. |
| Nightly backups not appearing | `crontab -l` should show a `backup.sh` line; `cat ~/backups/backup.log` shows its last output. |

If a step fails and the table does not cover it, copy the last 30 lines of the output (and `docker compose logs --tail=100 app` if the app is involved) and send them to the person supporting you.

---

## 10. Moving to Triconna's AWS at the end of November

The package is the same; you run steps 3 to 7 in **Triconna's** account. Decide one thing first.

### Decision: carry the test data across, or start clean?

- **Start clean (recommended for go-live).** The test month holds demo or trial entries. Install on the new server with `./install.sh their.domain`, which asks for the company and the first Super Administrator, and enter or import the real data (**Admin console, Data administration** has the import tools for the old sheets). Nothing from the test month is carried across, which is usually what you want.
- **Carry the data across.** Use this if the client has entered real information during the test month that must survive.

### Carry-over procedure

1. On the old server run `./backup.sh`.
2. Copy three things to your computer (replace names):
   ```bash
   scp -i triop-key.pem ubuntu@OLD_IP:backups/triop-LATEST.dump ubuntu@OLD_IP:backups/files-LATEST.tgz .
   scp -i triop-key.pem ubuntu@OLD_IP:Tri-OP-System/deploy/aws/.env ./old.env
   ```
3. On the new server finish steps 5 to 6d (`./install.sh`). Then open the new `.env` and replace its `DATA_ENCRYPTION_KEY` with the one from `old.env`. Run `docker compose up -d`.
4. Upload the dump and files to the new server and run `./restore.sh triop-LATEST.dump files-LATEST.tgz`.
5. Sign in and check the data. `JWT_SECRET` may differ; people simply sign in again.

### Things that must change when the address changes

- **The address inside issued documents.** Letters and certificates carry a QR code that points to the address they were issued from, and links in some emails use the company's public address (set from `PUBLIC_BASE_URL` at first install). Anything issued earlier keeps pointing at the old address. To avoid broken QR codes, use Triconna's permanent address from the start. **Recommended:** ask Triconna to create a DNS name now, for example `ops.triconna.com`, and point it at your test server (`./install.sh ops.triconna.com`). On move day you only change the DNS record to the new server's IP. Nothing else changes, and no QR code breaks. If the address does change, the company's public address can be updated through the API documentation page (`/docs`, sign in with **Authorize**, `PATCH /admin/company/settings`, field `public_base_url`).
- **Tri-Pay:** give the Tri-Pay team the new webhook address and the new `TRIPAY_WEBHOOK_SECRET` from the new `.env`.
- **Email and SMS provider settings** (`.env`), and any WhatsApp, Google and Slack connections that were set up against the old address.

### Go-live checklist for Triconna

- [ ] Clean system (`DEMO_MODE=false`), two-factor on (`MFA_ENFORCE=true`): this is what `./install.sh` sets up by default.
- [ ] Two Super Administrators, each with an authenticator app.
- [ ] Their domain, HTTPS working, `PUBLIC_BASE_URL` correct.
- [ ] Email and SMS providers configured and a test message received.
- [ ] Backup bucket in **their** account, lifecycle rule, one successful **test restore**.
- [ ] `.env` stored in their password manager.
- [ ] SSH limited to their administrator's address.
- [ ] Budget alerts on their account.
- [ ] Decide whether one server is enough. This design has no spare: if the server fails you restore from the backup (about 15 minutes). If Triconna needs more, the next step is a managed database (Amazon RDS) and a bigger server, which costs more every month. Agree this with them before go-live.

---

## 11. Switching off completely (no more charges)

Do this when testing is over and you have taken a last `./backup.sh` and copied what you need.

1. EC2, **Instances**, select `triop-test`, **Instance state, Terminate**. (The disk is deleted with it.)
2. EC2, **Elastic IPs**, select the address, **Actions, Release Elastic IP address**. **Do not skip this**, an unattached address is charged.
3. S3, select the backup bucket, **Empty**, then **Delete**.
4. IAM, delete the `triop-server-role` role and the `triop-backup-access` policy. EC2, delete the `triop-sg` security group and the `triop-key` key pair (these cost nothing, this is tidiness).
5. Next day, open **Billing and Cost Management, Bills** and confirm nothing is running. Keep the budget alerts on for another month.

---

## 12. What has and has not been tested

**Checked here, with the same build the container runs:**

- The production build against a real **PostgreSQL 16**: start, health check, interface served, sign-in, restricted database role.
- The **first install** command on an empty database (company, roles, departments, one Super Administrator), including refusing to run twice and refusing to run in demo mode.
- The **backup and restore commands** (`pg_dump` and `pg_restore` as used in `backup.sh` and `restore.sh`) from one database into a brand-new, empty PostgreSQL server, then starting the app on it and signing in. This is the move you will make to Triconna's account.
- The **hide demo accounts** setting; the whole automated test suite.
- `docker-compose.yml` passes `docker compose config`; every script passes a shell syntax check; the helper that edits `.env` was tried on awkward values.

**Not tested, because the machine this was written on has no Docker engine and no AWS account:**

- Building the Docker image and running the three containers together.
- Caddy issuing the HTTPS certificate (including `sslip.io`).
- Every AWS console step above, the server bootstrap, the S3 upload and the nightly cron job.

So the first real run may need a small fix. The scripts print what they are doing, and the table in step 9 covers the likely problems. Send the output of any step that fails.
