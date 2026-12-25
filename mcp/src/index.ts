import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { importAtcoderDailyFolder } from "../../lib/atcoder-import";
import { dateKeyInTimeZone, formatWeekendMarkdown } from "../../lib/revision";
import {
  deleteProblemById,
  ensureGroupAndAttach,
  filterProblems,
  getVaultSnapshot,
  getVaultSummaryStats,
  getWeekendRevisionDigest,
  markProblemRevised,
  updateProblemById,
  upsertProblem
} from "../../lib/vault-service";
import { getVaultFilePath } from "../../lib/vault-storage";

const DifficultyEnum = z.enum(["Easy", "Medium", "Hard"]);
const ProgressEnum = z.enum(["Not started", "Attempted", "Review", "Mastered"]);
const FrequencyEnum = z.enum(["Weekend", "Daily", "Weekly", "Monthly", "Null"]);
const OutcomeEnum = z.enum(["review_again", "mastered", "attempted"]);

const ProblemInputShape = {
  name: z.string().min(1).describe("Problem title, e.g. 'ABC489 C - Meeting Room Reservation' or 'Two Sum'"),
  url: z.string().min(1).describe("Full URL to the problem (AtCoder, LeetCode, CodeForces, etc.)"),
  platform: z.string().optional().describe("Optional platform override (auto-detected from URL if omitted)"),
  difficulty: DifficultyEnum.optional().describe("Easy, Medium, or Hard (default: Medium)"),
  progress: ProgressEnum.optional().describe("Not started, Attempted, Review, or Mastered (default: Review)"),
  topic: z.string().optional().describe("Comma-separated topics/tags, e.g. 'Binary Search, Sorting'"),
  language: z.string().optional().describe("Programming language used, e.g. 'Java', 'C++', 'Python'"),
  time_complexity: z.string().optional().describe("Time complexity, e.g. 'O(n log n)'"),
  space_complexity: z.string().optional().describe("Space complexity, e.g. 'O(n)'"),
  time_spent: z.string().optional().describe("Time taken, e.g. '25m'"),
  date_solved: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Solve date in YYYY-MM-DD (defaults to today in Asia/Kolkata)"),
  companies: z.string().optional().describe("Companies or contest name, e.g. 'ABC489' or 'Google, Meta'"),
  review_frequency: FrequencyEnum.optional().describe("Weekend (default), Daily, Weekly, Monthly, or Null"),
  next_review_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe("Optional explicit review date override (YYYY-MM-DD)"),
  notes: z.string().optional().describe("Key insight, approach, mistakes, or edge cases"),
  group_names: z.array(z.string()).optional().describe("Optional problem group names to attach this problem to"),
  allow_duplicate: z.boolean().optional().describe("Set true to force creating a new row even if URL matches an existing problem")
};

function jsonContent(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2)
      }
    ]
  };
}

