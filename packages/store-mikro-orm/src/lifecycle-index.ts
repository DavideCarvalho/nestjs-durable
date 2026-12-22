import { ensurePgIndex, type PgIndexOutcome } from './concurrent-index';

/**
 * The tag core's lifecycle publishing marks a settled run with until every subscriber got its event
 * (`LIFECYCLE_PENDING_TAG`), written out here because the peer range reaches cores older than that
 * export.
 */
export const LIFECYCLE_PENDING_TAG = 'durable:lifecycle:pending';

/**
 * The `LIKE` pattern the owed-lifecycle listing matches it with. The listing sends it as a literal,
 * never a bind parameter: a partial index serves only a query whose predicate the planner can prove
 * from the text, which a generic plan with `$1` never is.
 */
export const LIFECYCLE_PENDING_LIKE = `%"${LIFECYCLE_PENDING_TAG}"%`;

/** The Postgres partial index the owed-lifecycle listing reads instead of the whole runs table. */
export const LIFECYCLE_PENDING_INDEX = 'durable_runs_lifecycle_pending_idx';

type Query = (sql: string) => Promise<unknown>;

/**
 * Postgres: make sure the partial index `durable_runs_lifecycle_pending_idx` on the runs table's
 * `createdAt` column, over the rows whose `tags` match {@link LIFECYCLE_PENDING_LIKE}, exists and is
 * valid. Returns what it found or did. Throws when it could not, so the caller can try again on
 * a later boot.
 *
 * Built concurrently where it can be (see {@link ensurePgIndex}).
 *
 * `predicate` is the indexed condition exactly as the store's query writes it (e.g.
 * `"tags" LIKE '…'`), so the planner matches the two. Statements carry no bind parameters, so any
 * driver's raw query runs them.
 */
export async function ensurePgLifecyclePendingIndex(
  query: Query,
  opts: { schema: string | undefined; table: string; createdAt: string; predicate: string },
): Promise<PgIndexOutcome> {
  return ensurePgIndex(query, {
    name: LIFECYCLE_PENDING_INDEX,
    schema: opts.schema,
    statement: `CREATE INDEX IF NOT EXISTS "${LIFECYCLE_PENDING_INDEX}" ON ${opts.table} (${opts.createdAt}) WHERE ${opts.predicate}`,
  });
}
