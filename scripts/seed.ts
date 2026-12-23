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
  await sqlClient.end();
}
main().catch(async (e) => { console.error(e); await sqlClient.end(); process.exit(1); });
