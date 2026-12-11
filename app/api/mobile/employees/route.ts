
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { verifyNexaMobileOwner } from "../../../../lib/nexaMobileAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "private, no-store, max-age=0",
};

const employeeFields =
  "id,nickname,username,role,status,last_login_at,suspended_at,terminated_at,created_at,updated_at" as const;

function fail(error: string, status = 400) {
  return NextResponse.json(
    { ok: false, error },
    { status, headers }
  );
}

function success(data: Record<string, unknown>) {
  return NextResponse.json(
    { ok: true, ...data },
    { headers }
  );
}

function database() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error("Missing database configuration");
  }

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value
    )
  );
}

function validPassword(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    value.length >= 12 &&
    Buffer.byteLength(value, "utf8") <= 72 &&
    value.trim().length > 0
  );
}

function nicknameValue(value: unknown) {
  if (typeof value !== "string") return "";

  const nickname = value.trim();

  if (
    nickname.length < 1 ||
    nickname.length > 80 ||
    /[\x00-\x1f\x7f]/.test(nickname)
  ) {
    return "";
  }

  return nickname;
}

function usernameValue(value: unknown) {
  if (typeof value !== "string") return "";

  const username = value.trim().toLowerCase();

  return /^[a-z0-9][a-z0-9._-]{2,39}$/.test(
    username
  )
    ? username
    : "";
}

export async function GET(request: NextRequest) {
  const auth = await verifyNexaMobileOwner(request);

  if (!auth.ok) return auth.response;

  try {
    const db = database();
    const id = request.nextUrl.searchParams.get("id");

    if (id !== null) {
      if (!validId(id)) {
        return fail("Invalid employee identifier.");
      }

      const { data: employee, error } = await db
        .from("nexa_employees")
        .select(employeeFields)
        .eq("id", id)
        .maybeSingle();

      if (error) {
        return fail("Unable to load employee.", 500);
      }

      if (!employee) {
        return fail("Employee not found.", 404);
      }

      const { data: activity, error: activityError } =
        await db
          .from("nexa_employee_activity")
          .select(
            "id,action_type,entity_type,entity_id,description,created_at"
          )
          .eq("employee_id", id)
          .order("created_at", { ascending: false })
          .limit(100);

      if (activityError) {
        return fail("Unable to load activity.", 500);
      }

      return success({
        employee,
        activity: activity ?? [],
        activityLimit: 100,
      });
    }

    const employees = [];

    for (let offset = 0; ; offset += 500) {
      const { data, error } = await db
        .from("nexa_employees")
        .select(employeeFields)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + 499);

      if (error) {
        return fail("Unable to load employees.", 500);
      }

      employees.push(...(data ?? []));

      if ((data ?? []).length < 500) break;
    }

    return success({
      employees,
      summary: {
        total: employees.length,
        active: employees.filter(
          (e) => e.status === "active"
        ).length,
        suspended: employees.filter(
          (e) => e.status === "suspended"
        ).length,
        terminated: employees.filter(
          (e) => e.status === "terminated"
        ).length,
      },
    });
  } catch {
    return fail("Unable to load employees.", 500);
  }
}

