
import { randomUUID } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  analyzeExistingDocuments
} from "@/lib/nexaDocumentAnalyzer";

const BUCKET =
  process.env.NEXA_DOCUMENT_TEMP_BUCKET?.trim() ||
  "nexa-customer-documents-temp";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DOCUMENT_NAMES = [
  "licence-front",
  "licence-back",
  "identity-front",
  "identity-back",
  "passport",
  "original-front",
  "original-back"
] as const;

type DocumentName = typeof DOCUMENT_NAMES[number];

function validateSessionId(sessionId: string) {
  if (!UUID_PATTERN.test(sessionId)) {
    throw new Error("Invalid scanner session.");
  }
}

export async function saveScannerDocument(
  sessionId: string,
  name: DocumentName,
  buffer: Buffer
) {
  validateSessionId(sessionId);

  if (!DOCUMENT_NAMES.includes(name)) {
    throw new Error("Invalid document name.");
  }

  if (
    buffer.length < 4 ||
    buffer.length > 15 * 1024 * 1024
  ) {
    throw new Error("Invalid document size.");
  }

  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new Error("Expected JPEG image.");
  }

  const fileName = `${name}.jpg`;
  const tempPath =
    `scanner-sessions/${sessionId}/${fileName}`;

  const { error } = await supabaseAdmin.storage
    .from(BUCKET)
    .upload(tempPath, buffer, {
      contentType: "image/jpeg",
      upsert: false
    });

  if (error) {
    throw new Error("Scanner document upload failed.");
  }

  return {
    id: randomUUID(),
    originalName: fileName,
    storedName: fileName,
    mimeType: "image/jpeg",
    size: buffer.length,
    tempPath
  };
}

export async function processScannerDocuments(
  sessionId: string
) {
  validateSessionId(sessionId);

  const prefix = `scanner-sessions/${sessionId}`;

  const { data: files, error } =
    await supabaseAdmin.storage
      .from(BUCKET)
      .list(prefix, { limit: 20 });

  if (error || !files?.length) {
    throw new Error("No scanner documents found.");
  }

  const allowedNames = DOCUMENT_NAMES.map(
    (name) => `${name}.jpg`
  );

  const documentFiles = files.filter(
    (file) => allowedNames.includes(file.name)
  );

  const croppedFiles = documentFiles.filter(
    (file) => !file.name.startsWith("original-")
  );

  if (!croppedFiles.length) {
    throw new Error("No cropped documents available.");
  }

  const documents = await Promise.all(
    croppedFiles.map(async (file) => {
      const tempPath = `${prefix}/${file.name}`;

      const { data, error } =
        await supabaseAdmin.storage
          .from(BUCKET)
          .download(tempPath);

      if (error || !data) {
        throw new Error("Document download failed.");
      }

      const buffer = Buffer.from(
        await data.arrayBuffer()
      );

      return {
        id: randomUUID(),
        originalName: file.name,
        storedName: file.name,
        mimeType: "image/jpeg",
        size: buffer.length,
        tempPath,
        buffer
      };
    })
  );

  const bundle = await analyzeExistingDocuments(
    documents,
    `nexa_scanner_${sessionId}`
  );

  const originals = documentFiles.filter(
    (file) => file.name.startsWith("original-")
  );

  const originalAttachments = await Promise.all(
    originals.map(async (file) => {
      const tempPath = `${prefix}/${file.name}`;

      const { data, error } =
        await supabaseAdmin.storage
          .from(BUCKET)
          .download(tempPath);

      if (error || !data) {
        throw new Error("Original image unavailable.");
      }

      return {
        id: randomUUID(),
        originalName: file.name,
        storedName: file.name,
        mimeType: "image/jpeg",
        size: data.size,
        tempPath,
        kind: "other",
        side: "unknown"
      };
    })
  );

  return {
    ...bundle,
    files: [
      ...bundle.files,
      ...originalAttachments
    ]
  };
}
