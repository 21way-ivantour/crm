import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db, sqlClient } from "../src/db/client";

await migrate(db, { migrationsFolder: "./drizzle" });
console.log("Міграції застосовано");
await sqlClient.end();