export async function POST(request: NextRequest) {
  const auth = await verifyNexaMobileOwner(request);

  if (!auth.ok) return auth.response;

  try {
    const raw = await request.text();

    if (Buffer.byteLength(raw, "utf8") > 8192) {
      return fail("Request is too large.", 413);
    }

    let body;

    try {
      body = JSON.parse(raw);
    } catch {
      return fail("Invalid request.");
    }

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return fail("Invalid request.");
    }

    const action = body.action;

    const actions = [
      "create",
      "edit",
      "suspend",
      "reactivate",
      "terminate",
      "reset_password",
      "revoke_sessions",
    ];

    if (!actions.includes(action)) {
      return fail("Invalid employee action.");
    }

    const db = database();

    // CREATE EMPLOYEE
    if (action === "create") {
      const nickname = nicknameValue(body.nickname);
      const username = usernameValue(body.username);
      const password = body.password;

      if (!nickname) {
        return fail("Enter a valid employee nickname.");
      }

      if (!username) {
        return fail(
          "Username must contain 3-40 letters, numbers, dots, underscores or hyphens."
        );
      }

      if (!validPassword(password)) {
        return fail(
          "Use a password of at least 12 characters and no more than 72 UTF-8 bytes."
        );
      }

      const { data: existing, error: lookupError } =
        await db
          .from("nexa_employees")
          .select("id")
          .eq("username", username)
          .maybeSingle();

      if (lookupError) {
        return fail("Unable to check username.", 500);
      }

      if (existing) {
        return fail("Username is already in use.", 409);
      }

      // Internal identifier, not a real employee mailbox.
      // Employees will sign in using their username.
      const internalEmail =
        `staff-${randomUUID()}@nexa.invalid`;

      const { data: created, error: authError } =
        await db.auth.admin.createUser({
          email: internalEmail,
          password,
          email_confirm: true,
          app_metadata: {
            nexa_account_type: "employee",
          },
        });

      if (authError || !created.user) {
        return fail(
          "Unable to create employee authentication account.",
          500
        );
      }

      const { data: employee, error: insertError } =
        await db
          .from("nexa_employees")
          .insert({
            auth_user_id: created.user.id,
            nickname,
            username,
            role: "employee",
            status: "active",
            session_version: 1,
          })
          .select(employeeFields)
          .single();

      if (insertError || !employee) {
        // Check before deleting an authentication account:
        // the database insert might have succeeded even
        // if its response was interrupted.
        const {
          data: linked,
          error: checkError,
        } = await db
          .from("nexa_employees")
          .select("id")
          .eq("auth_user_id", created.user.id)
          .maybeSingle();

        if (!checkError && !linked) {
          const { error: cleanupError } =
            await db.auth.admin.deleteUser(
              created.user.id
            );

          if (cleanupError) {
            console.error(
              "[NEXA EMPLOYEES] Auth cleanup failed"
            );
          }
        } else {
          console.error(
            "[NEXA EMPLOYEES] Account requires reconciliation"
          );
        }

        return fail(
          "Employee creation could not be confirmed. Refresh the employee list before retrying.",
          409
        );
      }

      return success({
        employee,
        message: "Employee account created.",
      });
    }

    // EXISTING EMPLOYEE
    const id = body.id;

    if (!validId(id)) {
      return fail("Invalid employee identifier.");
    }

    const { data: employee, error: readError } =
      await db
        .from("nexa_employees")
        .select(
          "id,auth_user_id,status,session_version,updated_at"
        )
        .eq("id", id)
        .maybeSingle();

    if (readError) {
      return fail("Unable to load employee.", 500);
    }

    if (!employee) {
      return fail("Employee not found.", 404);
    }

    const ownerId =
      process.env.NEXA_MOBILE_OWNER_USER_ID?.trim();

    // Never allow employee management to modify the owner.
    if (
      !ownerId ||
      employee.auth_user_id === ownerId
    ) {
      return fail("Protected account.", 403);
    }

    if (employee.status === "terminated") {
      return fail(
        "Terminated employee accounts cannot be modified.",
        409
      );
    }

    const now = new Date().toISOString();

    const update: Record<string, unknown> = {
      updated_at: now,
    };

    let message = "Employee updated.";

    switch (action) {
      case "edit": {
        const nickname = nicknameValue(body.nickname);

        if (!nickname) {
          return fail("Enter a valid nickname.");
        }

        update.nickname = nickname;
        break;
      }

      case "suspend": {
        update.status = "suspended";
        update.suspended_at = now;
        update.session_version =
          employee.session_version + 1;

        message = "Employee suspended.";
        break;
      }

      case "reactivate": {
        if (employee.status !== "suspended") {
          return fail("Employee is not suspended.", 409);
        }

        update.status = "active";
        update.suspended_at = null;
        update.session_version =
          employee.session_version + 1;

        message = "Employee reactivated.";
        break;
      }

      case "terminate": {
        if (body.confirm !== true) {
          return fail(
            "Termination requires confirmation."
          );
        }

        update.status = "terminated";
        update.terminated_at = now;
        update.session_version =
          employee.session_version + 1;

        message = "Employee access terminated.";
        break;
      }

      case "revoke_sessions": {
        update.session_version =
          employee.session_version + 1;

        message = "Employee session version invalidated.";
        break;
      }

      case "reset_password": {
        if (!validPassword(body.password)) {
          return fail(
            "Use a password of at least 12 characters and no more than 72 UTF-8 bytes."
          );
        }

        update.session_version =
          employee.session_version + 1;

        message = "Employee password updated.";
        break;
      }
    }

    // Optimistic concurrency protection.
    // Avoid overwriting changes from another request.
    const { data: updated, error: updateError } =
      await db
        .from("nexa_employees")
        .update(update)
        .eq("id", id)
        .eq(
          "session_version",
          employee.session_version
        )
        .eq("updated_at", employee.updated_at)
        .neq("status", "terminated")
        .select(employeeFields)
        .maybeSingle();

    if (updateError) {
      return fail("Unable to update employee.", 500);
    }

    if (!updated) {
      return fail(
        "Employee changed. Refresh and try again.",
        409
      );
    }

    if (action === "reset_password") {
      const { error: passwordError } =
        await db.auth.admin.updateUserById(
          employee.auth_user_id,
          { password: body.password }
        );

      if (passwordError) {
        return fail(
          "Session version updated, but password reset failed. Please retry.",
          500
        );
      }
    }

    return success({
      employee: updated,
      message,
    });
  } catch {
    return fail(
      "Unable to complete employee management request.",
      500
    );
  }
}

