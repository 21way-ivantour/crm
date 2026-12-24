import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "../src/db/client";
import { dealFilterConds } from "../src/domain/filters";
import { ingest } from "../src/domain/ingest";
import { igMessage } from "./helpers";

describe("запис 145: фільтр за нашим акаунтом", () => {
  it("два Instagram - окремо; людина з перепискою в обох є в кожному", async () => {
    const one = (await ingest(igMessage({ account: "ivantour", user: "a" }))).clientId!;
    const two = (await ingest(igMessage({ account: "21way", user: "b" }))).clientId!;
    const both = (await ingest(igMessage({ account: "ivantour", user: "c" }))).clientId!;
    const acc = async (ext: string) => (await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.externalId, ext) }))!.id;
    const [ivan, way] = [await acc("ivantour"), await acc("21way")];
    await db.insert(schema.conversations).values({ channelAccountId: way, externalId: "c2", kind: "direct", clientId: both, lastMessageAt: new Date() });
    // Чат без жодного повідомлення - ще не спілкування
    await db.insert(schema.conversations).values({ channelAccountId: way, externalId: "a2", kind: "direct", clientId: one });
    const found = async (accountIds: string[]) => (await db.select({ id: schema.deals.clientId }).from(schema.deals)
      .innerJoin(schema.clients, eq(schema.clients.id, schema.deals.clientId)).where(and(...dealFilterConds({ accountIds })))).map((r) => r.id).sort();
    expect(await found([ivan])).toEqual([one, both].sort());
    expect(await found([way])).toEqual([two, both].sort());
    expect(await found([ivan, way])).toEqual([one, two, both].sort());
  });
});
