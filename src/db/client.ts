import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const url = process.env.DATABASE_URL ?? "postgres://crm:crm@localhost:5432/crm";
const g = globalThis as unknown as { __crmSql?: ReturnType<typeof postgres> };
export const sqlClient = g.__crmSql ?? postgres(url, { max: 10, onnotice: () => {} });
if (process.env.NODE_ENV !== "production") g.__crmSql = sqlClient;

export const db = drizzle(sqlClient, { schema });
export type DB = typeof db;
/** Транзакція або сама база - доменні функції приймають обидва */
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
export type Executor = DB | Tx;
export { schema };
