"use strict";

const TABLES = [
  "users", "enquiries", "configurations", "products", "pages", "media",
  "visual_edits", "visual_edit_revisions", "settings", "archived_builtin_pages",
  "printful_product_links", "checkout_quotes", "orders"
];
const ID_TABLES = [
  "users", "enquiries", "configurations", "products", "pages", "media",
  "visual_edits", "visual_edit_revisions"
];
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function quoteIdentifier(value) {
  if (!IDENTIFIER.test(value)) throw new Error("Unsafe SQL identifier in migration export.");
  return '"' + value + '"';
}

function validateExport(payload) {
  if (!payload || payload.format !== "darz-sqlite-migration-export" || payload.formatVersion !== 1) {
    throw new Error("Unsupported DarZ SQLite export format.");
  }
  if (!Array.isArray(payload.tableOrder) || payload.tableOrder.length !== TABLES.length ||
      TABLES.some((table, i) => payload.tableOrder[i] !== table)) {
    throw new Error("Export table list does not match this importer version.");
  }
  for (const table of TABLES) {
    if (!Array.isArray(payload.schema?.[table]) || !Array.isArray(payload.tables?.[table])) {
      throw new Error("Export is missing schema or rows for table: " + table);
    }
    const columns = payload.schema[table].map(column => column.name);
    if (!columns.length || columns.some(name => typeof name !== "string" || !IDENTIFIER.test(name)) ||
        new Set(columns).size !== columns.length) {
      throw new Error("Invalid column metadata for table: " + table);
    }
    for (const row of payload.tables[table]) {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Invalid row in table: " + table);
      const keys = Object.keys(row);
      if (keys.length !== columns.length || columns.some(column => !Object.prototype.hasOwnProperty.call(row, column))) {
        throw new Error("Row columns do not match exported schema for table: " + table);
      }
    }
  }
}

async function importSqliteExport(pool, payload) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL Pool is required.");
  validateExport(payload);
  const client = await pool.connect();
  let began = false;
  try {
    await client.query("BEGIN");
    began = true;

    // Refuse any non-empty target. This importer never merges or overwrites data.
    for (const table of TABLES) {
      const result = await client.query(`SELECT COUNT(*)::text AS count FROM public.${quoteIdentifier(table)}`);
      if (Number(result.rows?.[0]?.count || 0) !== 0) {
        throw new Error(`Target table public.${table} is not empty; import cancelled without changing data.`);
      }
    }

    for (const table of TABLES) {
      const columns = payload.schema[table].map(column => column.name);
      if (!payload.tables[table].length) continue;
      const columnSql = columns.map(quoteIdentifier).join(", ");
      const placeholders = columns.map((_, i) => "$" + (i + 1)).join(", ");
      const sql = `INSERT INTO public.${quoteIdentifier(table)} (${columnSql}) VALUES (${placeholders})`;
      for (const row of payload.tables[table]) {
        await client.query(sql, columns.map(column => row[column]));
      }
    }

    // Explicit IDs are preserved; advance PostgreSQL identity sequences past the imported maxima.
    for (const table of ID_TABLES) {
      const result = await client.query(
        `SELECT setval(pg_get_serial_sequence('public.${table}', 'id'), COALESCE(MAX(id), 1), COUNT(*) > 0) FROM public.${quoteIdentifier(table)}`
      );
      if (!result) throw new Error("Could not reset identity sequence for " + table);
    }

    await client.query("SET CONSTRAINTS ALL IMMEDIATE");

    for (const table of TABLES) {
      const result = await client.query(`SELECT COUNT(*)::text AS count FROM public.${quoteIdentifier(table)}`);
      const actual = Number(result.rows?.[0]?.count || 0);
      const expected = payload.tables[table].length;
      if (actual !== expected) throw new Error(`Row-count verification failed for ${table}: expected ${expected}, got ${actual}`);
    }

    await client.query("COMMIT");
    began = false;
    return Object.fromEntries(TABLES.map(table => [table, payload.tables[table].length]));
  } catch (error) {
    if (began) {
      try { await client.query("ROLLBACK"); }
      catch (rollbackError) { error.rollbackError = rollbackError; }
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { importSqliteExport, validateExport, TABLES };