export function createDsaVaultServer(): McpServer {
  const server = new McpServer({
    name: "dsa-vault",
    version: "1.1.0"
  });

  server.registerTool(
    "add_problem",
    {
      title: "Add or Update Solved Problem",
      description:
        "Log a solved or attempted DSA problem (AtCoder, LeetCode, CodeForces, CodeChef, etc.) into DSA Vault on a specific solve date. Defaults review_frequency to 'Weekend' so the problem is scheduled for weekend revision.",
      inputSchema: ProblemInputShape
    },
    async (args) => {
      const result = await upsertProblem(args);
      return jsonContent({
        ...result,
        dataFile: getVaultFilePath()
      });
    }
  );

  server.registerTool(
    "batch_add_problems",
    {
      title: "Batch Add Solved Problems",
      description:
        "Add or update multiple solved DSA problems in one call (e.g. a full contest set or practice session).",
      inputSchema: {
        problems: z.array(z.object(ProblemInputShape)).min(1).describe("Array of problems to log")
      }
    },
    async ({ problems }) => {
      const results = [];
      for (const item of problems) {
        results.push(await upsertProblem(item));
      }
      return jsonContent({
        count: results.length,
        created: results.filter((r) => r.action === "created").length,
        updated: results.filter((r) => r.action === "updated").length,
        results
      });
    }
  );

  server.registerTool(
    "list_problems",
    {
      title: "List or Search Problems",
      description:
        "List and filter logged problems by platform, difficulty, progress, review frequency, topic, solve date range, due date, or search query.",
      inputSchema: {
        platform: z.string().optional().describe("Filter by platform (AtCoder, LeetCode, CodeForces, etc.)"),
        difficulty: DifficultyEnum.optional(),
        progress: ProgressEnum.optional(),
        review_frequency: FrequencyEnum.optional(),
        topic: z.string().optional(),
        date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        date_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        due_on_or_before: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        query: z.string().optional().describe("Substring match across name, URL, topic, notes, language, companies"),
        limit: z.number().int().positive().max(200).optional().describe("Max rows to return (default 50)")
      }
    },
    async (args) => {
      const problems = await filterProblems({ ...args, limit: args.limit ?? 50 });
      return jsonContent({ count: problems.length, problems });
    }
  );

  server.registerTool(
    "update_problem",
    {
      title: "Update Problem",
      description: "Update fields (notes, progress, difficulty, topic, review_frequency, date_solved, etc.) on an existing problem by id.",
      inputSchema: {
        id: z.number().int().positive().describe("Problem ID in DSA Vault"),
        name: z.string().optional(),
        url: z.string().optional(),
        platform: z.string().optional(),
        difficulty: DifficultyEnum.optional(),
        progress: ProgressEnum.optional(),
        topic: z.string().optional(),
        language: z.string().optional(),
        time_complexity: z.string().optional(),
        space_complexity: z.string().optional(),
        time_spent: z.string().optional(),
        date_solved: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        companies: z.string().optional(),
        review_frequency: FrequencyEnum.optional(),
        next_review_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        notes: z.string().optional()
      }
    },
    async ({ id, ...updates }) => {
      const updated = await updateProblemById(id, updates);
      if (!updated) {
        return {
          isError: true,
          content: [{ type: "text", text: `Problem with id=${id} not found.` }]
        };
      }
      return jsonContent({ problem: updated });
    }
  );

  server.registerTool(
    "mark_problem_revised",
    {
      title: "Mark Problem Revised",
      description:
        "Record a weekend or scheduled revision for a problem: increments revision_count, sets last_reviewed_date to today (or review_date), optionally appends revision notes, and either advances next_review_date ('review_again' / 'attempted') or marks it 'Mastered'.",
      inputSchema: {
        id: z.number().int().positive().describe("Problem ID"),
        outcome: OutcomeEnum.optional().describe("'review_again' (default), 'mastered', or 'attempted'"),
        extra_notes: z.string().optional().describe("Optional dated revision insight to append to notes"),
        review_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Optional revision date YYYY-MM-DD (defaults to today in Asia/Kolkata)")
      }
    },
    async ({ id, outcome, extra_notes, review_date }) => {
      const updated = await markProblemRevised(
        id,
        outcome ?? "review_again",
        extra_notes,
        undefined,
        review_date
      );
      if (!updated) {
        return {
          isError: true,
          content: [{ type: "text", text: `Problem with id=${id} not found.` }]
        };
      }
      return jsonContent({ problem: updated });
    }
  );

  server.registerTool(
    "delete_problem",
    {
      title: "Delete Problem",
      description: "Delete a problem from DSA Vault by its numeric id.",
      inputSchema: {
        id: z.number().int().positive().describe("Problem ID to remove")
      }
    },
    async ({ id }) => {
      const deleted = await deleteProblemById(id);
      return jsonContent({ deleted, id });
    }
  );

  server.registerTool(
    "get_weekend_revision_problems",
    {
      title: "Get Weekend Revision Queue",
      description:
        "Get all DSA problems scheduled for weekend revision (overdue problems, problems due this Saturday/Sunday, and non-mastered problems solved during the current week), formatted with a ready-to-send summary.",
      inputSchema: {
        reference_date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Date in YYYY-MM-DD (defaults to today in Asia/Kolkata)")
      }
    },
    async ({ reference_date }) => {
      const report = await getWeekendRevisionDigest(
        reference_date || dateKeyInTimeZone("Asia/Kolkata")
      );
      return jsonContent({
        ...report,
        markdownSummary: formatWeekendMarkdown(report)
      });
    }
  );

  server.registerTool(
    "get_due_problems",
    {
      title: "Get Due Problems",
      description: "List all non-mastered problems due on or before a target date (defaults to today in Asia/Kolkata).",
      inputSchema: {
        as_of_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
      }
    },
    async ({ as_of_date }) => {
      const target = as_of_date || dateKeyInTimeZone("Asia/Kolkata");
      const problems = await filterProblems({ due_on_or_before: target, limit: 200 });
      return jsonContent({ asOfDate: target, count: problems.length, problems });
    }
  );

  server.registerTool(
    "sync_atcoder_daily",
    {
      title: "Sync Solved AtCoder Daily Practice",
      description:
        "Scan a local atcoder-daily-dsa folder (YYYY-MM-DD_CONTEST/LETTER/Main.java) for completed Java solutions and import them into DSA Vault on their contest solve date with Weekend review scheduling.",
      inputSchema: {
        base_dir: z
          .string()
          .optional()
          .describe("Path to atcoder-daily-dsa directory (defaults to ATCODER_DAILY_DIR or C:\\Users\\tando\\Desktop\\atcoder-daily-dsa)"),
        group_name: z.string().optional().describe("Problem group name (default: 'AtCoder Daily Practice')"),
        dry_run: z.boolean().optional().describe("If true, preview detected solved problems without writing")
      }
    },
    async ({ base_dir, group_name, dry_run }) => {
      const targetDir =
        base_dir ||
        process.env.ATCODER_DAILY_DIR ||
        "C:\\Users\\tando\\Desktop\\atcoder-daily-dsa";
      const summary = await importAtcoderDailyFolder(targetDir, {
        groupName: group_name,
        dryRun: dry_run
      });
      return jsonContent(summary);
    }
  );

  server.registerTool(
    "manage_groups",
    {
      title: "Manage Problem Groups",
      description: "List all problem groups or create/attach problem IDs to a named group.",
      inputSchema: {
        action: z.enum(["list", "create_or_attach"]).default("list"),
        name: z.string().optional().describe("Group name (required for create_or_attach)"),
        category: z.string().optional().describe("Group category (default: 'Custom')"),
        description: z.string().optional(),
        problem_ids: z.array(z.number().int().positive()).optional()
      }
    },
    async ({ action, name, category, description, problem_ids }) => {
      if (action === "list") {
        const vault = await getVaultSnapshot();
        return jsonContent({ count: vault.groups.length, groups: vault.groups });
      }
      if (!name || !name.trim()) {
        return {
          isError: true,
          content: [{ type: "text", text: "Group 'name' is required for create_or_attach." }]
        };
      }
      const group = await ensureGroupAndAttach(
        name,
        problem_ids ?? [],
        category ?? "Custom",
        description ?? ""
      );
      return jsonContent({ group });
    }
  );

  server.registerTool(
    "get_vault_stats",
    {
      title: "Get DSA Vault Statistics",
      description: "Return overall DSA Vault counts by platform, difficulty, progress, due counts, and active settings.",
      inputSchema: {}
    },
    async () => {
      const stats = await getVaultSummaryStats();
      return jsonContent(stats);
    }
  );

  server.registerResource(
    "vault-weekend-summary",
    "dsa-vault://weekend-revision",
    {
      title: "Weekend Revision Queue",
      description: "Current DSA Vault problems queued for weekend revision.",
      mimeType: "text/markdown"
    },
    async (uri) => {
      const report = await getWeekendRevisionDigest(dateKeyInTimeZone("Asia/Kolkata"));
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: formatWeekendMarkdown(report)
          }
        ]
      };
    }
  );

  return server;
}

async function main() {
  const server = createDsaVaultServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`DSA Vault MCP server running (data: ${getVaultFilePath()})`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Fatal error starting DSA Vault MCP server:", err);
    process.exit(1);
  });
}
