import { DepartureScreen } from "../../../../ui/DepartureScreen";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <DepartureScreen id={(await params).id} />;
}
