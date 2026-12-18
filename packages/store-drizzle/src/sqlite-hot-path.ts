import * as drizzleOrm from 'drizzle-orm';

/**
 * The SQLite store's hot path on better-sqlite3: the statements a workflow turn and a step result
 * run on every step, as constant SQL text on prepared statements kept per connection, instead of
 * being rebuilt by drizzle's query builder and prepared again on every call. Building and preparing
 * profiled at over half of an engine's CPU with dispatched steps on SQLite; these statements never
 * change shape.
 *
 * Only better-sqlite3 (`drizzle(new Database(...))`) takes it; libSQL and any other driver keep the
 * builder, and so does a db with a drizzle logger configured (it would not see these statements).
 * Values go through each drizzle column's own encoder and rows through its decoder (`TableCodec`),
 * so what is written and read back is exactly what the builder would write and read.
 */

/** The better-sqlite3 surface the hot path uses. */
interface SqliteStatement {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number };
}

interface SqliteClient {
  prepare(sql: string): SqliteStatement;
}

/** Prepared statements kept per connection; the texts are a fixed set, so this bound is never hit. */
const STATEMENT_CACHE = 256;

/** drizzle's `DrizzleQueryError` where the installed drizzle has it (0.44+). */
const QueryError = (
  drizzleOrm as unknown as {
    DrizzleQueryError?: new (query: string, params: unknown[], cause?: Error) => Error;
  }
).DrizzleQueryError;

export class SqliteHotPath {
  private readonly statements = new Map<string, SqliteStatement>();

  private constructor(private readonly client: SqliteClient) {}

  /** The hot path for `db`, or `undefined` when `db` does not run on better-sqlite3 (or logs). */
  static for(db: unknown): SqliteHotPath | undefined {
    const client = (db as { $client?: unknown }).$client as Record<string, unknown> | undefined;
    if (!client || typeof client !== 'object') return undefined;
    // better-sqlite3's Database: `prepare`, `pragma` and `inTransaction`. libSQL's client has none
    // of these (it has `execute`), so it keeps the builder.
    const isBetterSqlite =
      typeof client.prepare === 'function' &&
      typeof client.pragma === 'function' &&
      'inTransaction' in client;
    if (!isBetterSqlite) return undefined;
    const logger = (db as { session?: { logger?: unknown } }).session?.logger;
    const logs =
      !!logger &&
      typeof (logger as { logQuery?: unknown }).logQuery === 'function' &&
      (logger as { constructor?: { name?: string } }).constructor?.name !== 'NoopLogger';
    if (logs) return undefined;
    return new SqliteHotPath(client as unknown as SqliteClient);
  }

  /** Run a statement that returns rows (a SELECT, or a write with RETURNING). */
  all(text: string, values: unknown[]): Record<string, unknown>[] {
    return this.call(text, values, (stmt) => stmt.all(...values)) as Record<string, unknown>[];
  }

  /** Run a write; resolves how many rows it changed. */
  run(text: string, values: unknown[]): number {
    return this.call(text, values, (stmt) => stmt.run(...values).changes);
  }

  private call<T>(text: string, values: unknown[], use: (stmt: SqliteStatement) => T): T {
    try {
      let stmt = this.statements.get(text);
      if (!stmt) {
        stmt = this.client.prepare(text);
        if (this.statements.size >= STATEMENT_CACHE) {
          const oldest = this.statements.keys().next().value as string;
          this.statements.delete(oldest);
        }
        this.statements.set(text, stmt);
      }
      return use(stmt);
    } catch (err) {
      // The shape drizzle's builder rejects with (0.44+): the driver's error as `cause`.
      throw QueryError ? new QueryError(text, values, err as Error) : err;
    }
  }
}
