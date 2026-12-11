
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
      request, "workstation"
    );

    const employeeSession = await requireScannerEmployee(
      request, workstation.id
    );

    const body = await request.json();

    if (body.action === "start") {
      const draftId = body.draftId;

      if (
        typeof draftId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(draftId)
      ) {
        return reply({
          ok: false,
          error: "Invalid contract draft."
        }, 400);
      }

      const { data: scanner } = await supabaseAdmin
        .from("nexa_scanners")
        .select("id")
        .eq("workstation_id", workstation.id)
        .eq("status", "approved")
        .maybeSingle();

      if (!scanner) {
        return reply({
          ok: false,
          error: "No approved scanner paired."
        }, 404);
      }

      const now = new Date().toISOString();

      const { error: expireError } = await supabaseAdmin
        .from("nexa_scan_sessions")
        .update({
          status: "expired",
          updated_at: now
        })
        .eq("scanner_id", scanner.id)
        .lte("expires_at", now)
        .in("status", [
          "waiting",
          "scanning_front",
          "front_captured",
          "scanning_back",
          "back_captured",
          "processing"
        ]);

      if (expireError) {
        return reply({ ok: false }, 503);
      }

      const { data: session, error } = await supabaseAdmin
        .from("nexa_scan_sessions")
        .insert({
          scanner_id: scanner.id,
          employee_session_id: employeeSession.id,
          draft_id: draftId,
          status: "waiting",
          transport: "internet",
          expires_at: new Date(
            Date.now() + 10 * 60 * 1000
          ).toISOString()
        })
        .select("id,status,expires_at")
        .single();

      if (error || !session) {
        return reply({
          ok: false,
          error: "Scanner busy or session unavailable."
        }, 409);
      }

      return reply({
        ok: true,
        session
      });
    }

    if (body.action === "cancel") {
      const { data, error } = await supabaseAdmin
        .from("nexa_scan_sessions")
        .update({
          status: "cancelled",
          updated_at: new Date().toISOString()
        })
        .eq("id", body.sessionId)
        .eq("employee_session_id", employeeSession.id)
        .in("status", [
          "waiting",
          "scanning_front",
          "front_captured",
          "scanning_back",
          "back_captured",
          "processing"
        ])
        .select("id")
        .maybeSingle();

      if (error || !data) {
        return reply({ ok: false }, 404);
      }

      return reply({ ok: true });
    }

    if (body.action === "status") {
      const { data, error } = await supabaseAdmin
        .from("nexa_scan_sessions")
        .select("id,status,expires_at")
        .eq("id", body.sessionId)
        .eq("employee_session_id", employeeSession.id)
        .maybeSingle();

      if (error || !data) {
        return reply({ ok: false }, 404);
      }

      return reply({
        ok: true,
        session: data
      });
    }

    return reply({
      ok: false,
      error: "Unknown scanner action."
    }, 400);

  } catch (error) {
    if (error instanceof ScannerAuthorizationError) {
      return reply({
        ok: false,
        error: error.message
      }, error.status);
    }

    return reply({
      ok: false,
      error: "Scanner session request failed."
    }, 500);
  }
}
