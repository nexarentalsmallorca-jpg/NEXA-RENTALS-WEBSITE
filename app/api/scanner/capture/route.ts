
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  requireApprovedDevice,
  requireActiveScanSession,
  ScannerAuthorizationError
} from "@/lib/nexaScannerAuthorization";
import {
  saveScannerDocument
} from "@/lib/nexaScannerDocuments";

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
    const scanner = await requireApprovedDevice(
      request, "scanner"
    );

    const sessionId =
      request.headers.get("x-nexa-scan-session") || "";

    const session = await requireActiveScanSession(
      sessionId, scanner.id
    );

    const front = session.status === "scanning_front";
    const back = session.status === "scanning_back";

    if (!front && !back) {
      return reply({
        ok: false,
        error: "Camera capture is not active."
      }, 409);
    }

    const desktopSeen = Date.parse(
      session.desktop_last_seen_at || ""
    );

    if (
      !Number.isFinite(desktopSeen) ||
      Date.now() - desktopSeen > 15000
    ) {
      return reply({
        ok: false,
        error: "Desktop disconnected."
      }, 409);
    }

    const name =
      request.headers.get("x-nexa-document-name");

    const permitted = front
      ? [
          "licence-front",
          "identity-front",
          "original-front",
          "passport"
        ]
      : [
          "licence-back",
          "identity-back",
          "original-back"
        ];

    if (!name || !permitted.includes(name)) {
      return reply({
        ok: false,
        error: "Invalid document for this scan."
      }, 400);
    }

    const size = Number(
      request.headers.get("content-length")
    );

    const maxBytes = 4 * 1024 * 1024;

    if (
      !Number.isSafeInteger(size) ||
      size < 4 ||
      size > maxBytes
    ) {
      return reply({
        ok: false,
        error: "Invalid image size."
      }, 413);
    }

    const buffer = Buffer.from(
      await request.arrayBuffer()
    );

    if (buffer.length !== size) {
      return reply({ ok: false }, 400);
    }

    await requireActiveScanSession(
      session.id, scanner.id
    );

    await saveScannerDocument(
      session.id,
      name as Parameters<typeof saveScannerDocument>[1],
      buffer
    );

    const now = new Date().toISOString();

    await supabaseAdmin
      .from("nexa_scan_sessions")
      .update({
        scanner_last_seen_at: now,
        updated_at: now
      })
      .eq("id", session.id);

    return reply({
      ok: true,
      document: name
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
      error: "Document capture upload failed."
    }, 500);
  }
}
