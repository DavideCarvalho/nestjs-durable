import type { EntityManager, MikroORM } from '@mikro-orm/core';
import { TransactionContext } from '@mikro-orm/core';

/**
 * The SQLite store's hot path: the statements a workflow turn and a step result run on every step,
 * as constant SQL on better-sqlite3 prepared statements kept per connection, instead of being built
 * by MikroORM (and prepared again by Kysely) on every call. Building, executing through the ORM and
 * preparing profiled at over half of an engine's CPU with dispatched steps on SQLite.
 *
 * MikroORM's SQLite connection is one better-sqlite3 database behind Kysely's connection mutex: a
 * transaction holds the mutex for its whole duration. Every statement here takes that same mutex
 * (`kysely.connection().execute`), so it never runs inside another flow's open transaction; called
 * from inside a MikroORM transaction it declines (the caller uses the ORM, inside the transaction).
 *
 * Off when MikroORM logs queries (`debug` with `query`): its logger would not see these statements.
 *
 * Values are bound as MikroORM binds them on SQLite (JSON through the property's custom type,
 * timestamps as epoch ms) and rows decoded the same way, from the entity metadata.
 */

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

interface PropertyMeta {
  name: string;
  fieldNames: string[];
  runtimeType?: string;
  customType?: {
    convertToDatabaseValue(value: unknown, platform: unknown): unknown;
    convertToJSValue(value: unknown, platform: unknown): unknown;
  };
}

/** One entity's columns, quoted, and how its values go in and come out on SQLite. */
export class SqliteCodec {
  readonly properties: PropertyMeta[];
  readonly table: string;
  /** `"a", "b", …` in property order. */
  readonly list: string;

  constructor(
    meta: { tableName: string; properties: Record<string, PropertyMeta> },
    private readonly platform: unknown,
    omit: string[] = [],
  ) {
    this.properties = Object.values(meta.properties).filter((p) => !omit.includes(p.name));
    this.table = quote(meta.tableName);
    this.list = this.properties.map((p) => quote(p.fieldNames[0] as string)).join(', ');
  }

  /** The quoted column of `property`. */
  column(property: string): string {
    const prop = this.properties.find((p) => p.name === property);
    if (!prop) throw new Error(`no column for ${property}`);
    return quote(prop.fieldNames[0] as string);
  }

  /** `value` of `property` as MikroORM binds it on SQLite. */
  encode(property: string, value: unknown): unknown {
    if (value == null) return null;
    const prop = this.properties.find((p) => p.name === property);
    if (prop?.customType) return prop.customType.convertToDatabaseValue(value, this.platform);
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
      else if (prop.runtimeType === 'Date') out[prop.name] = new Date(Number(value));
      else out[prop.name] = value;
    }
    return out as T;
  }
}

/** Prepared statements kept per connection; the texts are a fixed set, so this bound is not hit. */
const STATEMENT_CACHE = 256;

export class MikroSqliteHotPath {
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
    // Query logging on: MikroORM's logger would not see these statements, so the ORM keeps them.
    const debug = (orm.config as unknown as { get(key: string): unknown }).get('debug');
    if (debug === true || (Array.isArray(debug) && debug.includes('query'))) return undefined;
    if (typeof connection.getNativeClient !== 'function') return undefined;
    if (typeof connection.getClient !== 'function') return undefined;
    const db = (await connection.getNativeClient()) as Partial<NativeDatabase> | undefined;
    const kysely = connection.getClient() as Partial<KyselyLike> | undefined;
    if (typeof db?.prepare !== 'function' || typeof kysely?.connection !== 'function') {
      return undefined;
    }
    const contextName = String(
      (orm.config as unknown as { get(key: string): unknown }).get('contextName') ?? 'default',
    );
    return new MikroSqliteHotPath(db as NativeDatabase, kysely as KyselyLike, contextName);
  }

  /** Whether a MikroORM transaction is open in this async context (it holds the connection). */
  inTransaction(): boolean {
    const em = TransactionContext.getEntityManager(this.contextName) as EntityManager | undefined;
    return !!em?.isInTransaction();
  }

  /** Rows of a statement (a SELECT, or a write with RETURNING). */
  all(text: string, values: unknown[]): Promise<Record<string, unknown>[]> {
    return this.call(text, (stmt) => stmt.all(...values) as Record<string, unknown>[]);
  }

  /** How many rows a write changed. */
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

