import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { blockUser, changeOwnPassword, createUser, getSessionUser, login, MAX_FAILED } from "../src/domain/auth";
import { ingest } from "../src/domain/ingest";
import { igMessage } from "./helpers";

describe("вхід і користувачі", () => {
  it("тимчасовий пароль → обовʼязкова зміна → звичайна робота", async () => {
    const u = await createUser(db, { userId: null }, { login: "Anna.T", fullName: "Анна", roleCode: "sales" });
    expect(u.login).toBe("anna.t");
    const s = await login("anna.t", u.temporaryPassword);
    expect(s.mustChangePassword).toBe(true);
    await expect(changeOwnPassword(u.id, u.temporaryPassword, "short")).rejects.toThrow("10 символів");
    await changeOwnPassword(u.id, u.temporaryPassword, "NewPassword2026");
    const me = await getSessionUser(s.token);
    expect(me?.mustChangePassword).toBe(false);
    expect(me?.roleCode).toBe("sales");
  });

  it("після 5 невдалих спроб - блокування на 15 хвилин", async () => {
    await createUser(db, { userId: null }, { login: "olia", fullName: "Оля", roleCode: "sales", password: "Password123" });
    for (let i = 0; i < MAX_FAILED; i++) await expect(login("olia", "wrong")).rejects.toThrow("Невірний");
    await expect(login("olia", "Password123")).rejects.toThrow("Забагато");
  });

  it("блокування закриває сесії і передає угоди іншому", async () => {
    const a = await createUser(db, { userId: null }, { login: "galia", fullName: "Галина", roleCode: "sales", password: "Password123" });
    const b = await createUser(db, { userId: null }, { login: "maria", fullName: "Марія", roleCode: "sales", password: "Password123" });
    const s = await login("galia", "Password123");
    const r = await ingest(igMessage({ user: "c1" }));
    await db.update(schema.deals).set({ responsibleUserId: a.id }).where(eq(schema.deals.clientId, r.clientId!));
    await blockUser(db, { userId: b.id }, a.id, b.id);
    expect(await getSessionUser(s.token)).toBeNull();
    await expect(login("galia", "Password123")).rejects.toThrow("заблоковано");
    const d = await db.query.deals.findFirst({ where: eq(schema.deals.clientId, r.clientId!) });
    expect(d?.responsibleUserId).toBe(b.id);
  });
});
