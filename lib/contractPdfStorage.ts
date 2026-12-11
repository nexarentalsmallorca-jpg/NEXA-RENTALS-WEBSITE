
import { supabaseAdmin } from "@/lib/supabaseAdmin";

const BUCKET = "booking-documents";

function sanitizeStorageFileName(name: string) {
  return String(name || "contract.pdf")
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 180);
}

function clean(value: unknown): string {
  return typeof value === "string"
    ? value.trim()
    : "";
}

export type PersistedContractPdf = {
  ok: boolean;
  path?: string;
  name?: string;
  signedUrl?: string | null;
  error?: string;
};

export async function persistContractPdfToSupabaseStorage({
  bookingKey,
  fileName,
  pdfBuffer,
}: {
  bookingKey: string;
  fileName: string;
  pdfBuffer: Buffer;
}): Promise<PersistedContractPdf> {
  const bookingId = clean(bookingKey);

  if (
    !bookingId ||
    !/^[a-zA-Z0-9_-]+$/.test(bookingId)
  ) {
    return {
      ok: false,
      error: "Invalid booking key.",
    };
  }

  if (!pdfBuffer?.length) {
    return {
      ok: false,
      error: "Empty PDF buffer.",
    };
  }

  const safeName =
    sanitizeStorageFileName(fileName);

  const finalName = safeName
    .toLowerCase()
    .endsWith(".pdf")
      ? safeName
      : `${safeName}.pdf`;

  const path =
    `${bookingId}/contract-${Date.now()}-${finalName}`;

  const { error: uploadError } =
    await supabaseAdmin.storage
      .from(BUCKET)
      .upload(path, pdfBuffer, {
        contentType: "application/pdf",
        upsert: false,
      });

  if (uploadError) {
    console.error(
      "NEXA contract storage upload failed."
    );

    return {
      ok: false,
      error: "Contract PDF upload failed.",
    };
  }

  const {
    data: signedData,
    error: signedError,
  } = await supabaseAdmin.storage
    .from(BUCKET)
    .createSignedUrl(path, 60 * 60);

  if (signedError) {
    console.warn(
      "Contract saved but download link unavailable."
    );
  }

  return {
    ok: true,
    path,
    name: finalName,
    signedUrl: signedData?.signedUrl || null,
  };
}

type DriveMetadata = {
  uploaded?: boolean;
  fileId?: string | null;
  webViewLink?: string | null;
  folderWebViewLink?: string | null;
  folderId?: string | null;
  customerFolderId?: string | null;
  customerFolderWebViewLink?: string | null;
  fileName?: string | null;
};

export async function tryUpdateBookingContractMetadata({
  bookingKey,
  contractNumber,
  storage,
  drive,
  fileName,
}: {
  bookingKey: string;
  contractNumber?: string;
  storage: PersistedContractPdf;
  drive: DriveMetadata;
  fileName: string;
}) {
  const key = clean(bookingKey);
  const contract = clean(contractNumber);

  const payload: Record<string, string> = {};

  if (storage.ok && storage.path) {
    payload.contract_pdf_path = storage.path;

    payload.contract_pdf_name =
      clean(storage.name) || fileName;
  }

  if (drive?.uploaded) {
    const fileId = clean(drive.fileId);

    const fileLink =
      clean(drive.webViewLink);

    const folderId =
      clean(drive.customerFolderId) ||
      clean(drive.folderId);

    const folderLink =
      clean(drive.customerFolderWebViewLink) ||
      clean(drive.folderWebViewLink);

    if (fileId) {
      payload.google_drive_file_id = fileId;
    }

    if (fileLink) {
      payload.google_drive_file_link = fileLink;
    }

    if (folderId) {
      payload.google_drive_folder_id = folderId;
    }

    if (folderLink) {
      payload.google_drive_folder_link = folderLink;
    } else if (folderId) {
      payload.google_drive_folder_link =
        `https://drive.google.com/drive/folders/${folderId}`;
    }

    if (!payload.contract_pdf_name) {
      payload.contract_pdf_name =
        clean(drive.fileName) || fileName;
    }
  }

  if (Object.keys(payload).length === 0) {
    return {
      ok: false,
      reason: "No successfully stored documents.",
    };
  }

  const filters: Array<{
    column: string;
    value: string;
  }> = [];

  if (key) {
    filters.push({
      column: "stripe_payment_intent_id",
      value: key,
    });
  }

  if (contract || key) {
    filters.push({
      column: "contract_number",
      value: contract || key,
    });
  }

  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (isUuid.test(key)) {
    filters.push({
      column: "id",
      value: key,
    });
  }

  const matchingIds = new Set<string>();

  for (const filter of filters) {
    const { data, error } = await supabaseAdmin
      .from("bookings")
      .select("id")
      .eq(filter.column, filter.value)
      .limit(2);

    if (error) {
      console.error(
        "NEXA booking lookup failed.",
        error.code
      );

      return {
        ok: false,
        reason: "Booking lookup failed.",
      };
    }

    for (const row of data ?? []) {
      if (row.id) {
        matchingIds.add(String(row.id));
      }
    }
  }

  if (matchingIds.size !== 1) {
    console.warn(
      "NEXA document linking requires a unique booking."
    );

    return {
      ok: false,
      reason:
        matchingIds.size === 0
          ? "Booking not found."
          : "Multiple matching bookings.",
    };
  }

  const bookingId =
    Array.from(matchingIds)[0];

  const { data, error } = await supabaseAdmin
    .from("bookings")
    .update(payload)
    .eq("id", bookingId)
    .select("id");

  if (error || data?.length !== 1) {
    console.error(
      "NEXA document metadata update failed.",
      error?.code
    );

    return {
      ok: false,
      reason: "Document metadata update failed.",
    };
  }

  return {
    ok: true,
    updated: 1,
  };
}
