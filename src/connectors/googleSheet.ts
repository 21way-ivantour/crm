/** Google Таблиця файлом .xlsx за посиланням «Усі, хто має посилання» - без ключів Google */
export async function googleSheetXlsx(id: string): Promise<Buffer> {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/export?format=xlsx`, { redirect: "follow", signal: AbortSignal.timeout(90_000) });
  const type = res.headers.get("content-type") ?? "";
  if (res.status === 401 || res.status === 403 || res.status === 404 || type.includes("text/html")) throw new Error("Google не віддає таблицю: відкрийте доступ «Усі, хто має посилання - читач»");
  if (!res.ok) throw new Error(`Google ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
