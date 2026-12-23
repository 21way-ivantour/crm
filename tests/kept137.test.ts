import { describe, expect, it } from "vitest";
import { KEEP, visit, type Kept } from "../src/ui/kept";

const walk = (...paths: string[]) => paths.reduce<Kept[]>((l, p) => visit(l, p), []).map((x) => x.path);

describe("137. Екрани лишаються там, де їх залишили", () => {
  it("повернення на екран не переставляє список", () => {
    expect(walk("/clients", "/clients/a", "/deals", "/clients")).toEqual(["/clients", "/clients/a", "/deals"]);
  });
  it("понад ліміт забувається картка, у яку найдовше не заходили; розділи лишаються", () => {
    const ids = Array.from({ length: KEEP.clients }, (_, i) => `/clients/c${i}`);
    const list = walk("/deals", ...ids, "/clients/c0", "/clients/new");
    expect(list).not.toContain("/clients/c1");
    expect(list).toEqual(["/deals", "/clients/c0", ...ids.slice(2), "/clients/new"]);
  });
  it("ліміт виїздів окремий від карток клієнтів", () => {
    const list = walk("/clients/a", ...Array.from({ length: KEEP.departures + 1 }, (_, i) => `/departures/d${i}`));
    expect(list).toContain("/clients/a");
    expect(list.filter((x) => x.startsWith("/departures/"))).toHaveLength(KEEP.departures);
    expect(list).not.toContain("/departures/d0");
  });
});
