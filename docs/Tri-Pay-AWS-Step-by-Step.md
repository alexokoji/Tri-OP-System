# Putting Tri-Pay on AWS with automatic deployment: step by step

Do these in order. The commands are typed in **Terminal on your own computer** (these instructions are written for a Mac; Windows users use PowerShell or WSL and change the `export` lines). The steps that are clicks in the AWS Console say so. Replace the values in `<angle brackets>`. Keep a note of the IDs and ARNs each step prints, because later steps use them.

You need: an AWS account with administrator access, control of the DNS for your Tri-Pay domain, admin rights on the GitHub repository `alexokoji/Tri-Pay`, and the current Tri-Pay settings from Vercel (the API key, webhook secret and email settings) so Tri-OP keeps working after the move.

## Part A. Get ready

**1. Set up your computer** (once).

1. Install the tools: install Homebrew from brew.sh if you do not have it, then in Terminal run `brew install awscli git libpq jq` and `brew link --force libpq` (this gives you `aws`, `git` and `psql`).
2. Give the terminal permission to use your account. In the AWS Console open **IAM, Users, Create user**, name it `tripay-setup`, attach the policy **AdministratorAccess**, then open the user, **Security credentials, Create access key, Command Line Interface**. Copy the two values it shows. In Terminal run `aws configure` and paste them, your region (for example `eu-west-1`), and `json`. **When the whole setup is finished, delete this access key and user**, so there is no standing administrator key on your computer.
3. Check it works and set two shortcuts:

```sh
export R=eu-west-1                 # your region
export A=$(aws sts get-caller-identity --query Account --output text)
echo $A                            # should print your 12-digit account number
git clone https://github.com/alexokoji/Tri-Pay && cd Tri-Pay
```

Run every later command in this same Terminal window (the `R` and `A` shortcuts disappear if you close it; set them again).

**2. Network.** Console, **VPC**, **Create VPC**, choose **VPC and more**: 2 availability zones, 2 public subnets, 2 private subnets, **1 NAT gateway**, name `tripay`. Create it. Note the VPC ID, the two private subnet IDs and the two public subnet IDs. (The NAT gateway lets the private app reach email, Tri-OP and S3; it costs a few dollars a month.)

**3. Security groups** (VPC, Security groups, Create). All in the new VPC:

| Name | Inbound rule |
|---|---|
| `tripay-alb` | HTTPS 443 and HTTP 80 from anywhere |
| `tripay-app` | TCP 3000 from `tripay-alb` only |
| `tripay-db` | TCP 5432 from `tripay-app` only |

## Part B. Database, files, secrets

**4. Database.** Console, **RDS**, **Create database**: PostgreSQL 16, template Production (or Dev/Test to save money), instance `db.t4g.small` or larger, 50 GB gp3, **Public access: No**, your `tripay` VPC with a new subnet group using the two private subnets, security group `tripay-db`, backups 7 days or more, **Initial database name `tripay`**, master username `tripay_admin` with **Manage master credentials in Secrets Manager** ticked. Note the endpoint it gives you (`xxxx.rds.amazonaws.com`).

**5. Prepare the database.** The database is private, so your computer cannot reach it directly. Use a small temporary helper computer in the same network, and reach the database through it (an "SSH tunnel"). You will delete the helper afterwards.

1. Console, **EC2, Key pairs, Create key pair** named `tripay-helper` (type RSA, `.pem`). It downloads; run `chmod 400 ~/Downloads/tripay-helper.pem`.
2. Console, **EC2, Launch instance**: name `tripay-helper`, Amazon Linux 2023, `t3.micro`, key pair `tripay-helper`, network: your `tripay` VPC, a **public** subnet, **auto-assign public IP: enable**. Create a new security group allowing **SSH (22) from My IP** only. Launch it and note its public IP.
3. Console, **VPC, Security groups, `tripay-db`, Edit inbound rules**: add **PostgreSQL 5432** from the helper's security group.
4. In Terminal, open the tunnel and leave that window running:

```sh
ssh -i ~/Downloads/tripay-helper.pem -N -L 5433:<db endpoint>:5432 ec2-user@<helper public IP>
```

5. Open a **second** Terminal window, go to the `Tri-Pay` folder, and run (the database is now reachable as `localhost:5433`):

```sh
export PGPASSWORD='<the master password from Secrets Manager>'
M="host=localhost port=5433 dbname=tripay user=tripay_admin sslmode=require"
psql "$M" -v ON_ERROR_STOP=1 -f prisma/roles.sql
psql "$M" -v ON_ERROR_STOP=1 <<'SQL'
create role tripay_migrator login password '<choose a long password>';
grant tripay_member, tripay_guest, tripay_identity, tripay_owner to tripay_migrator;
create role tripay_app login password '<choose a different long password>';
grant tripay_owner, tripay_member, tripay_guest to tripay_app;
alter database tripay owner to tripay_migrator;
SQL
```

