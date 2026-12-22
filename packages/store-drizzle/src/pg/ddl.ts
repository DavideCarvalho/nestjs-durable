import { sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { ensurePgIndex } from './concurrent-index';
import { rowsOf } from './executor';
import { durableSchemaName } from './schema';

/**
 * The durable tables as idempotent Postgres DDL — the exact SQL twin of the `pgTable` definitions in
 * `./schema` (same tables, columns, types, defaults, primary keys and index names; a spec pins the two
 * against each other on a real Postgres, so they cannot drift).
 *
 * Every statement is `IF NOT EXISTS`, so the list is safe to run on every boot
 * ({@link ensureDrizzlePgDurableSchema}, which `DrizzlePgStateStore.ensureSchema()` calls when the
 * module's `autoSchema` is on) or to paste into a hand-written migration:
 *
 * ```ts
 * // drizzle/0007_durable.sql — or a custom migration step
 * import { DURABLE_PG_DDL } from '@dudousxd/nestjs-durable-store-drizzle/pg';
 * console.log(DURABLE_PG_DDL.join(';\n') + ';');
 * ```
 *
 * A column added by a future version is appended here as `ALTER TABLE … ADD COLUMN IF NOT EXISTS`, so
 * an existing database heals on the next boot exactly like the MikroORM / TypeORM auto-schema does.
 */
export const DURABLE_PG_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "durable_workflow_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "workflow" text NOT NULL,
  "workflow_version" text NOT NULL,
  "status" text NOT NULL,
  "input" jsonb,
  "output" jsonb,
  "error" jsonb,
  "wake_at" timestamp with time zone,
  "locked_by" text,
  "locked_until" timestamp with time zone,
  "awaiting_decision_task_id" text,
  "recovery_attempts" integer,
  "tags" jsonb,
  "search_attributes" jsonb,
  "priority" integer,
  "namespace" text DEFAULT 'default' NOT NULL,
  "origin" text,
  "tenant_id" text,
  "tenant_kind" text,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "durable_step_checkpoints" (
  "run_id" text NOT NULL,
  "seq" integer NOT NULL,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "step_id" text NOT NULL,
  "status" text NOT NULL,
  "input" jsonb,
  "output" jsonb,
  "error" jsonb,
  "events" jsonb,
  "attempts" integer NOT NULL,
  "worker_group" text,
  "parallel_group" text,
  "wake_at" timestamp with time zone,
  "enqueued_at" timestamp with time zone,
  "started_at" timestamp with time zone NOT NULL,
  "finished_at" timestamp with time zone NOT NULL,
  CONSTRAINT "durable_step_checkpoints_run_id_seq_pk" PRIMARY KEY("run_id","seq")
)`,
  `CREATE TABLE IF NOT EXISTS "durable_run_attributes" (
  "run_id" text NOT NULL,
  "key" text NOT NULL,
  "str_value" text,
  "num_value" double precision,
  CONSTRAINT "durable_run_attributes_run_id_key_pk" PRIMARY KEY("run_id","key")
)`,
  `CREATE TABLE IF NOT EXISTS "durable_signal_waiters" (
  "token" text PRIMARY KEY NOT NULL,
  "run_id" text NOT NULL,
  "seq" integer NOT NULL,
  "parallel_group" text
)`,
  `CREATE TABLE IF NOT EXISTS "durable_buffered_signals" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "token" text NOT NULL,
  "payload" jsonb
)`,
  `CREATE TABLE IF NOT EXISTS "durable_buffered_events" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "payload" jsonb,
  "published_at" timestamp with time zone NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "durable_signal_ids" (
  "token" text NOT NULL,
  "signal_id" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  CONSTRAINT "durable_signal_ids_token_signal_id_pk" PRIMARY KEY("token","signal_id")
)`,
  `CREATE TABLE IF NOT EXISTS "durable_schedules" (
  "id" text PRIMARY KEY NOT NULL,
  "namespace" text DEFAULT 'default' NOT NULL,
  "workflow" text NOT NULL,
  "paused" boolean DEFAULT false NOT NULL,
  "next_fire_at" timestamp with time zone,
  "tags" jsonb,
  "spec" jsonb NOT NULL,
  "state" jsonb NOT NULL,
  "tenant_id" text,
  "tenant_kind" text,
  "created_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone NOT NULL
)`,
  // Tenancy columns (the customer a run / schedule belongs to): added in place on an existing database.
  `ALTER TABLE "durable_workflow_runs" ADD COLUMN IF NOT EXISTS "tenant_id" text`,
  `ALTER TABLE "durable_workflow_runs" ADD COLUMN IF NOT EXISTS "tenant_kind" text`,
  `ALTER TABLE "durable_schedules" ADD COLUMN IF NOT EXISTS "tenant_id" text`,
  `ALTER TABLE "durable_schedules" ADD COLUMN IF NOT EXISTS "tenant_kind" text`,
  `CREATE INDEX IF NOT EXISTS "durable_runs_status_idx" ON "durable_workflow_runs" USING btree ("status","wake_at")`,
  `CREATE INDEX IF NOT EXISTS "durable_runs_workflow_status_created_idx" ON "durable_workflow_runs" USING btree ("workflow","status","created_at")`,
  `CREATE INDEX IF NOT EXISTS "durable_workflow_runs_namespace_status_idx" ON "durable_workflow_runs" USING btree ("namespace","status","created_at")`,
  `CREATE INDEX IF NOT EXISTS "durable_runs_tags_gin_idx" ON "durable_workflow_runs" USING gin ("tags" jsonb_path_ops)`,
  `CREATE INDEX IF NOT EXISTS "durable_runs_status_updated_idx" ON "durable_workflow_runs" USING btree ("status","updated_at")`,
  `CREATE INDEX IF NOT EXISTS "durable_step_checkpoints_group_idx" ON "durable_step_checkpoints" USING btree ("run_id","parallel_group","seq")`,
  `CREATE INDEX IF NOT EXISTS "durable_run_attributes_num_idx" ON "durable_run_attributes" USING btree ("key","num_value")`,
  `CREATE INDEX IF NOT EXISTS "durable_run_attributes_str_idx" ON "durable_run_attributes" USING btree ("key","str_value")`,
  `CREATE INDEX IF NOT EXISTS "durable_signal_waiters_run_id_idx" ON "durable_signal_waiters" USING btree ("run_id")`,
  `CREATE INDEX IF NOT EXISTS "durable_buffered_signals_token_idx" ON "durable_buffered_signals" USING btree ("token","id")`,
  `CREATE INDEX IF NOT EXISTS "durable_buffered_events_name_published_at_idx" ON "durable_buffered_events" USING btree ("name","published_at")`,
  `CREATE INDEX IF NOT EXISTS "durable_schedules_due_idx" ON "durable_schedules" USING btree ("paused","next_fire_at")`,
  `CREATE INDEX IF NOT EXISTS "durable_workflow_runs_tenant_idx" ON "durable_workflow_runs" USING btree ("tenant_id","created_at")`,
  `CREATE INDEX IF NOT EXISTS "durable_schedules_tenant_idx" ON "durable_schedules" USING btree ("tenant_id")`,
  `CREATE INDEX IF NOT EXISTS "durable_signal_ids_expires_at_idx" ON "durable_signal_ids" USING btree ("expires_at")`,
  `CREATE INDEX IF NOT EXISTS "durable_workflow_runs_created_at_idx" ON "durable_workflow_runs" USING btree ("created_at","id")`,
  `CREATE INDEX IF NOT EXISTS "durable_signal_waiters_token_prefix_idx" ON "durable_signal_waiters" USING btree ("token" text_pattern_ops)`,
];

/**
 * {@link DURABLE_PG_DDL} for the tables in the Postgres schema `schema`: every table reference is
 * written as `"schema"."durable_…"` and the list starts with `CREATE SCHEMA IF NOT EXISTS`. Without a
 * schema it is {@link DURABLE_PG_DDL} itself. Paste it into a migration when `autoSchema` is off:
 *
 * ```ts
 * console.log(durablePgDdl('durable').join(';\n') + ';');
 * ```
 */
export function durablePgDdl(schema?: string): readonly string[] {
  const name = durableSchemaName(schema);
  if (name === undefined) return DURABLE_PG_DDL;
  const q = `"${name}"`;
  return [
    `CREATE SCHEMA IF NOT EXISTS ${q}`,
    ...DURABLE_PG_DDL.map((statement) =>
      statement.replace(
        /^(CREATE TABLE IF NOT EXISTS |ALTER TABLE |(?:CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?IF NOT EXISTS "[^"]+" ON ))"(durable_[^"]+)"/i,
        `$1${q}."$2"`,
      ),
    ),
  ];
}

/** Key for the transaction-scoped advisory lock that serializes concurrent heals (several pods
 *  booting at once would otherwise race `CREATE INDEX IF NOT EXISTS` into a duplicate-key error). */
const SCHEMA_LOCK_KEY = 'durable_schema';

/**
 * Where {@link ensureDrizzlePgDurableSchema} reports a schema repair it actually applied. `console`
 * (the default) satisfies it, and so does NestJS's `Logger`, so an app can route the warning into
 * its own log stream.
 */
export interface DurableSchemaLogger {
  warn(message: string): void;
}

export interface EnsureDrizzlePgDurableSchemaOptions {
  /** Sink for the schema-repair warning. Defaults to `console`. */
  logger?: DurableSchemaLogger | undefined;
  /**
   * The Postgres schema the durable tables live in. Created when missing; every statement and
   * catalog lookup names it. Default: the connection's current schema, unqualified.
   */
  schema?: string | undefined;
}

/**
 * The warning logged when the boot-time check changed an EXISTING durable schema: created a table
 * that was missing next to ones that exist, added a column, or created an index. Never logged when
 * the schema was already current, and never on a fresh install (no durable table existed, so
 * creating them all is the expected first boot, not a drift).
 *
 * The discriminator matters more than the wording: a warning on every boot would be filtered as
 * noise, and a silent repair hides a drizzle-kit-managed schema that has drifted from the library.
 */
export function drizzlePgSchemaRepairWarning(repairs: readonly string[]): string {
  return [
    `[nestjs-durable] store-drizzle repaired the durable schema at boot: ${repairs.join('; ')}.`,
    'The database had drifted from the schema this library version expects (it was created by an',
    'older version, or a migration left these out), so they were applied at runtime and nothing',
    'recorded them in your migration history. To make them permanent, generate a drizzle-kit',
    'migration from `durablePgSchema` (or apply `DURABLE_PG_DDL` in a migration). This warning',
    'appears only when a repair was applied; a schema that is already current logs nothing.',
  ].join(' ');
}

/** What a {@link DURABLE_PG_DDL} statement creates, parsed from its text. */
type DdlTarget =
  | { kind: 'table'; table: string }
  | { kind: 'index'; index: string; table: string }
  | { kind: 'column'; table: string; column: string };

function ddlTarget(statement: string): DdlTarget | undefined {
  // A table may be written schema-qualified (`"schema"."durable_…"`); the target is the table name.
  const table = statement.match(/^CREATE TABLE IF NOT EXISTS (?:"[^"]+"\.)?"([^"]+)"/i);
  if (table?.[1]) return { kind: 'table', table: table[1] };
  const index = statement.match(
    /^CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?IF NOT EXISTS "([^"]+)" ON (?:"[^"]+"\.)?"([^"]+)"/i,
  );
  if (index?.[1] && index[2]) return { kind: 'index', index: index[1], table: index[2] };
  const column = statement.match(
    /^ALTER TABLE (?:"[^"]+"\.)?"([^"]+)" ADD COLUMN IF NOT EXISTS "([^"]+)"/i,
  );
  if (column?.[1] && column[2]) return { kind: 'column', table: column[1], column: column[2] };
  return undefined;
}

/**
 * Idempotently create the durable tables + indexes on `db` (any drizzle Postgres driver). Runs in one
 * transaction under a `pg_advisory_xact_lock`, so N pods booting together heal the schema once and
 * the rest see it done. Only ever touches the `durable_*` tables.
 *
 * The current durable tables, columns and indexes are read from the catalog first (inside the lock),
 * and only the statements that will create something run. An `IF NOT EXISTS` that finds its object
 * still locks the table first: `ALTER TABLE` against every read and write, `CREATE INDEX` against
 * every write, both queued behind whatever transaction is open on it, and held to the end of this
 * transaction. An index missing from a table that already existed is built after the transaction,
 * concurrently (see `concurrent-index.ts`); one that could not be built is warned about and tried
 * again on the next boot. When anything was created on an EXISTING durable
 * schema, ONE warning listing it goes to `options.logger` (default `console`) after the transaction
 * commits; see {@link drizzlePgSchemaRepairWarning}. A current schema and a fresh install log nothing.
 */
export async function ensureDrizzlePgDurableSchema(
  db: PgDatabase<any, any, any>,
  options: EnsureDrizzlePgDurableSchemaOptions = {},
): Promise<void> {
  const logger = options.logger ?? console;
  const schema = durableSchemaName(options.schema);
  // Two installs in two schemas of one database heal independently.
  const lockKey = schema === undefined ? SCHEMA_LOCK_KEY : `${SCHEMA_LOCK_KEY}:${schema}`;
  // The catalog lookups filter by the configured schema, never `current_schema()` when one is set.
  const inSchema = (column: string) =>
    schema === undefined
      ? sql.raw(`${column} = current_schema()`)
      : sql`${sql.raw(column)} = ${schema}`;
  // The schema itself is created below, only when missing (`CREATE SCHEMA IF NOT EXISTS` needs the
  // CREATE privilege on the database even when the schema exists).
  const ddl = durablePgDdl(schema).filter((statement) => !statement.startsWith('CREATE SCHEMA'));
  const { repairs, freshInstall, missingIndexes } = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
    const hasSchema =
      schema === undefined ||
      rowsOf(await tx.execute(sql`SELECT 1 FROM pg_namespace WHERE nspname = ${schema}`)).length >
        0;
    if (!hasSchema) {
      // Under the lock (two pods racing CREATE SCHEMA collide on the catalog), before the catalog
      // reads, so a role that cannot create it fails with a clear message.
      await tx.execute(sql.raw(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)).catch((err: unknown) => {
        throw new Error(
          `[nestjs-durable] store-drizzle could not create the schema "${schema}" for the durable tables. Create it ahead of time, or grant this role CREATE on the database (GRANT CREATE ON DATABASE <db> TO <role>). Cause: ${(err as Error).message}`,
          { cause: err },
        );
      });
    }
    const tables = new Set(
      rowsOf<{ name: string }>(
        await tx.execute(
          sql`SELECT tablename AS name FROM pg_tables WHERE ${inSchema('schemaname')} AND left(tablename, 8) = 'durable_'`,
        ),
      ).map((row) => row.name),
    );
    const indexes = new Set(
      rowsOf<{ name: string }>(
        await tx.execute(
          sql`SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            JOIN pg_class t ON t.oid = i.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE ${inSchema('n.nspname')} AND left(t.relname, 8) = 'durable_' AND i.indisvalid`,
        ),
      ).map((row) => row.name),
    );
    const columns = new Set(
      rowsOf<{ name: string }>(
        await tx.execute(
          sql`SELECT table_name || '.' || column_name AS name FROM information_schema.columns WHERE ${inSchema('table_schema')} AND left(table_name, 8) = 'durable_'`,
        ),
      ).map((row) => row.name),
    );

    const created = new Set<string>();
    const ddlTables = new Set<string>();
    const applied: string[] = [];
    const missingIndexes: { index: string; table: string; statement: string }[] = [];
    for (const statement of ddl) {
      const target = ddlTarget(statement);
      if (target?.kind === 'index' && !created.has(target.table)) {
        if (!indexes.has(target.index)) missingIndexes.push({ ...target, statement });
        continue;
      }
      const exists =
        (target?.kind === 'table' && tables.has(target.table)) ||
        (target?.kind === 'column' && columns.has(`${target.table}.${target.column}`));
      if (!exists) await tx.execute(sql.raw(statement));
      if (!target) continue;
      if (target.kind === 'table') {
        ddlTables.add(target.table);
        if (!tables.has(target.table)) {
          created.add(target.table);
          applied.push(`created table ${target.table}`);
        }
      } else if (created.has(target.table)) {
        // Part of creating that table just now: not a separate repair.
      } else if (target.kind === 'column' && !columns.has(`${target.table}.${target.column}`)) {
        applied.push(`added column ${target.table}.${target.column}`);
      }
    }
    return {
      repairs: applied,
      freshInstall: created.size === ddlTables.size,
      missingIndexes,
    };
  });
  for (const { index, table, statement } of missingIndexes) {
    try {
      const built = await ensurePgIndex(async (text) => rowsOf(await db.execute(sql.raw(text))), {
        name: index,
        schema,
        statement,
      });
      if (built) repairs.push(`created index ${index} on ${table}`);
    } catch (error) {
      logger.warn(
        `[nestjs-durable] store-drizzle could not create the index ${index} on ${table} (reads that need it scan the table until it exists); retrying on the next boot: ${(error as Error).message}`,
      );
    }
  }
  if (repairs.length > 0 && !freshInstall) logger.warn(drizzlePgSchemaRepairWarning(repairs));
}
