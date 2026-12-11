
import {
  NextRequest,
  NextResponse,
} from "next/server";

import { supabaseAdmin } from "@/lib/supabaseAdmin";

import {
  verifyNexaMobileOwner,
} from "@/lib/nexaMobileAuth";

import {
  normalizeVehicleCode,
} from "@/lib/nexaFleet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "Pragma": "no-cache",
  "X-Content-Type-Options": "nosniff",
};

const COMPONENTS = [
  {
    type: "engine_oil",
    label: "Engine oil",
  },
  {
    type: "oil_filter",
    label: "Oil filter",
  },
  {
    type: "air_filter",
    label: "Air filter",
  },
  {
    type: "injector_cleaner",
    label: "Injector cleaner",
  },
  {
    type: "cvt_belt",
    label: "CVT transmission belt",
  },
  {
    type: "variator_weights",
    label: "Variator weights",
  },
  {
    type: "spark_plug",
    label: "Spark plug",
  },
  {
    type: "general_service",
    label: "General service",
  },
] as const;

type MaintenanceRecord = {
  id: string;
  vehicle_code: string;
  maintenance_type: string;
  performed_km: number | null;
  performed_at: string | null;
  next_due_km: number | null;
  next_due_at: string | null;
  notes: string | null;
  cost: number | null;
  performed_by: string | null;
  created_at?: string | null;
};

