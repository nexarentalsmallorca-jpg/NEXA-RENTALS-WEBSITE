import { NextResponse } from "next/server";
import Stripe from "stripe";
import { Resend } from "resend";

import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SESSION_TABLE =
  "document_verification_sessions";

type ExistingBooking = {
  id: string | number;
  status?: string | null;
  booking_status?: string | null;
};

type HoldConversionResult = {
  found: boolean;
  wasAlreadyConverted: boolean;
};

type DeliveryDetails = {
  serviceMethod: "hotel_delivery" | "airport_delivery";
  deliveryArea: string;
  deliveryAreaId: string;
  destinationKind: string;
  deliveryAddress: string;
  deliveryTime: string;
  collectionTime: string;
  deliveryFeeCents: number;
  collectionFeeCents: number;
  serviceFeesCents: number;
  rentalAmountCents: number;
  hotelName: string;
  hotelRoom: string;
  hotelAddress: string;
  hotelPlaceId: string;
  hotelGoogleMapsUrl: string;
  hotelPhotos: string[];
  airbnbAddress: string;
  airbnbPlaceId: string;
  airbnbStreetName: string;
  airbnbStreetNumber: string;
  airbnbBlockNumber: string;
  airbnbBuildingName: string;
  airbnbFloor: string;
  airbnbDoorNumber: string;
  airbnbPostalCode: string;
  airbnbCity: string;
  airbnbGoogleMapsUrl: string;
  airportReturnMethod: string;
  officeReturnTime: string;
};

type DriverOutcome =
  | "accepted"
  | "manual_review"
  | "rejected";

type DriverDocuments = {
  identityType: string;

  dlFrontPath: string;
  dlBackPath: string;
  idFrontPath: string;
  idBackPath: string;

  dlFrontName: string;
  dlBackName: string;
  idFrontName: string;
  idBackName: string;
};

type DriverVerification = {
  driverIndex: number;
  driverName: string;
  phone: string;
  email: string;
  address: string;

  sessionStatus: string;
  outcome: DriverOutcome;

  approved: boolean;
  passenger: boolean;

  documents: DriverDocuments;
};

function getSessionDriverContact(
  row:
    any
) {
  const licenceData =
    isRecord(
      row?.licence_data
    )
      ? row.licence_data
      : {};

  const driverProfile =
    isRecord(
      licenceData
        .driverProfile
    )
      ? licenceData
          .driverProfile
      : {};

  return {
    phone:
      recordText(
        driverProfile,
        "phone",
        "telephone",
        "whatsapp"
      ),

    email:
      recordText(
        driverProfile,
        "email"
      ),

    address:
      recordText(
        driverProfile,
        "address",
        "homeAddress"
      ),
  };
}

type VerificationBundle = {
  drivers: DriverVerification[];

  requestedQuantity: number;
  approvedCount: number;
  rejectedCount: number;
  passengerCount: number;

  passengerDriverIndexes: number[];

  primaryDocuments: DriverDocuments;
};

function safeText(
  value: unknown
) {
  if (
    value === undefined ||
    value === null
  ) {
    return "";
  }

  return String(
    value
  )
    .replaceAll(
      "&",
      "&amp;"
    )
    .replaceAll(
      "<",
      "&lt;"
    )
    .replaceAll(
      ">",
      "&gt;"
    )
    .replaceAll(
      '"',
      "&quot;"
    )
    .replaceAll(
      "'",
      "&#039;"
    );
}

function metadataText(
  metadata: Stripe.Metadata,
  ...keys: string[]
) {
  for (
    const key of
    keys
  ) {
    const value =
      metadata[
        key
      ];

    if (
      typeof value ===
        "string" &&
      value.trim() !==
        ""
    ) {
      return value.trim();
    }
  }

  return "";
}

function normalizeText(
  value: unknown
) {
  return String(
    value ||
    ""
  )
    .trim()
    .toLowerCase();
}

function normalizeQuantity(
  value: unknown
) {
  const quantity =
    Number(
      value
    );

  if (
    Number.isInteger(
      quantity
    ) &&
    quantity >=
      1 &&
    quantity <=
      15
  ) {
    return quantity;
  }

  return 1;
}

function optionalPositiveCount(
  value: unknown
) {
  if (
    value ===
      undefined ||
    value ===
      null ||
    String(
      value
    ).trim() ===
      ""
  ) {
    return null;
  }

  const count =
    Number(
      value
    );

  if (
    Number.isInteger(
      count
    ) &&
    count >=
      1 &&
    count <=
      15
  ) {
    return count;
  }

  return null;
}

function optionalNonNegativeCount(
  value: unknown
) {
  if (
    value ===
      undefined ||
    value ===
      null ||
    String(
      value
    ).trim() ===
      ""
  ) {
    return null;
  }

  const count =
    Number(
      value
    );

  if (
    Number.isInteger(
      count
    ) &&
    count >=
      0 &&
    count <=
      15
  ) {
    return count;
  }

  return null;
}

function normalizeCents(
  value: unknown
) {
  const amount =
    Number(
      value
    );

  if (
    !Number.isFinite(
      amount
    ) ||
    amount <
      0
  ) {
    return 0;
  }

  return Math.round(
    amount
  );
}

function moneyFromCents(
  value: unknown
) {
  return (
    normalizeCents(
      value
    ) /
    100
  ).toFixed(
    2
  );
}

function cleanCurrency(
  value: unknown
) {
  return String(
    value ||
    "eur"
  ).toUpperCase();
}

function formatDate(
  value: string
) {
  const match =
    value.match(
      /^(\d{4})-(\d{2})-(\d{2})$/
    );

  if (
    !match
  ) {
    return (
      value ||
      "-"
    );
  }

  return `${match[3]}-${match[2]}-${match[1]}`;
}

function isUuid(
  value: string
) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value
  );
}

function isRecord(
  value: unknown
): value is Record<
  string,
  unknown
> {
  return (
    typeof value ===
      "object" &&
    value !==
      null &&
    !Array.isArray(
      value
    )
  );
}

function recordText(
  record: Record<
    string,
    unknown
  >,
  ...keys: string[]
) {
  for (
    const key of
    keys
  ) {
    const value =
      record[
        key
      ];

    if (
      typeof value ===
        "string" &&
      value.trim() !==
        ""
    ) {
      return value.trim();
    }
  }

  return "";
}

function recordNumber(
  record: Record<string, unknown>,
  key: string
) {
  const value = Number(record[key]);
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

function normalizeDeliveryDetails(
  value: unknown
): DeliveryDetails | null {
  if (!isRecord(value)) return null;

  const serviceMethod = normalizeText(value.serviceMethod);

  if (
    serviceMethod !== "hotel_delivery" &&
    serviceMethod !== "airport_delivery"
  ) {
    return null;
  }

  const hotelPhotos = Array.isArray(value.hotelPhotos)
    ? value.hotelPhotos
        .filter((photo): photo is string => typeof photo === "string")
        .slice(0, 3)
    : [];

  return {
    serviceMethod,
    deliveryArea: recordText(value, "deliveryArea"),
    deliveryAreaId: recordText(value, "deliveryAreaId"),
    destinationKind: recordText(value, "destinationKind"),
    deliveryAddress: recordText(value, "deliveryAddress"),
    deliveryTime: recordText(value, "deliveryTime"),
    collectionTime: recordText(value, "collectionTime"),
    deliveryFeeCents: recordNumber(value, "deliveryFeeCents"),
    collectionFeeCents: recordNumber(value, "collectionFeeCents"),
    serviceFeesCents: recordNumber(value, "serviceFeesCents"),
    rentalAmountCents: recordNumber(value, "rentalAmountCents"),
    hotelName: recordText(value, "hotelName"),
    hotelRoom: recordText(value, "hotelRoom"),
    hotelAddress: recordText(value, "hotelAddress"),
    hotelPlaceId: recordText(value, "hotelPlaceId"),
    hotelGoogleMapsUrl: recordText(value, "hotelGoogleMapsUrl"),
    hotelPhotos,
    airbnbAddress: recordText(value, "airbnbAddress"),
    airbnbPlaceId: recordText(value, "airbnbPlaceId"),
    airbnbStreetName: recordText(value, "airbnbStreetName"),
    airbnbStreetNumber: recordText(value, "airbnbStreetNumber"),
    airbnbBlockNumber: recordText(value, "airbnbBlockNumber"),
    airbnbBuildingName: recordText(value, "airbnbBuildingName"),
    airbnbFloor: recordText(value, "airbnbFloor"),
    airbnbDoorNumber: recordText(value, "airbnbDoorNumber"),
    airbnbPostalCode: recordText(value, "airbnbPostalCode"),
    airbnbCity: recordText(value, "airbnbCity"),
    airbnbGoogleMapsUrl: recordText(value, "airbnbGoogleMapsUrl"),
    airportReturnMethod: recordText(value, "airportReturnMethod"),
    officeReturnTime: recordText(value, "officeReturnTime"),
  };
}

function safeWebUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : "";
  } catch {
    return "";
  }
}

function parseDriverIndexes(
  value: unknown
) {
  const rawValues =
    Array.isArray(
      value
    )
      ? value
      : String(
          value ||
          ""
        ).split(
          ","
        );

  return Array.from(
    new Set(
      rawValues
        .map(
          (
            item
          ) =>
            Number(
              item
            )
        )
        .filter(
          (
            item
          ) =>
            Number.isInteger(
              item
            ) &&
            item >=
              1 &&
            item <=
              15
        )
    )
  ).sort(
    (
      a,
      b
    ) =>
      a -
      b
  );
}

function emptyDocuments():
  DriverDocuments {
  return {
    identityType:
      "",

    dlFrontPath:
      "",

    dlBackPath:
      "",

    idFrontPath:
      "",

    idBackPath:
      "",

    dlFrontName:
      "",

    dlBackName:
      "",

    idFrontName:
      "",

    idBackName:
      "",
  };
}

function hasDocumentPaths(
  documents:
    DriverDocuments
) {
  return Boolean(
    documents
      .dlFrontPath ||
    documents
      .dlBackPath ||
    documents
      .idFrontPath ||
    documents
      .idBackPath
  );
}

function getBookingId(
  pi:
    Stripe.PaymentIntent
) {
  return (
    metadataText(
      pi.metadata ||
        {},
      "bookingId",
      "booking_id"
    ) ||
    pi.id
  );
}

function getHoldId(
  pi:
    Stripe.PaymentIntent
) {
  const holdId =
    metadataText(
      pi.metadata ||
        {},
      "hold_id",
      "holdId"
    );

  return isUuid(
    holdId
  )
    ? holdId
    : "";
}

function getFleetGroup(
  pi:
    Stripe.PaymentIntent
) {
  const metadata =
    pi.metadata ||
    {};

  const explicitFleetGroup =
    normalizeText(
      metadataText(
        metadata,
        "fleet_group"
      )
    );

  if (
    explicitFleetGroup
  ) {
    return explicitFleetGroup;
  }

  /*
   * Compatibility for older PaymentIntents.
   */
  const vehicleText =
    normalizeText(
      [
        metadataText(
          metadata,
          "vehicle_id"
        ),

        metadataText(
          metadata,
          "vehicle_name"
        ),

        metadataText(
          metadata,
          "public_vehicle_name"
        ),
      ].join(
        " "
      )
    );

  if (
    vehicleText.includes(
      "e-bike"
    ) ||
    vehicleText.includes(
      "ebike"
    ) ||
    vehicleText.includes(
      "e_bike"
    )
  ) {
    return "e_bike";
  }

  if (
    vehicleText.includes(
      "sym"
    ) ||
    vehicleText.includes(
      "symphony"
    ) ||
    vehicleText.includes(
      "s3"
    )
  ) {
    return "sym_symphony_125";
  }

  if (
    vehicleText.includes(
      "piaggio"
    ) ||
    vehicleText.includes(
      "liberty"
    ) ||
    vehicleText.includes(
      "s2"
    )
  ) {
    return "piaggio_liberty_125";
  }

  if (
    vehicleText.includes(
      "kymco"
    ) ||
    vehicleText.includes(
      "skytown"
    )
  ) {
    return "kymco_skytown_125";
  }

  return "";
}

