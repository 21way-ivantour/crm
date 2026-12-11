import type { NextRequest } from "next/server";
import { telegramAvatarResponse } from "../../../../../../domain/media";
import { handle, requireUser, type Ctx } from "../../../../../../server/http";

/** Аватарка Telegram: Unipile віддає її лише з ключем API, тому браузер отримує її через CRM */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ account: string; user: string }>) => {
  await requireUser(req);
  const { account, user } = await ctx.params;
  return telegramAvatarResponse(account, user);
});
