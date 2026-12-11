
import {
  createHmac,
  timingSafeEqual,
  randomUUID
} from "node:crypto";

type DeviceRole = "scanner" | "workstation";

type DevicePayload = {
  id: string;
  role: DeviceRole;
  exp: number;
  nonce: string;
};

function secret() {
  const value = process.env.NEXA_DEVICE_TOKEN_SECRET;

  if (!value || value.length < 32) {
    throw new Error("Missing device token secret.");
  }

  return value;
}

function signature(payload: string) {
  return createHmac("sha256", secret())
    .update(payload)
    .digest("base64url");
}

export function createDeviceToken(
  id: string,
  role: DeviceRole
) {
  const payload: DevicePayload = {
    id,
    role,
    exp: Date.now() + 15 * 60 * 1000,
    nonce: randomUUID()
  };

  const encoded = Buffer.from(
    JSON.stringify(payload)
  ).toString("base64url");

  return `${encoded}.${signature(encoded)}`;
}

export function verifyDeviceToken(
  token: string,
  expectedRole: DeviceRole
): DevicePayload | null {
  try {
    if (!token || token.length > 2048) return null;

    const parts = token.split(".");

    if (parts.length !== 2) return null;

    const [encoded, supplied] = parts;

    const expected = Buffer.from(signature(encoded));
    const received = Buffer.from(supplied);

    if (expected.length !== received.length) {
      return null;
    }

    if (!timingSafeEqual(expected, received)) {
      return null;
    }

    const payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as DevicePayload;

    if (
      payload.role !== expectedRole ||
      typeof payload.id !== "string" ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= Date.now()
    ) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}
