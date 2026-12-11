import { redirect } from "next/navigation";

/** Розділу «Чати» більше немає (запис 26): переписка живе в угоді. Старі посилання ведуть на дошку угод. */
export default function ChatsGone() {
  redirect("/deals");
}
