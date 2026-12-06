# Changing the data key

Everything that can identify a client or hold health information is encrypted with one
data key (`DATA_KEY`): names, contact details, notes, forms, receipts, payroll details,
sign-in secrets, and the keyed hashes used to find an account by email or a gift
certificate by its code. Change the key when it may have been seen by someone who
shouldn't have it (a lost laptop with the `.env` file, a former employee who could read
it, a copy left somewhere), and on a schedule your security policy sets (for example once
a year).

Nothing has to stop: the app keeps working while it changes.

## How it works

1. `DATA_KEY` becomes a new random key; the old key moves to `DATA_KEY_PREVIOUS`
   (comma-separated if there are several).
2. From then on, the app encrypts everything new with the new key. Each encrypted value
   names its key (`v2.<key id>.…`; the key id is derived from the key and says nothing
   about it), so values under the old key are still read with the old key.
3. The **rekey job** (`apps/api/src/rekey.ts`) encrypts every value again with the new key:
   every column named `*_enc` in every table (found from the database itself, so new
   modules are covered), receipt files, and the lookup hashes. It works in batches of 500,
   one transaction each, and changes a value only if nobody changed it meanwhile. Signed
   notes, intake forms, agreements and account credit stay locked: the database lets the
   job rewrite only their encrypted columns, and only while it runs (migration 056).
4. The job runs by itself in the hourly upkeep until nothing is left on an earlier key, and
   can be run by hand. Each run is recorded (`rekey_runs`, counts only) and in the activity
   log (`data_key.rekey`, with the key id and counts).
5. Until it finishes, finding an account by email or a gift certificate by code tries every
   loaded key, so nobody is locked out.

**Keep the old key** in `DATA_KEY_PREVIOUS` afterwards (and in your password manager):
backups made before the change, and activity log archives (hosted), were encrypted with it
and can't be read without it. Once the job is done it costs nothing to keep it loaded.

## On the laptop (local install)

Windows: `scripts\local.cmd change-key`. Mac: `./scripts/local.sh change-key`.

It asks you to type CHANGE, makes a backup, writes the new key into `.env` (the old one
goes to `DATA_KEY_PREVIOUS`), restarts the app and runs the job, then says how many values
it encrypted again. **Then back up the new `.env` file** in your password manager, and keep
the old copy too.

## Hosted (AWS)

1. Make a database snapshot (RDS, Snapshots, Take snapshot).
2. Make a new key: `pnpm --filter @sas/api rekey new-key` (or the `node -e` command in
   AWS_SETUP.md step 2).
3. In Secrets Manager: store the current `sas/data-key` value in `sas/data-key-previous`
   (put it in front of any keys already there, separated by commas), then put the new key in
   `sas/data-key`. Keep both in your offline copy too.
4. Restart every copy of the app (the start-up script reads both secrets). While copies
   restart, an old copy may still write a few values with the old key; the job picks those
   up later, or run it again by hand.
5. The worker runs the job within the hour. To run it now and see the result:
   `pnpm --filter @sas/api rekey run`, then `pnpm --filter @sas/api rekey status` should say
   every encrypted value is on the current key.

If the job stops with "can't be read with the loaded keys", a value was encrypted with a
key that isn't in `DATA_KEY` or `DATA_KEY_PREVIOUS` (it names the table and column, never
the value): add that key and run it again.

The KMS key that protects the secrets, the database disks and the archive bucket rotates on
its own once a year (AWS_SETUP.md step 2); that is separate from the data key.
