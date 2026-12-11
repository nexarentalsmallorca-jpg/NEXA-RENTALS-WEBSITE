
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  requireApprovedDevice,
  requireScannerEmployee,
  ScannerAuthorizationError
} from "@/lib/nexaScannerAuthorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(data: object, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store"
    }
  });
}

export async function POST(request: NextRequest) {
  try {
    const workstation = await requireApprovedDevice(
      request,
      "workstation"
    );

    const session = await requireScannerEmployee(
      request,
      workstation.id
    );

    const now = new Date().toISOString();

    const { error } = await supabaseAdmin
      .from("nexa_employee_sessions")
      .update({ revoked_at: now })
      .eq("id", session.id)
      .eq("workstation_id", workstation.id);

    if (error) {
      return reply({
        ok: false,
        error: "Logout failed."
      }, 503);
    }

    const { error: cancelError } =
      await supabaseAdmin
        .from("nexa_scan_sessions")
        .update({
          status: "cancelled",
          updated_at: now
        })
        .eq("employee_session_id", session.id)
        .in("status", [
          "waiting",
          "scanning_front",
          "front_captured",
          "scanning_back",
          "back_captured",
          "processing"
        ]);

    return reply({
      ok: true,
      cleanupPending: Boolean(cancelError)
    });

  } catch (error) {
    if (error instanceof ScannerAuthorizationError) {
      return reply({
        ok: false,
        error: error.message
      }, error.status);
    }

    return reply({
      ok: false,
      error: "Logout failed."
    }, 500);
  }
}
