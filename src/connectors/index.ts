import type { ParsedWebhook, Provider } from "./types";
import { parseZernio } from "./zernio";
import { parseUnipile } from "./unipile";
import { parseChatplace } from "./chatplace";
import { parseTilda } from "./tilda";

/** Розбір збереженої «сирої» події відповідним посередником */
export function parsePayload(provider: Provider, payload: unknown): ParsedWebhook {
  switch (provider) {
    case "zernio": return parseZernio(payload);
    case "unipile": return parseUnipile(payload);
    case "chatplace": return parseChatplace(payload);
    case "tilda": return parseTilda(payload as Record<string, string>);
    default: return { externalEventId: "", eventType: "unknown", events: [{ kind: "ignored", reason: `provider ${provider}` }] };
  }
}
