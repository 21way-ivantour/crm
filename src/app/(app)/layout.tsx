import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "../../domain/auth";
import { SESSION_COOKIE } from "../../server/http";
import { Shell } from "../../ui/Shell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const u = await getSessionUser((await cookies()).get(SESSION_COOKIE)?.value);
  if (!u) redirect("/login");
  if (u.mustChangePassword) redirect("/password");
  return <Shell user={{ id: u.id, fullName: u.fullName, roleCode: u.roleCode, permissions: u.permissions }}>{children}</Shell>;
}