function getPublicVehicleName(
  pi:
    Stripe.PaymentIntent
) {
  const metadata =
    pi.metadata ||
    {};

  return (
    metadataText(
      metadata,
      "public_vehicle_name",
      "vehicle_name"
    ) ||
    "125cc Scooter"
  );
}

function getPaymentSummary(
  pi:
    Stripe.PaymentIntent
) {
  const metadata =
    pi.metadata ||
    {};

  const amountPaid =
    normalizeCents(
      pi.amount_received
    ) ||
    normalizeCents(
      metadataText(
        metadata,
        "amount_paid_online",
        "depositAmount"
      )
    ) ||
    normalizeCents(
      pi.amount
    );

  const totalAmount =
    normalizeCents(
      metadataText(
        metadata,
        "total_amount",
        "totalAmount"
      )
    ) ||
    amountPaid;

  const remainingMetadata =
    metadataText(
      metadata,
      "remaining_amount",
      "remainingAmount"
    );

  const remainingAmount =
    remainingMetadata !==
      ""
      ? normalizeCents(
          remainingMetadata
        )
      : Math.max(
          totalAmount -
            amountPaid,
          0
        );

  return {
    amountPaid,
    totalAmount,
    remainingAmount,

    fullyPaid:
      remainingAmount ===
        0 &&
      amountPaid >=
        totalAmount,
  };
}

function getLegacyDocuments(
  pi:
    Stripe.PaymentIntent
): DriverDocuments {
  const metadata =
    pi.metadata ||
    {};

  return {
    identityType:
      metadataText(
        metadata,
        "identity_type"
      ),

    dlFrontPath:
      metadataText(
        metadata,
        "dl_front_path"
      ),

    dlBackPath:
      metadataText(
        metadata,
        "dl_back_path"
      ),

    idFrontPath:
      metadataText(
        metadata,
        "id_front_path"
      ),

    idBackPath:
      metadataText(
        metadata,
        "id_back_path"
      ),

    dlFrontName:
      metadataText(
        metadata,
        "dl_front_name"
      ),

    dlBackName:
      metadataText(
        metadata,
        "dl_back_name"
      ),

    idFrontName:
      metadataText(
        metadata,
        "id_front_name"
      ),

    idBackName:
      metadataText(
        metadata,
        "id_back_name"
      ),
  };
}

function getSessionDriverIndex(
  row:
    any
) {
  return Math.min(
    15,
    Math.max(
      1,
      Number(
        row?.licence_data
          ?.driverProfile
          ?.driverIndex
      ) ||
        1
    )
  );
}

function getSessionOutcome(
  row:
    any
): DriverOutcome {
  const outcome =
    normalizeText(
      row?.licence_data
        ?.verificationOutcome
    );

  if (
    outcome ===
    "manual_review"
  ) {
    return "manual_review";
  }

  if (
    outcome ===
      "accepted" ||
    normalizeText(
      row?.status
    ) ===
      "completed"
  ) {
    return "accepted";
  }

  return "rejected";
}

function getSessionDriverName(
  row:
    any,
  driverIndex:
    number
) {
  const licenceData =
    isRecord(
      row?.licence_data
    )
      ? row.licence_data
      : {};

  const driverProfile =
    isRecord(
      licenceData
        .driverProfile
    )
      ? licenceData
          .driverProfile
      : {};

  const directName =
    recordText(
      driverProfile,
      "fullName",
      "driverName",
      "name"
    );

  if (
    directName
  ) {
    return directName;
  }

  const firstName =
    recordText(
      driverProfile,
      "firstName",
      "givenName"
    );

  const lastName =
    recordText(
      driverProfile,
      "lastName",
      "surname",
      "familyName"
    );

  const combinedName =
    [
      firstName,
      lastName,
    ]
      .filter(
        Boolean
      )
      .join(
        " "
      )
      .trim();

  return (
    combinedName ||
    `Driver ${driverIndex}`
  );
}

function getSessionDocuments(
  row:
    any
): DriverDocuments {
  const licenceData =
    isRecord(
      row?.licence_data
    )
      ? row.licence_data
      : {};

  const documentUpload =
    isRecord(
      licenceData
        .documentUpload
    )
      ? licenceData
          .documentUpload
      : null;

  if (
    !documentUpload
  ) {
    return emptyDocuments();
  }

  return {
    identityType:
      recordText(
        documentUpload,
        "identityType"
      ),

    dlFrontPath:
      recordText(
        documentUpload,
        "dlFrontPath"
      ),

    dlBackPath:
      recordText(
        documentUpload,
        "dlBackPath"
      ),

    idFrontPath:
      recordText(
        documentUpload,
        "idFrontPath"
      ),

    idBackPath:
      recordText(
        documentUpload,
        "idBackPath"
      ),

    dlFrontName:
      recordText(
        documentUpload,
        "dlFrontName"
      ),

    dlBackName:
      recordText(
        documentUpload,
        "dlBackName"
      ),

    idFrontName:
      recordText(
        documentUpload,
        "idFrontName"
      ),

    idBackName:
      recordText(
        documentUpload,
        "idBackName"
      ),
  };
}

async function loadVerificationBundle(
  pi:
    Stripe.PaymentIntent
): Promise<VerificationBundle> {
  const metadata =
    pi.metadata ||
    {};

  const quantity =
    normalizeQuantity(
      metadataText(
        metadata,
        "quantity"
      )
    );

  const requestedQuantity =
    optionalPositiveCount(
      metadataText(
        metadata,
        "requested_quantity"
      )
    ) ||
    quantity;

  const metadataApprovedCount =
    optionalNonNegativeCount(
      metadataText(
        metadata,
        "approved_driver_count"
      )
    );

  const metadataRejectedCount =
    optionalNonNegativeCount(
      metadataText(
        metadata,
        "rejected_driver_count"
      )
    );

  const metadataPassengerCount =
    optionalNonNegativeCount(
      metadataText(
        metadata,
        "passenger_count"
      )
    );

  const passengerDriverIndexes =
    parseDriverIndexes(
      metadataText(
        metadata,
        "passenger_driver_indexes"
      )
    );

  const legacyDocuments =
    getLegacyDocuments(
      pi
    );

  const fleetGroup =
    getFleetGroup(
      pi
    );

  /*
   * E-bikes do not require driving-licence verification.
   */
  if (
    fleetGroup ===
    "e_bike"
  ) {
    return {
      drivers:
        [],

      requestedQuantity,

      approvedCount:
        metadataApprovedCount ??
        quantity,

      rejectedCount:
        metadataRejectedCount ??
        0,

      passengerCount:
        metadataPassengerCount ??
        passengerDriverIndexes
          .length,

      passengerDriverIndexes,

      primaryDocuments:
        legacyDocuments,
    };
  }

  const bookingId =
    getBookingId(
      pi
    );

  const {
    data,
    error,
  } =
    await supabaseAdmin
      .from(
        SESSION_TABLE
      )
      .select(
        "session_token,booking_id,status,licence_data,created_at"
      )
      .eq(
        "booking_id",
        bookingId
      )
      .order(
        "created_at",
        {
          ascending:
            true,
        }
      );

  if (
    error
  ) {
    throw new Error(
      `Could not load driver verification sessions: ${error.message}`
    );
  }

  /*
   * Keep only the newest session for each driver.
   */
  const latestByDriver =
    new Map<
      number,
      any
    >();

  for (
    const row of
    data ||
    []
  ) {
    latestByDriver.set(
      getSessionDriverIndex(
        row
      ),
      row
    );
  }

  const passengerIndexSet =
    new Set(
      passengerDriverIndexes
    );

  const drivers =
    Array.from(
      latestByDriver
        .values()
    )
      .map(
        (
          row
        ): DriverVerification => {
          const driverIndex =
            getSessionDriverIndex(
              row
            );

          const outcome =
            getSessionOutcome(
              row
            );

          const contact =
            getSessionDriverContact(
              row
            );

          return {
            driverIndex,

            driverName:
              getSessionDriverName(
                row,
                driverIndex
              ),

            phone:
              contact.phone,

            email:
              contact.email,

            address:
              contact.address,

            sessionStatus:
              normalizeText(
                row?.status
              ) ||
              "unknown",

            outcome,

            approved:
              outcome ===
                "accepted" ||
              outcome ===
                "manual_review",

            passenger:
              passengerIndexSet.has(
                driverIndex
              ),

            documents:
              getSessionDocuments(
                row
              ),
          };
        }
      )
      .sort(
        (
          a,
          b
        ) =>
          a.driverIndex -
          b.driverIndex
      );

  const actualApprovedCount =
    drivers.filter(
      (
        driver
      ) =>
        driver.approved
    ).length;

  const actualRejectedCount =
    drivers.filter(
      (
        driver
      ) =>
        !driver.approved
    ).length;

  /*
   * The final PaymentIntent metadata is authoritative because
   * it was validated immediately before payment.
   */
  const approvedCount =
    metadataApprovedCount ??
    (
      drivers.length >
        0
        ? actualApprovedCount
        : quantity
    );

  const rejectedCount =
    metadataRejectedCount ??
    actualRejectedCount;

  const passengerCount =
    metadataPassengerCount ??
    passengerDriverIndexes
      .length;

  const approvedDriverWithDocuments =
    drivers.find(
      (
        driver
      ) =>
        driver.approved &&
        hasDocumentPaths(
          driver.documents
        )
    );

  const anyDriverWithDocuments =
    drivers.find(
      (
        driver
      ) =>
        hasDocumentPaths(
          driver.documents
        )
    );

  const sessionDocuments =
    approvedDriverWithDocuments
      ?.documents ||
    anyDriverWithDocuments
      ?.documents;

  const primaryDocuments =
    sessionDocuments &&
    hasDocumentPaths(
      sessionDocuments
    )
      ? sessionDocuments
      : legacyDocuments;

  if (
    drivers.length >
      0 &&
    metadataApprovedCount !==
      null &&
    metadataApprovedCount !==
      actualApprovedCount
  ) {
    console.warn(
      "DRIVER COUNT DIFFERENCE:",
      {
        paymentIntent:
          pi.id,

        metadataApprovedCount,
        actualApprovedCount,
      }
    );
  }

  return {
    drivers,
    requestedQuantity,
    approvedCount,
    rejectedCount,
    passengerCount,
    passengerDriverIndexes,
    primaryDocuments,
  };
}

function buildCoreBookingPayload(
  pi:
    Stripe.PaymentIntent,
  verification:
    VerificationBundle,
  deliveryDetails:
    DeliveryDetails | null
) {
  const metadata =
    pi.metadata ||
    {};

  const holdId =
    getHoldId(
      pi
    );

  const fleetGroup =
    getFleetGroup(
      pi
    );

  const quantity =
    normalizeQuantity(
      metadataText(
        metadata,
        "quantity"
      )
    );

  const payment =
    getPaymentSummary(
      pi
    );

  const documents =
    verification
      .primaryDocuments;

  const payload:
    Record<
      string,
      unknown
    > = {
      stripe_payment_intent_id:
        pi.id,

      status:
        "paid",

      booking_status:
        "confirmed",

      booking_source:
        metadataText(
          metadata,
          "booking_source"
        ) ||
        "website",

      customer_name:
        metadataText(
          metadata,
          "customer_name"
        ),

      customer_email:
        metadataText(
          metadata,
          "customer_email"
        ),

      phone:
        metadataText(
          metadata,
          "phone"
        ),

      pickup_date:
        metadataText(
          metadata,
          "pickup_date"
        ),

      pickup_time:
        metadataText(
          metadata,
          "pickup_time"
        ),

      dropoff_date:
        metadataText(
          metadata,
          "dropoff_date"
        ),

      dropoff_time:
        metadataText(
          metadata,
          "dropoff_time"
        ),

      vehicle_name:
        getPublicVehicleName(
          pi
        ),

      fleet_group:
        fleetGroup ||
        null,

      quantity,

      /*
       * Website bookings reserve a category and quantity.
       * Exact scooter assignment remains manual.
       */
      assigned_vehicle_code:
        null,

      /*
       * The existing booking table keeps the primary approved
       * driver's documents in its original columns.
       *
       * Every driver's complete references remain securely
       * stored inside their verification session.
       */
      dl_front_path:
        documents
          .dlFrontPath,

      dl_back_path:
        documents
          .dlBackPath,

      id_front_path:
        documents
          .idFrontPath,

      id_back_path:
        documents
          .idBackPath,

      amount:
        payment.amountPaid,

      currency:
        pi.currency ||
        "eur",

      delivery_details:
        deliveryDetails,
    };

  if (
    holdId
  ) {
    payload.hold_id =
      holdId;
  }

  return payload;
}

