
import { NextRequest, NextResponse } from "next/server";

import { supabaseAdmin } from "@/lib/supabaseAdmin";

import {
  verifyNexaMobileOwner,
} from "@/lib/nexaMobileAuth";

import {
  listNexaCustomerDocuments,
  readNexaCustomerDocument,
  findNexaHistoricalCustomerFolder,
} from "@/lib/googleDrive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BUCKET = "booking-documents";

const HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "Pragma": "no-cache",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

const MAX_RESPONSE_BYTES = 3 * 1024 * 1024;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DRIVE_ID_PATTERN =
  /^[a-zA-Z0-9_-]{10,200}$/;

const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "application/pdf",
]);

function jsonError(
  error: string,
  status: number
) {
  return NextResponse.json(
    {
      ok: false,
      error,
    },
    {
      status,
      headers: HEADERS,
    }
  );
}

function clean(value: unknown): string {
  return typeof value === "string"
    ? value.trim()
    : "";
}

function getFolderId(
  directId: unknown,
  folderLink: unknown
): string | null {
  const id = clean(directId);

  if (id) {
    return DRIVE_ID_PATTERN.test(id)
      ? id
      : null;
  }

  try {
    const url = new URL(clean(folderLink));

    if (
      url.protocol !== "https:" ||
      url.hostname !== "drive.google.com"
    ) {
      return null;
    }

    const match = url.pathname.match(
      /\/folders\/([a-zA-Z0-9_-]+)\/?$/
    );

    const folderId = match?.[1] || "";

    return DRIVE_ID_PATTERN.test(folderId)
      ? folderId
      : null;
  } catch {
    return null;
  }
}

function validStoragePath(
  path: string
): boolean {
  return (
    !!path &&
    path.length <= 1024 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("://") &&
    !path.split("/").some(
      (part) =>
        part === ".." ||
        part === "." ||
        part === ""
    )
  );
}

function inferMimeType(
  fileName: string
): string {
  const name = fileName.toLowerCase();

  if (name.endsWith(".pdf"))
    return "application/pdf";

  if (name.endsWith(".png"))
    return "image/png";

  if (name.endsWith(".webp"))
    return "image/webp";

  if (name.endsWith(".heic"))
    return "image/heic";

  if (name.endsWith(".heif"))
    return "image/heif";

  if (
    name.endsWith(".jpg") ||
    name.endsWith(".jpeg")
  )
    return "image/jpeg";

  return "application/octet-stream";
}

function sendDocument(
  buffer: Buffer,
  mimeType: string,
  name: string
) {
  if (
    !ALLOWED_TYPES.has(mimeType)
  ) {
    return jsonError(
      "Unsupported document format.",
      415
    );
  }

  if (
    buffer.length === 0 ||
    buffer.length > MAX_RESPONSE_BYTES
  ) {
    return jsonError(
      "Document exceeds the mobile preview size limit.",
      413
    );
  }

  const safeName = name
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 180);

  return new NextResponse(
    new Uint8Array(buffer),
    {
      status: 200,
      headers: {
        ...HEADERS,
        "Content-Type": mimeType,
        "Content-Length":
          String(buffer.length),
        "Content-Disposition":
          `inline; filename="${safeName || "document"}"`,
        "Content-Security-Policy":
          "default-src 'none'; sandbox",
      },
    }
  );
}