function jsonError(
  error: string,
  status = 400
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

function numberOrNull(
  value: unknown
): number | null {
  if (
    value === null ||
    value === undefined ||
    value === "" ||
    typeof value === "boolean"
  ) {
    return null;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed)
    ? parsed
    : null;
}

function buildMaintenanceStatus(
  record: MaintenanceRecord | null,
  currentKm: number | null
) {
  if (!record) {
    return {
      monitored: false,
      lastKm: null,
      lastDate: null,
      nextKm: null,
      nextDate: null,
      remainingKm: null,
      progress: null,
      status: "not_recorded",
      cost: null,
      performedBy: null,
    };
  }

  const lastKm = numberOrNull(
    record.performed_km
  );

  const nextKm = numberOrNull(
    record.next_due_km
  );

  const remainingKm =
    currentKm !== null &&
    nextKm !== null
      ? nextKm - currentKm
      : null;

  const interval =
    lastKm !== null &&
    nextKm !== null
      ? nextKm - lastKm
      : null;

  let progress: number | null = null;

  if (
    interval !== null &&
    interval > 0 &&
    lastKm !== null &&
    currentKm !== null &&
    currentKm >= lastKm
  ) {
    progress = Math.round(
      Math.min(
        100,
        Math.max(
          0,
          ((currentKm - lastKm) /
            interval) *
            100
        )
      )
    );
  }

  let status = "unknown";

  const dueDate = record.next_due_at
    ? new Date(
        record.next_due_at
      ).getTime()
    : null;

  const dateRemaining =
    dueDate !== null &&
    Number.isFinite(dueDate)
      ? dueDate - Date.now()
      : null;

  const dateOverdue =
    dateRemaining !== null &&
    dateRemaining <= 0;

  const dateDueSoon =
    dateRemaining !== null &&
    dateRemaining > 0 &&
    dateRemaining <=
      7 * 24 * 60 * 60 * 1000;

  if (
    currentKm !== null &&
    lastKm !== null &&
    currentKm < lastKm
  ) {
    status = "mileage_conflict";
  } else if (
    dateOverdue ||
    (
      remainingKm !== null &&
      remainingKm <= 0
    )
  ) {
    status = "overdue";
  } else if (
    dateDueSoon ||
    (
      remainingKm !== null &&
      remainingKm <= 300
    )
  ) {
    status = "due_soon";
  } else if (
    remainingKm !== null ||
    dateRemaining !== null
  ) {
    status = "healthy";
  }

  return {
    monitored: true,
    lastKm,
    lastDate: record.performed_at,
    nextKm,
    nextDate: record.next_due_at,
    remainingKm,
    progress,
    status,
    cost: numberOrNull(record.cost),
    performedBy: record.performed_by,
  };
}

export async function GET(
  request: NextRequest
) {
  const auth =
    await verifyNexaMobileOwner(request);

  if (!auth.ok) {
    return auth.response;
  }

  const rawCode =
    request.nextUrl.searchParams.get(
      "vehicleCode"
    );

  if (
    !rawCode ||
    rawCode.length > 64
  ) {
    return jsonError(
      "Vehicle code is required."
    );
  }

  const vehicleCode =
    normalizeVehicleCode(rawCode);

  if (!vehicleCode) {
    return jsonError(
      "Invalid vehicle code."
    );
  }

  try {
    // Use the database fleet rather than
    // a hardcoded list of scooter codes.

    const {
      data: vehicle,
      error: vehicleError,
    } = await supabaseAdmin
      .from("fleet_vehicles")
      .select(`
        id,
        vehicle_code,
        registration_number,
        fleet_group,
        public_vehicle_name,
        online_enabled,
        maintenance_status
      `)
      .eq("vehicle_code", vehicleCode)
      .maybeSingle();

    if (vehicleError) {
      throw vehicleError;
    }

    if (!vehicle) {
      return jsonError(
        "Vehicle not found.",
        404
      );
    }

    const [
      stateResult,
      maintenanceResult,
      inspectionsResult,
      issuesResult,
      activityResult,
      latestServiceResults,
    ] = await Promise.all([
      supabaseAdmin
        .from("nexa_fleet_vehicle_state")
        .select("*")
        .eq(
          "vehicle_code",
          vehicleCode
        )
        .maybeSingle(),

      supabaseAdmin
        .from("nexa_fleet_maintenance_records")
        .select("*")
        .eq(
          "vehicle_code",
          vehicleCode
        )
        .order("performed_at", {
          ascending: false,
        })
        .order("created_at", {
          ascending: false,
        })
        .limit(100),

      supabaseAdmin
        .from("nexa_fleet_inspections")
        .select("*")
        .eq(
          "vehicle_code",
          vehicleCode
        )
        .order("inspected_at", {
          ascending: false,
        })
        .limit(50),

      supabaseAdmin
        .from("nexa_fleet_issues")
        .select("*")
        .eq(
          "vehicle_code",
          vehicleCode
        )
        .order("opened_at", {
          ascending: false,
        })
        .limit(100),

      supabaseAdmin
        .from("nexa_fleet_activity_log")
        .select(`
          id,
          vehicle_code,
          action_type,
          entity_type,
          entity_id,
          performed_by,
          created_at
        `)
        .eq(
          "vehicle_code",
          vehicleCode
        )
        .order("created_at", {
          ascending: false,
        })
        .limit(100),

      Promise.all(
        COMPONENTS.map(
          async (component) => {
            const result =
              await supabaseAdmin
                .from(
                  "nexa_fleet_maintenance_records"
                )
                .select("*")
                .eq(
                  "vehicle_code",
                  vehicleCode
                )
                .eq(
                  "maintenance_type",
                  component.type
                )
                .order("performed_at", {
                  ascending: false,
                })
                .order("created_at", {
                  ascending: false,
                })
                .limit(1)
                .maybeSingle();

            if (result.error) {
              throw result.error;
            }

            return {
              component,
              record:
                result.data as
                  MaintenanceRecord |
                  null,
            };
          }
        )
      ),
    ]);

    const results = [
      stateResult,
      maintenanceResult,
      inspectionsResult,
      issuesResult,
      activityResult,
    ];

    for (const result of results) {
      if (result.error) {
        throw result.error;
      }
    }

    const state = stateResult.data;

    const currentKm = numberOrNull(
      state?.current_km
    );

    const maintenance =
      (
        maintenanceResult.data || []
      ) as MaintenanceRecord[];

    const inspections =
      inspectionsResult.data || [];

    const issues =
      issuesResult.data || [];

    const activity =
      activityResult.data || [];

    const components =
      latestServiceResults.map(
        ({ component, record }) => ({
          type: component.type,
          label: component.label,

          ...buildMaintenanceStatus(
            record,
            currentKm
          ),
        })
      );

    const latestInspection =
      inspections[0] || null;

    let inspectionItems:
      Record<string, unknown>[] = [];

    if (latestInspection?.id) {
      const {
        data,
        error,
      } = await supabaseAdmin
        .from(
          "nexa_fleet_inspection_items"
        )
        .select("*")
        .eq(
          "inspection_id",
          latestInspection.id
        )
        .order("created_at", {
          ascending: true,
        });

      if (error) {
        throw error;
      }

      inspectionItems = data || [];
    }

    // Retrieve all unresolved faults separately
    // from the limited recent-history response.

    const {
      data: openIssues,
      error: openIssuesError,
    } = await supabaseAdmin
      .from("nexa_fleet_issues")
      .select("*")
      .eq(
        "vehicle_code",
        vehicleCode
      )
      .or(
        "status.neq.resolved,status.is.null"
      )
      .order("opened_at", {
        ascending: false,
      })
      .limit(100);

    if (openIssuesError) {
      throw openIssuesError;
    }

    const unresolved =
      openIssues || [];

    const criticalIssues =
      unresolved.filter(
        (issue) =>
          issue.severity ===
          "do_not_rent"
      );

    const overdueCount =
      components.filter(
        (component) =>
          component.status === "overdue"
      ).length;

    const dueSoonCount =
      components.filter(
        (component) =>
          component.status === "due_soon"
      ).length;

    const mileageConflict =
      components.some(
        (component) =>
          component.status ===
          "mileage_conflict"
      );

    const inspectionBlocksRental =
      latestInspection?.result === "fail" ||
      latestInspection?.result === "attention";

    const operationalBlock =
      criticalIssues.length > 0 ||
      inspectionBlocksRental;

    const roadReady =
      state
        ? state.road_ready === true &&
          !operationalBlock
        : null;

    const healthStatus =
      operationalBlock
        ? "do_not_rent"
        : !state
          ? "not_recorded"
          : roadReady !== true
            ? "not_road_ready"
            : mileageConflict ||
                overdueCount > 0
              ? "attention_required"
              : "road_ready";

    return NextResponse.json(
      {
        ok: true,

        data: {
          vehicle: {
            id: vehicle.id,

            code:
              vehicle.vehicle_code,

            name:
              vehicle.public_vehicle_name,

            registration:
              vehicle.registration_number,

            fleetGroup:
              vehicle.fleet_group,

            onlineEnabled:
              vehicle.online_enabled,

            maintenanceStatus:
              vehicle.maintenance_status,
          },

          mileage: {
            currentKm,
            recorded: currentKm !== null,
            conflict: mileageConflict,
          },

          health: {
            roadReady,

            status: healthStatus,

            savedRoadReady:
              state?.road_ready ?? null,

            internalStatus:
              state?.internal_status ?? null,

            publicStatus:
              state?.public_health_status ??
              null,

            lastInspectionAt:
              state?.last_inspection_at ??
              null,

            lastServiceAt:
              state?.last_service_at ??
              null,
          },

          summary: {
            overdueCount,
            dueSoonCount,

            openIssuesCount:
              unresolved.length,

            criticalIssuesCount:
              criticalIssues.length,

            openIssuesLimitReached:
              unresolved.length === 100,
          },

          components,

          latestInspection:
            latestInspection
              ? {
                  ...latestInspection,
                  items: inspectionItems,
                }
              : null,

          openIssues: unresolved,

          history: {
            maintenance,
            inspections,
            issues,
            activity,
          },

          historyLimits: {
            maintenance: 100,
            inspections: 50,
            issues: 100,
            activity: 100,
          },

          updatedAt:
            new Date().toISOString(),
        },
      },
      {
        headers: HEADERS,
      }
    );
  } catch {
    return jsonError(
      "Unable to load vehicle maintenance.",
      500
    );
  }
}
