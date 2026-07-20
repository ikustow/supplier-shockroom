import type { DatabaseSync } from "node:sqlite";

interface Migration { version: number; name: string; sql: string }

export const migrations: Migration[] = [
  {
    version: 1,
    name: "initial_supply_chain_schema",
    sql: `
      CREATE TABLE suppliers (supplier_id TEXT PRIMARY KEY, name TEXT NOT NULL, approved INTEGER NOT NULL CHECK (approved IN (0, 1)));
      CREATE TABLE parts (part_id TEXT PRIMARY KEY, description TEXT NOT NULL, unit TEXT NOT NULL);
      CREATE TABLE skus (sku_id TEXT PRIMARY KEY, name TEXT NOT NULL, margin_rate REAL NOT NULL CHECK (margin_rate BETWEEN 0 AND 1));
      CREATE TABLE bom_edges (part_id TEXT NOT NULL REFERENCES parts(part_id), sku_id TEXT NOT NULL REFERENCES skus(sku_id), quantity_per_unit INTEGER NOT NULL CHECK (quantity_per_unit > 0), effective_from TEXT NOT NULL, effective_to TEXT, PRIMARY KEY (part_id, sku_id, effective_from));
      CREATE TABLE warehouses (warehouse_id TEXT PRIMARY KEY, name TEXT NOT NULL, location TEXT NOT NULL);
      CREATE TABLE inventory_lots (lot_id TEXT PRIMARY KEY, warehouse_id TEXT NOT NULL REFERENCES warehouses(warehouse_id), part_id TEXT NOT NULL REFERENCES parts(part_id), sku_id TEXT NOT NULL REFERENCES skus(sku_id), on_hand REAL NOT NULL CHECK (on_hand >= 0), available_at TEXT NOT NULL);
      CREATE TABLE reservations (reservation_id TEXT PRIMARY KEY, lot_id TEXT NOT NULL REFERENCES inventory_lots(lot_id), quantity REAL NOT NULL CHECK (quantity >= 0), purpose TEXT NOT NULL, priority TEXT NOT NULL);
      CREATE TABLE purchase_orders (po_id TEXT PRIMARY KEY, supplier_id TEXT NOT NULL REFERENCES suppliers(supplier_id), part_id TEXT NOT NULL REFERENCES parts(part_id), quantity INTEGER NOT NULL CHECK (quantity > 0), erp_eta TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE shipments (shipment_id TEXT PRIMARY KEY, po_id TEXT NOT NULL REFERENCES purchase_orders(po_id), sku_id TEXT NOT NULL REFERENCES skus(sku_id), quantity INTEGER NOT NULL CHECK (quantity > 0), route TEXT NOT NULL, carrier TEXT NOT NULL, confirmed_eta TEXT NOT NULL);
      CREATE TABLE accounts (account_id TEXT PRIMARY KEY, name TEXT NOT NULL, sla_tier TEXT NOT NULL, strategic INTEGER NOT NULL CHECK (strategic IN (0, 1)));
      CREATE TABLE customer_orders (order_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(account_id), sku_id TEXT NOT NULL REFERENCES skus(sku_id), quantity INTEGER NOT NULL CHECK (quantity > 0), promised_at TEXT NOT NULL, required_at TEXT NOT NULL, value_usd REAL NOT NULL CHECK (value_usd >= 0), status TEXT NOT NULL);
      CREATE TABLE incidents (incident_id TEXT PRIMARY KEY, supplier_id TEXT NOT NULL REFERENCES suppliers(supplier_id), part_id TEXT NOT NULL REFERENCES parts(part_id), reported_at TEXT NOT NULL, reported_delay_days INTEGER NOT NULL CHECK (reported_delay_days >= 0), status TEXT NOT NULL);
      CREATE TABLE evidence_sources (source_id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(incident_id), source_type TEXT NOT NULL, observed_at TEXT NOT NULL, confidence REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1), locator TEXT NOT NULL, facts_json TEXT NOT NULL);
      CREATE TABLE claims (claim_id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(incident_id), statement TEXT NOT NULL, calculated INTEGER NOT NULL CHECK (calculated IN (0, 1)));
      CREATE TABLE claim_sources (claim_id TEXT NOT NULL REFERENCES claims(claim_id), source_id TEXT NOT NULL REFERENCES evidence_sources(source_id), PRIMARY KEY (claim_id, source_id));
      CREATE TABLE supplier_documents (document_id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(incident_id), document_type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, observed_at TEXT NOT NULL, source_id TEXT NOT NULL REFERENCES evidence_sources(source_id));
      CREATE INDEX idx_orders_sku_required ON customer_orders(sku_id, required_at);
      CREATE INDEX idx_inventory_part_sku ON inventory_lots(part_id, sku_id);
      CREATE INDEX idx_evidence_incident ON evidence_sources(incident_id);
    `,
  },
];

export function migrateDatabase(database: DatabaseSync): void {
  database.exec("PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);");
  const applied = database.prepare("SELECT version FROM schema_migrations").all().map((row) => Number(row.version));
  for (const migration of migrations) {
    if (applied.includes(migration.version)) continue;
    database.exec("BEGIN IMMEDIATE");
    try {
      database.exec(migration.sql);
      database.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(migration.version, migration.name, new Date().toISOString());
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
}
