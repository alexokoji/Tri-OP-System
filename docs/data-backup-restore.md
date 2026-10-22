# Backups and restoring

## What the screen gives you

Admin console → Data administration → **Download company snapshot** (`GET /data/snapshot`, permission `data.backup`, Super Admin).

The snapshot is one JSON file for the company you are signed in to:

```json
{ "meta": { "format": "tri-op-snapshot", "version": 1, "created_at": "...", "company": { "code": "TRC" }, "tables": { "clients": 412, "...": 0 } },
  "company": { ... }, "tables": { "clients": [ ... ], "sales": [ ... ] } }
```

- Every table that carries the company's records is included (rows with `company_id`), with the company row and its settings.
- Left out on purpose: password hashes, two-factor secrets, API token hashes, login sessions and login events. After a restore, people reset their passwords and API tokens are created again.
- HR salary, ID and bank details are included only in their encrypted form (they are encrypted by the application with `DATA_ENCRYPTION_KEY`; keep that key with the backup or the data cannot be read).
- Uploaded files are not inside the snapshot, only their records. Back up the storage folder or the S3 bucket separately.
- The download is logged in the audit trail and in the export history with its SHA-256 checksum (also sent in the `X-Snapshot-SHA256` header). Check the checksum before restoring.

The snapshot is for safekeeping and for moving a company's data. **It is not the disaster-recovery backup.** The database itself must be backed up by the host (see below).

## Restoring is an infrastructure operation

There is deliberately no "restore" button. Restoring replaces live records, which needs the database owner, a maintenance window and a decision about what to do with changes made since the backup.

### Normal recovery: from a database backup

1. Back up PostgreSQL on a schedule with `pg_dump` (or the host's point-in-time recovery) and keep copies off the server. Daily, kept for 30 days, is a sensible start.
2. To recover, stop the API, restore into an empty database (`pg_restore --clean --if-exists -d "$DATABASE_URL" backup.dump`), start the API. Migrations are forward-only and run on start, so a restore from an older backup is brought up to date.
3. Restore the storage folder or bucket from its own backup.
4. Open Admin console → Audit log; the chain check should say intact. Run Data administration → Integrity checks and compare with the last run before the incident.

### Moving one company or recovering from a snapshot

Use a snapshot when you must restore one company into a database that holds others, or to inspect old data.

1. Take a database backup first. Work on a copy (staging) before production.
2. Load the file and read the `meta.tables` counts.
3. Insert the rows table by table in dependency order (companies, departments, users, roles, role_permissions, user_roles, estates, plots, clients, leads, sales, ...). Each row already carries its `company_id` and its own `id`, so references stay valid. Run the inserts as the database owner (row-level security does not apply to the owner) and set the sequence values of `bigserial` columns (`audit_log`, `outbox`, ...) above the largest restored `id`.
4. Set new passwords for the users (the hashes are not in the file) and create API tokens again.
5. Run the integrity checks and the audit chain check, then let the company's staff review.

The ledger tables (`journals`, `journal_lines`) refuse updates and deletes by design. Restore them in one transaction, in order, so the balance checks pass at commit.

## Schedule

| What | How often | Kept |
|---|---|---|
| Database dump (host) | daily | 30 days off-site |
| File storage copy (host) | daily | 30 days |
| Company snapshot (screen) | before each month-end close and before any import | 12 months |
