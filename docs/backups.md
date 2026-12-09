# Database backups

The Supabase free plan has no backups. `.github/workflows/backup.yml` dumps the
database every night at 02:00 Baghdad time and keeps it as an encrypted
GitHub Actions artifact for 30 days.

The repository is public, so any signed-in GitHub user can download the
artifacts. They are only safe because they are encrypted. Keep the passphrase
long and secret.

## One-time setup

1. Supabase dashboard → **Connect** → copy the **Session pooler** connection
   string (GitHub runners have no IPv6, so the direct connection does not work).
   Replace `[YOUR-PASSWORD]` with the database password.
2. GitHub repo → Settings → Secrets and variables → Actions → **New repository secret**:
   - `SUPABASE_DB_URL` = the connection string from step 1
   - `BACKUP_PASSPHRASE` = a random passphrase of at least 20 characters.
     Save it in your password manager: without it the backups cannot be opened.
3. Actions tab → **Nightly database backup** → **Run workflow** once, and check
   that it finishes green.

## Restore

1. Actions → pick a successful run → download the artifact and unzip it.
2. Decrypt:
   ```
   gpg --decrypt --output cashly.dump cashly-YYYY-MM-DD.dump.gpg
   ```
3. Look before restoring anything:
   ```
   pg_restore --list cashly.dump
   ```
4. Restore one table into the live database (example: an accidentally deleted
   customer list). Test on a new Supabase project first when you can:
   ```
   pg_restore --dbname "$SUPABASE_DB_URL" --data-only --table=customers cashly.dump
   ```
   For a full disaster recovery, restore the `public` schema into a fresh
   Supabase project, then re-apply `supabase/migrations`.

`pg_restore` must be version 17 or newer (the server runs Postgres 17).
