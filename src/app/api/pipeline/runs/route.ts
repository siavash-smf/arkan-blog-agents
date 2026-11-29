import { NextRequest } from "next/server";
import { getStore } from "@/lib/store";
import { reconcileStalledRuns } from "@/lib/agents/stale-runs";
import { isStudioAuthorized, unauthorized } from "@/lib/auth";

/** GET /api/pipeline/runs — فهرست اجراهای اخیر برای تب تاریخچه */

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!isStudioAuthorized(req)) return unauthorized();
  const runs = await getStore().listRuns(20);
  // تاریخچه نباید اجراهای مرده را برای همیشه «در حال اجرا» نشان بدهد.
  return Response.json({ runs: await reconcileStalledRuns(runs) });
}
