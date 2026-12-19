import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { blockUser, changeOwnPassword, createUser, generateTempPassword, getSessionUser, listLogins, login, MAX_FAILED, setPasswordByAdmin, unlockLogin } from "../src/domain/auth";
import { ingest } from "../src/domain/ingest";
import { igMessage } from "./helpers";

describe("вхід і користувачі", () => {
  it("тимчасовий пароль → обовʼязкова зміна → звичайна робота", async () => {
    const u = await createUser(db, { userId: null }, { login: "Anna.T", fullName: "Анна", roleCode: "sales" });
    expect(u.login).toBe("anna.t");
    const s = await login("anna.t", u.temporaryPassword!);
    expect(s.mustChangePassword).toBe(true);
    await expect(changeOwnPassword(u.id, u.temporaryPassword!, "short")).rejects.toThrow("12 символів");
    await changeOwnPassword(u.id, u.temporaryPassword!, "NewPassword2026");
    const me = await getSessionUser(s.token);
    expect(me?.mustChangePassword).toBe(false);
    expect(me?.roleCode).toBe("sales");
  });

  it("після 3 невдалих спроб - блокування входу, адміністратор може зняти; кожна спроба в журналі", async () => {
    await createUser(db, { userId: null }, { login: "olia", fullName: "Оля", roleCode: "sales", password: "Password1234" });
    for (let i = 0; i < MAX_FAILED; i++) await expect(login("olia", "wrong")).rejects.toThrow("Невірний");
    await expect(login("olia", "Password1234")).rejects.toThrow("Забагато");
    const u = await db.query.users.findFirst({ where: eq(schema.users.login, "olia") });
    await unlockLogin(db, { userId: null }, u!.id);
    await login("olia", "Password1234");
    const log = await listLogins(u!.id);
    expect(log.map((l) => l.result)).toEqual(["ok", "locked", "locked_now", "bad_password", "bad_password"]);
  });

  it("пароль: 12 символів, малі й великі літери, цифри; адміністратор задає сам", async () => {
    await expect(createUser(db, { userId: null }, { login: "xx1", fullName: "Ікс", roleCode: "sales", password: "password1234" })).rejects.toThrow("великі");
    const u = await createUser(db, { userId: null }, { login: "xx2", fullName: "Ікс", roleCode: "sales", password: "Password4321" });
    expect(u.temporaryPassword).toBeNull();
    expect((await login("xx2", "Password4321")).mustChangePassword).toBe(false);
    await setPasswordByAdmin(db, { userId: null }, u.id, "NewPassword5555", true);
    expect((await login("xx2", "NewPassword5555")).mustChangePassword).toBe(true);
    expect(generateTempPassword()).toMatch(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{14}$/);
  });

  it("блокування закриває сесії і передає угоди іншому", async () => {
    const a = await createUser(db, { userId: null }, { login: "galia", fullName: "Галина", roleCode: "sales", password: "Password1234" });
    const b = await createUser(db, { userId: null }, { login: "maria", fullName: "Марія", roleCode: "sales", password: "Password1234" });
    const s = await login("galia", "Password1234");
    const r = await ingest(igMessage({ user: "c1" }));
    await db.update(schema.deals).set({ responsibleUserId: a.id }).where(eq(schema.deals.clientId, r.clientId!));
    await blockUser(db, { userId: b.id }, a.id, b.id);
    expect(await getSessionUser(s.token)).toBeNull();
    await expect(login("galia", "Password1234")).rejects.toThrow("заблоковано");
    const d = await db.query.deals.findFirst({ where: eq(schema.deals.clientId, r.clientId!) });
    expect(d?.responsibleUserId).toBe(b.id);
  });
});