export const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** The hot path with the durable tables' codecs and constant statements. */
export interface LiteHot {
  path: MikroSqliteHotPath;
  runs: SqliteCodec;
  cps: SqliteCodec;
  cpsNoInput: SqliteCodec;
  events: SqliteCodec;
  sql: ReturnType<typeof liteStatements>;
}

/** Build the hot path for `orm` (undefined off better-sqlite3), its codecs and statements. */
export async function liteHotFor(
  orm: MikroORM,
  entities: { runs: unknown; cps: unknown; events: unknown; attributes: unknown },
): Promise<LiteHot | undefined> {
  const path = await MikroSqliteHotPath.for(orm);
  if (!path) return undefined;
  const metadata = orm.em.getMetadata();
  const platform = orm.em.getPlatform();
  const meta = (entity: unknown) =>
    metadata.get(entity as never) as unknown as {
      tableName: string;
      properties: Record<string, PropertyMeta>;
    };
  const runs = new SqliteCodec(meta(entities.runs), platform);
  const cps = new SqliteCodec(meta(entities.cps), platform);
  const cpsNoInput = new SqliteCodec(meta(entities.cps), platform, ['input']);
  const events = new SqliteCodec(meta(entities.events), platform);
  const attributes = meta(entities.attributes);
  const attributesRun = (attributes.properties.runId?.fieldNames[0] as string) ?? 'run_id';
  return {
    path,
    runs,
    cps,
    cpsNoInput,
    events,
    sql: liteStatements(
      runs,
      cps,
      cpsNoInput,
      events,
      quote(attributes.tableName),
      quote(attributesRun),
    ),
  };
}

function liteStatements(
  runs: SqliteCodec,
  cps: SqliteCodec,
  cpsNoInput: SqliteCodec,
  events: SqliteCodec,
  attributesTable: string,
  attributesRun: string,
) {
  const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');
  const until = runs.column('lockedUntil');
  const lock = `UPDATE ${runs.table} SET ${runs.column('lockedBy')} = ?, ${until} = ? WHERE ${runs.column('id')} = ? AND (${until} IS NULL OR ${until} <= ?)`;
  const key = `${cps.column('runId')}, ${cps.column('seq')}`;
  return {
    SELECT_RUN: `SELECT ${runs.list} FROM ${runs.table} WHERE ${runs.column('id')} = ? LIMIT 1`,
    INSERT_RUN: `INSERT INTO ${runs.table} (${runs.list}) VALUES (${marks(runs.properties.length)})`,
    CLEAR_ATTRIBUTES: `DELETE FROM ${attributesTable} WHERE ${attributesRun} = ?`,
    LOCK_RUN: lock,
    UPSERT_CHECKPOINT: `INSERT INTO ${cps.table} (${cps.list}) VALUES (${marks(cps.properties.length)}) ON CONFLICT (${key}) DO UPDATE SET ${cps.properties
      .map(
        (p) => `${quote(p.fieldNames[0] as string)} = excluded.${quote(p.fieldNames[0] as string)}`,
      )
      .join(', ')}`,
    INSERT_CHECKPOINT_IF_ABSENT: `INSERT INTO ${cps.table} (${cps.list}) VALUES (${marks(cps.properties.length)}) ON CONFLICT (${key}) DO NOTHING RETURNING ${cps.column('seq')}`,
    SELECT_REPLAY: `SELECT ${cpsNoInput.list} FROM ${cps.table} WHERE ${cps.column('runId')} = ? ORDER BY ${cps.column('seq')}`,
    LIST_BUFFERED_EVENTS: `SELECT ${events.list} FROM ${events.table} WHERE ${events.column('name')} = ? ORDER BY ${events.column('publishedAt')}, ${events.column('id')} LIMIT ?`,
    /** `UPDATE` of `columns` on run `?` while its status is one of `n` given. */
    updateRunIf: (columns: string[], n: number) =>
      `UPDATE ${runs.table} SET ${columns.map((c) => `${runs.column(c)} = ?`).join(', ')} WHERE ${runs.column('id')} = ? AND ${runs.column('status')} IN (${marks(n)})`,
  };
}
