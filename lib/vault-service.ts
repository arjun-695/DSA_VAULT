import { detectPlatform, normalizeProblemUrl } from "./platforms";
import {
  buildWeekendRevisionReport,
  calculateNextReviewDate,
  dateKeyInTimeZone,
  isDue,
  prepareProblem,
  type ReviewIntervals
} from "./revision";
import type {
  Difficulty,
  Problem,
  ProblemGroup,
  ProblemProgress,
  ReviewFrequency,
  RevisionOutcome,
  UserSettings,
  VaultData,
  WeekendRevisionReport
} from "./types";
import {
  DEFAULT_VAULT_SETTINGS,
  getVaultFilePath,
  readVaultData,
  updateVaultData,
  writeVaultData
} from "./vault-storage";

export type UpsertProblemInput = {
  name: string;
  url: string;
  platform?: string;
  notes?: string;
  difficulty?: Difficulty;
  progress?: ProblemProgress;
  topic?: string;
  time_complexity?: string;
  space_complexity?: string;
  time_spent?: string;
  language?: string;
  date_solved?: string;
  companies?: string;
  review_frequency?: ReviewFrequency;
  next_review_date?: string | null;
  group_names?: string[];
  allow_duplicate?: boolean;
};

export type ProblemFilters = {
  platform?: string;
  difficulty?: Difficulty;
  progress?: ProblemProgress;
  review_frequency?: ReviewFrequency;
  topic?: string;
  date_from?: string;
  date_to?: string;
  due_on_or_before?: string;
  query?: string;
  limit?: number;
};

export function settingsToIntervals(settings: UserSettings): ReviewIntervals {
  return {
    Daily: settings.dailyIntervalDays,
    Weekly: settings.weeklyIntervalDays,
    Monthly: settings.monthlyIntervalDays,
    WeekendDay: settings.weekendRevisionDay ?? "Saturday"
  };
}

function nextId(items: Array<{ id?: number }>): number {
  return items.reduce((max, item) => Math.max(max, item.id || 0), 0) + 1;
}

function findMatchingProblemIndex(
  problems: Problem[],
  candidate: { url?: string; name: string; platform: string; date_solved: string }
): number {
  const normUrl = normalizeProblemUrl(candidate.url ?? "");
  if (normUrl) {
    const byUrl = problems.findIndex((p) => normalizeProblemUrl(p.url) === normUrl);
    if (byUrl !== -1) return byUrl;
  }
  const targetName = candidate.name.trim().toLowerCase();
  return problems.findIndex(
    (p) =>
      p.name.trim().toLowerCase() === targetName &&
      detectPlatform(p.url, p.platform).toLowerCase() === candidate.platform.toLowerCase() &&
      p.date_solved === candidate.date_solved
  );
}

function attachToNamedGroups(
  vault: VaultData,
  problemId: number,
  groupNames: string[] | undefined,
  today: string
): ProblemGroup[] {
  if (!groupNames || !groupNames.length) return vault.groups;
  const groups = [...vault.groups];

  for (const rawName of groupNames) {
    const name = rawName.trim();
    if (!name) continue;
    const idx = groups.findIndex((g) => g.name.trim().toLowerCase() === name.toLowerCase());
    if (idx !== -1) {
      const existing = groups[idx];
      if (!existing.problemIds.includes(problemId)) {
        groups[idx] = { ...existing, problemIds: [...existing.problemIds, problemId] };
      }
    } else {
      groups.push({
        id: nextId(groups),
        name,
        description: `Problems organized under ${name}`,
        category: name,
        problemIds: [problemId],
        created_at: today
      });
    }
  }
  return groups;
}

export async function getVaultSnapshot(filePath = getVaultFilePath()): Promise<VaultData> {
  return readVaultData(filePath);
}

export async function replaceVaultSnapshot(
  input: Partial<VaultData>,
  filePath = getVaultFilePath()
): Promise<VaultData> {
  return updateVaultData((current) => {
    const next: VaultData = {
      version: input.version ?? current.version ?? 1,
      initialized: true,
      updatedAt: new Date().toISOString(),
      problems: Array.isArray(input.problems) ? input.problems : current.problems,
      groups: Array.isArray(input.groups) ? input.groups : current.groups,
      settings: {
        ...DEFAULT_VAULT_SETTINGS,
        ...current.settings,
        ...(input.settings ?? {})
      }
    };
    return { vault: next, result: next };
  }, filePath);
}

