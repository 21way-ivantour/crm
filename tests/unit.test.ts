import { describe, expect, it } from "vitest";
import { extractContacts, normalizePhone } from "../src/lib/contacts";
import { matchDirection, parseAdNames } from "../src/domain/touchpoints";
import { parseTilda } from "../src/connectors/tilda";
import { parseUnipile } from "../src/connectors/unipile";
import { verifyZernio } from "../src/connectors/zernio";
import { hmacHex } from "../src/connectors/util";
import { can, effectivePermissions, DEFAULT_ROLES, permissionsSchema } from "../src/lib/permissions";

const dirs = [
  { id: "is", name: "Ісландія", aliases: ["iceland", "ісландія"] },
  { id: "isw", name: "Ісландія (Кити)", aliases: ["кити", "whales"] },
  { id: "md", name: "Мадейра", aliases: ["madeira", "мадейра"] },
];

describe("контакти", () => {
  it("нормалізує український номер", () => {
    expect(normalizePhone("067 123 45 67")).toBe("+380671234567");
    expect(normalizePhone("+48 512 345 678")).toBe("+48512345678");
    expect(normalizePhone("123")).toBeNull();
  });
  it("знаходить телефон і email у тексті", () => {
    const r = extractContacts("Мій номер +380 67 123-45-67, пошта Anna@Mail.com");
    expect(r.phones).toEqual(["+380671234567"]);
    expect(r.emails).toEqual(["anna@mail.com"]);
  });
});

describe("розбір назв реклами", () => {
  it("ретаргет, напрямок і гео", () => {
    expect(parseAdNames(["RT | Мадейра | UA"], dirs)).toEqual({ audience: "retarget", geo: "UA", directionId: "md" });
  });
  it("холодна з підкресленнями", () => {
    expect(parseAdNames(["COLD_Iceland_PL"], dirs)).toEqual({ audience: "cold", geo: "PL", directionId: "is" });
  });
  it("схожа аудиторія, гео не визначено", () => {
    expect(parseAdNames(["LAL 3% - кити"], dirs).audience).toBe("lookalike");
  });
  it("найдовший збіг напрямку", () => {
    expect(matchDirection("Ісландія (Кити) травень", dirs)).toBe("isw");
  });
});

describe("права", () => {
  it("індивідуальні права замінюють роль", () => {
    const sales = permissionsSchema.parse(DEFAULT_ROLES.find((r) => r.code === "sales")!.permissions);
    expect(can(sales, "deals", "delete")).toBe(false);
    const p = effectivePermissions(sales, { sections: { deals: ["view", "delete"] } });
    expect(can(p, "deals", "delete")).toBe(true);
    // Переписка - частина угоди (запис 26): бачить угоди → бачить переписку; писати - лише з правом редагувати угоди
    expect(can(p, "chats", "view")).toBe(true);
    expect(can(p, "chats", "create")).toBe(false);
  });
});

describe("розбір вебхуків", () => {
  it("Tilda: тест і заявка з UTM у cookies", () => {
    expect(parseTilda({ test: "test" }).events[0]!.kind).toBe("ignored");
    const r = parseTilda({ Name: "Анна", Phone: "+380671234567", tranid: "123:456", formname: "Мадейра", COOKIES: "TILDAUTM=utm_source%3Dfacebook%7C%7C%7Cutm_campaign%3DRT%20%7C%20Мадейра%20%7C%20UA" });
    const ev = r.events[0]!;
    expect(ev.kind).toBe("lead");
    if (ev.kind === "lead") {
      expect(ev.referral?.utmSource).toBe("facebook");
      expect(ev.referral?.utmCampaign).toBe("RT | Мадейра | UA");
      expect(ev.fields).toEqual({ Name: "Анна", Phone: "+380671234567" });
    }
  });
  it("Unipile: вихідне з телефону менеджера", () => {
    const r = parseUnipile({
      event: "message_received", account_id: "tg1", account_type: "TELEGRAM", chat_id: "c1", message_id: "m1", message: "Добрий день",
      is_sender: true, timestamp: "2026-12-09T10:00:00Z", sender: { attendee_provider_id: "me" },
      attendees: [{ attendee_provider_id: "me", is_self: true }, { attendee_provider_id: "555", attendee_name: "Олег" }],
    });
    const ev = r.events[0]!;
    expect(ev.kind === "message" && ev.message.direction === "out" && ev.message.senderType === "native_app" && ev.contact?.externalUserId === "555").toBe(true);
  });
  it("Zernio: перевірка підпису", () => {
    const body = JSON.stringify({ event: "message.received" });
    const h = new Headers({ "x-zernio-signature": hmacHex("s", body) });
    expect(verifyZernio(body, h, "s")).toBe(true);
    expect(verifyZernio(body + " ", h, "s")).toBe(false);
  });
});
