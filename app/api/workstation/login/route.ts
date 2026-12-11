
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { randomBytes, createHash } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  requireApprovedDevice,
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

    const body = await request.json();

    const username =
      typeof body.username === "string"
        ? body.username.trim().toLowerCase()
        : "";

    const password =
      typeof body.password === "string"
        ? body.password
        : "";

    if (
      !username ||
     username.length > 254 ||
      !password ||
      Buffer.byteLength(password, "utf8") > 72
    ) {
      return reply({
        ok: false,
        error: "Invalid username or password."
      }, 401);
    }

    // Owner login using the existing mobile account.
    if (username.includes("@")) {
      const ownerId =
        process.env.NEXA_MOBILE_OWNER_USER_ID?.trim();

      const url =
        process.env.NEXT_PUBLIC_SUPABASE_URL ||
        process.env.SUPABASE_URL;

      const key =
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

      if (!ownerId || !url || !key) {
        return reply({
          ok: false,
          error: "Owner authentication unavailable."
        }, 503);
      }

      const auth = createClient(url, key, {
        auth: {
          persistSession: false,
          autoRefreshToken: false
        }
      });

      const { data: login, error: loginError } =
        await auth.auth.signInWithPassword({
          email: username,
          password
        });

      const authorized =
        !loginError &&
        login.user?.id === ownerId &&
        Boolean(login.user?.email_confirmed_at);

      if (login.session) {
        await auth.auth.signOut({ scope: "local" });
      }

      if (!authorized) {
        return reply({
          ok: false,
          error: "Invalid owner credentials."
        }, 401);
      }

      const employeeToken =
        randomBytes(48).toString("base64url");

      const tokenHash = createHash("sha256")
        .update(employeeToken)
        .digest("hex");

      const expiresAt = new Date(
        Date.now() + 12 * 60 * 60 * 1000
      ).toISOString();

      const { error: sessionError } =
        await supabaseAdmin
          .from("nexa_employee_sessions")
          .insert({
            employee_id: null,
            owner_user_id: ownerId,
            workstation_id: workstation.id,
            token_hash: tokenHash,
            session_version: 1,
            expires_at: expiresAt,
            last_seen_at: new Date().toISOString()
          });

      if (sessionError) {
        return reply({
          ok: false,
          error: "Could not create owner session."
        }, 503);
      }

      return reply({
        ok: true,
        role: "owner",
        employeeToken,
        expiresAt,
        employee: {
          id: ownerId,
          nickname: "Owner",
          username,
          role: "owner"
        }
      });
    }

    const { data: employee } = await supabaseAdmin
      .from("nexa_employees")
      .select(
        "id,auth_user_id,nickname,username,status,session_version"
      )
      .eq("username", username)
      .eq("status", "active")
      .maybeSingle();

    if (!employee) {
      return reply({
        ok: false,
        error: "Invalid username or password."
      }, 401);
    }

    const { data: authUser, error: userError } =
      await supabaseAdmin.auth.admin.getUserById(
        employee.auth_user_id
      );

    if (
      userError ||
      !authUser.user?.email ||
      authUser.user.app_metadata?.nexa_account_type
        !== "employee"
    ) {
      return reply({
        ok: false,
        error: "Invalid username or password."
      }, 401);
    }

    const url =
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.SUPABASE_URL;

    const publicKey =
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!url || !publicKey) {
      return reply({
        ok: false,
        error: "Authentication unavailable."
      }, 503);
    }

    const auth = createClient(url, publicKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });

    const { data: login, error: loginError } =
      await auth.auth.signInWithPassword({
        email: authUser.user.email,
        password
      });

    if (
      loginError ||
      login.user?.id !== employee.auth_user_id
    ) {
      return reply({
        ok: false,
        error: "Invalid username or password."
      }, 401);
    }

    await auth.auth.signOut({ scope: "local" });

    const { data: currentEmployee } =
      await supabaseAdmin
        .from("nexa_employees")
        .select("id,status,session_version")
        .eq("id", employee.id)
        .eq("status", "active")
        .eq(
          "session_version",
          employee.session_version
        )
        .maybeSingle();

    if (!currentEmployee) {
      return reply({
        ok: false,
        error: "Employee access unavailable."
      }, 403);
    }

    const employeeToken =
      randomBytes(48).toString("base64url");

    const tokenHash = createHash("sha256")
      .update(employeeToken)
      .digest("hex");

    const now = new Date().toISOString();

    const expiresAt = new Date(
      Date.now() + 12 * 60 * 60 * 1000
    ).toISOString();

    const { data: session, error: sessionError } =
      await supabaseAdmin
        .from("nexa_employee_sessions")
        .insert({
          employee_id: employee.id,
          workstation_id: workstation.id,
          token_hash: tokenHash,
          session_version: employee.session_version,
          expires_at: expiresAt,
          last_seen_at: now
        })
        .select("id,expires_at")
        .single();

    if (sessionError || !session) {
      return reply({
        ok: false,
        error: "Could not create employee session."
      }, 503);
    }

    await supabaseAdmin
      .from("nexa_employees")
      .update({
        last_login_at: now
      })
      .eq("id", employee.id);

    return reply({
      ok: true,
      employeeToken,
      expiresAt,
      employee: {
        id: employee.id,
        nickname: employee.nickname,
        username: employee.username
      }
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
      error: "Employee authentication failed."
    }, 500);
  }
}
