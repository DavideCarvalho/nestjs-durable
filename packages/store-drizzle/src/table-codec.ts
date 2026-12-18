import { type Column, getTableColumns, type Table } from 'drizzle-orm';

/**
 * How one table's rows are written and read on a hot path (node-postgres, better-sqlite3): its columns in a fixed order, their
 * quoted names, and drizzle's own encoders/decoders.
 */
export class TableCodec<Row extends Record<string, unknown>> {
  readonly columns: [property: string, column: Column][];
  /** `"a", "b", …` in column order. */
  readonly list: string;

  constructor(table: Table, omit: string[] = []) {
    this.columns = Object.entries(getTableColumns(table)).filter(([key]) => !omit.includes(key));
    this.list = this.columns.map(([, c]) => quote(c.name)).join(', ');
  }

  /** The quoted column name of `property`. */
  name(property: string): string {
    const found = this.columns.find(([key]) => key === property);
    if (!found) throw new Error(`no column for ${property}`);
    return quote(found[1].name);
  }

  /** A value of `property` as drizzle's builder would bind it. */
  encode(property: string, value: unknown): unknown {
    if (value == null) return null;
    const found = this.columns.find(([key]) => key === property);
    return found ? found[1].mapToDriverValue(value) : value;
  }

  /** A row's values, in column order, as drizzle's builder would bind them. */
  encodeRow(row: Partial<Row>): unknown[] {
    return this.columns.map(([key, column]) => {
      const value = row[key];
      return value == null ? null : column.mapToDriverValue(value);
    });
  }

  /** A row a statement returned, as drizzle would map it (absent / omitted columns read `null`). */
  decode(raw: Record<string, unknown>): Row {
    const row: Record<string, unknown> = {};
    for (const [key, column] of this.columns) {
      const value = raw[column.name];
      row[key] = value == null ? null : column.mapFromDriverValue(value);
    }
    return row as Row;
  }
}

export const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;
