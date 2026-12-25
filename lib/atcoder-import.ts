import fs from "node:fs/promises";
import path from "node:path";
import type { Difficulty, Problem } from "./types";
import { upsertProblem } from "./vault-service";
import { getVaultFilePath } from "./vault-storage";

const CONTEST_DIR_RE = /^(\d{4}-\d{2}-\d{2})_([A-Za-z0-9_]+)$/;

export type ImportedAtcoderItem = {
  action: "created" | "updated";
  folder: string;
  letter: string;
  problem: Problem;
};

export type AtcoderImportSummary = {
  baseDir: string;
  scannedContests: number;
  completedProblems: number;
  created: number;
  updated: number;
  items: ImportedAtcoderItem[];
};

function stripJavaComments(source: string): string {
  let out = "";
  const n = source.length;
  let i = 0;
  let inStr = false;
  let inChar = false;

  while (i < n) {
    const ch = source[i];
    const nxt = i + 1 < n ? source[i + 1] : "";

    if (inStr) {
      out += ch;
      if (ch === "\\" && i + 1 < n) {
        out += nxt;
        i += 2;
        continue;
      }
      if (ch === '"') inStr = false;
      i++;
    } else if (inChar) {
      out += ch;
      if (ch === "\\" && i + 1 < n) {
        out += nxt;
        i += 2;
        continue;
      }
      if (ch === "'") inChar = false;
      i++;
    } else if (ch === '"') {
      inStr = true;
      out += ch;
      i++;
    } else if (ch === "'") {
      inChar = true;
      out += ch;
      i++;
    } else if (ch === "/" && nxt === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i++;
    } else if (ch === "/" && nxt === "*") {
      i += 2;
      while (i + 1 < n && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function extractMethodBody(cleanCode: string, methodName: string): string | null {
  const re = new RegExp(`\\bvoid\\s+${methodName}\\s*\\([^)]*\\)[^{;]*\\{`);
  const match = re.exec(cleanCode);
  if (!match) return null;

  let i = match.index + match[0].length;
  let depth = 1;
  let inStr = false;
  let inChar = false;
  const start = i;

  while (i < cleanCode.length && depth > 0) {
    const ch = cleanCode[i];
    if (inStr) {
      if (ch === "\\" && i + 1 < cleanCode.length) {
        i += 2;
        continue;
      }
      if (ch === '"') inStr = false;
    } else if (inChar) {
      if (ch === "\\" && i + 1 < cleanCode.length) {
        i += 2;
        continue;
      }
      if (ch === "'") inChar = false;
    } else if (ch === '"') {
      inStr = true;
    } else if (ch === "'") {
      inChar = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return cleanCode.slice(start, i).replace(/\s+/g, "");
      }
    }
    i++;
  }
  return null;
}

export function isMainJavaCompleted(source: string): boolean {
  const clean = stripJavaComments(source);
  const solveBody = extractMethodBody(clean, "solve");
  if (solveBody && solveBody.length > 0) return true;

  const mainBody = extractMethodBody(clean, "main");
  const defaultMains = new Set([
    "",
    "solve();System.out.print(out.toString());",
    "solve();System.out.print(out);"
  ]);
  if (mainBody !== null && !defaultMains.has(mainBody)) return true;
  if (solveBody === null && mainBody === null && clean.replace(/\s+/g, "").length > 0) return true;
  return false;
}

function parseProblemHeader(javaText: string, fallbackLetter: string): { title: string; url: string } {
  const firstLine = javaText.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const match = /Problem\s+\S+:\s*(.+?)\s*[—-]\s*(https:\/\/\S+)/.exec(firstLine);
  if (match) {
    return { title: match[1].trim(), url: match[2].trim() };
  }
  return { title: fallbackLetter, url: "" };
}

function inferAtcoderDifficulty(letter: string): Difficulty {
  const upper = letter.trim().toUpperCase();
  if (upper === "A" || upper === "B") return "Easy";
  if (upper === "C" || upper === "D") return "Medium";
  return "Hard";
}

function extractSummaryFromContestReadme(readme: string, letter: string): string {
  const escaped = letter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sectionRe = new RegExp(`^##\\s+${escaped}:\\s*.*$`, "m");
  const match = sectionRe.exec(readme);
  if (!match) return "";
  const after = readme.slice(match.index + match[0].length);
  const nextSection = after.search(/\n##\s+/);
  const block = (nextSection === -1 ? after : after.slice(0, nextSection)).trim();
  const lines = block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("[") && !l.startsWith("**Samples") && !l.startsWith("- `"));
  return lines[0] ?? "";
}

/**
 * Scans an `atcoder-daily-dsa`-style folder tree for completed `Main.java`
 * solutions and imports them into DSA Vault on their contest folder date.
 */
export async function importAtcoderDailyFolder(
  baseDir: string,
  options: {
    dryRun?: boolean;
    groupName?: string;
    filePath?: string;
  } = {}
): Promise<AtcoderImportSummary> {
  const resolvedBase = path.resolve(baseDir);
  const entries = await fs.readdir(resolvedBase, { withFileTypes: true });
  const contestDirs = entries
    .filter((e) => e.isDirectory() && CONTEST_DIR_RE.test(e.name))
    .map((e) => e.name)
    .sort();

  const filePath = options.filePath ?? getVaultFilePath();
  const groupName = options.groupName ?? "AtCoder Daily Practice";
  const items: ImportedAtcoderItem[] = [];
  let created = 0;
  let updated = 0;

  for (const folder of contestDirs) {
    const match = CONTEST_DIR_RE.exec(folder);
    if (!match) continue;
    const [, dateSolved, contestLabel] = match;
    const contestPath = path.join(resolvedBase, folder);

    let readmeText = "";
    try {
      readmeText = await fs.readFile(path.join(contestPath, "README.md"), "utf-8");
    } catch {
      readmeText = "";
    }

    const subEntries = await fs.readdir(contestPath, { withFileTypes: true });
    const probDirs = subEntries
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();

    for (const letter of probDirs) {
      const mainJavaPath = path.join(contestPath, letter, "Main.java");
      let source: string;
      try {
        source = await fs.readFile(mainJavaPath, "utf-8");
      } catch {
        continue;
      }

      if (!isMainJavaCompleted(source)) continue;

      const { title, url } = parseProblemHeader(source, letter);
      const summary = readmeText ? extractSummaryFromContestReadme(readmeText, letter) : "";
      const notesLines = [
        `Contest: ${contestLabel} (Problem ${letter})`,
        summary ? `Summary: ${summary}` : "",
        `Local Solution: ${mainJavaPath}`
      ].filter(Boolean);

      const name = `${contestLabel} ${letter} — ${title}`;
      const problemUrl =
        url || `https://atcoder.jp/contests/${contestLabel.toLowerCase()}/tasks/${contestLabel.toLowerCase()}_${letter.toLowerCase()}`;

      if (options.dryRun) {
        items.push({
          action: "created",
          folder,
          letter,
          problem: {
            name,
            url: problemUrl,
            platform: "AtCoder",
            notes: notesLines.join("\n"),
            difficulty: inferAtcoderDifficulty(letter),
            progress: "Review",
            topic: "AtCoder",
            time_complexity: "",
            space_complexity: "",
            time_spent: "",
            language: "Java",
            date_solved: dateSolved,
            companies: contestLabel,
            review_frequency: "Weekend",
            next_review_date: null
          }
        });
        continue;
      }

      const res = await upsertProblem(
        {
          name,
          url: problemUrl,
          platform: "AtCoder",
          notes: notesLines.join("\n"),
          difficulty: inferAtcoderDifficulty(letter),
          progress: "Review",
          topic: "AtCoder",
          language: "Java",
          date_solved: dateSolved,
          companies: contestLabel,
          review_frequency: "Weekend",
          group_names: groupName ? [groupName] : undefined
        },
        filePath
      );

      if (res.action === "created") created++;
      else updated++;
      items.push({ action: res.action, folder, letter, problem: res.problem });
    }
  }

  return {
    baseDir: resolvedBase,
    scannedContests: contestDirs.length,
    completedProblems: items.length,
    created,
    updated,
    items
  };
}
