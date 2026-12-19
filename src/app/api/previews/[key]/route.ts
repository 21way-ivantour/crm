import type { NextRequest } from "next/server";
import { AppError } from "../../../../lib/errors";
import { PREVIEW_KEY, previewResponse } from "../../../../domain/previews";
import { handle, requireUser, type Ctx } from "../../../../server/http";

/** Маленька копія превʼю (запис 119): пост, історія, пост під коментарем, креатив реклами */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ key: string }>) => {
  const key = decodeURIComponent((await ctx.params).key);
  // Креативи реклами бачить і таргетолог (лише аналітика); решта - з переписки
  await requireUser(req, key.startsWith("ad:") ? "analytics" : "deals", "view");
  if (!PREVIEW_KEY.test(key)) throw new AppError("bad_key", "Невідоме превʼю");
  return previewResponse(key);
});
