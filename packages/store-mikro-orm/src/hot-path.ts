import type { EntityManager, MikroORM } from '@mikro-orm/core';
import { TransactionContext } from '@mikro-orm/core';

/**
 * The store's hot path on SQLite (better-sqlite3) and MySQL (mysql2): the statements a workflow turn
 * and a step result run on every step, as constant SQL, instead of being built by MikroORM's query
 * builder, run through Kysely and hydrated into entities on every call. Building and executing
 * through the ORM profiled at over half of an engine's CPU with dispatched steps on SQLite, and
 * around 40% of it on MySQL.
 *
 * - SQLite: better-sqlite3 prepared statements kept per connection. MikroORM's SQLite connection is
 *   one database behind Kysely's connection mutex, which a transaction holds for its whole duration;
 *   every statement here takes that same mutex (`kysely.connection().execute`), so it never runs
 *   inside another flow's open transaction.
 * - MySQL: the text MikroORM's own raw `execute` sends (values inlined by the platform's
 *   `formatQuery`, so a date or a JSON value goes out byte for byte as the ORM writes it), sent on
 *   the connection's own mysql2 pool. Off when the connection has a hook that runs on a pooled
 *   connection (`onCreateConnection`, `onReserveConnection`) or a password callback, which Kysely
 *   runs and a pool query would skip.
 *
 * Called from inside a MikroORM transaction it declines on both (the caller uses the ORM, inside
 * the transaction). Off when MikroORM logs queries (`debug` with `query`): its logger would not see
 * these statements.
 *
 * Values are bound and rows decoded as MikroORM does on each dialect, from the entity metadata.
 */

interface PropertyMeta {
  name: string;
  fieldNames: string[];
  runtimeType?: string;
  customType?: {
    convertToDatabaseValue(value: unknown, platform: unknown): unknown;
    convertToJSValue(value: unknown, platform: unknown): unknown;
  };
}

type Dialect = 'sqlite' | 'mysql';

interface PlatformLike {
  getTimezone?(): string | undefined;
  parseDate(value: string | number): Date | string;
  formatQuery(sql: string, params: readonly unknown[]): string;
}

/** One entity's columns, quoted, and how its values go in and come out on the dialect. */
export class HotCodec {
  readonly properties: PropertyMeta[];
  readonly table: string;
  /** The quoted columns, in property order. */
  readonly list: string;
  private readonly tz: string | undefined;

  constructor(
    meta: EntityMeta,
    private readonly platform: PlatformLike,
    private readonly dialect: Dialect,
    omit: string[] = [],
  ) {
    const q = quoteFor(dialect);
    this.properties = Object.values(meta.properties).filter((p) => !omit.includes(p.name));
    this.table = tableName(dialect, meta);
    this.list = this.properties.map((p) => q(p.fieldNames[0] as string)).join(', ');
    const tz = dialect === 'mysql' ? platform.getTimezone?.() : undefined;
    this.tz = tz && tz !== 'local' ? tz : undefined;
  }

  /** The quoted column of `property`. */
  column(property: string): string {
    const prop = this.properties.find((p) => p.name === property);
    if (!prop) throw new Error(`no column for ${property}`);
    return quoteFor(this.dialect)(prop.fieldNames[0] as string);
  }

  /**
   * `value` of `property` as MikroORM binds it: through the property's custom type (JSON), then on
   * SQLite a timestamp as epoch ms and a boolean as 1/0. MySQL keeps a date a `Date`, for the
   * platform's `formatQuery` to write in the connection's timezone as the ORM does.
   */
  encode(property: string, value: unknown): unknown {
    if (value == null) return null;
    const prop = this.properties.find((p) => p.name === property);
    if (prop?.customType) return prop.customType.convertToDatabaseValue(value, this.platform);
    if (this.dialect === 'mysql') return value;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value;
  }

  /** An entity's values in column order. */
  encodeRow(entity: Record<string, unknown>): unknown[] {
    return this.properties.map((p) => this.encode(p.name, entity[p.name]));
  }

  /** A raw row as MikroORM would hydrate it (a column the row lacks reads `null`). */
  decode<T>(raw: Record<string, unknown>): T {
    const out: Record<string, unknown> = {};
    for (const prop of this.properties) {
      const value = raw[prop.fieldNames[0] as string];
      if (value == null) out[prop.name] = null;
      else if (prop.customType)
        out[prop.name] = prop.customType.convertToJSValue(value, this.platform);
      else if (prop.runtimeType === 'Date') out[prop.name] = this.date(value);
      else if (prop.runtimeType === 'boolean') out[prop.name] = !!value;
      else out[prop.name] = value;
    }
    return out as T;
  }