If `sslmode=require` fails through the tunnel, retry with `sslmode=prefer` for these setup commands only.

These lines are my reading of the README (the migration login owns the schema and holds all four roles; the app login holds only three). **Ask the Tri-Pay developer to confirm them before relying on them.** Write down both passwords.

Keep the helper and the tunnel until step 17, because creating the first administrator (or importing your existing data) needs the tables the first release creates. Then **terminate the helper instance** and delete its security group rule.

**6. File storage.** Console, **S3**, Create bucket `tripay-files-<something unique>`, in your region, **Block all public access** on. Then Permissions, **CORS**, paste (use your real domain):

```json
[{ "AllowedOrigins": ["https://<your-tripay-domain>"], "AllowedMethods": ["PUT"],
   "AllowedHeaders": ["content-type", "if-none-match", "x-amz-*"], "MaxAgeSeconds": 600 }]
```

**7. Secrets.** Console, **Secrets Manager**, **Store a new secret**, type **Other type of secret**, **Plaintext/JSON** tab:

- Name `tripay/production`, with these keys: `DATABASE_URL` = `postgresql://tripay_app:<app password>@<db endpoint>:5432/tripay?sslmode=require`; `BETTER_AUTH_SECRET` (make one: `openssl rand -base64 48`); `SMTP_USER`; `SMTP_PASSWORD`; `TRICONNA_API_TOKEN` (the key Tri-OP gave Tri-Pay); `TRIOP_WEBHOOK_SECRET` and `TRIPAY_API_KEY` (**the same values Tri-Pay uses today on Vercel**); `CRON_SECRET` (`openssl rand -base64 48`).
- Name `tripay/migration`, with one key: `MIGRATION_DATABASE_URL` = `postgresql://tripay_migrator:<migrator password>@<db endpoint>:5432/tripay?sslmode=require`.

Note both secret ARNs (they end in six random characters).

## Part C. Roles and the place the app runs

**8. Two roles for the running app.** In Terminal (inside the `Tri-Pay` folder):

```sh
cat > /tmp/tripay-trust.json <<'JSON'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ecs-tasks.amazonaws.com"},"Action":"sts:AssumeRole"}]}
JSON
aws iam create-role --role-name tripay-ecs-execution --assume-role-policy-document file:///tmp/tripay-trust.json
aws iam attach-role-policy --role-name tripay-ecs-execution --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy
aws iam put-role-policy --role-name tripay-ecs-execution --policy-name read-secrets --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"secretsmanager:GetSecretValue","Resource":["<production secret ARN>","<migration secret ARN>"]}]}'
aws iam create-role --role-name tripay-ecs-task --assume-role-policy-document file:///tmp/tripay-trust.json
aws iam put-role-policy --role-name tripay-ecs-task --policy-name files --policy-document '{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"s3:GetObject","Resource":["arn:aws:s3:::<bucket>/realtor-avatars/*","arn:aws:s3:::<bucket>/payment-receipts/*","arn:aws:s3:::<bucket>/purchase-receipts/*","arn:aws:s3:::<bucket>/property-images/*"]},
 {"Effect":"Allow","Action":"s3:PutObject","Resource":["arn:aws:s3:::<bucket>/realtor-avatars/*","arn:aws:s3:::<bucket>/purchase-receipts/*"]},
 {"Effect":"Allow","Action":"s3:DeleteObject","Resource":"arn:aws:s3:::<bucket>/realtor-avatars/*"}]}'
```

**9. Image store, logs and cluster:**

```sh
aws ecr create-repository --repository-name tripay --region $R
aws logs create-log-group --log-group-name /ecs/tripay-web --region $R
aws logs create-log-group --log-group-name /ecs/tripay-migrate --region $R
aws ecs create-cluster --cluster-name tripay --region $R
```

**10. Certificate.** Console, **Certificate Manager**, Request a public certificate for your Tri-Pay domain (for example `pay.triconna.com`), **DNS validation**. Add the CNAME it shows at your DNS provider and wait until it says **Issued**.

**11. Load balancer.** Console, **EC2, Load balancers, Create, Application Load Balancer**: internet-facing, your `tripay` VPC, the two **public** subnets, security group `tripay-alb`. Target group: type **IP addresses**, HTTP port **3000**, health check path **`/login`**. Listener **HTTPS 443** with your certificate forwarding to that target group, and a listener on port 80 that **redirects to HTTPS**. Note the load balancer's DNS name.

## Part D. Fill in the app's settings

**12. Edit the two template files** in the repository (`deploy/aws/task-definition.web.json` and `task-definition.migrate.json`) on GitHub (pencil icon) or locally. Replace every `<...>`: account number, region, bucket name, your domain, SMTP host and sender, Tri-Pay's bank details, and the two secret ARNs. Commit to `master`. They hold names and ARNs, never secret values.

**13. Create the web service (once).** In Terminal, inside the `Tri-Pay` folder (run `git pull` first, so it has your edited files):

