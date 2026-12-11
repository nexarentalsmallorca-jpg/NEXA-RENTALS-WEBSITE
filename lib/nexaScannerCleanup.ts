
import { supabaseAdmin } from "@/lib/supabaseAdmin";

const BUCKET =
  process.env.NEXA_DOCUMENT_TEMP_BUCKET?.trim() ||
  "nexa-customer-documents-temp";

export async function cleanupScannerPreview(
  sessionId: string
) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(sessionId)
  ) {
    throw new Error("Invalid scanner session.");
  }

  const { error } = await supabaseAdmin.storage
    .from(BUCKET)
    .remove([
      `scanner-previews/${sessionId}/latest.jpg`
    ]);

  return { ok: !error };
}