function buildFullBookingPayload(
  pi:
    Stripe.PaymentIntent,
  verification:
    VerificationBundle,
  deliveryDetails:
    DeliveryDetails | null
) {
  const metadata =
    pi.metadata ||
    {};

  const corePayload =
    buildCoreBookingPayload(
      pi,
      verification,
      deliveryDetails
    );

  const publicVehicleName =
    getPublicVehicleName(
      pi
    );

  return {
    ...corePayload,

    source:
      metadataText(
        metadata,
        "booking_source"
      ) ||
      "website",

    booking_action:
      "reserve_now",

    /*
     * Exact scooter assignment must happen manually.
     */
    vehicle_code:
      "",

    scooter_code:
      "",

    public_vehicle_name:
      publicVehicleName,

    payment_method:
      pi
        .payment_method_types
        ?.[0] ||
      "card",

    payment_status:
      "paid",

    contract_number:
      getBookingId(
        pi
      ),
  };
}

function bookingAlreadyConfirmed(
  booking:
    ExistingBooking
) {
  return (
    normalizeText(
      booking.status
    ) ===
      "paid" &&
    normalizeText(
      booking
        .booking_status
    ) ===
      "confirmed"
  );
}

async function findExistingBooking(
  paymentIntentId:
    string
) {
  const {
    data,
    error,
  } =
    await supabaseAdmin
      .from(
        "bookings"
      )
      .select(
        "id,status,booking_status"
      )
      .eq(
        "stripe_payment_intent_id",
        paymentIntentId
      )
      .limit(
        1
      );

  if (
    error
  ) {
    throw new Error(
      `Could not check the existing booking: ${error.message}`
    );
  }

  return (
    data?.[0] ||
    null
  ) as
    | ExistingBooking
    | null;
}

async function writeBookingPayload(
  payload:
    Record<
      string,
      unknown
    >,
  existingBooking:
    ExistingBooking | null
) {
  if (
    existingBooking
  ) {
    return supabaseAdmin
      .from(
        "bookings"
      )
      .update(
        payload
      )
      .eq(
        "id",
        existingBooking.id
      )
      .select(
        "id"
      )
      .limit(
        1
      );
  }

  return supabaseAdmin
    .from(
      "bookings"
    )
    .insert(
      payload
    )
    .select(
      "id"
    )
    .limit(
      1
    );
}

async function savePaidBooking(
  pi:
    Stripe.PaymentIntent,
  verification:
    VerificationBundle,
  deliveryDetails:
    DeliveryDetails | null
) {
  const existingBooking =
    await findExistingBooking(
      pi.id
    );

  /*
   * Stripe can retry the same webhook.
   * Never create another booking for the same payment.
   */
  if (
    existingBooking &&
    bookingAlreadyConfirmed(
      existingBooking
    )
  ) {
    console.log(
      "BOOKING ALREADY CONFIRMED:",
      pi.id
    );

    return {
      alreadyConfirmed:
        true,

      bookingRowId:
        existingBooking.id,
    };
  }

  const fullPayload =
    buildFullBookingPayload(
      pi,
      verification,
      deliveryDetails
    );

  let result =
    await writeBookingPayload(
      fullPayload,
      existingBooking
    );

  /*
   * Compatibility fallback for installations where one of
   * the optional legacy booking columns does not exist.
   */
  if (
    result.error
  ) {
    console.warn(
      "FULL BOOKING SAVE FAILED. TRYING CORE PAYLOAD:",
      result.error
        .message
    );

    const corePayload =
      buildCoreBookingPayload(
        pi,
        verification,
        deliveryDetails
      );

    result =
      await writeBookingPayload(
        corePayload,
        existingBooking
      );
  }

  if (
    result.error
  ) {
    const retryBooking =
      await findExistingBooking(
        pi.id
      );

    if (
      retryBooking &&
      bookingAlreadyConfirmed(
        retryBooking
      )
    ) {
      return {
        alreadyConfirmed:
          true,

        bookingRowId:
          retryBooking.id,
      };
    }

    throw new Error(
      `The paid booking could not be saved: ${result.error.message}`
    );
  }

  const bookingRowId =
    result.data?.[0]
      ?.id ||
    existingBooking?.id;

  console.log(
    "PAID BOOKING SAVED:",
    bookingRowId,
    pi.id
  );

  return {
    alreadyConfirmed:
      false,

    bookingRowId,
  };
}

async function findPaymentHold(
  pi:
    Stripe.PaymentIntent
) {
  const holdId =
    getHoldId(
      pi
    );

  if (
    holdId
  ) {
    const byId =
      await supabaseAdmin
        .from(
          "payment_holds"
        )
        .select(
          "id,status,delivery_details"
        )
        .eq(
          "id",
          holdId
        )
        .limit(
          1
        );

    if (
      byId.error
    ) {
      throw new Error(
        `Could not check the payment hold: ${byId.error.message}`
      );
    }

    if (
      byId.data?.[0]
    ) {
      return byId
        .data[0];
    }
  }

  const byPaymentIntent =
    await supabaseAdmin
      .from(
        "payment_holds"
      )
      .select(
        "id,status,delivery_details"
      )
      .eq(
        "stripe_payment_intent_id",
        pi.id
      )
      .limit(
        1
      );

  if (
    byPaymentIntent
      .error
  ) {
    throw new Error(
      `Could not check the PaymentIntent hold: ${byPaymentIntent.error.message}`
    );
  }

  return (
    byPaymentIntent
      .data?.[0] ||
    null
  );
}

async function convertPaymentHold(
  pi:
    Stripe.PaymentIntent
): Promise<HoldConversionResult> {
  const hold =
    await findPaymentHold(
      pi
    );

  if (
    !hold
  ) {
    /*
     * Older PaymentIntents may not have an inventory hold.
     * Their paid booking is still saved.
     */
    if (
      getHoldId(
        pi
      )
    ) {
      console.warn(
        "PAYMENT SUCCEEDED BUT HOLD WAS NOT FOUND:",
        pi.id,
        getHoldId(
          pi
        )
      );
    }

    return {
      found:
        false,

      wasAlreadyConverted:
        false,
    };
  }

  if (
    normalizeText(
      hold.status
    ) ===
    "converted"
  ) {
    return {
      found:
        true,

      wasAlreadyConverted:
        true,
    };
  }

  const {
    error,
  } =
    await supabaseAdmin
      .from(
        "payment_holds"
      )
      .update({
        status:
          "converted",

        stripe_payment_intent_id:
          pi.id,

        updated_at:
          new Date()
            .toISOString(),
      })
      .eq(
        "id",
        hold.id
      );

  if (
    error
  ) {
    throw new Error(
      `The payment hold could not be converted: ${error.message}`
    );
  }

  console.log(
    "PAYMENT HOLD CONVERTED:",
    hold.id
  );

  return {
    found:
      true,

    wasAlreadyConverted:
      false,
  };
}

async function releasePaymentHold(
  pi:
    Stripe.PaymentIntent,
  status:
    | "payment_failed"
    | "cancelled"
) {
  const holdId =
    getHoldId(
      pi
    );

  if (
    holdId
  ) {
    const byId =
      await supabaseAdmin
        .from(
          "payment_holds"
        )
        .update({
          status,

          updated_at:
            new Date()
              .toISOString(),
        })
        .eq(
          "id",
          holdId
        )
        .eq(
          "status",
          "active"
        );

    if (
      byId.error
    ) {
      throw new Error(
        `Could not release the payment hold: ${byId.error.message}`
      );
    }
  }

  const byPaymentIntent =
    await supabaseAdmin
      .from(
        "payment_holds"
      )
      .update({
        status,

        updated_at:
          new Date()
            .toISOString(),
      })
      .eq(
        "stripe_payment_intent_id",
        pi.id
      )
      .eq(
        "status",
        "active"
      );

  if (
    byPaymentIntent
      .error
  ) {
    throw new Error(
      `Could not release the PaymentIntent hold: ${byPaymentIntent.error.message}`
    );
  }

  console.log(
    "PAYMENT HOLD RELEASED:",
    pi.id,
    status
  );
}

function getResendClient() {
  const apiKey =
    process.env
      .RESEND_API_KEY;

  if (
    !apiKey
  ) {
    throw new Error(
      "Missing RESEND_API_KEY."
    );
  }

  return new Resend(
    apiKey
  );
}

function getFromEmail() {
  return (
    process.env
      .FROM_EMAIL ||
    process.env
      .RESEND_FROM ||
    "onboarding@resend.dev"
  );
}

function getOwnerEmails() {
  const possibleEmails = [
    process.env
      .OWNER_EMAIL,

    "nexarentalsmallorca@gmail.com",
  ];

  return Array.from(
    new Set(
      possibleEmails.filter(
        (
          email
        ): email is string =>
          typeof email ===
            "string" &&
          email.trim() !==
            ""
      )
    )
  );
}

function driverOutcomeLabel(
  driver:
    DriverVerification
) {
  if (
    driver.passenger
  ) {
    return "Passenger — not counted as a driver";
  }

  if (
    driver.outcome ===
    "manual_review"
  ) {
    return "Approved after manual review";
  }

  if (
    driver.outcome ===
    "accepted"
  ) {
    return "Approved driver";
  }

  return "Not approved as a driver";
}

function buildDriverEmailHtml(
  verification:
    VerificationBundle,
  fleetGroup:
    string
) {
  if (
    fleetGroup ===
    "e_bike"
  ) {
    return `
      <div style="background:#f8fafc;border:1px solid #cbd5e1;padding:12px;border-radius:10px;">
        Driving-licence verification is not required for this e-bike booking.
      </div>
    `;
  }

  if (
    verification
      .drivers
      .length ===
    0
  ) {
    return `
      <div style="background:#fff7ed;border:1px solid #fb923c;padding:12px;border-radius:10px;">
        No driver verification sessions were found.
        Check the booking manually before scooter assignment.
      </div>
    `;
  }

  return verification
    .drivers
    .map(
      (
        driver
      ) => {
        const documents =
          driver.documents;

        const statusColor =
          driver.passenger
            ? "#2563eb"
            : driver.approved
              ? "#15803d"
              : "#b91c1c";

        return `
          <div style="border:1px solid #d1d5db;border-radius:10px;padding:14px;margin:12px 0;">
            <h3 style="margin:0 0 8px 0;">
              Driver ${driver.driverIndex}: ${safeText(
                driver.driverName
              )}
            </h3>

            <p style="color:${statusColor};">
              <b>${safeText(
                driverOutcomeLabel(
                  driver
                )
              )}</b>
            </p>

            <p><b>Verification outcome:</b> ${safeText(
              driver.outcome
            )}</p>

            <p><b>Session status:</b> ${safeText(
              driver.sessionStatus
            )}</p>

            <p><b>Identity type:</b> ${safeText(
              documents.identityType ||
              "-"
            )}</p>

            <p><b>Phone / WhatsApp:</b> ${safeText(
              driver.phone ||
              "-"
            )}</p>

            <p><b>Email:</b> ${safeText(
              driver.email ||
              "-"
            )}</p>

            <p><b>Home address:</b> ${safeText(
              driver.address ||
              "-"
            )}</p>

            <p><b>Driving licence front:</b> ${safeText(
              documents.dlFrontName ||
              "-"
            )}</p>

            <p><b>Driving licence front path:</b> ${safeText(
              documents.dlFrontPath ||
              "-"
            )}</p>

            <p><b>Driving licence back:</b> ${safeText(
              documents.dlBackName ||
              "-"
            )}</p>

            <p><b>Driving licence back path:</b> ${safeText(
              documents.dlBackPath ||
              "-"
            )}</p>

            <p><b>ID/passport front:</b> ${safeText(
              documents.idFrontName ||
              "-"
            )}</p>

            <p><b>ID/passport front path:</b> ${safeText(
              documents.idFrontPath ||
              "-"
            )}</p>

            <p><b>ID back:</b> ${safeText(
              documents.idBackName ||
              "-"
            )}</p>

            <p><b>ID back path:</b> ${safeText(
              documents.idBackPath ||
              "-"
            )}</p>
          </div>
        `;
      }
    )
    .join(
      ""
    );
}