export async function mergeVaultSnapshot(
  incoming: Partial<VaultData>,
  filePath = getVaultFilePath()
): Promise<VaultData> {
  return updateVaultData((current) => {
    const mergedProblems = [...current.problems];
    const idMap = new Map<number, number>();
    const intervals = settingsToIntervals({ ...current.settings, ...(incoming.settings ?? {}) });

    for (const raw of incoming.problems ?? []) {
      const platform = detectPlatform(raw.url, raw.platform);
      const matchIdx = findMatchingProblemIndex(mergedProblems, {
        url: raw.url,
        name: raw.name,
        platform,
        date_solved: raw.date_solved
      });
      if (matchIdx !== -1) {
        if (raw.id && mergedProblems[matchIdx].id) {
          idMap.set(raw.id, mergedProblems[matchIdx].id!);
        }
        continue;
      }
      const newId = nextId(mergedProblems);
      if (raw.id) idMap.set(raw.id, newId);
      mergedProblems.push(
        prepareProblem(
          {
            ...raw,
            id: newId,
            platform
          },
          intervals
        )
      );
    }

    const mergedGroups = [...current.groups];
    for (const g of incoming.groups ?? []) {
      const mappedIds = (g.problemIds ?? [])
        .map((pid) => idMap.get(pid))
        .filter((pid): pid is number => typeof pid === "number");
      const existingIdx = mergedGroups.findIndex(
        (eg) => eg.name.trim().toLowerCase() === g.name.trim().toLowerCase()
      );
      if (existingIdx !== -1) {
        const existing = mergedGroups[existingIdx];
        const union = Array.from(new Set([...existing.problemIds, ...mappedIds]));
        mergedGroups[existingIdx] = { ...existing, problemIds: union };
      } else {
        mergedGroups.push({
          ...g,
          id: nextId(mergedGroups),
          problemIds: mappedIds
        });
      }
    }

    const nextVault: VaultData = {
      version: 1,
      initialized: true,
      updatedAt: new Date().toISOString(),
      problems: mergedProblems,
      groups: mergedGroups,
      settings: current.initialized
        ? current.settings
        : { ...DEFAULT_VAULT_SETTINGS, ...(incoming.settings ?? {}) }
    };
    return { vault: nextVault, result: nextVault };
  }, filePath);
}

export async function upsertProblem(
  input: UpsertProblemInput,
  filePath = getVaultFilePath()
): Promise<{ action: "created" | "updated"; problem: Problem }> {
  const today = dateKeyInTimeZone("Asia/Kolkata");
  return updateVaultData<{ action: "created" | "updated"; problem: Problem }>((vault) => {
    const settings = vault.settings;
    const intervals = settingsToIntervals(settings);
    const dateSolved = (input.date_solved || today).trim();
    const platform = detectPlatform(input.url, input.platform);
    const frequency: ReviewFrequency = input.review_frequency ?? "Weekend";
    const matchIdx = input.allow_duplicate
      ? -1
      : findMatchingProblemIndex(vault.problems, {
          url: input.url,
          name: input.name,
          platform,
          date_solved: dateSolved
        });

    if (matchIdx !== -1) {
      const existing = vault.problems[matchIdx];
      const nextFrequency = input.review_frequency ?? existing.review_frequency;
      const nextDateSolved = input.date_solved ?? existing.date_solved;
      const updatedNotes =
        input.notes !== undefined
          ? input.notes
          : existing.notes;
      const nextReviewDate =
        input.next_review_date !== undefined
          ? input.next_review_date
          : input.review_frequency !== undefined || input.date_solved !== undefined
            ? calculateNextReviewDate(nextDateSolved, nextFrequency, intervals)
            : existing.next_review_date;

      const updated: Problem = {
        ...existing,
        name: input.name || existing.name,
        url: input.url || existing.url,
        platform,
        notes: updatedNotes,
        difficulty: input.difficulty ?? existing.difficulty,
        progress: input.progress ?? existing.progress,
        topic: input.topic ?? existing.topic,
        time_complexity: input.time_complexity ?? existing.time_complexity,
        space_complexity: input.space_complexity ?? existing.space_complexity,
        time_spent: input.time_spent ?? existing.time_spent,
        language: input.language ?? existing.language,
        date_solved: nextDateSolved,
        companies: input.companies ?? existing.companies,
        review_frequency: nextFrequency,
        next_review_date: nextReviewDate,
        updated_at: new Date().toISOString()
      };

      const problems = [...vault.problems];
      problems[matchIdx] = updated;
      const groups = attachToNamedGroups(vault, updated.id!, input.group_names, today);
      return {
        vault: { ...vault, initialized: true, problems, groups },
        result: { action: "updated", problem: updated }
      };
    }

    const id = nextId(vault.problems);
    const created = prepareProblem(
      {
        id,
        name: input.name.trim(),
        url: input.url.trim(),
        platform,
        notes: input.notes ?? "",
        difficulty: input.difficulty ?? "Medium",
        progress: input.progress ?? "Review",
        topic: input.topic ?? "Algorithms",
        time_complexity: input.time_complexity ?? "",
        space_complexity: input.space_complexity ?? "",
        time_spent: input.time_spent ?? "",
        language: input.language ?? settings.defaultLanguage ?? "Java",
        date_solved: dateSolved,
        companies: input.companies ?? "",
        review_frequency: frequency,
        next_review_date: input.next_review_date ?? null,
        revision_count: 0,
        last_reviewed_date: null,
        updated_at: new Date().toISOString()
      },
      intervals
    );

    const problems = [created, ...vault.problems];
    const groups = attachToNamedGroups(vault, id, input.group_names, today);
    return {
      vault: { ...vault, initialized: true, problems, groups },
      result: { action: "created", problem: created }
    };
  }, filePath);
}

