# Tri-Pay on AWS, the same way as Tri-OP: Console only

Tri-OP already runs in your AWS account as one small server (the app, its database and automatic HTTPS in Docker) that updates itself from GitHub. Tri-Pay now does the same: **a second small server**, set up with clicks in the AWS Console and a few commands typed into a terminal **inside your browser**. Nothing is installed on your computer, and no access keys are needed.

**What you get**

- Tri-Pay at your own address (for example `pay.triconna.com`) with automatic HTTPS.
- The database on the server, backed up every night to S3. Receipts and photos go to a private S3 bucket.
- **Every push to the `master` branch on GitHub installs itself within about 5 minutes.** Before each update it takes a backup, applies database changes, and goes back to the previous version by itself if the new one does not start.
- The 5-minute retry job for events to Tri-OP runs on the server.

**Cost, about**: a `t3.small` server 17 US dollars a month, the fixed IP 3.65, disk 3: **about 24 US dollars a month**, on top of Tri-OP's. Use the same region as Tri-OP (`eu-west-1`, Ireland) and the same account.

**Before you start, collect these** (from the current Tri-Pay on Vercel, Settings, Environment Variables): `TRICONNA_API_TOKEN`, `TRIOP_WEBHOOK_SECRET`, `TRIPAY_API_KEY`, the SMTP email settings, and the bank details shown to customers. **Use the same values** so Tri-OP keeps working after the move. Also decide the address, and ask whoever manages `triconna.com` to be ready to add one DNS record in step 7.

The files this guide uses are in the repository at `deploy/ec2` on the branch `claude/aws-ec2-deploy`. **They must be on `master` before step 10** (the server installs from `master`).

---

## Part 1. In the AWS Console

Top right, check the region says **Europe (Ireland) eu-west-1**.

### 1. Create the file bucket

**S3, Create bucket.** Name `tripay-files-<something unique>`. Leave **Block all public access** ticked. Create it. Open it, **Permissions, Cross-origin resource sharing (CORS), Edit**, paste this (use your real address):

```json
[{ "AllowedOrigins": ["https://pay.triconna.com"], "AllowedMethods": ["PUT"],
   "AllowedHeaders": ["content-type", "if-none-match", "x-amz-*"], "MaxAgeSeconds": 600 }]
```

Optional: **Management, Create lifecycle rule** named `expire-backups`, prefix `tripay-backups/`, delete objects after 35 days.

### 2. Create the server's permission

**IAM, Policies, Create policy, JSON tab.** Paste this, replacing `<bucket>` with your bucket name (four places), and name it `tripay-server-access`:

```json
{ "Version": "2012-10-17", "Statement": [
  { "Effect": "Allow", "Action": "s3:GetObject", "Resource": [
      "arn:aws:s3:::<bucket>/realtor-avatars/*", "arn:aws:s3:::<bucket>/payment-receipts/*",
      "arn:aws:s3:::<bucket>/purchase-receipts/*", "arn:aws:s3:::<bucket>/property-images/*", "arn:aws:s3:::<bucket>/tripay-backups/*" ] },
  { "Effect": "Allow", "Action": "s3:PutObject", "Resource": [
      "arn:aws:s3:::<bucket>/realtor-avatars/*", "arn:aws:s3:::<bucket>/payment-receipts/*",
      "arn:aws:s3:::<bucket>/purchase-receipts/*", "arn:aws:s3:::<bucket>/property-images/*", "arn:aws:s3:::<bucket>/tripay-backups/*" ] },
  { "Effect": "Allow", "Action": "s3:DeleteObject", "Resource": "arn:aws:s3:::<bucket>/realtor-avatars/*" },
  { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::<bucket>" } ] }
```

(Uploading to payment-receipts and property-images is only needed for the one-time data import. After it, you may remove those two lines from `PutObject`.)

**IAM, Roles, Create role.** Trusted entity **AWS service, EC2**. Attach two policies: `tripay-server-access` and the AWS-managed **AmazonSSMManagedInstanceCore** (this is what lets you open a terminal from the browser). Name the role `tripay-server-role`.

