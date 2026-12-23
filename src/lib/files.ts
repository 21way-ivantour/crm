/**
 * Заголовки для файлів, які віддає CRM (вкладення клієнтів, документи, відгуки, аватарки).
 * Файл надсилає стороння людина, тому довіряти його типу не можна: HTML або SVG, відкриті з адреси CRM,
 * могли б виконати скрипт із сесією менеджера. У браузері відкриваються лише картинки (крім SVG), відео, звук і PDF,
 * решта - тільки завантаження.
 */
const INLINE = /^(image\/(jpe?g|png|gif|webp|avif|heic|heif|bmp)|video\/[\w.+-]+|audio\/[\w.+-]+|application\/pdf)$/;

/** Тип без параметрів («image/png; charset=…» → «image/png») */
const clean = (v: string | null | undefined) => (v ?? "").split(";")[0]!.trim().toLowerCase();

/** Справжній тип: спершу той, що дав сервер файлу; якщо він нічого не каже - збережений у CRM */
export function fileType(primary: string | null | undefined, fallback?: string | null) {
  const a = clean(primary);
  return a && a !== "application/octet-stream" && a !== "binary/octet-stream" ? a : clean(fallback) || a || "application/octet-stream";
}

export function fileHeaders(type: string, opts: { name?: string | null; cache?: string } = {}): Record<string, string> {
  const inline = INLINE.test(type);
  const name = opts.name ? `; filename*=UTF-8''${encodeURIComponent(opts.name)}` : "";
  return {
    "Content-Type": inline ? type : "application/octet-stream",
    "Content-Disposition": `${inline ? "inline" : "attachment"}${name}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": opts.cache ?? "private, max-age=3600",
    // PDF у Chrome не відкривається в «пісочниці», а скриптів сторінки він не має
    ...(type === "application/pdf" ? {} : { "Content-Security-Policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox" }),
  };
}

/** Готова відповідь із файлом із памʼяті */
export function fileResponse(data: Uint8Array, mime: string | null, opts: { name?: string | null; cache?: string } = {}) {
  return new Response(new Uint8Array(data), { headers: fileHeaders(fileType(mime), opts) });
}
