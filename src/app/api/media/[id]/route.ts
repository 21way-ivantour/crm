import type { NextRequest } from "next/server";
import { attachmentResponse } from "../../../../domain/media";
import { handle, requireUser, uuid, type Ctx } from "../../../../server/http";

/** Вкладення з месенджера - на льоту з Zernio/Unipile, без збереження в CRM (запис 37) */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "view");
  const { id } = await ctx.params;
  return attachmentResponse(u, uuid.parse(id));
});
