
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { verifyNexaMobileOwner } from "../../../../lib/nexaMobileAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TIME_ZONE = "Europe/Madrid";

const HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
};

type Period = "today" | "week" | "month" | "year";

type PaymentMethod = "cash" | "card" | "online";

type Booking = {
  id: string;
  created_at: string;
  updated_at: string | null;
  customer_name: string | null;
  contract_number: string | null;
  booking_source: string | null;
  source: string | null;
  payment_method: string | null;
  payment_status: string | null;
  reservation_payment_status: string | null;
  booking_status: string | null;
  status: string | null;
  amount: number | null;
  amount_paid: number | null;
  total_amount: number | null;
  currency: string | null;
  vehicle_name: string | null;
  assigned_vehicle_code: string | null;
  pickup_date: string | null;
  pickup_time: string | null;
  dropoff_date: string | null;
  dropoff_time: string | null;
};

type Payment = {
  id: string;
  customerName: string | null;
  contractNumber: string | null;
  vehicleName: string | null;
  vehicleCode: string | null;
  method: PaymentMethod;
  amountCents: number;
  recordedAt: string;
};

function normalize(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function money(value: unknown): number {
  const number = Number(value ?? 0);

  return Number.isSafeInteger(number) && number > 0
    ? number
    : 0;
}

function euros(cents: number): number {
  return cents / 100;
}

function dateParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  function get(type: string) {
    return Number(
      parts.find((part) => part.type === type)?.value ?? 0
    );
  }

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

function localClock(date: Date): Date {
  const p = dateParts(date);

  return new Date(
    Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second
    )
  );
}

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function shiftDays(date: Date, days: number) {
  const copy = new Date(date);

  copy.setUTCDate(copy.getUTCDate() + days);

  return copy;
}

function periodRange(
  period: Period,
  now: Date
) {
  const current = localClock(now);

  const start = new Date(current);

  start.setUTCHours(0, 0, 0, 0);

  if (period === "week") {
    const weekday = (start.getUTCDay() + 6) % 7;

    start.setUTCDate(start.getUTCDate() - weekday);
  }

  if (period === "month") {
    start.setUTCDate(1);
  }

  if (period === "year") {
    start.setUTCMonth(0, 1);
  }

  const previousStart = new Date(start);

  const previousLimit = new Date(start);

  if (period === "today") {
    previousStart.setUTCDate(
      previousStart.getUTCDate() - 1
    );
  }

  if (period === "week") {
    previousStart.setUTCDate(
      previousStart.getUTCDate() - 7
    );
  }

  if (period === "month") {
    previousStart.setUTCMonth(
      previousStart.getUTCMonth() - 1
    );
  }

  if (period === "year") {
    previousStart.setUTCFullYear(
      previousStart.getUTCFullYear() - 1
    );
  }

  const elapsed =
    current.getTime() - start.getTime();

  const previousEnd = new Date(
    Math.min(
      previousStart.getTime() + elapsed,
      previousLimit.getTime() - 1
    )
  );

  return {
    start,
    end: current,
    previousStart,
    previousEnd,
  };
}

function classifyPayment(
  booking: Booking
): Payment | null {
  const status = normalize(booking.status);

  const bookingStatus = normalize(
    booking.booking_status
  );

  const paymentStatus = normalize(
    booking.payment_status
  );

  const reservationStatus = normalize(
    booking.reservation_payment_status
  );

  const source = normalize(
    booking.booking_source
  );

  const secondarySource = normalize(
    booking.source
  );

  const method = normalize(
    booking.payment_method
  );

  if (
    status === "cancelled" ||
    status === "canceled" ||
    bookingStatus === "cancelled" ||
    bookingStatus === "canceled" ||
    paymentStatus === "refunded"
  ) {
    return null;
  }

  if (
    booking.currency &&
    normalize(booking.currency) !== "eur"
  ) {
    return null;
  }

  const amountPaid = money(
    booking.amount_paid
  );

  if (amountPaid <= 0) {
    return null;
  }

  if (
    paymentStatus !== "paid" &&
    paymentStatus !== "partial" &&
    reservationStatus !== "paid" &&
    reservationStatus !== "partial"
  ) {
    return null;
  }

  let paymentMethod: PaymentMethod;

  if (
    source === "manual_contract" ||
    source === "manual_reservation" ||
    secondarySource === "manual"
  ) {
    if (method === "cash") {
      paymentMethod = "cash";
    } else if (method === "card") {
      paymentMethod = "card";
    } else {
      return null;
    }
  } else if (
    source === "website" &&
    secondarySource === "website" &&
    method === "card"
  ) {
    paymentMethod = "online";
  } else {
    return null;
  }

  const timestamp = new Date(
    booking.created_at
  );

  if (!Number.isFinite(timestamp.getTime())) {
    return null;
  }

  return {
    id: booking.id,
    customerName: booking.customer_name,
    contractNumber: booking.contract_number,
    vehicleName: booking.vehicle_name,
    vehicleCode: booking.assigned_vehicle_code,
    method: paymentMethod,
    amountCents: amountPaid,
    recordedAt: timestamp.toISOString(),
  };
}

