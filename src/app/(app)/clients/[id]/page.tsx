import { ClientPage } from "../../../../ui/ClientPage";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ClientPage id={(await params).id} />;
}
