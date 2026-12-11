import { createDeviceToken } from "@/lib/nexaDeviceToken";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  createPublicKey,
  randomBytes,
  verify,
} from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(
  data: Record<string, unknown>,
  status = 200
) {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
    },
  });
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
    },
  });
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();

    if (Buffer.byteLength(raw, "utf8") > 4096) {
      return reply({ ok: false }, 413);
    }

    let body;

    try {
      body = JSON.parse(raw);
    } catch {
      return reply({ ok: false }, 400);
    }

    if (
      !body ||
      typeof body.publicKey !== "string" ||
      body.publicKey.length > 512 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(body.publicKey)
    ) {
      return reply({ ok: false }, 400);
    }

    const db = database();

    const { data: workstation, error } = await db
      .from("nexa_workstations")
      .select("id,public_key,status")
      .eq("public_key", body.publicKey)
      .maybeSingle();

    if (error) {
      return reply({ ok: false }, 503);
    }

    if (!workstation || workstation.status === "revoked") {
      return reply({ ok: false }, 403);
    }

    if (body.action === "challenge") {
      const challenge =
        "NEXA-WORKSTATION-PROOF-V1:" +
        randomBytes(32).toString("hex");

      const expiresAt = new Date(
        Date.now() + 60_000
      ).toISOString();

      const { error: saveError } = await db
        .from("nexa_workstation_challenges")
        .upsert(
          {
            workstation_id: workstation.id,
            challenge,
            expires_at: expiresAt,
            used_at: null,
            created_at: new Date().toISOString(),
          },
          { onConflict: "workstation_id" }
        );

      if (saveError) {
        return reply({ ok: false }, 503);
      }

      return reply({
        ok: true,
        challenge,
        expiresAt,
      });
    }

    if (body.action === "verify") {
      if (
        typeof body.challenge !== "string" ||
        typeof body.signature !== "string" ||
        body.challenge.length > 100 ||
        body.signature.length > 128 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(body.signature)
      ) {
        return reply({ ok: false }, 400);
      }

      const { data: challenge } = await db
        .from("nexa_workstation_challenges")
        .select("*")
        .eq("workstation_id", workstation.id)
        .eq("challenge", body.challenge)
        .is("used_at", null)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();

      if (!challenge) {
        return reply({ ok: false }, 403);
      }

      const publicKey = createPublicKey({
        key: Buffer.from(workstation.public_key, "base64"),
        format: "der",
        type: "spki",
      });

      if (
        publicKey.asymmetricKeyType !== "ec" ||
        publicKey.asymmetricKeyDetails?.namedCurve !==
          "prime256v1"
      ) {
        return reply({ ok: false }, 403);
      }

      const valid = verify(
        "sha256",
        Buffer.from(body.challenge, "utf8"),
        publicKey,
        Buffer.from(body.signature, "base64")
      );

      if (!valid) {
        return reply({ ok: false }, 403);
      }

      const now = new Date().toISOString();

      const { data: consumed, error: consumeError } =
        await db
          .from("nexa_workstation_challenges")
          .update({ used_at: now })
          .eq("id", challenge.id)
          .eq("challenge", body.challenge)
          .is("used_at", null)
          .gt("expires_at", now)
          .select("id")
          .maybeSingle();

      if (consumeError || !consumed) {
        return reply({ ok: false }, 403);
      }

      const { data: updated, error: updateError } =
        await db
          .from("nexa_workstations")
          .update({ last_seen_at: now })
          .eq("id", workstation.id)
          .in("status", ["pending", "approved"])
          .select("id,status")
          .maybeSingle();

      if (updateError || !updated) {
        return reply({ ok: false }, 403);
      }

      return reply({
  ok: true,
  identityVerified: true,
  workstationId: updated.id,
  status: updated.status,
  deviceToken:
    updated.status === "approved"
      ? createDeviceToken(updated.id, "workstation")
      : null,
});
    }

    return reply({ ok: false }, 400);

  } catch {
    return reply(
      { ok: false, error: "Workstation authentication failed" },
      500
    );
  }
}

