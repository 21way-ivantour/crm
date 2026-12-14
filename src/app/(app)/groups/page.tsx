import { redirect } from "next/navigation";

/** Розділ «Групи» прибрано (запис 96) - старі посилання ведуть на угоди */
export default function Page() {
  redirect("/deals");
}