export async function GET(
  request: NextRequest
) {
  const auth =
    await verifyNexaMobileOwner(request);

  if (!auth.ok) {
    return auth.response;
  }

  const bookingId = clean(
    request.nextUrl.searchParams.get(
      "bookingId"
    )
  );

  const documentId = clean(
    request.nextUrl.searchParams.get(
      "documentId"
    )
  );

  if (!UUID_PATTERN.test(bookingId)) {
    return jsonError(
      "Invalid booking identifier.",
      400
    );
  }

  try {
    const { data: booking, error } =
      await supabaseAdmin
        .from("bookings")
        .select(`
          id,
          customer_name,
          contract_number,
pickup_date,
assigned_vehicle_code,
vehicle_code,
scooter_code,
google_drive_folder_id,
          google_drive_folder_link,
          contract_pdf_path,
          contract_pdf_name,
          dl_front_path,
          dl_back_path,
          id_front_path,
          id_back_path
        `)
        .eq("id", bookingId)
        .maybeSingle();

    if (error) {
      return jsonError(
        "Unable to retrieve booking.",
        500
      );
    }

    if (!booking) {
      return jsonError(
        "Booking not found.",
        404
      );
    }

    
let folderId = getFolderId(
  booking.google_drive_folder_id,
  booking.google_drive_folder_link
);

let historicalLookupFailed = false;

if (!folderId) {
  try {
    folderId = await findNexaHistoricalCustomerFolder({
      contractNumber: clean(booking.contract_number),
      customerName: clean(booking.customer_name),
      pickupDate: clean(booking.pickup_date),
      vehicleCode:
        clean(booking.assigned_vehicle_code) ||
        clean(booking.vehicle_code) ||
        clean(booking.scooter_code),
    });
  } catch {
    historicalLookupFailed = true;
    console.warn("NEXA historical folder lookup failed.");
  }
}


    const storageDocuments = [
      {
        id: "storage:licence-front",
        name: "Driving licence - Front",
        path: clean(booking.dl_front_path),
      },
      {
        id: "storage:licence-back",
        name: "Driving licence - Back",
        path: clean(booking.dl_back_path),
      },
      {
        id: "storage:id-front",
        name: "Identity document - Front",
        path: clean(booking.id_front_path),
      },
      {
        id: "storage:id-back",
        name: "Identity document - Back",
        path: clean(booking.id_back_path),
      },
      {
        id: "storage:contract",
        name:
          clean(booking.contract_pdf_name) ||
          "Rental contract.pdf",
        path: clean(booking.contract_pdf_path),
      },
    ].filter(
      (document) =>
        validStoragePath(document.path)
    );

    // List documents without exposing storage paths.
    if (!documentId) {
      let driveDocuments: Array<{
        id: string;
        name: string;
        mimeType: string;
        size: number | null;
        source: string;
        previewSupported: boolean;
      }> = [];

      let driveUnavailable = historicalLookupFailed;

      if (folderId) {
        try {
          const files =
            await listNexaCustomerDocuments(
              folderId
            );

          driveDocuments = files.map(
            (file) => ({
              id: `drive:${file.id}`,
              name: file.name,
              mimeType: file.mimeType,
              size: file.size,
              source: "google_drive",
              previewSupported:
                file.size !== null &&
                file.size > 0 &&
                file.size <=
                  MAX_RESPONSE_BYTES,
            })
          );
        } catch {
          driveUnavailable = true;
        }
      }

      return NextResponse.json(
        {
          ok: true,

          booking: {
            id: booking.id,
            customerName:
              booking.customer_name,
            contractNumber:
              booking.contract_number,
          },

          driveLinked: Boolean(folderId),

          driveUnavailable,

          documents: [
            ...storageDocuments.map(
              (document) => ({
                id: document.id,
                name: document.name,
                mimeType: inferMimeType(
                  document.path
                ),
                source: "supabase",
                size: null,
                previewSupported: null,
              })
            ),

            ...driveDocuments,
          ],
        },
        {
          headers: HEADERS,
        }
      );
    }

    // Retrieve a Google Drive document.
    if (documentId.startsWith("drive:")) {
      if (!folderId) {
        return jsonError(
          "No linked customer folder.",
          404
        );
      }

      const fileId =
        documentId.slice(6);

      if (
        !DRIVE_ID_PATTERN.test(fileId)
      ) {
        return jsonError(
          "Invalid document identifier.",
          400
        );
      }

      const documents =
        await listNexaCustomerDocuments(
          folderId
        );

      const selected = documents.find(
        (file) => file.id === fileId
      );

      if (!selected) {
        return jsonError(
          "Document not found.",
          404
        );
      }

      if (
        selected.size === null ||
        selected.size <= 0 ||
        selected.size >
          MAX_RESPONSE_BYTES
      ) {
        return jsonError(
          "Document exceeds the mobile preview size limit.",
          413
        );
      }

      const file =
        await readNexaCustomerDocument(
          folderId,
          fileId
        );

      return sendDocument(
        file.buffer,
        file.mimeType,
        file.name
      );
    }

    // Retrieve a linked Supabase document.
    const selected =
      storageDocuments.find(
        (document) =>
          document.id === documentId
      );

    if (!selected) {
      return jsonError(
        "Document not found.",
        404
      );
    }

    const { data: file, error: fileError } =
      await supabaseAdmin.storage
        .from(BUCKET)
        .download(selected.path);

    if (fileError || !file) {
      return jsonError(
        "Stored document unavailable.",
        404
      );
    }

    if (
      file.size > MAX_RESPONSE_BYTES
    ) {
      return jsonError(
        "Document exceeds the mobile preview size limit.",
        413
      );
    }

    const buffer = Buffer.from(
      await file.arrayBuffer()
    );

    const mimeType =
      file.type &&
      file.type !==
        "application/octet-stream"
        ? file.type
        : inferMimeType(selected.path);

    return sendDocument(
      buffer,
      mimeType,
      selected.name
    );
  } catch {
    return jsonError(
      "Unable to load customer documents.",
      500
    );
  }
}
