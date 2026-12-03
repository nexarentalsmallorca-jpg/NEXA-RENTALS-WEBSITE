
import { NextRequest, NextResponse } from "next/server";

import {
  verifyNexaMobileOwner,
} from "../../../../lib/nexaMobileAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await verifyNexaMobileOwner(request);

  if (!auth.ok) {
    return auth.response;
  }

  return NextResponse.json(
    {
      ok: true,
      account: {
        id: auth.userId,
        email: auth.email,
        role: "owner",
        businessName: "NEXA RENTALS",
      },
      serverTime: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "private, no-store",
      },
    }
  );
}