export async function updateProblemById(
  id: number,
  updates: Partial<Problem>,
  filePath = getVaultFilePath()
): Promise<Problem | null> {
  return updateVaultData<Problem | null>((vault) => {
    const idx = vault.problems.findIndex((p) => p.id === id);
    if (idx === -1) return { vault, result: null };

    const current = vault.problems[idx];
    const intervals = settingsToIntervals(vault.settings);
    const nextFreq = updates.review_frequency ?? current.review_frequency;
    const nextDateSolved = updates.date_solved ?? current.date_solved;

    let nextReviewDate = current.next_review_date;
    if (updates.next_review_date !== undefined) {
      nextReviewDate = updates.next_review_date;
    } else if (
      (updates.review_frequency && updates.review_frequency !== current.review_frequency) ||
      (updates.date_solved && updates.date_solved !== current.date_solved)
    ) {
      nextReviewDate = calculateNextReviewDate(nextDateSolved, nextFreq, intervals);
    }

    const updated: Problem = {
      ...current,
      ...updates,
      id: current.id,
      platform:
        updates.url !== undefined || updates.platform !== undefined
          ? detectPlatform(updates.url ?? current.url, updates.platform ?? current.platform)
          : current.platform,
      next_review_date: nextReviewDate,
      updated_at: new Date().toISOString()
    };

    const problems = [...vault.problems];
    problems[idx] = updated;
    return {
      vault: { ...vault, initialized: true, problems },
      result: updated
    };
  }, filePath);
}

export async function markProblemRevised(
  id: number,
  outcome: RevisionOutcome = "review_again",
  extraNotes?: string,
  filePath = getVaultFilePath(),
  reviewedDate = dateKeyInTimeZone("Asia/Kolkata")
): Promise<Problem | null> {
  const today = reviewedDate;
  return updateVaultData<Problem | null>((vault) => {
    const idx = vault.problems.findIndex((p) => p.id === id);
    if (idx === -1) return { vault, result: null };

    const current = vault.problems[idx];
    const intervals = settingsToIntervals(vault.settings);
    let nextProgress: ProblemProgress = "Review";
    let nextReviewDate: string | null;

    if (outcome === "mastered") {
      nextProgress = "Mastered";
      nextReviewDate = null;
    } else {
      nextProgress = outcome === "attempted" ? "Attempted" : "Review";
      const freq: ReviewFrequency =
        current.review_frequency === "Null" ? "Weekend" : current.review_frequency;
      nextReviewDate = calculateNextReviewDate(today, freq, intervals);
    }

    const appendedNotes = extraNotes?.trim()
      ? current.notes
        ? `${current.notes.trimEnd()}\n\n[Revision ${today}]: ${extraNotes.trim()}`
        : `[Revision ${today}]: ${extraNotes.trim()}`
      : current.notes;

    const updated: Problem = {
      ...current,
      progress: nextProgress,
      next_review_date: nextReviewDate,
      last_reviewed_date: today,
      revision_count: (current.revision_count ?? 0) + 1,
      notes: appendedNotes,
      updated_at: new Date().toISOString()
    };

    const problems = [...vault.problems];
    problems[idx] = updated;
    return {
      vault: { ...vault, initialized: true, problems },
      result: updated
    };
  }, filePath);
}

export async function deleteProblemById(id: number, filePath = getVaultFilePath()): Promise<boolean> {
  return updateVaultData((vault) => {
    const existed = vault.problems.some((p) => p.id === id);
    if (!existed) return { vault, result: false };
    const problems = vault.problems.filter((p) => p.id !== id);
    const groups = vault.groups.map((g) => ({
      ...g,
      problemIds: g.problemIds.filter((pid) => pid !== id)
    }));
    return {
      vault: { ...vault, initialized: true, problems, groups },
      result: true
    };
  }, filePath);
}

