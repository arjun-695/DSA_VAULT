import { NextRequest, NextResponse } from "next/server";
import { dateKeyInTimeZone } from "@/lib/revision";
import { getWeekendRevisionDigest } from "@/lib/vault-service";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const date = request.nextUrl.searchParams.get("date") || dateKeyInTimeZone("Asia/Kolkata");
    const report = await getWeekendRevisionDigest(date);
    return NextResponse.json(report);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to build weekend revision report" },
      { status: 500 }
    );
  }
}
