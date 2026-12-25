import { NextRequest, NextResponse } from "next/server";
import type { Difficulty, ProblemProgress, ReviewFrequency } from "@/lib/types";
import { filterProblems, upsertProblem } from "@/lib/vault-service";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const limitRaw = sp.get("limit");
    const problems = await filterProblems({
      platform: sp.get("platform") || undefined,
      difficulty: (sp.get("difficulty") as Difficulty | null) || undefined,
      progress: (sp.get("progress") as ProblemProgress | null) || undefined,
      review_frequency: (sp.get("review_frequency") as ReviewFrequency | null) || undefined,
      topic: sp.get("topic") || undefined,
      date_from: sp.get("date_from") || undefined,
      date_to: sp.get("date_to") || undefined,
      due_on_or_before: sp.get("due_on_or_before") || undefined,
      query: sp.get("q") || undefined,
      limit: limitRaw ? Number(limitRaw) : undefined
    });
    return NextResponse.json({ problems });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to list problems" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    if (!body?.name || !body?.url) {
      return NextResponse.json(
        { error: "Both 'name' and 'url' are required." },
        { status: 400 }
      );
    }
    const result = await upsertProblem(body);
    return NextResponse.json(result, { status: result.action === "created" ? 201 : 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to add problem" },
      { status: 500 }
    );
  }
}