  /** A stored timestamp as MikroORM's result mapper reads it on the dialect. */
  private date(value: unknown): unknown {
    if (value instanceof Date) return value;
    if (this.dialect === 'sqlite' || typeof value === 'number' || typeof value === 'bigint') {
      return new Date(Number(value));
    }
    const text = String(value);
    // MySQL returns a DATETIME as text in the connection's timezone (`dateStrings`), without one.
    if (
      this.tz === undefined ||
      text.includes('+') ||
      text.lastIndexOf('-') > 10 ||
      text.endsWith('Z')
    ) {
      return this.platform.parseDate(text);
    }
    return this.platform.parseDate(text + this.tz);
  }
}

/** The connection a hot path sends its statements on. */
export interface HotConnection {
  /** Whether a MikroORM transaction is open in this async context (it holds the connection). */
  inTransaction(): boolean;
  /** Rows of a statement (a SELECT, or a write with RETURNING). */
  all(text: string, values: unknown[]): Promise<Record<string, unknown>[]>;
  /** How many rows a write changed. */
  run(text: string, values: unknown[]): Promise<number>;
}

/** Whether MikroORM logs queries for `orm` (its logger would not see the hot path's statements). */
function logsQueries(orm: MikroORM): boolean {
  const debug = (orm.config as unknown as { get(key: string): unknown }).get('debug');
  return debug === true || (Array.isArray(debug) && debug.includes('query'));
}

function contextName(orm: MikroORM): string {
  return String(
    (orm.config as unknown as { get(key: string): unknown }).get('contextName') ?? 'default',
  );
}

function inTransaction(name: string): boolean {
  const em = TransactionContext.getEntityManager(name) as EntityManager | undefined;
  return !!em?.isInTransaction();
}

// --- SQLite ------------------------------------------------------------------------------------

interface Statement {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number };
}

interface NativeDatabase {
  prepare(sql: string): Statement;
}

interface KyselyLike {
  connection(): { execute<T>(fn: (db: unknown) => Promise<T>): Promise<T> };
}

/** Prepared statements kept per connection; the texts are a fixed set, so this bound is not hit. */
const STATEMENT_CACHE = 256;

export class MikroSqliteHotPath implements HotConnection {
  private readonly statements = new Map<string, Statement>();

  private constructor(
    private readonly db: NativeDatabase,
    private readonly kysely: KyselyLike,
    private readonly contextName: string,
  ) {}

  /** The hot path for `orm`, or `undefined` when its connection is not better-sqlite3 behind Kysely. */
  static async for(orm: MikroORM): Promise<MikroSqliteHotPath | undefined> {
    const connection = orm.em.getConnection() as unknown as {
      getNativeClient?: () => Promise<unknown>;
      getClient?: () => unknown;
    };
    if (logsQueries(orm)) return undefined;
    if (typeof connection.getNativeClient !== 'function') return undefined;
    if (typeof connection.getClient !== 'function') return undefined;
    const db = (await connection.getNativeClient()) as Partial<NativeDatabase> | undefined;
    const kysely = connection.getClient() as Partial<KyselyLike> | undefined;
    if (typeof db?.prepare !== 'function' || typeof kysely?.connection !== 'function') {
      return undefined;
    }
    return new MikroSqliteHotPath(db as NativeDatabase, kysely as KyselyLike, contextName(orm));
  }

  inTransaction(): boolean {
    return inTransaction(this.contextName);
  }

  all(text: string, values: unknown[]): Promise<Record<string, unknown>[]> {
    return this.call(text, (stmt) => stmt.all(...values) as Record<string, unknown>[]);
  }

  run(text: string, values: unknown[]): Promise<number> {
    return this.call(text, (stmt) => stmt.run(...values).changes);
  }

  private call<T>(text: string, use: (stmt: Statement) => T): Promise<T> {
    return this.kysely.connection().execute(async () => {
      let stmt = this.statements.get(text);
      if (!stmt) {
        stmt = this.db.prepare(text);
        if (this.statements.size >= STATEMENT_CACHE) {
          this.statements.delete(this.statements.keys().next().value as string);
        }
        this.statements.set(text, stmt);
      }
      return use(stmt);
    });
  }
}

// --- MySQL -------------------------------------------------------------------------------------

interface MysqlPool {
  query(sql: string, cb: (err: unknown, result: unknown) => void): unknown;
  getConnection(cb: (err: unknown, connection: unknown) => void): unknown;
}

export class MikroMysqlHotPath implements HotConnection {
  private constructor(
    private readonly pool: MysqlPool,
    private readonly platform: PlatformLike,
    private readonly convert: (err: Error) => Error,
    private readonly contextName: string,
  ) {}

