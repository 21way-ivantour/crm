import { expect, it } from "vitest";
import { permissionsSchema, permissionsOverrideSchema, DEFAULT_ROLES } from "../src/lib/permissions";
it("Права: невідомі окремі галочки пропускаються, а не блокують вхід", () => {
  const r = DEFAULT_ROLES[1]!.permissions;
  expect(permissionsSchema.parse({ ...r, extra: { ...r.extra, zzz: true } }).extra).toEqual(r.extra);
  expect(permissionsSchema.parse(DEFAULT_ROLES[0]!.permissions).extra).toBeUndefined();
  expect(permissionsOverrideSchema.parse({ scope: "own" })).toEqual({ scope: "own" });
  expect(permissionsSchema.safeParse({ ...r, extra: { quick_replies: "x" } }).success).toBe(false);
});
