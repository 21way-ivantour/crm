import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "../domain/auth";
import { can } from "../lib/permissions";
import { SESSION_COOKIE } from "../server/http";

export const dynamic = "force-dynamic";

/** Стартова сторінка: дашборд для тих, хто бачить аналітику, решта - у «Чати» (рішення 13) */
export default async function Home() {
  const u = await getSessionUser((await cookies()).get(SESSION_COOKIE)?.value);
  if (!u) redirect("/login");
  redirect(can(u.permissions, "analytics", "view") ? "/dashboard" : "/chats");
}
