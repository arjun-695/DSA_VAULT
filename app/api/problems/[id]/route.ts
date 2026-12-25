import { NextRequest, NextResponse } from "next/server";
import type { RevisionOutcome } from "@/lib/types";
import { deleteProblemById, markProblemRevised, updateProblemById } from "@/lib/vault-service";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
      return NextResponse.json({ error: "Invalid problem id" }, { status: 400 });
    }
    const body = await request.json();
    const updated = body?.outcome
      ? await markProblemRevised(
          numId,
          body.outcome as RevisionOutcome,
          typeof body.extra_notes === "string" ? body.extra_notes : undefined
        )
      : await updateProblemById(numId, body);

    if (!updated) {
      return NextResponse.json({ error: "Problem not found" }, { status: 404 });
    }
    return NextResponse.json({ problem: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update problem" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
      return NextResponse.json({ error: "Invalid problem id" }, { status: 400 });
    }
    const deleted = await deleteProblemById(numId);
    if (!deleted) {
      return NextResponse.json({ error: "Problem not found" }, { status: 404 });
    }
    return NextResponse.json({ deleted: true, id: numId });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete problem" },
      { status: 500 }
    );
  }
}
