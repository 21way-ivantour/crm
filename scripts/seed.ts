/**
 * Запуск: npm run db:seed
 * Створює довідники і першого адміністратора. Логін адміністратора - ADMIN_LOGIN (за замовчуванням admin),
 * тимчасовий пароль друкується один раз у консоль; при першому вході система попросить його змінити.
 */
import { eq } from "drizzle-orm";
import { db, schema, sqlClient } from "../src/db/client";
import { seedReference } from "../src/domain/seed";
import { createUser } from "../src/domain/auth";
import { SYSTEM } from "../src/domain/audit";
import { seedDemo } from "../src/domain/demo";

async function main() {
  await db.transaction(async (tx) => {
    await seedReference(tx);
    const login = (process.env.ADMIN_LOGIN ?? "admin").toLowerCase();
    const exists = await tx.query.users.findFirst({ where: eq(schema.users.login, login) });
    if (!exists) {
      const u = await createUser(tx, SYSTEM, { login, fullName: process.env.ADMIN_NAME ?? "Адміністратор", roleCode: "admin" });
      console.log(`Адміністратора створено. Логін: ${u.login}  Тимчасовий пароль: ${u.temporaryPassword}`);
    } else {
      console.log("Адміністратор уже існує - пароль не змінювався.");
    }
  });
  console.log("Довідники заповнено.");

  // Демо-дані - лише в тестовій копії (адреса test-…) і лише в порожню базу
  const url = process.env.APP_URL ?? "";
  const demoAllowed = process.env.DEMO_DATA === "1" || url.includes("://test-");
  if (demoAllowed && !url.includes("://crm.")) {
    const any = await db.select({ id: schema.clients.id }).from(schema.clients).limit(1);
    if (any.length === 0) {
      const r = await db.transaction((tx) => seedDemo(tx));
      console.log(`Тестова копія: додано демо-дані (${r.messages} повідомлень).`);
    }
  }
  await sqlClient.end();
}
main().catch(async (e) => { console.error(e); await sqlClient.end(); process.exit(1); });
