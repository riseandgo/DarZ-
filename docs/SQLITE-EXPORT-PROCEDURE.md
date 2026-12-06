# SQLite export procedure

The preparation branch includes a read-only SQLite export command:

```bash
npm run export:sqlite
```

It reads the configured database (`DB_PATH`, or `data/darz.sqlite` by default) and writes a timestamped JSON snapshot under `data/exports/`.

## Safety properties

- Opens SQLite in read-only mode and requires the source database to exist.
- Reads all 13 application tables inside one deferred read transaction.
- Includes table column metadata and row counts/data so an import can preserve IDs and password hashes.
- Refuses to overwrite an existing export.
- Creates the export with owner-only file permissions where supported.
- Prints table row counts, not customer records or password hashes.
- Does not export `sessions.sqlite`; customers and the owner will sign in again after a future cutover.
- Does not modify the SQLite database.

## Critical handling

The JSON file contains names, email addresses, order/shipping details, enquiry messages, and password hashes. Treat it like a private database backup:

- Never commit it to Git or upload it to a public issue/chat.
- Keep it only in the private Codespace or another encrypted private location.
- Do not paste its contents into ChatGPT.
- Keep the original SQLite database and a separate backup unchanged until a PostgreSQL import has been independently verified.
- Delete temporary export copies securely after migration and verification.

The `data/exports/` directory is git-ignored. The exporter only creates a snapshot; it does not connect to PostgreSQL or perform an import.