```sh
aws ecs register-task-definition --cli-input-json file://deploy/aws/task-definition.web.json --region $R
aws ecs create-service --cluster tripay --service-name tripay-web --task-definition tripay-web \
  --desired-count 0 --launch-type FARGATE --health-check-grace-period-seconds 60 \
  --network-configuration "awsvpcConfiguration={subnets=[<private subnet 1>,<private subnet 2>],securityGroups=[<tripay-app sg id>],assignPublicIp=DISABLED}" \
  --load-balancers "targetGroupArn=<target group ARN>,containerName=web,containerPort=3000" --region $R
```

It starts with **0 tasks** on purpose: there is no real image yet. The first pipeline run supplies it.

## Part E. Connect GitHub (this is the auto-deploy)

**14. Let GitHub sign in to AWS without passwords:**

```sh
aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com
cat > /tmp/tripay-gh-trust.json <<JSON
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Federated":"arn:aws:iam::$A:oidc-provider/token.actions.githubusercontent.com"},"Action":"sts:AssumeRoleWithWebIdentity","Condition":{"StringEquals":{"token.actions.githubusercontent.com:aud":"sts.amazonaws.com"},"StringLike":{"token.actions.githubusercontent.com:sub":"repo:alexokoji/Tri-Pay:ref:refs/heads/master"}}}]}
JSON
aws iam create-role --role-name tripay-github-deploy --assume-role-policy-document file:///tmp/tripay-gh-trust.json
aws iam put-role-policy --role-name tripay-github-deploy --policy-name deploy --policy-document '{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"ecr:GetAuthorizationToken","Resource":"*"},
 {"Effect":"Allow","Action":["ecr:BatchCheckLayerAvailability","ecr:InitiateLayerUpload","ecr:UploadLayerPart","ecr:CompleteLayerUpload","ecr:PutImage","ecr:BatchGetImage","ecr:GetDownloadUrlForLayer"],"Resource":"arn:aws:ecr:'$R':'$A':repository/tripay"},
 {"Effect":"Allow","Action":["ecs:RegisterTaskDefinition","ecs:DescribeTaskDefinition","ecs:RunTask","ecs:DescribeTasks","ecs:UpdateService","ecs:DescribeServices"],"Resource":"*"},
 {"Effect":"Allow","Action":"iam:PassRole","Resource":["arn:aws:iam::'$A':role/tripay-ecs-execution","arn:aws:iam::'$A':role/tripay-ecs-task"]}]}'
```

(If the provider already exists in your account, skip the first line.)

**15. GitHub settings.** Repository `alexokoji/Tri-Pay`, **Settings, Secrets and variables, Actions**:

- **Secret** `AWS_DEPLOY_ROLE_ARN` = the ARN of `tripay-github-deploy`.
- **Variables**: `AWS_REGION`, `ECR_REPOSITORY` = `tripay`, `ECS_CLUSTER` = `tripay`, `ECS_SERVICE` = `tripay-web`, `ECS_SUBNETS` = the two private subnet IDs separated by a comma (no spaces), `ECS_SECURITY_GROUPS` = the `tripay-app` group ID.
- **Last:** variable `AWS_DEPLOY_ENABLED` = `true`.

**16. First release.** Repository **Actions** tab, **Deploy to AWS**, **Run workflow**. Watch it: tests, build, migration, deploy. If the migration step fails, read its log in CloudWatch (`/ecs/tripay-migrate`); the usual cause is step 5.

**17. Start the app, create the administrator.** After a green run:

```sh
aws ecs update-service --cluster tripay --service tripay-web --desired-count 2 --region $R
```

Then, with the tunnel from step 5 still open, run the `bootstrap-admin.sql` command from the README in your second Terminal window, using the migration login (host `localhost`, port `5433`), or the importer for your existing data. After that, terminate the helper instance.

**18. The Tri-OP retry job.** Console, **EventBridge, Scheduler, Create schedule**: rate every **5 minutes**, target **API destination** (create a connection of type API key with header `Authorization` and value `Bearer <CRON_SECRET>`), endpoint `https://<your-domain>/api/triop/dispatch`, method GET.

## Part F. Switch over

**19. Test on the load balancer address** (and a temporary DNS name if you like): sign in, upload a receipt from the real domain, and check a Tri-Op call. Fix anything before moving users.

**20. Move the data and the domain.** Follow "Moving existing records" in the README (pause writes, run the importer, compare counts). Then change your domain's DNS to a CNAME pointing at the load balancer's DNS name. Keep the **same API key and webhook secret** so Tri-OP keeps working. In Tri-OP, Admin, Integrations, Tri-Pay connection: update the Tri-Pay address only if it changed, then press **Test connection**. Finally switch off the Vercel project and its schedule. Existing users use **Forgot password** once.

## After that

Every push to `master` tests, builds, migrates and deploys by itself. To pause auto-deploy, set `AWS_DEPLOY_ENABLED` to `false`.
