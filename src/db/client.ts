import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const url = process.env.DATABASE_URL ?? "postgres://crm:crm@localhost:5432/crm";
const g = globalThis as unknown as { __crmSql?: ReturnType<typeof postgres> };
// jit=off: запити CRM короткі, а компіляція на льоту коштує більше за сам запит (дошка: 490 → 60 мс)
export const sqlClient = g.__crmSql ?? postgres(url, { max: 10, onnotice: () => {}, connection: { jit: "off" } as Record<string, string> });
if (process.env.NODE_ENV !== "production") g.__crmSql = sqlClient;

export const db = drizzle(sqlClient, { schema });
export type DB = typeof db;
/** Транзакція або сама база - доменні функції приймають обидва */
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
export type Executor = DB | Tx;
export { schema };