function deliveryMethodLabel(details: DeliveryDetails) {
  return details.serviceMethod === "airport_delivery"
    ? "Airport delivery"
    : "Hotel / Airbnb delivery";
}

function buildDeliveryEmailHtml(details: DeliveryDetails | null) {
  if (!details) return "";

  const mapsUrl = safeWebUrl(
    details.hotelGoogleMapsUrl || details.airbnbGoogleMapsUrl
  );

  const destinationName =
    details.destinationKind === "hotel"
      ? details.hotelName || "Hotel"
      : details.destinationKind === "airbnb"
        ? "Airbnb / private address"
        : details.serviceMethod === "airport_delivery"
          ? "Palma de Mallorca Airport"
          : "Delivery address";

  const address =
    details.deliveryAddress ||
    details.hotelAddress ||
    details.airbnbAddress ||
    "-";

  const hotelPhotos = details.hotelPhotos
    .map((photo, index) => {
      const safePhoto = safeWebUrl(photo);
      return safePhoto
        ? `<a href="${safeText(safePhoto)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin:0 8px 8px 0;"><img src="${safeText(safePhoto)}" alt="Hotel photo ${index + 1}" style="width:150px;height:100px;object-fit:cover;border-radius:8px;border:1px solid #d1d5db;"/></a>`
        : "";
    })
    .join("");

  return `
    <div style="background:#fff7ed;border:1px solid #fb923c;padding:16px;border-radius:10px;margin:16px 0;">
      <h2 style="margin:0 0 10px;color:#c2410c;">🚚 Delivery booking</h2>
      <p><b>Service:</b> ${safeText(deliveryMethodLabel(details))}</p>
      <p><b>Town / area:</b> ${safeText(details.deliveryArea || "-")}</p>
      <p><b>Destination type:</b> ${safeText(details.destinationKind || "-")}</p>
      <p><b>Destination:</b> ${safeText(destinationName)}</p>
      <p><b>Full delivery address:</b> ${safeText(address)}</p>
      ${details.hotelRoom ? `<p><b>Hotel room:</b> ${safeText(details.hotelRoom)}</p>` : ""}
      ${details.hotelPlaceId ? `<p><b>Hotel Google place ID:</b> ${safeText(details.hotelPlaceId)}</p>` : ""}
      ${details.airbnbStreetName ? `<p><b>Street:</b> ${safeText(details.airbnbStreetName)} ${safeText(details.airbnbStreetNumber)}</p>` : ""}
      ${details.airbnbBlockNumber ? `<p><b>Block:</b> ${safeText(details.airbnbBlockNumber)}</p>` : ""}
      ${details.airbnbBuildingName ? `<p><b>Building:</b> ${safeText(details.airbnbBuildingName)}</p>` : ""}
      ${details.airbnbFloor ? `<p><b>Floor:</b> ${safeText(details.airbnbFloor)}</p>` : ""}
      ${details.airbnbDoorNumber ? `<p><b>Door:</b> ${safeText(details.airbnbDoorNumber)}</p>` : ""}
      ${details.airbnbPostalCode ? `<p><b>Postal code:</b> ${safeText(details.airbnbPostalCode)}</p>` : ""}
      ${details.airbnbCity ? `<p><b>City:</b> ${safeText(details.airbnbCity)}</p>` : ""}
      ${details.airbnbPlaceId ? `<p><b>Address Google place ID:</b> ${safeText(details.airbnbPlaceId)}</p>` : ""}
      <p><b>Delivery time:</b> ${safeText(details.deliveryTime || "-")}</p>
      <p><b>Collection time:</b> ${safeText(details.collectionTime || details.officeReturnTime || "-")}</p>
      ${details.airportReturnMethod ? `<p><b>Airport return method:</b> ${safeText(details.airportReturnMethod)}</p>` : ""}
      ${mapsUrl ? `<p><a href="${safeText(mapsUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 14px;border-radius:7px;font-weight:700;">Open location in Google Maps</a></p>` : ""}
      ${hotelPhotos ? `<div style="margin-top:12px;"><b>Hotel photos:</b><br/>${hotelPhotos}</div>` : ""}
    </div>
  `;
}

async function sendOwnerEmail(
  pi:
    Stripe.PaymentIntent,
  bookingRowId:
    string |
    number |
    undefined,
  verification:
    VerificationBundle,
  deliveryDetails:
    DeliveryDetails | null
) {
  const resend =
    getResendClient();

  const metadata =
    pi.metadata ||
    {};

  const payment =
    getPaymentSummary(
      pi
    );

  const quantity =
    normalizeQuantity(
      metadataText(
        metadata,
        "quantity"
      )
    );

  const currency =
    cleanCurrency(
      pi.currency
    );

  const bookingId =
    getBookingId(
      pi
    );

  const fleetGroup =
    getFleetGroup(
      pi
    );

  const holdId =
    getHoldId(
      pi
    );

  const passengerIndexes =
    verification
      .passengerDriverIndexes
      .length >
    0
      ? verification
          .passengerDriverIndexes
          .join(
            ", "
          )
      : "-";

  const driverHtml =
    buildDriverEmailHtml(
      verification,
      fleetGroup
    );

  const deliveryHtml =
    buildDeliveryEmailHtml(
      deliveryDetails
    );

  const {
    data,
    error,
  } =
    await resend
      .emails
      .send({
        from:
          `Nexa Bookings <${getFromEmail()}>`,

        to:
          getOwnerEmails(),

        subject:
          `${deliveryDetails ? "🚚 New delivery booking paid" : "✅ New booking paid"} — ${quantity} scooter${
            quantity ===
              1
              ? ""
              : "s"
          }`,

        html: `
          <div style="font-family:Arial,sans-serif;line-height:1.6;color:#111;">
            <h2 style="color:#f97316;">
              New paid booking received ✅
            </h2>

            <div style="background:#ecfdf3;border:1px solid #22c55e;padding:12px;border-radius:10px;margin-bottom:16px;">
              <b>Payment received successfully.</b><br/>
              Exact scooter codes have not been assigned automatically.
              Assign the scooters manually from the admin system.
            </div>

            <p><b>Booking ID:</b> ${safeText(
              bookingId
            )}</p>

            <p><b>Database row:</b> ${safeText(
              bookingRowId ||
              "-"
            )}</p>

            <p><b>PaymentIntent:</b> ${safeText(
              pi.id
            )}</p>

            <p><b>Payment hold:</b> ${safeText(
              holdId ||
              "-"
            )}</p>

            <hr/>

            <p><b>Customer:</b> ${safeText(
              metadataText(
                metadata,
                "customer_name"
              ) ||
              "-"
            )}</p>

            <p><b>Email:</b> ${safeText(
              metadataText(
                metadata,
                "customer_email"
              ) ||
              "-"
            )}</p>

            <p><b>Phone:</b> ${safeText(
              metadataText(
                metadata,
                "phone"
              ) ||
              "-"
            )}</p>

            <hr/>

            ${deliveryHtml}

            ${deliveryDetails ? "<hr/>" : ""}

            <p><b>Vehicle category:</b> ${safeText(
              getPublicVehicleName(
                pi
              )
            )}</p>

            <p><b>Fleet group:</b> ${safeText(
              fleetGroup ||
              "-"
            )}</p>

            <p><b>Originally requested scooters:</b>
              ${verification.requestedQuantity}
            </p>

            <p><b>Final confirmed scooters:</b>
              ${quantity}
            </p>

            <p><b>Approved drivers:</b>
              ${verification.approvedCount}
            </p>

            <p><b>Rejected drivers:</b>
              ${verification.rejectedCount}
            </p>

            <p><b>Passengers:</b>
              ${verification.passengerCount}
            </p>

            <p><b>Passenger driver indexes:</b>
              ${safeText(
                passengerIndexes
              )}
            </p>

            <p><b>Exact scooter assignment:</b>
              Manual assignment required
            </p>

            <p><b>Plan:</b> ${safeText(
              metadataText(
                metadata,
                "plan"
              ) ||
              "-"
            )}</p>

            <p><b>Days:</b> ${safeText(
              metadataText(
                metadata,
                "days"
              ) ||
              "-"
            )}</p>

            <p><b>Rate per day:</b> ${safeText(
              metadataText(
                metadata,
                "rate_per_day"
              ) ||
              "-"
            )}</p>

            <p><b>Pickup:</b> ${safeText(
              formatDate(
                metadataText(
                  metadata,
                  "pickup_date"
                )
              )
            )} at ${safeText(
              metadataText(
                metadata,
                "pickup_time"
              ) ||
              "-"
            )}</p>

            <p><b>Drop-off:</b> ${safeText(
              formatDate(
                metadataText(
                  metadata,
                  "dropoff_date"
                )
              )
            )} at ${safeText(
              metadataText(
                metadata,
                "dropoff_time"
              ) ||
              "-"
            )}</p>

            <p><b>Pickup location:</b> ${safeText(
              metadataText(
                metadata,
                "pickup_location"
              ) ||
              "-"
            )}</p>

            <p><b>Available after hold:</b> ${safeText(
              metadataText(
                metadata,
                "available_after_hold",
                "available_count"
              ) ||
              "-"
            )}</p>

            <p><b>Total online fleet:</b> ${safeText(
              metadataText(
                metadata,
                "total_online_fleet",
                "total_fleet"
              ) ||
              "-"
            )}</p>

            <p><b>Notes:</b> ${safeText(
              metadataText(
                metadata,
                "notes"
              ) ||
              "-"
            )}</p>

            <hr/>

            <h2>Driver verification and documents</h2>

            ${driverHtml}

            <hr/>

            <p><b>Total rental amount:</b>
              ${moneyFromCents(
                deliveryDetails?.rentalAmountCents ?? payment.totalAmount
              )}
              ${currency}
            </p>

            ${deliveryDetails ? `
              <p><b>Delivery fee:</b>
                ${moneyFromCents(deliveryDetails.deliveryFeeCents)} ${currency}
              </p>
              <p><b>Collection fee:</b>
                ${moneyFromCents(deliveryDetails.collectionFeeCents)} ${currency}
              </p>
              <p><b>Total delivery fees:</b>
                ${moneyFromCents(deliveryDetails.serviceFeesCents)} ${currency}
              </p>
              <p><b>Total amount paid online:</b>
                ${moneyFromCents(payment.totalAmount)} ${currency}
              </p>
            ` : ""}

            <p><b>Amount paid online:</b>
              ${moneyFromCents(
                payment.amountPaid
              )}
              ${currency}
            </p>

            <p><b>Remaining rental amount:</b>
              ${moneyFromCents(
                payment.remainingAmount
              )}
              ${currency}
            </p>

            <p><b>Rental fully paid:</b>
              ${
                payment.fullyPaid
                  ? "Yes"
                  : "No"
              }
            </p>

            <p><b>Marketing opt-in:</b> ${safeText(
              metadataText(
                metadata,
                "marketing_opt_in"
              ) ||
              "no"
            )}</p>
          </div>
        `,
      });

  if (
    error
  ) {
    throw new Error(
      `Owner confirmation email failed: ${error.message}`
    );
  }

  console.log(
    "OWNER EMAIL SENT:",
    data
  );
}

