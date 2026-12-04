import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { verifyNexaMobileOwner } from "../../../../lib/nexaMobileAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const zone = "Europe/Madrid";
const headers = { "Cache-Control": "private, no-store, max-age=0" };
const periods = ["Today", "Yesterday", "Week", "Month", "Year"] as const;
type Period = typeof periods[number];
type Booking = {
  id: string; created_at: string; customer_name: string | null; contract_number: string | null;
  booking_source: string | null; source: string | null; payment_method: string | null;
  payment_status: string | null; reservation_payment_status: string | null; booking_status: string | null;
  status: string | null; amount_paid: number | null; currency: string | null;
  vehicle_name: string | null; assigned_vehicle_code: string | null; assigned_vehicle_codes: string[] | null;
  pickup_date: string | null; pickup_time: string | null; dropoff_date: string | null; dropoff_time: string | null; quantity: number | null;
};
type Payment = { id: string; customerName: string | null; contractNumber: string | null; vehicleName: string | null; vehicleCode: string | null; method: "cash" | "card" | "online"; amount: number; recordedAt: string; pickupDate: string | null; pickupTime: string | null; returnDate: string | null; returnTime: string | null };
type Point = { x: number; label: string; detail: string; value: number; increment: number };
const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const cancelled = (b: Booking) => [b.status, b.booking_status].some(v => ["cancelled", "canceled"].includes(norm(v)));
const localFormat = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
function localStamp(d: Date) {
  const p = Object.fromEntries(localFormat.formatToParts(d).map(p => [p.type, p.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}
const localNumber = (d: Date) => Date.parse(localStamp(d) + "Z");
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
function shift(d: Date, days: number) { const result = new Date(d); result.setUTCDate(result.getUTCDate() + days); return result; }
function validDay(s: string) { return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s + "T00:00:00Z")) && dayKey(new Date(s + "T00:00:00Z")) === s; }
function dateField(s: string | null) { const raw = String(s ?? "").trim(); if (validDay(raw)) return raw; const m = raw.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/); const v = m ? `${m[3]}-${m[2]}-${m[1]}` : ""; return validDay(v) ? v : null; }
function timeField(s: string | null) { const m = String(s ?? "").trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/); return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? `${m[1].padStart(2,"0")}:${m[2]}` : null; }
function payment(b: Booking): Payment | null {
  if (cancelled(b) || norm(b.payment_status) === "refunded" || (b.currency && norm(b.currency) !== "eur")) return null;
  const amount = Number(b.amount_paid ?? 0);
  if (!Number.isSafeInteger(amount) || amount <= 0 || ![b.payment_status,b.reservation_payment_status].some(v => ["paid","partial"].includes(norm(v))) || !Number.isFinite(Date.parse(b.created_at))) return null;
  const source = norm(b.booking_source), secondary = norm(b.source), method = norm(b.payment_method);
  let type: Payment["method"];
  if (["manual_contract","manual_reservation"].includes(source) || secondary === "manual") {
    if (method !== "cash" && method !== "card") return null;
    type = method;
  } else if (source === "website" && secondary === "website" && method === "card") type = "online";
  else return null;
  return { id:b.id, customerName:b.customer_name, contractNumber:b.contract_number, vehicleName:b.vehicle_name, vehicleCode:b.assigned_vehicle_code, method:type, amount:amount/100, recordedAt:new Date(b.created_at).toISOString(), pickupDate:dateField(b.pickup_date), pickupTime:timeField(b.pickup_time), returnDate:dateField(b.dropoff_date), returnTime:timeField(b.dropoff_time) };
}
const total = (p: Payment[]) => p.reduce((n,v) => n + Math.round(v.amount*100),0)/100;
function range(period: Period, now: Date) {
  const clock = new Date(localNumber(now)); const start = new Date(clock); start.setUTCHours(0,0,0,0);
  if (period === "Yesterday") start.setUTCDate(start.getUTCDate()-1);
  if (period === "Week") start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7);
  if (period === "Month") start.setUTCDate(1);
  if (period === "Year") start.setUTCMonth(0,1);
  const end = period === "Yesterday" ? new Date(shift(start,1).getTime()-1) : clock;
  const prev = new Date(start);
  if (period === "Week") prev.setUTCDate(prev.getUTCDate()-7);
  else if (period === "Month") prev.setUTCMonth(prev.getUTCMonth()-1);
  else if (period === "Year") prev.setUTCFullYear(prev.getUTCFullYear()-1);
  else prev.setUTCDate(prev.getUTCDate()-1);
  return {start:start.getTime(),end:end.getTime(),previousStart:prev.getTime(),previousEnd:Math.min(start.getTime()-1,prev.getTime()+end.getTime()-start.getTime())};
}
const paymentTime = (p: Payment) => localNumber(new Date(p.recordedAt));
const inRange = (p: Payment[], start: number, end: number) => p.filter(v => paymentTime(v)>=start && paymentTime(v)<=end);
const displayStamp = (x: number) => new Intl.DateTimeFormat("en-GB",{timeZone:"UTC",dateStyle:"medium",timeStyle:"short"}).format(new Date(x));
function paymentPoints(p: Payment[],start:number,end:number): Point[] {
  let cents=0;
  const result: Point[] = [{x:start,label:displayStamp(start),detail:"Period start",value:0,increment:0}];
  for(const item of [...p].sort((a,b)=>Date.parse(a.recordedAt)-Date.parse(b.recordedAt))) {
    cents+=Math.round(item.amount*100); const x=paymentTime(item);
    result.push({x,label:displayStamp(x),detail:[item.vehicleCode,item.method].filter(Boolean).join(" · "),value:cents/100,increment:item.amount});
  }
  result.push({x:Math.max(start+1,end),label:displayStamp(end),detail:"Period end",value:cents/100,increment:0});
  return result.sort((a,b)=>a.x-b.x);
}
function summarize(period:Period,p:Payment[],now:Date) {
  const r=range(period,now), current=inRange(p,r.start,r.end), previous=inRange(p,r.previousStart,r.previousEnd), sum=total(current), prior=total(previous), points=paymentPoints(current,r.start,r.end);
  return {total:sum,previousTotal:prior,cash:total(current.filter(v=>v.method==="cash")),card:total(current.filter(v=>v.method==="card")),online:total(current.filter(v=>v.method==="online")),growth:prior>0?(sum-prior)/prior*100:null,transactionCount:current.length,chart:points.map(v=>v.value),chartLabels:points.map(v=>v.label),points};
}
function rental(b: Booking) {
  return {id:b.id,customerName:b.customer_name,contractNumber:b.contract_number,vehicleName:b.vehicle_name,vehicleCode:[...new Set([...(b.assigned_vehicle_codes??[]),b.assigned_vehicle_code].filter(Boolean))].join(", ")||null,status:b.status,pickupDate:dateField(b.pickup_date),pickupTime:timeField(b.pickup_time),returnDate:dateField(b.dropoff_date),returnTime:timeField(b.dropoff_time),quantity:Math.max(1,Number(b.quantity)||1)};
}
export async function GET(request:NextRequest) {
  const auth=await verifyNexaMobileOwner(request); if(!auth.ok) return auth.response;
  const url=process.env.SUPABASE_URL, key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!url||!key) return NextResponse.json({ok:false,error:"Database configuration unavailable."},{status:503,headers});
  const params=request.nextUrl.searchParams, mode=params.get("mode")||"home", from=params.get("from")||"", to=params.get("to")||"";
  const year=Number(params.get("year")||localStamp(new Date()).slice(0,4));
  const page=Number(params.get("page")||"0"); const size=50;
  if(!["home","sales","rentals","months","days"].includes(mode)||!Number.isSafeInteger(page)||page<0||page>100000||(mode==="months"&&(!Number.isInteger(year)||year<1900||year>9999))||(["sales","rentals","days"].includes(mode)&&(!validDay(from)||!validDay(to)||from>to))) return NextResponse.json({ok:false,error:"Choose a valid date range."},{status:400,headers});
  try {
    const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
    const rows:Booking[]=[];
    // Stable ordering, paginated database reads; fail rather than silently truncate.
    for(let offset=0;;offset+=500) {
      const {data,error}=await db.from("bookings").select("id,created_at,customer_name,contract_number,booking_source,source,payment_method,payment_status,reservation_payment_status,booking_status,status,amount_paid,currency,vehicle_name,assigned_vehicle_code,assigned_vehicle_codes,pickup_date,pickup_time,dropoff_date,dropoff_time,quantity").order("created_at",{ascending:false}).order("id",{ascending:false}).range(offset,offset+499);
      if(error) {console.error("[NEXA ACTIVITY]",error.code);throw new Error("Database read failed");}
      rows.push(...((data??[]) as Booking[])); if((data??[]).length<500) break;
    }
    const payments:Payment[]=[], seen=new Set<string>();
    for(const row of rows) {const p=payment(row); if(!p) continue;const c=norm(p.contractNumber);if(c&&seen.has(c))continue;if(c)seen.add(c);payments.push(p);}
    const now=new Date();
    const quality={provisional:true,warning:"Recorded payments only. Booking creation dates, refunds and split payments are not reconciled.",excludedRecords:rows.length-payments.length};
    if(mode==="home") return NextResponse.json({ok:true,serverTime:now.toISOString(),sales:Object.fromEntries(periods.map(p=>[p,summarize(p,payments,now)])),recentTransactions:payments.slice(0,5),dataQuality:quality},{headers});
    if(mode==="months"||mode==="days") {
      const grouped=new Map<string,{key:string;cents:number;count:number}>();
      for(const p of payments) {
        const day=localStamp(new Date(p.recordedAt)).slice(0,10);
        if(mode==="months" ? day.slice(0,4)!==String(year) : day<from||day>to) continue;
        const key=mode==="months"?day.slice(0,7):day;
        const item=grouped.get(key)??{key,cents:0,count:0};
        item.cents+=Math.round(p.amount*100);item.count++;grouped.set(key,item);
      }
      if(mode==="months") for(let m=1;m<=12;m++){const key=`${year}-${String(m).padStart(2,"0")}`;if(!grouped.has(key))grouped.set(key,{key,cents:0,count:0});}
      const groups=[...grouped.values()].sort((a,b)=>a.key.localeCompare(b.key)).map(v=>({key:v.key,total:v.cents/100,count:v.count}));
      return NextResponse.json({ok:true,groups,total:groups.reduce((n,g)=>n+Math.round(g.total*100),0)/100,count:groups.reduce((n,g)=>n+g.count,0),dataQuality:quality},{headers});
    }
    const start=Date.parse(from+"T00:00:00Z"),end=Date.parse(to+"T23:59:59Z");
    if(mode==="sales") {const filtered=inRange(payments,start,end);return NextResponse.json({ok:true,total:total(filtered),count:filtered.length,items:filtered.slice(page*size,(page+1)*size),hasMore:(page+1)*size<filtered.length,points:paymentPoints(filtered,start,end),dataQuality:quality},{headers});}
    // Rental history is scheduled pickup history, not actual handover telemetry.
    const all=rows.filter(b=>!cancelled(b)).map(rental);
    const filtered=all.filter(r=>r.pickupDate&&r.pickupDate>=from&&r.pickupDate<=to).sort((a,b)=>`${b.pickupDate}T${b.pickupTime??""}`.localeCompare(`${a.pickupDate}T${a.pickupTime??""}`)||b.id.localeCompare(a.id));
    const daily=new Map<string,number>(), slots=new Map<string,number>();
    for(const r of filtered) if(r.pickupDate) {
      daily.set(r.pickupDate,(daily.get(r.pickupDate)??0)+1);
      const slot=`${r.pickupDate}T${r.pickupTime??"unknown"}`;
      slots.set(slot,(slots.get(slot)??0)+1);
    }
    const points:Point[]=[{x:start,label:from,detail:"Period start",value:0,increment:0}];let running=0;
    const events=[...slots.entries()].map(([slot,count])=>{const [day,time]=slot.split("T");return {day,time,count,x:Date.parse(day+"T"+(time==="unknown"?"00:00":time)+":00Z")};}).sort((a,b)=>a.x-b.x);
    for(const event of events) {running+=event.count;points.push({x:event.x,label:`${event.day} · ${event.time==="unknown"?"Time not recorded":event.time}`,detail:`${event.count} scheduled pickup(s) · ${daily.get(event.day)} on this date`,value:running,increment:event.count});}
    points.push({x:end,label:to,detail:"Period end",value:running,increment:0});
    return NextResponse.json({ok:true,total:filtered.length,vehicleCount:filtered.reduce((n,r)=>n+r.quantity,0),count:filtered.length,items:filtered.slice(page*size,(page+1)*size),hasMore:(page+1)*size<filtered.length,points,missingDates:all.filter(r=>!r.pickupDate).length},{headers});
  } catch {return NextResponse.json({ok:false,error:"Unable to load NEXA activity."},{status:500,headers});}
}
