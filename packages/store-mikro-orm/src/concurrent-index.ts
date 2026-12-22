type Query = (sql: string) => Promise<unknown>;

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** What {@link ensurePgIndex} found or did. */
export type PgIndexOutcome = 'present' | 'building' | 'built';

/**
 * Make sure the index `name` that `statement` (`CREATE INDEX IF NOT EXISTS …`) creates exists and is
 * valid. `building`: another instance is building it right now, so it is not there yet, and may never
 * be if that instance dies.
 *
 * Built with `CREATE INDEX CONCURRENTLY`, so runs keep executing while it builds on a large table: a
 * plain `CREATE INDEX` blocks every write to the table until it is done. Inside a transaction block (a
 * migration), where only the plain form can run, it is the plain form. An invalid leftover (a
 * concurrent build that died) is dropped and rebuilt, unless a build of it is in progress (another
 * instance booting).
 */
export async function ensurePgIndex(
  query: Query,
  opts: { name: string; schema: string | undefined; statement: string },
): Promise<PgIndexOutcome> {
  const { name, schema, statement } = opts;
  const scope = schema === undefined ? 'current_schema()' : literal(schema);
  const [state] = ((await query(
    `SELECT i.indisvalid AS valid, EXISTS (SELECT 1 FROM pg_stat_progress_create_index p WHERE p.index_relid = c.oid) AS building
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_index i ON i.indexrelid = c.oid
     WHERE c.relname = ${literal(name)} AND n.nspname = ${scope}`,
  )) ?? []) as Array<{ valid: boolean; building: boolean }>;
  if (state?.valid) return 'present';
  if (state?.building) return 'building';
  // In a transaction block `now()` is the block's start, earlier than the statement's.
  const [tx] = ((await query('SELECT now() = statement_timestamp() AS autocommit')) ??
    []) as Array<{ autocommit: boolean }>;
  const concurrently = tx?.autocommit === false ? '' : 'CONCURRENTLY ';
  if (state) {
    const qualified = schema === undefined ? `"${name}"` : `"${schema}"."${name}"`;
    await query(`DROP INDEX ${concurrently}IF EXISTS ${qualified}`);
  }
  await query(
    statement.replace(/^CREATE INDEX IF NOT EXISTS /, `CREATE INDEX ${concurrently}IF NOT EXISTS `),
  );
  return 'built';
}