const NEXA_CUSTOMER_EMAIL_COPY = {
  "en": {
    "title": "Booking confirmed",
    "sub": "Your booking is confirmed. We look forward to welcoming you to Mallorca.",
    "hi": "Hi",
    "thank": "Thank you for choosing",
    "here": "Here are the details of your upcoming ride.",
    "ref": "BOOKING REFERENCE",
    "details": "Booking details",
    "booked": "BOOKED VEHICLE",
    "scooter": "scooter",
    "days": "day rental",
    "pickup": "Pickup",
    "return": "Return",
    "location": "Location",
    "office": "Magaluf office",
    "map": "View pickup location · Google Maps",
    "payment": "Payment summary",
    "rental": "Rental total",
    "paid": "Paid online",
    "before": "Before your ride",
    "docs": "Bring your original valid driving licence and passport or national ID.",
    "deposit": "A refundable €150 security deposit per scooter is handled at pickup, separately from the rental payment.",
    "questions": "Questions? Just reply to this email.",
    "soon": "We look forward to seeing you soon.",
    "team": "NEXA Rentals Team",
    "deliverytitle": "Delivery booking confirmed",
    "deliverySub": "Your scooter delivery is confirmed. We look forward to welcoming you to Mallorca.",
    "deliveryIntro": "Here are your delivery and rental details.",
    "delivery": "Delivery",
    "collection": "Collection",
    "deliveryTo": "Delivery to",
    "collectionFrom": "Collection from",
    "sameAddress": "Same delivery address",
    "trafficA": "Your selected delivery time is",
    "trafficB": "Please allow approximately 10–15 minutes earlier or later due to traffic conditions.",
    "trafficC": "We aim to arrive at your scheduled time.",
    "deliveryCharge": "Delivery charge",
    "collectionCharge": "Collection charge",
    "free": "Free",
    "handover": "A refundable €150 security deposit per scooter is handled at scooter handover, separately from the rental payment.",
    "arrive": "We look forward to meeting you at your selected delivery location."
  },
  "es": {
    "title": "Reserva confirmada",
    "sub": "Tu reserva está confirmada. Te esperamos en Mallorca.",
    "hi": "Hola",
    "thank": "Gracias por elegir",
    "here": "Estos son los detalles de tu próximo viaje.",
    "ref": "REFERENCIA DE RESERVA",
    "details": "Detalles de la reserva",
    "booked": "VEHÍCULO RESERVADO",
    "scooter": "scooter",
    "days": "día(s) de alquiler",
    "pickup": "Recogida",
    "return": "Devolución",
    "location": "Ubicación",
    "office": "oficina de Magaluf",
    "map": "Ver ubicación de recogida · Google Maps",
    "payment": "Resumen de pago",
    "rental": "Total del alquiler",
    "paid": "Pagado online",
    "before": "Antes de tu viaje",
    "docs": "Trae tu permiso de conducir original y válido, y tu pasaporte o DNI.",
    "deposit": "Se requiere una fianza reembolsable de 150 € por scooter al recogerlo, independiente del pago del alquiler.",
    "questions": "¿Dudas? Responde a este correo.",
    "soon": "Te esperamos pronto.",
    "team": "Equipo de NEXA Rentals",
    "deliverytitle": "Reserva con entrega confirmada",
    "deliverySub": "La entrega de tu scooter está confirmada. Te esperamos en Mallorca.",
    "deliveryIntro": "Estos son los detalles de tu entrega y alquiler.",
    "delivery": "Entrega",
    "collection": "Recogida",
    "deliveryTo": "Entregar en",
    "collectionFrom": "Recoger en",
    "sameAddress": "Misma dirección de entrega",
    "trafficA": "La hora de entrega seleccionada es",
    "trafficB": "Por el tráfico, podemos llegar unos 10–15 minutos antes o después.",
    "trafficC": "Intentaremos llegar a la hora prevista.",
    "deliveryCharge": "Coste de entrega",
    "collectionCharge": "Coste de recogida",
    "free": "Gratis",
    "handover": "Se requiere una fianza reembolsable de 150 € por scooter al entregarlo, independiente del alquiler.",
    "arrive": "Nos vemos en el lugar de entrega elegido."
  },
  "de": {
    "title": "Buchung bestätigt",
    "sub": "Deine Buchung ist bestätigt. Wir freuen uns, dich auf Mallorca zu begrüßen.",
    "hi": "Hallo",
    "thank": "Vielen Dank, dass du dich für",
    "here": "Hier sind die Details deiner Fahrt.",
    "ref": "BUCHUNGSREFERENZ",
    "details": "Buchungsdetails",
    "booked": "GEBUCHTES FAHRZEUG",
    "scooter": "Scooter",
    "days": "Miettag(e)",
    "pickup": "Abholung",
    "return": "Rückgabe",
    "location": "Standort",
    "office": "Büro in Magaluf",
    "map": "Abholort in Google Maps anzeigen",
    "payment": "Zahlungsübersicht",
    "rental": "Mietbetrag gesamt",
    "paid": "Online bezahlt",
    "before": "Vor deiner Fahrt",
    "docs": "Bitte bring deinen gültigen Originalführerschein und Reisepass oder Personalausweis mit.",
    "deposit": "Bei der Übergabe wird eine erstattbare Kaution von 150 € pro Scooter fällig, getrennt vom Mietpreis.",
    "questions": "Fragen? Antworte einfach auf diese E-Mail.",
    "soon": "Wir freuen uns auf dich.",
    "team": "NEXA Rentals Team",
    "deliverytitle": "Lieferbuchung bestätigt",
    "deliverySub": "Deine Scooter-Lieferung ist bestätigt. Wir freuen uns auf dich auf Mallorca.",
    "deliveryIntro": "Hier sind deine Liefer- und Mietdetails.",
    "delivery": "Lieferung",
    "collection": "Abholung",
    "deliveryTo": "Lieferung an",
    "collectionFrom": "Abholung von",
    "sameAddress": "Gleiche Lieferadresse",
    "trafficA": "Deine gewählte Lieferzeit ist",
    "trafficB": "Verkehrsbedingt kann die Ankunft etwa 10–15 Minuten früher oder später sein.",
    "trafficC": "Wir bemühen uns, pünktlich zu sein.",
    "deliveryCharge": "Liefergebühr",
    "collectionCharge": "Abholgebühr",
    "free": "Kostenlos",
    "handover": "Die erstattbare Kaution von 150 € pro Scooter wird bei der Übergabe erhoben, getrennt vom Mietpreis.",
    "arrive": "Wir sehen uns am gewählten Lieferort."
  },
  "fr": {
    "title": "Réservation confirmée",
    "sub": "Votre réservation est confirmée. Nous serons ravis de vous accueillir à Majorque.",
    "hi": "Bonjour",
    "thank": "Merci d’avoir choisi",
    "here": "Voici les détails de votre location.",
    "ref": "RÉFÉRENCE DE RÉSERVATION",
    "details": "Détails de la réservation",
    "booked": "VÉHICULE RÉSERVÉ",
    "scooter": "scooter",
    "days": "jour(s) de location",
    "pickup": "Retrait",
    "return": "Retour",
    "location": "Lieu",
    "office": "agence de Magaluf",
    "map": "Voir le lieu de retrait · Google Maps",
    "payment": "Récapitulatif du paiement",
    "rental": "Total de la location",
    "paid": "Payé en ligne",
    "before": "Avant votre départ",
    "docs": "Apportez votre permis de conduire original en cours de validité et votre passeport ou carte d’identité.",
    "deposit": "Une caution remboursable de 150 € par scooter sera demandée au retrait, séparément du paiement de la location.",
    "questions": "Des questions ? Répondez à cet e-mail.",
    "soon": "À très bientôt.",
    "team": "Équipe NEXA Rentals",
    "deliverytitle": "Livraison confirmée",
    "deliverySub": "La livraison de votre scooter est confirmée. Nous serons ravis de vous accueillir à Majorque.",
    "deliveryIntro": "Voici les détails de votre livraison et location.",
    "delivery": "Livraison",
    "collection": "Récupération",
    "deliveryTo": "Livraison à",
    "collectionFrom": "Récupération à",
    "sameAddress": "Même adresse que la livraison",
    "trafficA": "Votre heure de livraison choisie est",
    "trafficB": "Selon la circulation, nous pouvons arriver environ 10 à 15 minutes avant ou après.",
    "trafficC": "Nous ferons notre possible pour arriver à l’heure prévue.",
    "deliveryCharge": "Frais de livraison",
    "collectionCharge": "Frais de récupération",
    "free": "Gratuit",
    "handover": "La caution remboursable de 150 € par scooter est demandée lors de la remise, séparément du paiement de la location.",
    "arrive": "À bientôt à l’adresse de livraison choisie."
  },
  "it": {
    "title": "Prenotazione confermata",
    "sub": "La tua prenotazione è confermata. Ti aspettiamo a Maiorca.",
    "hi": "Ciao",
    "thank": "Grazie per aver scelto",
    "here": "Ecco i dettagli del tuo noleggio.",
    "ref": "RIFERIMENTO PRENOTAZIONE",
    "details": "Dettagli prenotazione",
    "booked": "VEICOLO PRENOTATO",
    "scooter": "scooter",
    "days": "giorno/i di noleggio",
    "pickup": "Ritiro",
    "return": "Restituzione",
    "location": "Luogo",
    "office": "ufficio di Magaluf",
    "map": "Vedi luogo di ritiro · Google Maps",
    "payment": "Riepilogo pagamento",
    "rental": "Totale noleggio",
    "paid": "Pagato online",
    "before": "Prima di partire",
    "docs": "Porta la patente originale valida e il passaporto o documento d’identità.",
    "deposit": "È richiesto un deposito cauzionale rimborsabile di 150 € per scooter al ritiro, separato dal pagamento del noleggio.",
    "questions": "Domande? Rispondi a questa email.",
    "soon": "A presto.",
    "team": "Team NEXA Rentals",
    "deliverytitle": "Prenotazione con consegna confermata",
    "deliverySub": "La consegna del tuo scooter è confermata. Ti aspettiamo a Maiorca.",
    "deliveryIntro": "Ecco i dettagli della consegna e del noleggio.",
    "delivery": "Consegna",
    "collection": "Ritiro",
    "deliveryTo": "Consegna a",
    "collectionFrom": "Ritiro da",
    "sameAddress": "Stesso indirizzo della consegna",
    "trafficA": "L’orario di consegna scelto è",
    "trafficB": "A causa del traffico potremmo arrivare circa 10–15 minuti prima o dopo.",
    "trafficC": "Faremo il possibile per arrivare all’orario previsto.",
    "deliveryCharge": "Costo consegna",
    "collectionCharge": "Costo ritiro",
    "free": "Gratis",
    "handover": "Il deposito cauzionale rimborsabile di 150 € per scooter viene richiesto alla consegna, separatamente dal noleggio.",
    "arrive": "Ci vediamo all’indirizzo scelto."
  },
  "nl": {
    "title": "Boeking bevestigd",
    "sub": "Je boeking is bevestigd. We verwelkomen je graag op Mallorca.",
    "hi": "Hallo",
    "thank": "Bedankt dat je voor",
    "here": "Hier zijn de gegevens van je rit.",
    "ref": "BOEKINGSREFERENTIE",
    "details": "Boekingsgegevens",
    "booked": "GEBOEKT VOERTUIG",
    "scooter": "scooter",
    "days": "huurdag(en)",
    "pickup": "Ophalen",
    "return": "Terugbrengen",
    "location": "Locatie",
    "office": "kantoor Magaluf",
    "map": "Ophaallocatie bekijken · Google Maps",
    "payment": "Betalingsoverzicht",
    "rental": "Totaal huur",
    "paid": "Online betaald",
    "before": "Voor je rit",
    "docs": "Neem je originele geldige rijbewijs en paspoort of identiteitskaart mee.",
    "deposit": "Bij het ophalen betaal je een terugbetaalbare borg van €150 per scooter, los van de huurbetaling.",
    "questions": "Vragen? Beantwoord deze e-mail.",
    "soon": "Tot binnenkort.",
    "team": "NEXA Rentals Team",
    "deliverytitle": "Bezorgboeking bevestigd",
    "deliverySub": "De bezorging van je scooter is bevestigd. We zien je graag op Mallorca.",
    "deliveryIntro": "Hier zijn je bezorg- en huurgegevens.",
    "delivery": "Bezorging",
    "collection": "Ophalen",
    "deliveryTo": "Bezorgadres",
    "collectionFrom": "Ophaaladres",
    "sameAddress": "Hetzelfde bezorgadres",
    "trafficA": "Je gekozen bezorgtijd is",
    "trafficB": "Door verkeer kunnen we ongeveer 10–15 minuten eerder of later aankomen.",
    "trafficC": "We streven ernaar op tijd te zijn.",
    "deliveryCharge": "Bezorgkosten",
    "collectionCharge": "Ophaalkosten",
    "free": "Gratis",
    "handover": "De terugbetaalbare borg van €150 per scooter wordt bij overdracht betaald, los van de huur.",
    "arrive": "Tot op het gekozen bezorgadres."
  },
  "pl": {
    "title": "Rezerwacja potwierdzona",
    "sub": "Twoja rezerwacja została potwierdzona. Do zobaczenia na Majorce.",
    "hi": "Cześć",
    "thank": "Dziękujemy za wybranie",
    "here": "Oto szczegóły Twojego wynajmu.",
    "ref": "NUMER REZERWACJI",
    "details": "Szczegóły rezerwacji",
    "booked": "ZAREZERWOWANY POJAZD",
    "scooter": "skuter",
    "days": "dzień/dni wynajmu",
    "pickup": "Odbiór",
    "return": "Zwrot",
    "location": "Lokalizacja",
    "office": "biuro w Magaluf",
    "map": "Zobacz miejsce odbioru · Google Maps",
    "payment": "Podsumowanie płatności",
    "rental": "Łączny koszt wynajmu",
    "paid": "Zapłacono online",
    "before": "Przed jazdą",
    "docs": "Zabierz oryginał ważnego prawa jazdy oraz paszport lub dowód osobisty.",
    "deposit": "Przy odbiorze wymagana jest zwrotna kaucja 150 € za skuter, oddzielnie od opłaty za wynajem.",
    "questions": "Pytania? Odpowiedz na tę wiadomość.",
    "soon": "Do zobaczenia wkrótce.",
    "team": "Zespół NEXA Rentals",
    "deliverytitle": "Rezerwacja z dostawą potwierdzona",
    "deliverySub": "Dostawa skutera została potwierdzona. Do zobaczenia na Majorce.",
    "deliveryIntro": "Oto szczegóły dostawy i wynajmu.",
    "delivery": "Dostawa",
    "collection": "Odbiór",
    "deliveryTo": "Dostawa do",
    "collectionFrom": "Odbiór z",
    "sameAddress": "Ten sam adres dostawy",
    "trafficA": "Wybrana godzina dostawy to",
    "trafficB": "Z powodu ruchu drogowego możemy przyjechać około 10–15 minut wcześniej lub później.",
    "trafficC": "Postaramy się dotrzeć o wybranej godzinie.",
    "deliveryCharge": "Opłata za dostawę",
    "collectionCharge": "Opłata za odbiór",
    "free": "Gratis",
    "handover": "Zwrotna kaucja 150 € za skuter jest pobierana przy przekazaniu, niezależnie od opłaty za wynajem.",
    "arrive": "Do zobaczenia w wybranym miejscu dostawy."
  },
  "pt": {
    "title": "Reserva confirmada",
    "sub": "A sua reserva está confirmada. Esperamos recebê-lo em Maiorca.",
    "hi": "Olá",
    "thank": "Obrigado por escolher",
    "here": "Aqui estão os detalhes do seu aluguer.",
    "ref": "REFERÊNCIA DA RESERVA",
    "details": "Detalhes da reserva",
    "booked": "VEÍCULO RESERVADO",
    "scooter": "scooter",
    "days": "dia(s) de aluguer",
    "pickup": "Levantamento",
    "return": "Devolução",
    "location": "Localização",
    "office": "escritório de Magaluf",
    "map": "Ver local de levantamento · Google Maps",
    "payment": "Resumo do pagamento",
    "rental": "Total do aluguer",
    "paid": "Pago online",
    "before": "Antes da viagem",
    "docs": "Traga a carta de condução original válida e o passaporte ou cartão de cidadão.",
    "deposit": "É necessária uma caução reembolsável de 150 € por scooter na entrega, separada do pagamento do aluguer.",
    "questions": "Dúvidas? Responda a este e-mail.",
    "soon": "Até breve.",
    "team": "Equipa NEXA Rentals",
    "deliverytitle": "Reserva com entrega confirmada",
    "deliverySub": "A entrega da sua scooter está confirmada. Até breve em Maiorca.",
    "deliveryIntro": "Aqui estão os detalhes da entrega e aluguer.",
    "delivery": "Entrega",
    "collection": "Recolha",
    "deliveryTo": "Entregar em",
    "collectionFrom": "Recolher em",
    "sameAddress": "Mesmo endereço de entrega",
    "trafficA": "A hora de entrega selecionada é",
    "trafficB": "O trânsito pode causar uma chegada cerca de 10–15 minutos antes ou depois.",
    "trafficC": "Tentaremos chegar à hora prevista.",
    "deliveryCharge": "Taxa de entrega",
    "collectionCharge": "Taxa de recolha",
    "free": "Grátis",
    "handover": "A caução reembolsável de 150 € por scooter é cobrada no momento da entrega, separada do aluguer.",
    "arrive": "Até breve no local de entrega escolhido."
  },
  "sv": {
    "title": "Bokning bekräftad",
    "sub": "Din bokning är bekräftad. Vi ser fram emot att välkomna dig till Mallorca.",
    "hi": "Hej",
    "thank": "Tack för att du valde",
    "here": "Här är detaljerna för din resa.",
    "ref": "BOKNINGSREFERENS",
    "details": "Bokningsuppgifter",
    "booked": "BOKAT FORDON",
    "scooter": "skoter",
    "days": "hyresdag(ar)",
    "pickup": "Hämtning",
    "return": "Återlämning",
    "location": "Plats",
    "office": "kontoret i Magaluf",
    "map": "Visa hämtningsplats · Google Maps",
    "payment": "Betalningsöversikt",
    "rental": "Totalt hyresbelopp",
    "paid": "Betalt online",
    "before": "Inför din resa",
    "docs": "Ta med ditt giltiga körkort i original samt pass eller nationellt ID-kort.",
    "deposit": "En återbetalningsbar deposition på 150 € per skoter betalas vid hämtning, separat från hyran.",
    "questions": "Frågor? Svara på detta mejl.",
    "soon": "Vi ses snart.",
    "team": "NEXA Rentals Team",
    "deliverytitle": "Leveransbokning bekräftad",
    "deliverySub": "Din skoterleverans är bekräftad. Vi ses på Mallorca.",
    "deliveryIntro": "Här är dina leverans- och hyresuppgifter.",
    "delivery": "Leverans",
    "collection": "Upphämtning",
    "deliveryTo": "Leverans till",
    "collectionFrom": "Upphämtning från",
    "sameAddress": "Samma leveransadress",
    "trafficA": "Din valda leveranstid är",
    "trafficB": "Trafiken kan göra att vi anländer cirka 10–15 minuter tidigare eller senare.",
    "trafficC": "Vi siktar på den avtalade tiden.",
    "deliveryCharge": "Leveransavgift",
    "collectionCharge": "Upphämtningsavgift",
    "free": "Gratis",
    "handover": "En återbetalningsbar deposition på 150 € per skoter betalas vid överlämning, separat från hyran.",
    "arrive": "Vi ses på den valda leveransplatsen."
  },
  "da": {
    "title": "Booking bekræftet",
    "sub": "Din booking er bekræftet. Vi glæder os til at byde dig velkommen på Mallorca.",
    "hi": "Hej",
    "thank": "Tak fordi du valgte",
    "here": "Her er oplysningerne om din tur.",
    "ref": "BOOKINGREFERENCE",
    "details": "Bookingoplysninger",
    "booked": "BOOKET KØRETØJ",
    "scooter": "scooter",
    "days": "lejedag(e)",
    "pickup": "Afhentning",
    "return": "Aflevering",
    "location": "Sted",
    "office": "kontoret i Magaluf",
    "map": "Se afhentningssted · Google Maps",
    "payment": "Betalingsoversigt",
    "rental": "Samlet leje",
    "paid": "Betalt online",
    "before": "Før din tur",
    "docs": "Medbring dit originale gyldige kørekort og pas eller nationalt ID-kort.",
    "deposit": "Der betales et refunderbart depositum på 150 € pr. scooter ved afhentning, separat fra lejen.",
    "questions": "Spørgsmål? Svar på denne e-mail.",
    "soon": "Vi glæder os til at se dig.",
    "team": "NEXA Rentals Team",
    "deliverytitle": "Leveringsbooking bekræftet",
    "deliverySub": "Din scooterlevering er bekræftet. Vi ses på Mallorca.",
    "deliveryIntro": "Her er dine leverings- og lejeoplysninger.",
    "delivery": "Levering",
    "collection": "Afhentning",
    "deliveryTo": "Levering til",
    "collectionFrom": "Afhentning fra",
    "sameAddress": "Samme leveringsadresse",
    "trafficA": "Din valgte leveringstid er",
    "trafficB": "Trafik kan betyde ankomst cirka 10–15 minutter tidligere eller senere.",
    "trafficC": "Vi sigter mod det aftalte tidspunkt.",
    "deliveryCharge": "Leveringsgebyr",
    "collectionCharge": "Afhentningsgebyr",
    "free": "Gratis",
    "handover": "Refunderbart depositum på 150 € pr. scooter betales ved overdragelsen, separat fra lejen.",
    "arrive": "Vi ses på den valgte leveringsadresse."
  },
  "no": {
    "title": "Bestilling bekreftet",
    "sub": "Bestillingen din er bekreftet. Vi gleder oss til å ønske deg velkommen til Mallorca.",
    "hi": "Hei",
    "thank": "Takk for at du valgte",
    "here": "Her er detaljene for turen din.",
    "ref": "BESTILLINGSREFERANSE",
    "details": "Bestillingsdetaljer",
    "booked": "BESTILT KJØRETØY",
    "scooter": "scooter",
    "days": "leiedag(er)",
    "pickup": "Henting",
    "return": "Retur",
    "location": "Sted",
    "office": "kontoret i Magaluf",
    "map": "Se hentested · Google Maps",
    "payment": "Betalingsoversikt",
    "rental": "Total leie",
    "paid": "Betalt på nett",
    "before": "Før turen",
    "docs": "Ta med gyldig originalt førerkort og pass eller nasjonalt ID-kort.",
    "deposit": "Et refunderbart depositum på 150 € per scooter betales ved henting, separat fra leien.",
    "questions": "Spørsmål? Svar på denne e-posten.",
    "soon": "Vi sees snart.",
    "team": "NEXA Rentals Team",
    "deliverytitle": "Leveringsbestilling bekreftet",
    "deliverySub": "Scooterleveringen din er bekreftet. Vi sees på Mallorca.",
    "deliveryIntro": "Her er leverings- og leiedetaljene dine.",
    "delivery": "Levering",
    "collection": "Henting",
    "deliveryTo": "Levering til",
    "collectionFrom": "Henting fra",
    "sameAddress": "Samme leveringsadresse",
    "trafficA": "Din valgte leveringstid er",
    "trafficB": "Trafikk kan føre til ankomst omtrent 10–15 minutter før eller etter.",
    "trafficC": "Vi forsøker å komme til avtalt tid.",
    "deliveryCharge": "Leveringsgebyr",
    "collectionCharge": "Hentegebyr",
    "free": "Gratis",
    "handover": "Et refunderbart depositum på 150 € per scooter betales ved overlevering, separat fra leien.",
    "arrive": "Vi sees på den valgte leveringsadressen."
  },
  "cs": {
    "title": "Rezervace potvrzena",
    "sub": "Vaše rezervace je potvrzena. Těšíme se na vás na Mallorce.",
    "hi": "Dobrý den",
    "thank": "Děkujeme, že jste si vybrali",
    "here": "Zde jsou podrobnosti vaší jízdy.",
    "ref": "ČÍSLO REZERVACE",
    "details": "Podrobnosti rezervace",
    "booked": "REZERVOVANÉ VOZIDLO",
    "scooter": "skútr",
    "days": "den/dnů pronájmu",
    "pickup": "Vyzvednutí",
    "return": "Vrácení",
    "location": "Místo",
    "office": "kancelář v Magalufu",
    "map": "Zobrazit místo vyzvednutí · Google Maps",
    "payment": "Přehled platby",
    "rental": "Celkem za pronájem",
    "paid": "Zaplaceno online",
    "before": "Před jízdou",
    "docs": "Přineste platný originál řidičského průkazu a pas nebo občanský průkaz.",
    "deposit": "Při převzetí je požadována vratná kauce 150 € za skútr, odděleně od platby za pronájem.",
    "questions": "Dotazy? Odpovězte na tento e-mail.",
    "soon": "Brzy na viděnou.",
    "team": "Tým NEXA Rentals",
    "deliverytitle": "Rezervace s doručením potvrzena",
    "deliverySub": "Doručení skútru je potvrzeno. Těšíme se na vás na Mallorce.",
    "deliveryIntro": "Zde jsou informace o doručení a pronájmu.",
    "delivery": "Doručení",
    "collection": "Vyzvednutí",
    "deliveryTo": "Doručení na",
    "collectionFrom": "Vyzvednutí z",
    "sameAddress": "Stejná adresa doručení",
    "trafficA": "Vybraný čas doručení je",
    "trafficB": "Kvůli dopravě můžeme přijet přibližně o 10–15 minut dříve nebo později.",
    "trafficC": "Pokusíme se dorazit v plánovaném čase.",
    "deliveryCharge": "Poplatek za doručení",
    "collectionCharge": "Poplatek za vyzvednutí",
    "free": "Zdarma",
    "handover": "Vratná kauce 150 € za skútr se hradí při předání, odděleně od ceny pronájmu.",
    "arrive": "Těšíme se na vás na zvoleném místě doručení."
  },
  "uk": {
    "title": "Бронювання підтверджено",
    "sub": "Ваше бронювання підтверджено. Чекаємо на вас на Майорці.",
    "hi": "Вітаємо",
    "thank": "Дякуємо, що обрали",
    "here": "Ось деталі вашої поїздки.",
    "ref": "НОМЕР БРОНЮВАННЯ",
    "details": "Деталі бронювання",
    "booked": "ЗАБРОНЬОВАНИЙ ТРАНСПОРТ",
    "scooter": "скутер",
    "days": "день/днів оренди",
    "pickup": "Отримання",
    "return": "Повернення",
    "location": "Місце",
    "office": "офіс у Магалуфі",
    "map": "Переглянути місце отримання · Google Maps",
    "payment": "Підсумок оплати",
    "rental": "Загальна вартість оренди",
    "paid": "Сплачено онлайн",
    "before": "Перед поїздкою",
    "docs": "Візьміть оригінал дійсного водійського посвідчення та паспорт або ID-картку.",
    "deposit": "Під час отримання необхідна поворотна застава 150 € за скутер, окремо від орендної плати.",
    "questions": "Питання? Відповідайте на цей лист.",
    "soon": "До скорої зустрічі.",
    "team": "Команда NEXA Rentals",
    "deliverytitle": "Доставку підтверджено",
    "deliverySub": "Доставку вашого скутера підтверджено. До зустрічі на Майорці.",
    "deliveryIntro": "Ось деталі доставки й оренди.",
    "delivery": "Доставка",
    "collection": "Забір",
    "deliveryTo": "Доставити до",
    "collectionFrom": "Забрати з",
    "sameAddress": "Та сама адреса доставки",
    "trafficA": "Обраний час доставки:",
    "trafficB": "Через дорожній рух ми можемо прибути приблизно на 10–15 хвилин раніше або пізніше.",
    "trafficC": "Намагатимемося прибути вчасно.",
    "deliveryCharge": "Вартість доставки",
    "collectionCharge": "Вартість забору",
    "free": "Безкоштовно",
    "handover": "Поворотна застава 150 € за скутер сплачується під час передачі, окремо від оренди.",
    "arrive": "До зустрічі за обраною адресою доставки."
  }
} as const;

