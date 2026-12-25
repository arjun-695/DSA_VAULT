import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { importAtcoderDailyFolder, isMainJavaCompleted } from "../lib/atcoder-import";
import { detectPlatform } from "../lib/platforms";
import {
  buildWeekendRevisionReport,
  calculateNextReviewDate,
  getUpcomingWeekendDate
} from "../lib/revision";
import {
  deleteProblemById,
  filterProblems,
  getWeekendRevisionDigest,
  markProblemRevised,
  upsertProblem
} from "../lib/vault-service";

async function makeTempDir(prefix: string) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test("weekend revision scheduling calculates upcoming Saturday/Sunday accurately", () => {
  assert.equal(getUpcomingWeekendDate("2026-12-21", "Saturday"), "2026-12-26"); // Mon -> Sat
  assert.equal(getUpcomingWeekendDate("2026-12-22", "Saturday"), "2026-12-26"); // Tue -> Sat
  assert.equal(getUpcomingWeekendDate("2026-12-25", "Saturday"), "2026-12-26"); // Fri -> Sat
  assert.equal(getUpcomingWeekendDate("2026-12-26", "Saturday"), "2027-01-02"); // Sat -> next Sat
  assert.equal(getUpcomingWeekendDate("2026-12-25", "Sunday"), "2026-12-27"); // Fri -> Sun
  assert.equal(calculateNextReviewDate("2026-12-25", "Weekend"), "2026-12-26");
  assert.equal(calculateNextReviewDate("2026-12-25", "Null"), null);
});

test("detectPlatform resolves platforms from URL and explicit overrides", () => {
  assert.equal(detectPlatform("https://atcoder.jp/contests/abc489/tasks/abc489_a"), "AtCoder");
  assert.equal(detectPlatform("https://leetcode.com/problems/two-sum/"), "LeetCode");
  assert.equal(detectPlatform("https://codeforces.com/problemset/problem/1/A"), "CodeForces");
  assert.equal(detectPlatform("https://example.com/p1", "CodeChef"), "CodeChef");
});

