import { Suspense } from "react";
import { ClientWorkspace } from "../../../../ui/ClientWorkspace";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Suspense fallback={<div className="page muted">Завантаження…</div>}><ClientWorkspace key={id} id={id} /></Suspense>;
}