function sumPayments(payments: Payment[]) {
  return payments.reduce(
    (total, payment) =>
      total + payment.amountCents,
    0
  );
}

function filterPayments(
  payments: Payment[],
  start: Date,
  end: Date
) {
  return payments.filter((payment) => {
    const timestamp = localClock(
      new Date(payment.recordedAt)
    ).getTime();

    return (
      timestamp >= start.getTime() &&
      timestamp <= end.getTime()
    );
  });
}

function buildChart(
  period: Period,
  payments: Payment[],
  start: Date,
  end: Date
) {
  const chart: number[] = [];
  const labels: string[] = [];

  let cumulative = 0;

  if (period === "today") {
    for (
      let hour = 0;
      hour <= end.getUTCHours();
      hour++
    ) {
      cumulative += sumPayments(
        payments.filter((payment) => {
          return localClock(
            new Date(payment.recordedAt)
          ).getUTCHours() === hour;
        })
      );

      chart.push(euros(cumulative));

      labels.push(
        `${String(hour).padStart(2, "0")}:00`
      );
    }
  } else if (period === "year") {
    const months = [
      "Jan", "Feb", "Mar", "Apr",
      "May", "Jun", "Jul", "Aug",
      "Sep", "Oct", "Nov", "Dec",
    ];

    for (
      let month = 0;
      month <= end.getUTCMonth();
      month++
    ) {
      cumulative += sumPayments(
        payments.filter((payment) => {
          return localClock(
            new Date(payment.recordedAt)
          ).getUTCMonth() === month;
        })
      );

      chart.push(euros(cumulative));

      labels.push(months[month]);
    }
  } else {
    let day = new Date(start);

    while (
      dateKey(day) <= dateKey(end)
    ) {
      const key = dateKey(day);

      cumulative += sumPayments(
        payments.filter((payment) => {
          return dateKey(
            localClock(
              new Date(payment.recordedAt)
            )
          ) === key;
        })
      );

      chart.push(euros(cumulative));

      labels.push(
        period === "week"
          ? new Intl.DateTimeFormat("en-GB", {
              weekday: "short",
              timeZone: "UTC",
            }).format(day)
          : String(day.getUTCDate())
      );

      day = shiftDays(day, 1);
    }
  }

  if (chart.length === 1) {
    chart.unshift(0);
    labels.unshift("");
  }

  return {
    values: chart,
    labels,
  };
}

function summarizePeriod(
  period: Period,
  payments: Payment[],
  now: Date
) {
  const range = periodRange(period, now);

  const currentPayments = filterPayments(
    payments,
    range.start,
    range.end
  );

  const previousPayments = filterPayments(
    payments,
    range.previousStart,
    range.previousEnd
  );

  const total = sumPayments(
    currentPayments
  );

  const previousTotal = sumPayments(
    previousPayments
  );

  const cash = sumPayments(
    currentPayments.filter(
      (payment) => payment.method === "cash"
    )
  );

  const card = sumPayments(
    currentPayments.filter(
      (payment) => payment.method === "card"
    )
  );

  const online = sumPayments(
    currentPayments.filter(
      (payment) => payment.method === "online"
    )
  );

  const growth =
    previousTotal > 0
      ? (
          (total - previousTotal) /
          previousTotal
        ) * 100
      : null;

  const chart = buildChart(
    period,
    currentPayments,
    range.start,
    range.end
  );

  return {
    total: euros(total),
    previousTotal: euros(previousTotal),
    cash: euros(cash),
    card: euros(card),
    online: euros(online),
    growth,
    transactionCount: currentPayments.length,
    chart: chart.values,
    chartLabels: chart.labels,
  };
}

