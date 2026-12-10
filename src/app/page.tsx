import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "../domain/auth";
import { SESSION_COOKIE } from "../server/http";

export const dynamic = "force-dynamic";

/** Тимчасова головна: інтерфейс (чати, угоди, клієнти) - наступний етап */
export default async function Home() {
  const u = await getSessionUser((await cookies()).get(SESSION_COOKIE)?.value);
  if (!u) redirect("/login");
  if (u.mustChangePassword) redirect("/password");
  return (
    <main style={{ maxWidth: 720, margin: "8vh auto", background: "#fff", padding: 32, borderRadius: 12 }}>
      <h1 style={{ marginTop: 0 }}>Вітаємо, {u.fullName}</h1>
      <p>Серверна частина CRM працює. Екрани чатів, угод і клієнтів зʼявляться на наступному етапі.</p>
    </main>
  );
}
