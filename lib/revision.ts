import { detectPlatform } from "./platforms";
import type {
  Problem,
  ReviewFrequency,
  WeekendRevisionDay,
  WeekendRevisionReport
} from "./types";

export const REVIEW_DAYS: Record<Exclude<ReviewFrequency, "Null" | "Weekend">, number> = {
  Daily: 1,
  Weekly: 7,
  Monthly: 30
};

export type ReviewIntervals = {
  Daily?: number;
  Weekly?: number;
  Monthly?: number;
  WeekendDay?: WeekendRevisionDay;
};

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateNoon(dateString: string): Date {
  const match = DATE_RE.exec(dateString.trim());
  if (!match) {
    return new Date(`${dateString}T12:00:00`);
  }
  const [, year, month, day] = match;
  return new Date(Number(year), Number(month) - 1, Number(day), 12, 0, 0, 0);
}

export function dateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function dateKeyInTimeZone(timeZone = "Asia/Kolkata", date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(date);
  } catch {
    return dateKey(date);
  }
}

export function addDays(dateString: string, days: number): string {
  const date = parseDateNoon(dateString);
  date.setDate(date.getDate() + days);
  return dateKey(date);
}

export function getDayOfWeek(dateString: string): number {
  return parseDateNoon(dateString).getDay();
}

/**
 * Returns the next occurrence of the target weekend day (Saturday or Sunday)
 * strictly after `fromDateString`, so problems solved Mon-Fri land on this
 * upcoming weekend and problems solved/revised on the weekend advance +7 days.
 */
export function getUpcomingWeekendDate(
  fromDateString: string,
  weekendDay: WeekendRevisionDay = "Saturday"
): string {
  const targetDow = weekendDay === "Sunday" ? 0 : 6;
  const currentDow = getDayOfWeek(fromDateString);
  const rawDelta = (targetDow - currentDow + 7) % 7;
  const delta = rawDelta === 0 ? 7 : rawDelta;
  return addDays(fromDateString, delta);
}

/**
 * Returns the Mon-Sun window containing `referenceDateString`'s current or upcoming weekend.
 */
export function getWeekendWindow(referenceDateString: string) {
  const dow = getDayOfWeek(referenceDateString);
  let saturday: string;
  if (dow === 6) {
    saturday = referenceDateString;
  } else if (dow === 0) {
    saturday = addDays(referenceDateString, -1);
  } else {
    saturday = addDays(referenceDateString, 6 - dow);
  }
  const sunday = addDays(saturday, 1);
  const weekStart = addDays(saturday, -5);
  return {
    weekStart,
    saturday,
    sunday,
    isWeekend: dow === 0 || dow === 6
  };
}

export function calculateNextReviewDate(
  dateSolved: string,
  frequency: ReviewFrequency,
  customIntervals?: ReviewIntervals
): string | null {
  if (frequency === "Null" || !dateSolved) return null;
  if (frequency === "Weekend") {
    return getUpcomingWeekendDate(dateSolved, customIntervals?.WeekendDay ?? "Saturday");
  }
  const days = customIntervals?.[frequency] ?? REVIEW_DAYS[frequency];
  return addDays(dateSolved, days);
}

export function prepareProblem(
  problem: Omit<Problem, "next_review_date"> | Problem,
  customIntervals?: ReviewIntervals
): Problem {
  const explicitNext = "next_review_date" in problem ? problem.next_review_date : undefined;
  return {
    ...problem,
    next_review_date:
      explicitNext !== undefined && explicitNext !== null && explicitNext !== ""
        ? explicitNext
        : calculateNextReviewDate(problem.date_solved, problem.review_frequency, customIntervals)
  };
}

export function isDue(problem: Problem, today = dateKey()): boolean {
  if (problem.progress === "Mastered") return false;
  return Boolean(problem.next_review_date && problem.next_review_date <= today);
}

/**
 * Builds the weekend revision digest containing overdue items, items due this
 * Saturday/Sunday, and any non-mastered problems solved during the week that
 * have not yet been reviewed this weekend.
 */
export function buildWeekendRevisionReport(
  problems: Problem[],
  referenceDate = dateKeyInTimeZone("Asia/Kolkata")
): WeekendRevisionReport {
  const weekendWindow = getWeekendWindow(referenceDate);
  const overdue: Problem[] = [];
  const dueThisWeekend: Problem[] = [];
  const solvedThisWeek: Problem[] = [];

  for (const problem of problems) {
    if (problem.progress === "Mastered") continue;

    const alreadyRevisedThisWeekend = Boolean(
      problem.last_reviewed_date && problem.last_reviewed_date >= weekendWindow.saturday
    );
    if (alreadyRevisedThisWeekend) continue;

    const nextDate = problem.next_review_date;
    if (nextDate && nextDate < weekendWindow.saturday) {
      overdue.push(problem);
    } else if (nextDate && nextDate <= weekendWindow.sunday) {
      dueThisWeekend.push(problem);
    } else if (
      problem.date_solved >= weekendWindow.weekStart &&
      problem.date_solved <= weekendWindow.sunday
    ) {
      solvedThisWeek.push(problem);
    }
  }

  const byDateAsc = (a: Problem, b: Problem) =>
    (a.next_review_date ?? a.date_solved).localeCompare(b.next_review_date ?? b.date_solved);

  overdue.sort(byDateAsc);
  dueThisWeekend.sort(byDateAsc);
  solvedThisWeek.sort((a, b) => b.date_solved.localeCompare(a.date_solved));

  return {
    referenceDate,
    isWeekend: weekendWindow.isWeekend,
    weekendWindow: {
      weekStart: weekendWindow.weekStart,
      saturday: weekendWindow.saturday,
      sunday: weekendWindow.sunday
    },
    overdue,
    dueThisWeekend,
    solvedThisWeek,
    totalToRevise: overdue.length + dueThisWeekend.length + solvedThisWeek.length
  };
}

export function formatWeekendMarkdown(report: WeekendRevisionReport): string {
  const lines: string[] = [
    `# DSA Vault Weekend Revision (${report.weekendWindow.saturday} – ${report.weekendWindow.sunday})`,
    `Reference date: ${report.referenceDate} · Total items to revise: ${report.totalToRevise}`,
    ""
  ];

  const renderSection = (title: string, items: Problem[]) => {
    lines.push(`## ${title} (${items.length})`);
    if (!items.length) {
      lines.push("- None");
    } else {
      for (const p of items) {
        const platform = detectPlatform(p.url, p.platform);
        const rev = p.revision_count ?? 0;
        const notePreview = p.notes ? ` — ${p.notes.split(/\r?\n/)[0].slice(0, 120)}` : "";
        lines.push(
          `- [#${p.id}] **${p.name}** (${platform} | ${p.difficulty} | ${p.topic || "Algorithms"} | solved ${p.date_solved} | due ${p.next_review_date ?? "this week"} | revisions: ${rev}) ${p.url}${notePreview}`
        );
      }
    }
    lines.push("");
  };

  renderSection("Overdue Revisions", report.overdue);
  renderSection("Due This Weekend", report.dueThisWeekend);
  renderSection("Solved This Week (Not Yet Mastered)", report.solvedThisWeek);

  return lines.join("\n").trim();
}