export async function GET(
  request: NextRequest
) {
  const auth = await verifyNexaMobileOwner(
    request
  );

  if (!auth.ok) {
    return auth.response;
  }

  const url = process.env.SUPABASE_URL;

  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    return NextResponse.json(
      {
        ok: false,
        error: "Database configuration unavailable.",
      },
      {
        status: 503,
        headers: HEADERS,
      }
    );
  }

  try {
    const supabase = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });

    const bookings: Booking[] = [];

    const pageSize = 500;

    let offset = 0;

    while (true) {
      const { data, error } = await supabase
        .from("bookings")
        .select(`
          id,
          created_at,
          updated_at,
          customer_name,
          contract_number,
          booking_source,
          source,
          payment_method,
          payment_status,
          reservation_payment_status,
          booking_status,
          status,
          amount,
          amount_paid,
          total_amount,
          currency,
          vehicle_name,
          assigned_vehicle_code,
          pickup_date,
          pickup_time,
          dropoff_date,
          dropoff_time
        `)
        .order("created_at", {
          ascending: false,
        })
        .order("id", {
          ascending: false,
        })
        .range(
          offset,
          offset + pageSize - 1
        );

      if (error) {
        console.error(
          "[NEXA MOBILE DASHBOARD]",
          error.code
        );

        throw new Error(
          "Unable to retrieve booking records."
        );
      }

      const rows = (data ?? []) as Booking[];

      bookings.push(...rows);

      if (rows.length < pageSize) {
        break;
      }

      offset += pageSize;
    }

    const payments: Payment[] = [];

    const seenContracts = new Set<string>();

    let excludedRecords = 0;

    for (const booking of bookings) {
      const payment = classifyPayment(
        booking
      );

      if (!payment) {
        excludedRecords++;
        continue;
      }

      const contract = normalize(
        payment.contractNumber
      );

      if (
        contract &&
        seenContracts.has(contract)
      ) {
        excludedRecords++;
        continue;
      }

      if (contract) {
        seenContracts.add(contract);
      }

      payments.push(payment);
    }

    payments.sort(
      (a, b) =>
        new Date(b.recordedAt).getTime() -
        new Date(a.recordedAt).getTime()
    );

    const now = new Date();

    return NextResponse.json(
      {
        ok: true,

        businessName: "NEXA RENTALS",

        currency: "EUR",

        timezone: TIME_ZONE,

        serverTime: now.toISOString(),

        dataQuality: {
          provisional: true,
          basis: "legacy_booking_records",
          dateBasis: "booking_created_at",
          recordsScanned: bookings.length,
          includedPayments: payments.length,
          excludedRecords,
          warning:
            "Historical payment dates, refunds and split payments require reconciliation.",
        },

        sales: {
          Today: summarizePeriod(
            "today", payments, now
          ),

          Week: summarizePeriod(
            "week", payments, now
          ),

          Month: summarizePeriod(
            "month", payments, now
          ),

          Year: summarizePeriod(
            "year", payments, now
          ),
        },

        recentTransactions: payments
          .slice(0, 30)
          .map((payment) => ({
            id: payment.id,

            customerName:
              payment.customerName,

            contractNumber:
              payment.contractNumber,

            vehicleName:
              payment.vehicleName,

            vehicleCode:
              payment.vehicleCode,

            method: payment.method,

            amount: euros(
              payment.amountCents
            ),

            recordedAt:
              payment.recordedAt,
          })),
      },
      {
        status: 200,
        headers: HEADERS,
      }
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "Unable to load NEXA dashboard.",
      },
      {
        status: 500,
        headers: HEADERS,
      }
    );
  }
}
