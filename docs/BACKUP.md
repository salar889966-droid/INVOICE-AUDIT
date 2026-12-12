# Backup and restore

The database is one SQLite file on the Railway volume (`/data/carrieraudit.sqlite` in production). `backup.mjs` takes a consistent snapshot while the app is running, checks it, and can restore it.

## Take a backup
In a Railway shell for the service:

    node backup.mjs backup

This writes `/data/backups/carrieraudit-<timestamp>.sqlite`, then runs an integrity check and prints row counts per table. A non zero exit code means the backup is not usable.

Copy the file off the volume to somewhere you control (download it from the Railway shell, or to your own storage). A backup that only exists on the same volume does not protect against losing the volume.

## The encryption key is separate
Audit payloads are encrypted. The backup does not contain the key. Keep a copy of `DATA_ENCRYPTION_KEY` (or the file `.carrier-audit-encryption-key` next to the database if no variable is set) in a password manager. Without it, restored audit data cannot be read.

## Verify a backup
    node backup.mjs verify /data/backups/carrieraudit-<timestamp>.sqlite

## Restore
1. Stop new traffic (scale the service down or pause deploys).
2. Take a backup of the current file first.
3. Run:

        node backup.mjs restore /data/backups/carrieraudit-<timestamp>.sqlite /data/carrieraudit.sqlite --force

   The current file is kept as `carrieraudit.sqlite.before-restore-<timestamp>`.
4. Start the service and check `/readyz`, then sign in and open a recent audit.

## Restore test (required before real customer data)
Do this once on staging and write the date in the release notes:
1. Create a test audit, take a backup.
2. Delete the test audit, restore the backup to a scratch path (`node backup.mjs restore <backup> /tmp/restore-test.sqlite`).
3. Confirm the table counts printed match the backup and the deleted audit is present in the restored file.
