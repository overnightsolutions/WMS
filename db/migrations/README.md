# Database migrations

The app applies every file here, in number order, when it starts. Each file runs once, inside a transaction. If a file fails, nothing from it is kept and the app does not start.

## Adding a change
1. Create the next numbered file, e.g. `002_item_archive.sql` (three digits, then a short name).
2. Write plain SQL, e.g. `alter table items add column archived boolean not null default false;`
3. **Never edit a file that has already run** anywhere. The app refuses to start if you do. Make a new file instead.
4. Run `npm test` (in `server/`) against your `_test` database, then rehearse with `docker compose up --build`.
5. Back up (`scripts/backup.sh`) before deploying a migration to live data.

## Rules for a multi-company app
- Every new table that holds customer data needs `company_id int not null references companies on delete cascade`, an index on it, and its name added to the list in `db/rls.sql`.
- Every query on it must filter by `company_id`, and the isolation tests should get a case for it.
- Prefer safe, additive changes (new tables, new columns with defaults). To rename or remove something, add the new version first, deploy, switch the code over, and remove the old one in a later migration.
- Avoid `create index concurrently` here: each file runs inside a transaction.
