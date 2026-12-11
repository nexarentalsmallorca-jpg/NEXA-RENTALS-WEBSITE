
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  requireApprovedDevice,
  requireScannerEmployee,
  requireActiveScanSession,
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
    const body = await request.json();
    const now = new Date().toISOString();

    // Android scanner polls for authorized commands.
    if (body.action === "poll") {
      const scanner = await requireApprovedDevice(
        request, "scanner"
      );

      const { data: session, error } = await supabaseAdmin
        .from("nexa_scan_sessions")
        .select("*")
        .eq("scanner_id", scanner.id)
        .gt("expires_at", now)
        .in("status", [
          "waiting",
          "scanning_front",
          "front_captured",
          "scanning_back",
          "back_captured",
          "processing"
        ])
        .maybeSingle();

      if (error) {
        return reply({ ok: false }, 503);
      }

      if (!session) {
        return reply({
          ok: true,
          command: "standby",
          sessionId: null
        });
      }

      await requireActiveScanSession(
        session.id, scanner.id
      );

      const desktopSeen = Date.parse(
        session.desktop_last_seen_at || ""
      );

      if (
        !Number.isFinite(desktopSeen) ||
        Date.now() - desktopSeen > 15000
      ) {
        return reply({
          ok: true,
          command: "standby",
          sessionId: null
        });
      }

      const { error: heartbeatError } =
        await supabaseAdmin
          .from("nexa_scan_sessions")
          .update({
            scanner_last_seen_at: now
          })
          .eq("id", session.id);

      if (heartbeatError) {
        return reply({ ok: false }, 503);
      }

      return reply({
        ok: true,
        sessionId: session.id,
        status: session.status,
        command: session.camera_command,
        version: session.command_version,
        expiresAt: session.expires_at
      });
    }

    // Scanner confirms that all photographs are uploaded.
    if (body.action === "capture_complete") {
      const scanner = await requireApprovedDevice(
        request, "scanner"
      );

      const session = await requireActiveScanSession(
        body.sessionId, scanner.id
      );

      const front = session.status === "scanning_front";
      const back = session.status === "scanning_back";

      if (!front && !back) {
        return reply({ ok: false }, 409);
      }

      if (
        Date.now() -
          Date.parse(session.desktop_last_seen_at || "") > 15000 ||
        !session.desktop_last_seen_at
      ) {
        return reply({
          ok: false,
          error: "Desktop disconnected."
        }, 409);
      }

      const bucket =
        process.env.NEXA_DOCUMENT_TEMP_BUCKET?.trim() ||
        "nexa-customer-documents-temp";

      const { data: files, error: listError } =
        await supabaseAdmin.storage
          .from(bucket)
          .list(`scanner-sessions/${session.id}`, {
            limit: 20
          });

      if (listError || !files) {
        return reply({ ok: false }, 503);
      }

      const names = new Set(
        files.map((file) => file.name)
      );

      const required = front
        ? [
            "licence-front.jpg",
            "identity-front.jpg",
            "original-front.jpg"
          ]
        : [
            "licence-back.jpg",
            "identity-back.jpg",
            "original-back.jpg"
          ];

      if (!required.every((name) => names.has(name))) {
        return reply({
          ok: false,
          error: "Some document photographs are missing."
        }, 409);
      }

      const nextStatus = front
        ? "front_captured"
        : "back_captured";

      const { data: updated, error } =
        await supabaseAdmin
          .from("nexa_scan_sessions")
          .update({
            status: nextStatus,
            camera_command: "standby",
            command_version:
              session.command_version + 1,
            scanner_last_seen_at: now,
            updated_at: now
          })
          .eq("id", session.id)
          .eq("status", session.status)
          .eq(
            "command_version",
            session.command_version
          )
          .gt("expires_at", now)
          .select("id,status")
          .maybeSingle();

      if (error || !updated) {
        return reply({ ok: false }, 409);
      }

      return reply({
        ok: true,
        status: nextStatus,
        command: "standby"
      });
    }

    // Desktop commands require employee and device auth.
    const workstation = await requireApprovedDevice(
      request, "workstation"
    );

    const employeeSession = await requireScannerEmployee(
      request, workstation.id
    );

    const { data: session, error } = await supabaseAdmin
      .from("nexa_scan_sessions")
      .select("*")
      .eq("id", body.sessionId)
      .eq("employee_session_id", employeeSession.id)
      .gt("expires_at", now)
      .maybeSingle();

    if (error || !session) {
      return reply({
        ok: false,
        error: "Scanning session unavailable."
      }, 404);
    }

    if (body.action === "status") {
      if (![
        "completed",
        "cancelled",
        "expired",
        "failed"
      ].includes(session.status)) {
        await requireActiveScanSession(
          session.id,
          session.scanner_id
        );

        await supabaseAdmin
          .from("nexa_scan_sessions")
          .update({
            desktop_last_seen_at: now
          })
          .eq("id", session.id);
      }

      const scannerSeen = Date.parse(
        session.scanner_last_seen_at || ""
      );

      return reply({
        ok: true,
        status: session.status,
        scannerConnected:
          Number.isFinite(scannerSeen) &&
          Date.now() - scannerSeen < 10000,
        command: session.camera_command,
        bundle: session.status === "completed"
          ? session.document_bundle
          : null
      });
    }

    await requireActiveScanSession(
      session.id,
      session.scanner_id
    );

    if (body.action === "command") {
      const command = body.command;

      let nextStatus = session.status;

      switch (command) {
        case "scan_front":
          if (session.status !== "waiting") {
            return reply({ ok: false }, 409);
          }
          nextStatus = "scanning_front";
          break;

        case "scan_back":
          if (session.status !== "front_captured") {
            return reply({ ok: false }, 409);
          }
          nextStatus = "scanning_back";
          break;

        case "capture":
        case "focus":
          if (![
            "scanning_front",
            "scanning_back"
          ].includes(session.status)) {
            return reply({ ok: false }, 409);
          }
          break;

        case "standby":
          break;

        default:
          return reply({
            ok: false,
            error: "Invalid camera command."
          }, 400);
      }

      const { data: updated, error: updateError } =
        await supabaseAdmin
          .from("nexa_scan_sessions")
          .update({
            camera_command: command,
            command_version:
              session.command_version + 1,
            status: nextStatus,
            desktop_last_seen_at: now,
            updated_at: now
          })
          .eq("id", session.id)
          .eq("status", session.status)
          .eq(
            "command_version",
            session.command_version
          )
          .select("id,status,command_version")
          .maybeSingle();

      if (updateError || !updated) {
        return reply({
          ok: false,
          error: "Camera state changed. Retry."
        }, 409);
      }

      return reply({
        ok: true,
        session: updated
      });
    }

    return reply({
      ok: false,
      error: "Unknown action."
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
      error: "Camera control request failed."
    }, 500);
  }
}