test("vault service supports upsert deduplication, weekend report, and revision lifecycle", async () => {
  const dir = await makeTempDir("dsa-vault-svc-");
  const vaultFile = path.join(dir, "vault.json");

  try {
    const first = await upsertProblem(
      {
        name: "ABC489 C - Meeting Room Reservation",
        url: "https://atcoder.jp/contests/abc489/tasks/abc489_c/",
        date_solved: "2026-12-22",
        difficulty: "Medium",
        topic: "Binary Search, Sorting",
        language: "Java",
        review_frequency: "Weekend",
        notes: "Sort start and end arrays separately.",
        group_names: ["AtCoder Daily Practice"]
      },
      vaultFile
    );

    assert.equal(first.action, "created");
    assert.equal(first.problem.platform, "AtCoder");
    assert.equal(first.problem.next_review_date, "2026-12-26");

    // Duplicate URL (without trailing slash) updates instead of inserting duplicate
    const second = await upsertProblem(
      {
        name: "ABC489 C - Meeting Room Reservation",
        url: "https://atcoder.jp/contests/abc489/tasks/abc489_c",
        date_solved: "2026-12-22",
        notes: "Sort start and end arrays separately; count non-overlapping.",
        review_frequency: "Weekend"
      },
      vaultFile
    );

    assert.equal(second.action, "updated");
    const all = await filterProblems({}, vaultFile);
    assert.equal(all.length, 1);

    // Weekend digest on Saturday 2026-12-26 includes it in dueThisWeekend
    const report = await getWeekendRevisionDigest("2026-12-26", vaultFile);
    assert.equal(report.isWeekend, true);
    assert.equal(report.dueThisWeekend.length, 1);
    assert.equal(report.totalToRevise, 1);

    // Marking revised on Saturday schedules next Saturday 2027-01-02 and excludes from Sunday nag
    const revised = await markProblemRevised(
      first.problem.id!,
      "review_again",
      "Re-derived countGE + countLE cleanly.",
      vaultFile,
      "2026-12-26"
    );
    assert.ok(revised);
    assert.equal(revised.revision_count, 1);
    assert.equal(revised.last_reviewed_date, "2026-12-26");
    assert.equal(revised.next_review_date, "2027-01-02");

    const sundayReport = buildWeekendRevisionReport([revised], "2026-12-27");
    assert.equal(sundayReport.totalToRevise, 0);

    // Marking mastered clears next_review_date
    const mastered = await markProblemRevised(
      first.problem.id!,
      "mastered",
      undefined,
      vaultFile,
      "2026-12-27"
    );
    assert.equal(mastered?.progress, "Mastered");
    assert.equal(mastered?.next_review_date, null);

    const deleted = await deleteProblemById(first.problem.id!, vaultFile);
    assert.equal(deleted, true);
    assert.equal((await filterProblems({}, vaultFile)).length, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("atcoder importer imports only completed Java solutions on folder date", async () => {
  const dir = await makeTempDir("dsa-vault-atcoder-");
  const vaultFile = path.join(dir, "vault.json");
  const contestDir = path.join(dir, "2026-12-22_ABC489");

  try {
    await fs.mkdir(path.join(contestDir, "A"), { recursive: true });
    await fs.mkdir(path.join(contestDir, "E"), { recursive: true });

    await fs.writeFile(
      path.join(contestDir, "README.md"),
      "# ABC 489\n\n## A: Advent Calendar\nCount closed doors.\n\n## E: Two Santas\nHard problem.\n",
      "utf-8"
    );

    const solvedJava = `// Problem A: Advent Calendar — https://atcoder.jp/contests/abc489/tasks/abc489_a
public class Main {
    private static void solve() {
        out.append(24 - 20);
    }
    public static void main(String[] args) { solve(); System.out.print(out.toString()); }
}`;
    const unsolvedJava = `// Problem E: Two Santas — https://atcoder.jp/contests/abc489/tasks/abc489_e
public class Main {
    private static void solve() {
    }
    public static void main(String[] args) { solve(); System.out.print(out.toString()); }
}`;

    assert.equal(isMainJavaCompleted(solvedJava), true);
    assert.equal(isMainJavaCompleted(unsolvedJava), false);

    await fs.writeFile(path.join(contestDir, "A", "Main.java"), solvedJava, "utf-8");
    await fs.writeFile(path.join(contestDir, "E", "Main.java"), unsolvedJava, "utf-8");

    const summary = await importAtcoderDailyFolder(dir, { filePath: vaultFile });
    assert.equal(summary.scannedContests, 1);
    assert.equal(summary.completedProblems, 1);
    assert.equal(summary.created, 1);
    assert.equal(summary.items[0].problem.date_solved, "2026-12-22");
    assert.equal(summary.items[0].problem.review_frequency, "Weekend");
    assert.equal(summary.items[0].problem.next_review_date, "2026-12-26");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function parseToolJson<T = Record<string, unknown>>(resp: unknown): T {
  const content = (resp as { content: Array<{ type: string; text: string }> }).content;
  assert.ok(Array.isArray(content) && content.length > 0);
  return JSON.parse(content[0].text) as T;
}

test("MCP stdio server registers all tools and executes add/weekend/revise round-trip", async () => {
  const dir = await makeTempDir("dsa-vault-mcp-");
  const vaultFile = path.join(dir, "vault.json");
  const serverEntry = path.resolve(process.cwd(), "mcp/dist/index.cjs");

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
    env: {
      ...process.env,
      DSA_VAULT_DATA_FILE: vaultFile
    }
  });

  const client = new Client({ name: "dsa-vault-test-client", version: "1.0.0" });

  try {
    await client.connect(transport);
    const toolsResp = await client.listTools();
    const names = toolsResp.tools.map((t) => t.name);
    for (const expected of [
      "add_problem",
      "batch_add_problems",
      "list_problems",
      "update_problem",
      "mark_problem_revised",
      "delete_problem",
      "get_weekend_revision_problems",
      "get_due_problems",
      "sync_atcoder_daily",
      "manage_groups",
      "get_vault_stats"
    ]) {
      assert.ok(names.includes(expected), `Expected tool ${expected} to be registered`);
    }

    const addResp = await client.callTool({
      name: "add_problem",
      arguments: {
        name: "Binary Search on Answer",
        url: "https://codeforces.com/problemset/problem/1900/C",
        difficulty: "Medium",
        topic: "Trees, DFS",
        language: "Java",
        date_solved: "2026-12-24",
        review_frequency: "Weekend",
        notes: "Track minimum changes to reach leaf."
      }
    });
    const addPayload = parseToolJson<{ action: string; problem: { id: number; platform: string; next_review_date: string } }>(addResp);
    assert.equal(addPayload.action, "created");
    assert.equal(addPayload.problem.platform, "CodeForces");
    assert.equal(addPayload.problem.next_review_date, "2026-12-26");

    const weekendResp = await client.callTool({
      name: "get_weekend_revision_problems",
      arguments: { reference_date: "2026-12-26" }
    });
    const weekendPayload = parseToolJson<{ totalToRevise: number; markdownSummary: string }>(weekendResp);
    assert.equal(weekendPayload.totalToRevise, 1);
    assert.match(weekendPayload.markdownSummary, /Binary Search on Answer/);

    const reviseResp = await client.callTool({
      name: "mark_problem_revised",
      arguments: {
        id: addPayload.problem.id,
        outcome: "review_again",
        extra_notes: "Solved cleanly in 12m",
        review_date: "2026-12-26"
      }
    });
    const revisePayload = parseToolJson<{ problem: { revision_count: number; next_review_date: string } }>(reviseResp);
    assert.equal(revisePayload.problem.revision_count, 1);
    assert.equal(revisePayload.problem.next_review_date, "2027-01-02");

    const statsResp = await client.callTool({ name: "get_vault_stats", arguments: {} });
    const statsPayload = parseToolJson<{ totalProblems: number; byPlatform: Record<string, number> }>(statsResp);
    assert.equal(statsPayload.totalProblems, 1);
    assert.equal(statsPayload.byPlatform.CodeForces, 1);

    const resources = await client.listResources();
    assert.ok(resources.resources.some((r) => r.uri === "dsa-vault://weekend-revision"));
  } finally {
    await client.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
