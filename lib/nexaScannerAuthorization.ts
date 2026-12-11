
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { verifyDeviceToken } from "@/lib/nexaDeviceToken";

export class ScannerAuthorizationError extends Error {
  constructor(
    message: string,
    public status = 403
  ) {
    super(message);
  }
}

export async function requireApprovedDevice(
  request: NextRequest,
  role: "scanner" | "workstation"
) {
  const authorization =
    request.headers.get("authorization") || "";

  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";

  const identity = verifyDeviceToken(token, role);

  if (!identity) {
    throw new ScannerAuthorizationError(
      "Device authentication required.", 401
    );
  }

  const table = role === "scanner"
    ? "nexa_scanners"
    : "nexa_workstations";

  const { data: device, error } = await supabaseAdmin
    .from(table)
    .select("*")
    .eq("id", identity.id)
    .eq("status", "approved")
    .maybeSingle();

  if (error || !device) {
    throw new ScannerAuthorizationError(
      "Device is not approved."
    );
  }

  return device;
}

export async function requireScannerEmployee(
  request: NextRequest,
  workstationId: string
) {
  const token =
    request.headers.get("x-nexa-employee-session") || "";

  if (!token || token.length > 1024) {
    throw new ScannerAuthorizationError(
      "Employee login required.", 401
    );
  }

  const tokenHash = createHash("sha256")
    .update(token)
    .digest("hex");

  const { data: session, error } = await supabaseAdmin
    .from("nexa_employee_sessions")
    .select("*")
    .eq("token_hash", tokenHash)
    .eq("workstation_id", workstationId)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();

  if (error || !session) {
    throw new ScannerAuthorizationError(
      "Employee session expired.", 401
    );
  }

  const { data: employee } = await supabaseAdmin
    .from("nexa_employees")
    .select("id,status,session_version")
    .eq("id", session.employee_id)
    .eq("status", "active")
    .maybeSingle();

  if (
    !employee ||
    employee.session_version !== session.session_version
  ) {
    throw new ScannerAuthorizationError(
      "Employee access revoked."
    );
  }

  return session;
}

export async function requireActiveScanSession(
  sessionId: string,
  scannerId: string
) {
  const { data: session, error } = await supabaseAdmin
    .from("nexa_scan_sessions")
    .select("*")
    .eq("id", sessionId)
    .eq("scanner_id", scannerId)
    .gt("expires_at", new Date().toISOString())
    .in("status", [
      "waiting",
      "scanning_front",
      "front_captured",
      "scanning_back",
      "back_captured",
      "processing"
    ])
    .maybeSingle();

  if (error || !session) {
    throw new ScannerAuthorizationError(
      "Scanning session unavailable."
    );
  }

  const { data: employeeSession } = await supabaseAdmin
    .from("nexa_employee_sessions")
    .select("*")
    .eq("id", session.employee_session_id)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();

  if (!employeeSession) {
    throw new ScannerAuthorizationError(
      "Employee session unavailable."
    );
  }

  const { data: employee } = await supabaseAdmin
    .from("nexa_employees")
    .select("id,status,session_version")
    .eq("id", employeeSession.employee_id)
    .eq("status", "active")
    .maybeSingle();

  const { data: scanner } = await supabaseAdmin
    .from("nexa_scanners")
    .select("id,workstation_id,status")
    .eq("id", scannerId)
    .eq("status", "approved")
    .maybeSingle();

  const { data: workstation } = await supabaseAdmin
    .from("nexa_workstations")
    .select("id,status")
    .eq("id", employeeSession.workstation_id)
    .eq("status", "approved")
    .maybeSingle();

  if (
    !employee ||
    employee.session_version !== employeeSession.session_version ||
    !scanner ||
    !workstation ||
    scanner.workstation_id !== workstation.id
  ) {
    throw new ScannerAuthorizationError(
      "Scanning authorization revoked."
    );
  }

  return session;
}
