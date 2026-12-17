import { DatabaseSync } from "node:sqlite";
import { canonical, type Store } from "./index";
export class LocalStore implements Store {
  db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS records(actor TEXT,k TEXT,data TEXT,PRIMARY KEY(actor,k))",
    );
  }
  close() {
    this.db.close();
  }
  async hasRecords(a: string) {
    return !!this.db
      .prepare("SELECT 1 FROM records WHERE actor=? LIMIT 1")
      .get(a);
  }
  async get(a: string, k: string) {
    const row = this.db
      .prepare("SELECT data FROM records WHERE actor=? AND k=?")
      .get(a, k);
    return row && JSON.parse(String(row.data));
  }
  async list(
    a: string,
    p: string,
    last = false,
    checkRow?: (key: string, row: any) => void,
  ) {
    return this.db
      .prepare(
        "SELECT k,data FROM records WHERE actor=? AND substr(k,1,1)=? ORDER BY k " +
          (last ? "DESC LIMIT 1" : "ASC"),
      )
      .all(a, p)
      .map((r) => {
        const row = JSON.parse(String(r.data));
        checkRow?.(String(r.k), row);
        return row;
      });
  }
  async pending(actor: string, limit: number) {
    return this.db
      .prepare(
        "SELECT k FROM records WHERE actor=? AND k >= 'o' AND k < 'p' ORDER BY k LIMIT ?",
      )
      .all(actor, limit)
      .map((row) => String(row.k));
  }
  async dismiss(actor: string, k: string) {
    if (!k.startsWith("o")) throw Error("Expected outbox key");
    this.db.prepare("DELETE FROM records WHERE actor=? AND k=?").run(actor, k);
  }
  async insert(a: string, items: Record<string, unknown>) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const put = this.db.prepare(
        "INSERT INTO records VALUES(?,?,?) ON CONFLICT(actor,k) DO NOTHING",
      );
      for (const [k, v] of Object.entries(items))
        if (!put.run(a, k, canonical(v)).changes) {
          this.db.exec("ROLLBACK");
          return false;
        }
      this.db.exec("COMMIT");
      return true;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
