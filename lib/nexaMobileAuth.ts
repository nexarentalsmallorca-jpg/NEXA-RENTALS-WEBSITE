
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

type MobileAuthResult =
  | {
      ok: true;
      userId: string;
      email: string | null;
    }
  | {
      ok: false;
      response: NextResponse;
    };

function reject(
  message: string,
  status: number
): MobileAuthResult {
  return {
    ok: false,
    response: NextResponse.json(
      {
        ok: false,
        error: message,
      },
      {
        status,
        headers: {
          "Cache-Control": "private, no-store",
        },
      }
    ),
  };
}

export async function verifyNexaMobileOwner(
  request: NextRequest
): Promise<MobileAuthResult> {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL;

  const supabaseKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const ownerUserId =
    process.env.NEXA_MOBILE_OWNER_USER_ID?.trim();

  if (!supabaseUrl || !supabaseKey || !ownerUserId) {
    console.error(
      "[NEXA MOBILE] Missing server configuration."
    );

    return reject("Server configuration unavailable.", 503);
  }

  const authorization =
    request.headers.get("authorization");

  if (!authorization) {
    return reject("Authentication required.", 401);
  }

  const match = authorization.match(
    /^Bearer\s+(\S+)$/i
  );

  if (!match) {
    return reject("Invalid authorization header.", 401);
  }

  const accessToken = match[1];

  try {
    const supabase = createClient(
      supabaseUrl,
      supabaseKey,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      }
    );

    const {
      data: { user },
      error,
    } = await supabase.auth.getUser(accessToken);

    if (error || !user) {
      return reject(
        "Invalid or expired session.",
        401
      );
    }

    if (user.id !== ownerUserId) {
      return reject(
        "Owner access required.",
        403
      );
    }

    if (!user.email_confirmed_at) {
      return reject(
        "Account verification required.",
        403
      );
    }

    return {
      ok: true,
      userId: user.id,
      email: user.email ?? null,
    };
  } catch {
    console.error(
      "[NEXA MOBILE] Authentication verification failed."
    );

    return reject(
      "Authentication service unavailable.",
      503
    );
  }
}