  /**
   * The hot path for `orm`, or `undefined` when its connection is not a mysql2 pool or runs per
   * connection hooks a pool query would skip.
   */
  static async for(orm: MikroORM): Promise<MikroMysqlHotPath | undefined> {
    if (logsQueries(orm)) return undefined;
    const config = orm.config as unknown as { get(key: string): unknown };
    const connection = orm.em.getConnection('write') as unknown as {
      getNativeClient?: () => Promise<unknown>;
      getConnectionOptions?: () => Record<string, unknown>;
      options?: Record<string, unknown>;
    };
    // Kysely runs these on a pooled connection; a statement sent on the pool directly would not.
    const options = { ...(connection.getConnectionOptions?.() ?? {}), ...connection.options };
    for (const hook of ['onCreateConnection', 'onReserveConnection']) {
      if (config.get(hook) != null || options[hook] != null) return undefined;
    }
    // A password callback: MikroORM refreshes it on the pool Kysely sees, not on the inner one.
    if (typeof config.get('password') === 'function' || typeof options.password === 'function') {
      return undefined;
    }
    if (typeof connection.getNativeClient !== 'function') return undefined;
    const pool = (await connection.getNativeClient()) as Partial<MysqlPool> | undefined;
    if (typeof pool?.query !== 'function' || typeof pool.getConnection !== 'function') {
      return undefined;
    }
    const platform = orm.em.getPlatform() as unknown as Partial<PlatformLike>;
    if (typeof platform.formatQuery !== 'function') return undefined;
    const driver = orm.em.getDriver() as unknown as { convertException?: (err: Error) => Error };
    const convert = (err: Error) =>
      typeof driver.convertException === 'function' ? driver.convertException(err) : err;
    return new MikroMysqlHotPath(
      pool as MysqlPool,
      platform as PlatformLike,
      convert,
      contextName(orm),
    );
  }

  inTransaction(): boolean {
    return inTransaction(this.contextName);
  }

  async all(text: string, values: unknown[]): Promise<Record<string, unknown>[]> {
    const out = await this.query(text, values);
    return Array.isArray(out) ? (out as Record<string, unknown>[]) : [];
  }

  async run(text: string, values: unknown[]): Promise<number> {
    const out = (await this.query(text, values)) as { affectedRows?: number } | undefined;
    return Number(out?.affectedRows ?? 0);
  }

  private query(text: string, values: unknown[]): Promise<unknown> {
    const sql = this.platform.formatQuery(text, values);
    return new Promise((resolve, reject) => {
      this.pool.query(sql, (err, result) => {
        if (err) reject(this.convert(err as Error));
        else resolve(result);
      });
    });
  }
}

/** Whether `err` is a duplicate-key error (as MikroORM converts it, or mysql2's own). */
function isDuplicateKey(err: unknown): boolean {
  const e = err as { name?: string; code?: string; errno?: number } | undefined;
  return (
    e?.name === 'UniqueConstraintViolationException' ||
    e?.code === 'ER_DUP_ENTRY' ||
    e?.errno === 1062
  );
}

// --- The durable tables ------------------------------------------------------------------------

interface EntityMeta {
  tableName: string;
  /** The schema (a MySQL database) of `durableEntities({ schema })`; `*` or absent: none. */
  schema?: string | undefined;
  properties: Record<string, PropertyMeta>;
}

/** An entity's table, quoted, qualified with its schema when it has one. */
function tableName(dialect: Dialect, meta: EntityMeta): string {
  const q = quoteFor(dialect);
  return meta.schema && meta.schema !== '*'
    ? `${q(meta.schema)}.${q(meta.tableName)}`
    : q(meta.tableName);
}

