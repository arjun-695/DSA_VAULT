import { importAtcoderDailyFolder } from "../../lib/atcoder-import";
import { dateKeyInTimeZone, formatWeekendMarkdown } from "../../lib/revision";
import { getVaultSummaryStats, getWeekendRevisionDigest } from "../../lib/vault-service";
import { getVaultFilePath } from "../../lib/vault-storage";

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || "weekend-digest";
  const atcoderDir = process.env.ATCODER_DAILY_DIR || "C:\\Users\\tando\\Desktop\\atcoder-daily-dsa";

  if (cmd === "sync-atcoder") {
    const dryRun = args.includes("--dry-run");
    const summary = await importAtcoderDailyFolder(atcoderDir, { dryRun });
    console.log(JSON.stringify({ dataFile: getVaultFilePath(), ...summary }, null, 2));
    return;
  }

  if (cmd === "weekend-digest") {
    const syncFirst = args.includes("--sync-atcoder");
    let syncSummary: Awaited<ReturnType<typeof importAtcoderDailyFolder>> | null = null;
    if (syncFirst) {
      try {
        syncSummary = await importAtcoderDailyFolder(atcoderDir);
      } catch (err) {
        console.error("Warning: sync-atcoder skipped:", err instanceof Error ? err.message : err);
      }
    }
    const dateIdx = args.indexOf("--date");
    const refDate =
      dateIdx !== -1 && args[dateIdx + 1]
        ? args[dateIdx + 1]
        : dateKeyInTimeZone("Asia/Kolkata");
    const report = await getWeekendRevisionDigest(refDate);
    console.log(
      JSON.stringify(
        {
          dataFile: getVaultFilePath(),
          syncSummary: syncSummary
            ? {
                completedProblems: syncSummary.completedProblems,
                created: syncSummary.created,
                updated: syncSummary.updated
              }
            : null,
          ...report,
          markdownSummary: formatWeekendMarkdown(report)
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "stats") {
    const stats = await getVaultSummaryStats();
    console.log(JSON.stringify(stats, null, 2));
    return;
  }

  console.error(`Unknown command: ${cmd}. Use: weekend-digest | sync-atcoder | stats`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