function getNexaCustomerEmailLocale(metadata: Stripe.Metadata) {
  const candidate = metadataText(metadata, "booking_locale", "customer_locale", "locale", "language", "lang").trim().toLowerCase().split(/[-_]/)[0];
  return Object.prototype.hasOwnProperty.call(NEXA_CUSTOMER_EMAIL_COPY,candidate) ? candidate as keyof typeof NEXA_CUSTOMER_EMAIL_COPY : "en";
}
function formatNexaEmailDate(value:string,locale:string) {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return formatDate(value);
  const d = new Date(Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3])));
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear()!==Number(m[1]) || d.getUTCMonth()!==Number(m[2])-1 || d.getUTCDate()!==Number(m[3])) return formatDate(value);
  try { return new Intl.DateTimeFormat(locale,{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}).format(d); } catch { return formatDate(value); }
}
function nexaVehicleImage(fleetGroup:string,vehicleName:string) {
  const normalized = (fleetGroup+" "+vehicleName).toLowerCase();
  // These are the exact public image paths already used by CheckoutClient.tsx.
  if (normalized.includes("kymco") || normalized.includes("sky town") || normalized.includes("skytown")) return "https://www.nexarentals.es/images/kymcocheckout.png";
  if (normalized.includes("symphony") || normalized.includes("sym_") || normalized.includes("sym ")) return "https://www.nexarentals.es/images/checkouts2.png";
  if (normalized.includes("liberty") || normalized.includes("piaggio")) return "https://www.nexarentals.es/images/nexapiaggio.png";
  return "";
}