const quoteFor =
  (dialect: Dialect) =>
  (name: string): string =>
    dialect === 'mysql' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`;

/** The hot path with the durable tables' codecs and constant statements. */
export interface LiteHot {
  dialect: Dialect;
  path: HotConnection;
  runs: HotCodec;
  cps: HotCodec;
  cpsNoInput: HotCodec;
  events: HotCodec;
  sql: ReturnType<typeof hotStatements>;
  /** A raw statement's parameter as the dialect binds it (see {@link HotCodec.encode}). */
  value(value: unknown): unknown;
  /** Insert a checkpoint's encoded row unless its (run, seq) is taken; whether it was inserted. */
  insertCheckpointIfAbsent(values: unknown[]): Promise<boolean>;
}

/** Build the hot path for `orm` (undefined off better-sqlite3 and mysql2), its codecs and statements. */
export async function liteHotFor(
  orm: MikroORM,
  dialect: Dialect,
  entities: { runs: unknown; cps: unknown; events: unknown; attributes: unknown },
): Promise<LiteHot | undefined> {
  const path =
    dialect === 'sqlite' ? await MikroSqliteHotPath.for(orm) : await MikroMysqlHotPath.for(orm);
  if (!path) return undefined;
  const metadata = orm.em.getMetadata();
  const platform = orm.em.getPlatform() as unknown as PlatformLike;
  const meta = (entity: unknown) => metadata.get(entity as never) as unknown as EntityMeta;
  const runs = new HotCodec(meta(entities.runs), platform, dialect);
  const cps = new HotCodec(meta(entities.cps), platform, dialect);
  const cpsNoInput = new HotCodec(meta(entities.cps), platform, dialect, ['input']);
  const events = new HotCodec(meta(entities.events), platform, dialect);
  const attributes = meta(entities.attributes);
  const attributesRun = (attributes.properties.runId?.fieldNames[0] as string) ?? 'run_id';
  const q = quoteFor(dialect);
  const sql = hotStatements(
    dialect,
    runs,
    cps,
    cpsNoInput,
    events,
    tableName(dialect, attributes),
    q(attributesRun),
  );
  return {
    dialect,
    path,
    runs,
    cps,
    cpsNoInput,
    events,
    sql,
    value:
      dialect === 'sqlite'
        ? (value) => {
            if (value === undefined) return null;
            if (value instanceof Date) return value.getTime();
            if (typeof value === 'boolean') return value ? 1 : 0;
            return value;
          }
        : (value) => (value === undefined ? null : value),
    insertCheckpointIfAbsent:
      dialect === 'sqlite'
        ? async (values) => (await path.all(sql.INSERT_CHECKPOINT_IF_ABSENT, values)).length === 1
        : // MySQL has no `ON CONFLICT … DO NOTHING RETURNING`, and `INSERT IGNORE` would hide other
          // errors: a plain insert, which a taken key fails, as the ORM path does.
          async (values) => {
            try {
              await path.run(sql.INSERT_CHECKPOINT, values);
              return true;
            } catch (err) {
              if (isDuplicateKey(err)) return false;
              throw err;
            }
          },
  };
}

function hotStatements(
  dialect: Dialect,
  runs: HotCodec,
  cps: HotCodec,
  cpsNoInput: HotCodec,
  events: HotCodec,
  attributesTable: string,
  attributesRun: string,
) {
  const q = quoteFor(dialect);
  const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');
  const until = runs.column('lockedUntil');
  const lock = `UPDATE ${runs.table} SET ${runs.column('lockedBy')} = ?, ${until} = ? WHERE ${runs.column('id')} = ? AND (${until} IS NULL OR ${until} <= ?)`;
  const key = `${cps.column('runId')}, ${cps.column('seq')}`;
  const insertCheckpoint = `INSERT INTO ${cps.table} (${cps.list}) VALUES (${marks(cps.properties.length)})`;
  const cpColumns = cps.properties.map((p) => q(p.fieldNames[0] as string));
  return {
    SELECT_RUN: `SELECT ${runs.list} FROM ${runs.table} WHERE ${runs.column('id')} = ? LIMIT 1`,
    INSERT_RUN: `INSERT INTO ${runs.table} (${runs.list}) VALUES (${marks(runs.properties.length)})`,
    CLEAR_ATTRIBUTES: `DELETE FROM ${attributesTable} WHERE ${attributesRun} = ?`,
    LOCK_RUN: lock,
    UPSERT_CHECKPOINT:
      dialect === 'mysql'
        ? `${insertCheckpoint} ON DUPLICATE KEY UPDATE ${cpColumns.map((c) => `${c} = VALUES(${c})`).join(', ')}`
        : `${insertCheckpoint} ON CONFLICT (${key}) DO UPDATE SET ${cpColumns.map((c) => `${c} = excluded.${c}`).join(', ')}`,
    INSERT_CHECKPOINT: insertCheckpoint,
    INSERT_CHECKPOINT_IF_ABSENT: `${insertCheckpoint} ON CONFLICT (${key}) DO NOTHING RETURNING ${cps.column('seq')}`,
    SELECT_REPLAY: `SELECT ${cpsNoInput.list} FROM ${cps.table} WHERE ${cps.column('runId')} = ? ORDER BY ${cps.column('seq')}`,
    LIST_BUFFERED_EVENTS: `SELECT ${events.list} FROM ${events.table} WHERE ${events.column('name')} = ? ORDER BY ${events.column('publishedAt')}, ${events.column('id')} LIMIT ?`,
    /** `UPDATE` of `columns` on run `?` while its status is one of `n` given. */
    updateRunIf: (columns: string[], n: number) =>
      `UPDATE ${runs.table} SET ${columns.map((c) => `${runs.column(c)} = ?`).join(', ')} WHERE ${runs.column('id')} = ? AND ${runs.column('status')} IN (${marks(n)})`,
  };
}