### 3. Create the server's firewall

**EC2, Security groups, Create security group.** Name `tripay-sg`, the default VPC. **Inbound rules:** HTTP 80 from `Anywhere-IPv4` and HTTPS 443 from `Anywhere-IPv4`. **Do not open SSH (22)**: you will use the browser terminal instead. Leave outbound as it is.

### 4. Launch the server

**EC2, Launch instance.**

- Name `tripay`.
- Image: **Ubuntu Server 24.04 LTS**.
- Instance type **t3.small** (2 GB). If the first build runs out of memory, change it to `t3.medium` afterwards.
- Key pair: **Proceed without a key pair** (you will not use SSH).
- Network settings: default VPC, any subnet, **Auto-assign public IP: Enable**, existing security group `tripay-sg`.
- Storage: **30 GiB** gp3.
- **Advanced details:** IAM instance profile `tripay-server-role`; **Metadata version: V2 only**; **Metadata response hop limit: 2** (this lets the app inside Docker use the role to reach S3).
- Launch.

### 5. Give it a fixed address

**EC2, Elastic IPs, Allocate Elastic IP address, Allocate.** Select it, **Actions, Associate Elastic IP address**, choose the `tripay` instance, Associate. Note the address.

### 6. Check that you can open its terminal

Wait about 3 minutes after launch. **EC2, Instances,** tick `tripay`, **Connect, Session Manager, Connect**. A black terminal opens in the browser. If Connect is greyed out, wait a few more minutes (the server is still registering) and make sure step 2 attached `AmazonSSMManagedInstanceCore`.

### 7. Point the address at the server

Ask whoever manages `triconna.com` to add an **A record**: `pay` (so `pay.triconna.com`) pointing at the Elastic IP from step 5. Without it HTTPS cannot start. Test later with an online DNS checker.

---

## Part 2. On the server (in the browser terminal)

Everything below is typed or pasted into the Session Manager terminal. The session opens as a helper user, so first:

```sh
sudo -iu ubuntu
```

### 8. Let the server read the code from GitHub

(If the Tri-Pay repository is public you can skip the key and use `git clone https://github.com/alexokoji/Tri-Pay.git` directly in step 9.) Create a read-only key:

```sh
sudo apt-get update -y && sudo apt-get install -y git
ssh-keygen -t ed25519 -N "" -f ~/.ssh/tripay_deploy -C tripay-server
cat ~/.ssh/tripay_deploy.pub
```

Copy the line it prints. On GitHub: repository **alexokoji/Tri-Pay, Settings, Deploy keys, Add deploy key**, paste, title `tripay-server`, **leave "Allow write access" unticked**, Add key. Back in the terminal:

```sh
printf 'Host github.com\n  IdentityFile ~/.ssh/tripay_deploy\n  IdentitiesOnly yes\n  StrictHostKeyChecking accept-new\n' >> ~/.ssh/config
chmod 600 ~/.ssh/config
```

### 9. Get the code and prepare the server

```sh
git clone git@github.com:alexokoji/Tri-Pay.git
cd Tri-Pay/deploy/ec2
sudo bash bootstrap.sh
exit
exit
```

This adds swap space, Docker and the AWS command line (a few minutes). The two `exit`s close the session, which makes the Docker permission apply. Open the terminal again (step 6 clicks) and type:

```sh
sudo -iu ubuntu
cd Tri-Pay/deploy/ec2
```

### 10. First install

(This needs the deploy files on `master`. Check with `git branch --show-current`: if you cloned `master` and the files exist, carry on.)

```sh
./install.sh
```

The first run creates the settings file with fresh passwords and stops with a list of what to fill in. Open it:

```sh
nano .env
```

Fill in the values: `DOMAIN` (for example `pay.triconna.com`), the `SMTP_` lines, `SMTP_FROM_EMAIL`, `TRIPAY_S3_BUCKET` (your bucket name), `AWS_REGION`, `TRICONNA_API_TOKEN`, the three `PURCHASE_TRANSFER_` bank lines, `TRIOP_WEBHOOK_SECRET`, `TRIPAY_API_KEY`. **Do not change** the generated passwords. Save with `Ctrl+O`, Enter, then `Ctrl+X`. Then:

