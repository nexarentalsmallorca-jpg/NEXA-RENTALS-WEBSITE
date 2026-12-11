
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

const BUCKET =
  process.env.NEXA_DOCUMENT_TEMP_BUCKET?.trim() ||
  "nexa-customer-documents-temp";

const MAX_PREVIEW_BYTES = 250 * 1024;

function reply(data: object, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store"
    }
  });
}

function isCameraActive(status: string) {
  return [
    "scanning_front",
    "scanning_back"
  ].includes(status);
}

// Android uploads the latest preview frame.
export async function POST(request: NextRequest) {
  try {
    const scanner = await requireApprovedDevice(
      request, "scanner"
    );

    const sessionId =
      request.headers.get("x-nexa-scan-session") || "";

    const session = await requireActiveScanSession(
      sessionId, scanner.id
    );

    const seen = Date.parse(
      session.desktop_last_seen_at || ""
    );

    if (
      !isCameraActive(session.status) ||
      session.camera_command === "standby" ||
      !Number.isFinite(seen) ||
      Date.now() - seen > 15000
    ) {
      return reply({
        ok: false,
        command: "standby"
      }, 409);
    }

    const size = Number(
      request.headers.get("content-length")
    );

    if (
      !Number.isSafeInteger(size) ||
      size < 4 ||
      size > MAX_PREVIEW_BYTES
    ) {
      return reply({ ok: false }, 413);
    }

    const frame = Buffer.from(
      await request.arrayBuffer()
    );

    if (
      frame.length !== size ||
      frame[0] !== 0xff ||
      frame[1] !== 0xd8
    ) {
      return reply({ ok: false }, 400);
    }

    const path =
      `scanner-previews/${session.id}/latest.jpg`;

    const { error } = await supabaseAdmin.storage
      .from(BUCKET)
      .upload(path, frame, {
        contentType: "image/jpeg",
        upsert: true,
        cacheControl: "0"
      });

    if (error) {
      return reply({
        ok: false,
        error: "Preview upload failed."
      }, 503);
    }

    return reply({ ok: true });

  } catch (error) {
    if (error instanceof ScannerAuthorizationError) {
      return reply({
        ok: false,
        error: error.message
      }, error.status);
    }

    return reply({ ok: false }, 500);
  }
}

// Electron retrieves the latest preview frame.
export async function GET(request: NextRequest) {
  try {
    const workstation = await requireApprovedDevice(
      request, "workstation"
    );

    const employee = await requireScannerEmployee(
      request, workstation.id
    );

    const sessionId =
      request.nextUrl.searchParams.get("sessionId") || "";

    const { data: session } = await supabaseAdmin
      .from("nexa_scan_sessions")
      .select("*")
      .eq("id", sessionId)
      .eq("employee_session_id", employee.id)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();

    if (
      !session ||
      !isCameraActive(session.status) ||
      session.camera_command === "standby"
    ) {
      return reply({ ok: false }, 404);
    }

    await requireActiveScanSession(
      session.id,
      session.scanner_id
    );

    const seen = Date.parse(
      session.scanner_last_seen_at || ""
    );

    if (
      !Number.isFinite(seen) ||
      Date.now() - seen > 10000
    ) {
      return reply({ ok: false }, 404);
    }

    const { data, error } = await supabaseAdmin.storage
      .from(BUCKET)
      .download(
        `scanner-previews/${session.id}/latest.jpg`
      );

    if (error || !data) {
      return reply({ ok: false }, 404);
    }

    return new NextResponse(
      await data.arrayBuffer(),
      {
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff"
        }
      }
    );

  } catch (error) {
    if (error instanceof ScannerAuthorizationError) {
      return reply({
        ok: false,
        error: error.message
      }, error.status);
    }

    return reply({ ok: false }, 500);
  }
}
