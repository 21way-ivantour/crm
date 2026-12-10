import type { NextRequest } from "next/server";
import { currentUser, handle } from "../../../../server/http";

export const GET = handle(async (req: NextRequest) => currentUser(req));