async function sendCustomerEmail(
  pi: Stripe.PaymentIntent,
  verification: VerificationBundle,
  deliveryDetails: DeliveryDetails | null
) {
  const metadata = pi.metadata || {};
  const customerEmail = metadataText(metadata,"customer_email");
  if (!customerEmail) { console.warn("CUSTOMER EMAIL MISSING:",pi.id); return; }
  const resend = getResendClient();
  const payment = getPaymentSummary(pi);
  const currency = cleanCurrency(pi.currency);
  const locale = getNexaCustomerEmailLocale(metadata);
  const t = NEXA_CUSTOMER_EMAIL_COPY[locale];
  const quantity = normalizeQuantity(metadataText(metadata,"quantity"));
  const bookingId = getBookingId(pi);
  const customerName = metadataText(metadata,"customer_name") || "there";
  const vehicleName = getPublicVehicleName(pi);
  const planLabel = metadataText(metadata,"plan") || `${metadataText(metadata,"days") || "-"} ${t.days}`;
  const deliveryMethod = deliveryDetails?.serviceMethod === "airport_delivery" ? "Palma de Mallorca Airport" : t.delivery;
  const imageUrl = nexaVehicleImage(getFleetGroup(pi),vehicleName);
  const vehicleImageHtml = imageUrl ? `<img class="vehicle-image" src="${safeText(imageUrl)}" width="154" alt="${safeText(vehicleName)}" style="width:154px;max-width:100%;height:auto;display:block;border:0;" />` : "";
  const line = (label: string, value: string, last = false) => `
    <tr><td width="33%" style="width:33%;font-size:14px;color:#7c7c7c;padding:10px 0;vertical-align:top;${last ? "" : "border-bottom:1px solid #e7e7e7;"}">${safeText(label)}</td>
    <td align="right" style="font-size:14px;color:#242424;line-height:1.4;padding:10px 0;overflow-wrap:anywhere;${last ? "" : "border-bottom:1px solid #e7e7e7;"}">${value}</td></tr>`;
  const row = (label: string, value: string, last = false) => `
    <tr><td style="color:${last ? "#242424" : "#7a7a7a"};font-size:14px;${last ? "font-weight:600;" : ""}padding:${last ? "11px" : "10px"} 0;border-top:1px solid #e7e7e7;${last ? "border-bottom:1px solid #e7e7e7;" : ""}">${safeText(label)}</td>
    <td align="right" style="font-size:${last ? "16px" : "14px"};color:#242424;${last ? "font-weight:600;" : ""}padding:${last ? "11px" : "10px"} 0;border-top:1px solid #e7e7e7;${last ? "border-bottom:1px solid #e7e7e7;" : ""}">${safeText(value)}</td></tr>`;
  const pickupValue = `${safeText(formatNexaEmailDate(metadataText(metadata,"pickup_date"),locale))} · ${safeText(metadataText(metadata,"pickup_time") || "-")}`;
  const returnValue = `${safeText(formatNexaEmailDate(metadataText(metadata,"dropoff_date"),locale))} · ${safeText(metadataText(metadata,"dropoff_time") || "-")}`;
  const deliveryTime = deliveryDetails?.deliveryTime || metadataText(metadata,"pickup_time") || "-";
  const collectionTime = deliveryDetails?.collectionTime || deliveryDetails?.officeReturnTime || metadataText(metadata,"dropoff_time") || "-";
  const deliveryValue = `${safeText(formatNexaEmailDate(metadataText(metadata,"pickup_date"),locale))} · ${safeText(deliveryTime)}`;
  const collectionValue = `${safeText(formatNexaEmailDate(metadataText(metadata,"dropoff_date"),locale))} · ${safeText(collectionTime)}`;
  const destinationName = deliveryDetails?.serviceMethod === "airport_delivery" ? "Palma de Mallorca Airport" : deliveryDetails?.destinationKind === "hotel" ? deliveryDetails.hotelName : "";
  const address = deliveryDetails?.deliveryAddress || deliveryDetails?.hotelAddress || deliveryDetails?.airbnbAddress || "";
  const room = deliveryDetails?.hotelRoom ? ` · ${safeText(deliveryDetails.hotelRoom)}` : "";
  const destination = [destinationName, address].filter(Boolean).map((part)=>safeText(part)).join("<br />") + (room ? `<br /><span style="color:#888;font-size:12px;">${room}</span>` : "");
  const collectionFromOffice = deliveryDetails?.airportReturnMethod === "office" || (deliveryDetails?.officeReturnTime && !deliveryDetails?.collectionTime);
  const detailRows = deliveryDetails
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        ${line(t.delivery,deliveryValue)}
        ${line(collectionFromOffice ? t.return : t.collection,collectionFromOffice ? returnValue : collectionValue)}
        ${line(t.deliveryTo,destination || safeText(deliveryDetails.deliveryArea || "-"))}
        ${line(t.collectionFrom,safeText(collectionFromOffice ? "NEXA Rentals · Magaluf" : t.sameAddress),true)}
      </table>
      <p style="font-size:13px;line-height:1.55;color:#757575;margin:9px 0 0;">${safeText(t.trafficA)} <strong style="color:#2b2b2b;font-weight:600;">${safeText(deliveryTime)}</strong>. ${safeText(t.trafficB)} ${safeText(t.trafficC)}</p>`
    : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        ${line(t.pickup,pickupValue)}
        ${line(t.return,returnValue)}
        ${line(t.location,`NEXA Rentals · ${safeText(t.office)}<br /><span style="color:#888;font-size:12px;">Carrer Galeón 13, Magaluf</span>`,true)}
      </table>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" style="padding:11px 0 3px;">
        <a href="https://maps.app.goo.gl/GhkgjNk72jRC1vus8" target="_blank" style="background:#151515;color:#ffffff;text-decoration:none;display:inline-block;font-size:13px;font-weight:600;letter-spacing:.15px;padding:11px 22px;">${safeText(t.map)}</a>
      </td></tr></table>`;
  const rentalCents = deliveryDetails ? deliveryDetails.rentalAmountCents : payment.totalAmount;
  const money = (cents:number) => `${moneyFromCents(cents)} ${currency}`;
  const paymentRows = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
    ${row(t.rental,money(rentalCents))}
    ${deliveryDetails ? row(t.deliveryCharge,deliveryDetails.deliveryFeeCents === 0 ? t.free : money(deliveryDetails.deliveryFeeCents)) : ""}
    ${deliveryDetails ? row(t.collectionCharge,deliveryDetails.collectionFeeCents === 0 ? t.free : money(deliveryDetails.collectionFeeCents)) : ""}
    ${row(t.paid,money(payment.amountPaid),payment.remainingAmount === 0)}
    ${payment.remainingAmount > 0 ? row("Outstanding rental balance",money(payment.remainingAmount),true) : ""}
  </table>`;

  // Booking quantity is the verified final quantity; do not expose rejected driver records to customers.
  const html = `<!DOCTYPE html>
<html lang="${safeText(locale)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light" />
<title>NEXA Rentals — ${safeText(deliveryDetails ? t.deliverytitle : t.title)}</title>
<style>
  @media only screen and (max-width:620px){
    .outer{padding:0!important;background:#ffffff!important}
    .email{width:100%!important;max-width:100%!important}
    .gutter{padding-left:22px!important;padding-right:22px!important}
    .hero-title{font-size:27px!important}
    .vehicle-image{width:145px!important;max-width:100%!important}
    .scooter-td{width:44%!important}
    .small{font-size:12px!important}
  }
</style>
</head>
<body style="margin:0;padding:0;background:#f4f4f4;color:#181818;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;">
<table role="presentation" class="outer" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f4f4f4;padding:16px 12px 24px;"><tr><td align="center">
<table role="presentation" class="email" width="600" cellspacing="0" cellpadding="0" border="0" style="width:600px;max-width:600px;background:#ffffff;">
<tr><td align="center" style="background:#090909;padding:12px 18px 11px;">
<img src="https://www.nexarentals.es/images/reallogo.png" width="142" alt="NEXA Rentals" style="display:block;border:0;width:142px;max-width:88%;height:auto;" />
</td></tr>
<tr><td align="center" class="gutter" style="padding:21px 42px 11px;background:#fff;">
<div style="font-size:50px;line-height:1;color:#16a34a;font-weight:400;">✓</div>
<h1 class="hero-title" style="font-size:30px;letter-spacing:-.9px;line-height:1.2;font-weight:600;margin:5px 0 6px;color:#151515;">${safeText(deliveryDetails ? t.deliverytitle : t.title)}</h1>
<p style="color:#777;font-size:13px;line-height:1.45;margin:0;">${safeText(deliveryDetails ? t.deliverySub : t.sub)}</p>
</td></tr>
<tr><td class="gutter" style="padding:10px 42px 16px;">
<p style="font-size:14px;line-height:1.55;color:#464646;margin:0;">${safeText(t.hi)} ${safeText(customerName)},<br />${safeText(t.thank)} <strong style="font-weight:600;color:#202020;">NEXA Rentals.</strong> ${safeText(deliveryDetails ? t.deliveryIntro : t.here)}</p>
</td></tr>
<tr><td class="gutter" style="padding:0 42px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #dedede;border-bottom:1px solid #dedede;"><tr>
<td style="padding:12px 0;vertical-align:middle;color:#777;font-size:12px;letter-spacing:.45px;">${safeText(t.ref)}</td>
<td align="right" style="padding:12px 0;vertical-align:middle;color:#1b1b1b;font-size:16px;font-weight:600;letter-spacing:.35px;">${safeText(bookingId)}</td>
</tr></table>
</td></tr>
<tr><td class="gutter" style="padding:19px 42px 0;">
<h2 style="font-size:18px;font-weight:600;letter-spacing:-.3px;margin:0 0 12px;color:#161616;">${safeText(t.details)}</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px solid #e7e7e7;">
<tr><td style="padding:2px 0 9px;vertical-align:middle;">
<p style="font-size:12px;color:#888;letter-spacing:.3px;margin:0 0 4px;">${safeText(t.booked)}</p>
<p style="font-size:19px;line-height:1.3;font-weight:600;letter-spacing:-.4px;color:#181818;margin:0 0 3px;">${safeText(vehicleName)}</p>
<p style="font-size:12px;color:#777;line-height:1.45;margin:0;">${quantity} ${safeText(t.scooter)} · ${safeText(planLabel)}</p>
</td>
<td align="right" class="scooter-td" width="160" style="width:160px;padding:0 0 6px;vertical-align:middle;">
${vehicleImageHtml}
</td></tr></table>
${detailRows}
</td></tr>
<tr><td class="gutter" style="padding:22px 42px 0;">
<h2 style="font-size:18px;font-weight:600;letter-spacing:-.3px;margin:0 0 10px;color:#161616;">${safeText(t.payment)}</h2>
${paymentRows}
</td></tr>
<tr><td class="gutter" style="padding:22px 42px 0;">
<h2 style="font-size:18px;font-weight:600;letter-spacing:-.3px;margin:0 0 10px;color:#161616;">${safeText(t.before)}</h2>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0">
<tr><td style="font-size:13px;color:#555;line-height:1.5;padding:9px 0;border-top:1px solid #e7e7e7;">${safeText(t.docs)}</td></tr>
<tr><td style="font-size:13px;color:#555;line-height:1.5;padding:9px 0;border-top:1px solid #e7e7e7;">${safeText(deliveryDetails ? t.handover : t.deposit)}</td></tr>
</table>
</td></tr>
<tr><td class="gutter" style="padding:20px 42px 18px;">
<p style="font-size:13px;line-height:1.5;color:#555;margin:0;">${safeText(t.questions)}<br />${safeText(deliveryDetails ? t.arrive : t.soon)}</p>
<p style="font-size:13px;line-height:1.5;color:#1b1b1b;margin:9px 0 0;">${safeText(t.team)}</p>
</td></tr>
<tr><td align="center" class="gutter" style="padding:14px 42px 17px;border-top:1px solid #ececec;">
<p class="small" style="font-size:11px;line-height:1.55;color:#858585;margin:0;">NEXA Rentals · Magaluf, Mallorca, Spain<br /><a href="mailto:info@nexarentals.es" style="color:#666;text-decoration:none;">info@nexarentals.es</a> · <a href="tel:+34971482342" style="color:#666;text-decoration:none;">+34 971 482 342</a></p>
</td></tr>
</table>
</td></tr></table>
</body>
</html>
`;
  const { data, error } = await resend.emails.send({
    from: `Nexa Rentals <${getFromEmail()}>`,
    to: customerEmail,
    subject: deliveryDetails ? t.deliverytitle : t.title,
    html
  });
  if (error) throw new Error(`Customer confirmation email failed: ${error.message}`);
  console.log("CUSTOMER EMAIL SENT:",data);
}

export async function POST(
  req:
    Request
) {
  const stripeSecretKey =
    process.env
      .STRIPE_SECRET_KEY;

  const webhookSecret =
    process.env
      .STRIPE_WEBHOOK_SECRET;

  if (
    !stripeSecretKey
  ) {
    console.error(
      "Missing STRIPE_SECRET_KEY"
    );

    return new NextResponse(
      "Missing Stripe configuration",
      {
        status:
          500,
      }
    );
  }

  if (
    !webhookSecret
  ) {
    console.error(
      "Missing STRIPE_WEBHOOK_SECRET"
    );

    return new NextResponse(
      "Missing Stripe webhook configuration",
      {
        status:
          500,
      }
    );
  }

  const signature =
    req.headers.get(
      "stripe-signature"
    );

  if (
    !signature
  ) {
    return new NextResponse(
      "Missing Stripe signature",
      {
        status:
          400,
      }
    );
  }

  const rawBody =
    await req.text();

  const stripe =
    new Stripe(
      stripeSecretKey
    );

  let event:
    Stripe.Event;

  try {
    event =
      stripe.webhooks
        .constructEvent(
          rawBody,
          signature,
          webhookSecret
        );
  } catch (
    error: any
  ) {
    console.error(
      "STRIPE WEBHOOK SIGNATURE ERROR:",
      error
    );

    return new NextResponse(
      `Webhook Error: ${
        error?.message ||
        "Invalid Stripe signature"
      }`,
      {
        status:
          400,
      }
    );
  }

  try {
    switch (
      event.type
    ) {
      case "payment_intent.succeeded": {
        const paymentIntent =
          event.data
            .object as Stripe.PaymentIntent;

        /*
         * Load all driver sessions and secure document references
         * before saving the paid booking.
         */
        const verification =
          await loadVerificationBundle(
            paymentIntent
          );

        const paymentHold =
          await findPaymentHold(
            paymentIntent
          );

        const deliveryDetails =
          normalizeDeliveryDetails(
            paymentHold?.delivery_details
          );

        /*
         * First save the confirmed booking.
         * If this fails, Stripe receives 500 and retries.
         */
        const bookingResult =
          await savePaidBooking(
            paymentIntent,
            verification,
            deliveryDetails
          );

        /*
         * Convert the temporary inventory hold.
         */
        const holdResult =
          await convertPaymentHold(
            paymentIntent
          );

        /*
         * Prevent duplicate confirmation emails during normal
         * Stripe webhook retries.
         */
        const shouldSendEmails =
          !bookingResult
            .alreadyConfirmed ||
          (
            holdResult
              .found &&
            !holdResult
              .wasAlreadyConverted
          );

        if (
          shouldSendEmails
        ) {
          try {
            await sendOwnerEmail(
              paymentIntent,
              bookingResult
                .bookingRowId,
              verification,
              deliveryDetails
            );
          } catch (
            emailError
          ) {
            console.error(
              "OWNER EMAIL SEND FAILED:",
              emailError
            );
          }

          try {
            await sendCustomerEmail(
              paymentIntent,
              verification,
              deliveryDetails
            );
          } catch (
            emailError
          ) {
            console.error(
              "CUSTOMER EMAIL SEND FAILED:",
              emailError
            );
          }
        }

        break;
      }

      case "payment_intent.payment_failed": {
        const paymentIntent =
          event.data
            .object as Stripe.PaymentIntent;

        await releasePaymentHold(
          paymentIntent,
          "payment_failed"
        );

        break;
      }

      case "payment_intent.canceled": {
        const paymentIntent =
          event.data
            .object as Stripe.PaymentIntent;

        await releasePaymentHold(
          paymentIntent,
          "cancelled"
        );

        break;
      }

      default: {
        console.log(
          "UNHANDLED STRIPE EVENT:",
          event.type
        );
      }
    }

    return NextResponse.json({
      received:
        true,
    });
  } catch (
    error: any
  ) {
    console.error(
      "STRIPE WEBHOOK PROCESSING ERROR:",
      error
    );

    /*
     * Status 500 is deliberate so Stripe retries instead
     * of silently losing a paid booking.
     */
    return NextResponse.json(
      {
        received:
          false,

        error:
          error?.message ||
          "The Stripe event could not be processed.",
      },
      {
        status:
          500,
      }
    );
  }
}