export async function filterProblems(
  filters: ProblemFilters = {},
  filePath = getVaultFilePath()
): Promise<Problem[]> {
  const vault = await readVaultData(filePath);
  let items = vault.problems.slice();

  if (filters.platform) {
    const target = filters.platform.toLowerCase();
    items = items.filter((p) => detectPlatform(p.url, p.platform).toLowerCase() === target);
  }
  if (filters.difficulty) {
    items = items.filter((p) => p.difficulty === filters.difficulty);
  }
  if (filters.progress) {
    items = items.filter((p) => p.progress === filters.progress);
  }
  if (filters.review_frequency) {
    items = items.filter((p) => p.review_frequency === filters.review_frequency);
  }
  if (filters.topic) {
    const t = filters.topic.toLowerCase();
    items = items.filter((p) => p.topic.toLowerCase().includes(t));
  }
  if (filters.date_from) {
    items = items.filter((p) => p.date_solved >= filters.date_from!);
  }
  if (filters.date_to) {
    items = items.filter((p) => p.date_solved <= filters.date_to!);
  }
  if (filters.due_on_or_before) {
    items = items.filter((p) => isDue(p, filters.due_on_or_before));
  }
  if (filters.query) {
    const q = filters.query.toLowerCase();
    items = items.filter((p) =>
      `${p.name} ${p.url} ${p.platform ?? ""} ${p.topic} ${p.notes} ${p.companies} ${p.language}`
        .toLowerCase()
        .includes(q)
    );
  }

  items.sort((a, b) => b.date_solved.localeCompare(a.date_solved) || (b.id ?? 0) - (a.id ?? 0));
  if (filters.limit && filters.limit > 0) {
    items = items.slice(0, filters.limit);
  }
  return items;
}

export async function getWeekendRevisionDigest(
  referenceDate = dateKeyInTimeZone("Asia/Kolkata"),
  filePath = getVaultFilePath()
): Promise<WeekendRevisionReport> {
  const vault = await readVaultData(filePath);
  return buildWeekendRevisionReport(vault.problems, referenceDate);
}

export async function ensureGroupAndAttach(
  groupName: string,
  problemIds: number[],
  category = "Custom",
  description = "",
  filePath = getVaultFilePath()
): Promise<ProblemGroup> {
  const today = dateKeyInTimeZone("Asia/Kolkata");
  return updateVaultData((vault) => {
    const groups = [...vault.groups];
    const idx = groups.findIndex((g) => g.name.trim().toLowerCase() === groupName.trim().toLowerCase());
    if (idx !== -1) {
      const existing = groups[idx];
      const mergedIds = Array.from(new Set([...existing.problemIds, ...problemIds]));
      const updated = { ...existing, problemIds: mergedIds };
      groups[idx] = updated;
      return { vault: { ...vault, initialized: true, groups }, result: updated };
    }
    const created: ProblemGroup = {
      id: nextId(groups),
      name: groupName.trim(),
      description: description || `Problems grouped under ${groupName.trim()}`,
      category,
      problemIds: Array.from(new Set(problemIds)),
      created_at: today
    };
    groups.push(created);
    return { vault: { ...vault, initialized: true, groups }, result: created };
  }, filePath);
}

export async function getVaultSummaryStats(filePath = getVaultFilePath()) {
  const vault = await readVaultData(filePath);
  const today = dateKeyInTimeZone("Asia/Kolkata");
  const weekend = buildWeekendRevisionReport(vault.problems, today);
  const byPlatform: Record<string, number> = {};
  const byProgress: Record<string, number> = {};
  const byDifficulty: Record<string, number> = {};

  for (const p of vault.problems) {
    const plat = detectPlatform(p.url, p.platform);
    byPlatform[plat] = (byPlatform[plat] ?? 0) + 1;
    byProgress[p.progress] = (byProgress[p.progress] ?? 0) + 1;
    byDifficulty[p.difficulty] = (byDifficulty[p.difficulty] ?? 0) + 1;
  }

  return {
    dataFile: filePath,
    totalProblems: vault.problems.length,
    totalGroups: vault.groups.length,
    dueToday: vault.problems.filter((p) => isDue(p, today)).length,
    dueThisWeekend: weekend.totalToRevise,
    byPlatform,
    byProgress,
    byDifficulty,
    settings: vault.settings
  };
}

export { writeVaultData };