```sh
./install.sh
```

It builds the app (**5 to 15 minutes**), creates the database and its tables, starts everything, and switches on the nightly backup and the 5-minute Tri-OP retry job. It ends with `Tri-Pay is running: https://pay.triconna.com/`. Open that address in your browser.

### 11. Create the first administrator

```sh
./make-admin.sh you@triconna.com 'Your Name'
```

Then open Tri-Pay, **Forgot password**, and set a password with the code emailed to you.

### 12. Switch on automatic deployment

```sh
./autodeploy.sh on
```

From now on, every push to `master` goes live by itself within about 5 to 10 minutes. `./autodeploy.sh status` shows the last lines; `./autodeploy.sh off` pauses it. Keep unfinished work on another branch, because whatever reaches `master` goes live.

Save a copy of the settings file in your password manager: `cat .env`. It also goes to your bucket nightly.

---

## Part 3. Moving the existing Tri-Pay data (only if there is live data)

Rehearse first. This uses the importer from the README on the new database, while the old Tri-Pay keeps running. You need the old database address (`SOURCE_DATABASE_URL`), the old storage address (`SOURCE_SUPABASE_URL`) and its service key (`SOURCE_SERVICE_ROLE_JWT`) from the Tri-Pay developer.

```sh
cd ~/Tri-Pay/deploy/ec2
set -a; . ./.env; set +a
docker compose --profile tools run --rm \
  -e SOURCE_DATABASE_URL='<…>' -e SOURCE_SUPABASE_URL='<…>' -e SOURCE_SERVICE_ROLE_JWT='<…>' \
  -e TARGET_DATABASE_URL="postgresql://tripay_migrator:$MIGRATOR_PASSWORD@db:5432/tripay" \
  -e AWS_REGION="$AWS_REGION" -e TRIPAY_S3_BUCKET="$TRIPAY_S3_BUCKET" \
  migrate node scripts/import-supabase.mjs
```

That is a **dry run**: it reads and reports, and writes nothing. On cutover day: pause writes on the old system, make a backup, then run the same command with `--commit` at the end (after `import-supabase.mjs`). The importer needs a new database **with no users**, so do not create the administrator in step 11 on a database you will import into (skip step 11, import, then sign in with an imported account using **Forgot password**).

## Part 4. Go live

1. Test on the new address: sign in, upload a receipt from the real domain, and watch a Tri-OP call work.
2. In **Tri-OP, Admin, Integrations, Tri-Pay connection**, change the **Tri-Pay address** to the new one only if it changed, then press **Test connection**.
3. Make sure the new Tri-Pay uses the **same** `TRIPAY_API_KEY`, `TRIOP_WEBHOOK_SECRET` and `TRICONNA_API_TOKEN` as the old one (step 10).
4. Switch off the old Vercel project and its schedule.
5. Existing users use **Forgot password** once.

## Day to day

| To | Type, from `~/Tri-Pay/deploy/ec2` |
|---|---|
| See how it is doing | `./status.sh` |
| Deploy now, by hand | `./update.sh` |
| Back up now | `./backup.sh` |
| See the app's messages | `docker compose logs --tail=100 app` |
| Put a backup back | `./restore.sh ~/backups/<file>.dump` |

## What has and has not been checked

- The scripts follow the ones that run Tri-OP, and the shell scripts and `docker-compose.yml` pass their syntax checks. They have **not** been run on a real server or built with Docker in this session, so expect one or two small fixes on the first install. Send the output of any error and it can be fixed quickly.
- The database roles and the two logins follow the README, and `./restore.sh` is not yet rehearsed. Do a test restore within the first week.
- This replaces the earlier ECS/GitHub Actions files in the repository (`.github/workflows/deploy-aws.yml` and `deploy/aws`). They stay switched off and can be deleted.
