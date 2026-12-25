import { NextRequest, NextResponse } from "next/server";
import { getVaultSnapshot, mergeVaultSnapshot, replaceVaultSnapshot } from "@/lib/vault-service";
import { getVaultFilePath } from "@/lib/vault-storage";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const vault = await getVaultSnapshot();
    return NextResponse.json({ ...vault, dataFile: getVaultFilePath() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to read vault" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    const updated = await replaceVaultSnapshot(body);
    return NextResponse.json({ ...updated, dataFile: getVaultFilePath() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save vault" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const updated =
      body?.action === "merge"
        ? await mergeVaultSnapshot(body)
        : await replaceVaultSnapshot(body);
    return NextResponse.json({ ...updated, dataFile: getVaultFilePath() });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to sync vault" },
      { status: 500 }
    );
  }
}
