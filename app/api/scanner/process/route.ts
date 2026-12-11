
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  requireApprovedDevice,
  requireScannerEmployee,
  requireActiveScanSession,
  ScannerAuthorizationError
} from "@/lib/nexaScannerAuthorization";
import {
  processScannerDocuments
} from "@/lib/nexaScannerDocuments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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

    const employee = await requireScannerEmployee(
      request, workstation.id
    );

    const body = await request.json();

    const { data: session } = await supabaseAdmin
      .from("nexa_scan_sessions")
      .select("*")
      .eq("id", body.sessionId)
      .eq("employee_session_id", employee.id)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();

    if (!session) {
      return reply({ ok: false }, 404);
    }

    if (
      session.status === "completed" &&
      session.document_bundle
    ) {
      return reply({
        ok: true,
        bundle: session.document_bundle
      });
    }

    if (session.status !== "back_captured") {
      return reply({
        ok: false,
        error: "Document capture is incomplete."
      }, 409);
    }

    await requireActiveScanSession(
      session.id, session.scanner_id
    );

    const { data: claimed, error } =
      await supabaseAdmin
        .from("nexa_scan_sessions")
        .update({
          status: "processing",
          camera_command: "standby",
          updated_at: new Date().toISOString()
        })
        .eq("id", session.id)
        .eq("status", "back_captured")
        .select("id")
        .maybeSingle();

    if (error || !claimed) {
      return reply({ ok: false }, 409);
    }

    try {
      const bundle = await processScannerDocuments(
        session.id
      );

      await requireActiveScanSession(
        session.id, session.scanner_id
      );

      const { data: completed, error: finishError } =
        await supabaseAdmin
          .from("nexa_scan_sessions")
          .update({
            status: "completed",
            document_bundle: bundle,
            camera_command: "standby",
            updated_at: new Date().toISOString()
          })
          .eq("id", session.id)
          .eq("status", "processing")
          .select("id")
          .maybeSingle();

      if (finishError || !completed) {
        throw new Error("Session changed.");
      }

      return reply({
        ok: true,
        bundle
      });

    } catch {
      await supabaseAdmin
        .from("nexa_scan_sessions")
        .update({
          status: "back_captured",
          camera_command: "standby",
          updated_at: new Date().toISOString()
        })
        .eq("id", session.id)
        .eq("status", "processing");

      return reply({
        ok: false,
        error: "Analysis failed. Documents retained for retry."
      }, 500);
    }

  } catch (error) {
    if (error instanceof ScannerAuthorizationError) {
      return reply({
        ok: false,
        error: error.message
      }, error.status);
    }

    return reply({
      ok: false,
      error: "Document processing failed."
    }, 500);
  }
}
