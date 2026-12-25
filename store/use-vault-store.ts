"use client";

import { create } from "zustand";
import { db } from "@/lib/db";
import {
  calculateNextReviewDate,
  dateKey,
  isDue,
  prepareProblem,
  type ReviewIntervals
} from "@/lib/revision";
import type {
  Problem,
  ProblemGroup,
  RevisionOutcome,
  Todo,
  UserSettings
} from "@/lib/types";

const defaultSettings: UserSettings = {
  defaultReviewFrequency: "Weekend",
  defaultLanguage: "Java",
  defaultDailyGoal: 2,
  dailyIntervalDays: 1,
  weeklyIntervalDays: 7,
  monthlyIntervalDays: 30,
  weekendRevisionDay: "Saturday",
  compactTableView: false,
  themeMode: "light",
  profiles: {
    leetcode: "",
    codeforces: "",
    codechef: "",
    atcoder: ""
  }
};

const STORAGE_KEY = "dsa_vault_data_v1";
const SERVER_MIGRATED_KEY = "dsa_vault_server_migrated_v1";

type SavedState = {
  version: number;
  initialized: boolean;
  problems: Problem[];
  groups: ProblemGroup[];
  settings: UserSettings;
};

const toIntervals = (settings: UserSettings): ReviewIntervals => ({
  Daily: settings.dailyIntervalDays,
  Weekly: settings.weeklyIntervalDays,
  Monthly: settings.monthlyIntervalDays,
  WeekendDay: settings.weekendRevisionDay ?? "Saturday"
});

const saveToLocalStorage = (data: {
  problems: Problem[];
  groups: ProblemGroup[];
  settings: UserSettings;
}) => {
  if (typeof window === "undefined") return;
  try {
    const payload: SavedState = {
      version: 1,
      initialized: true,
      ...data
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    console.error("Failed to save to localStorage:", err);
  }
};

const getFromLocalStorage = (): SavedState | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SavedState;
  } catch (err) {
    console.error("Failed to read from localStorage:", err);
    return null;
  }
};

const fetchServerVault = async (): Promise<SavedState | null> => {
  if (typeof window === "undefined") return null;
  try {
    const res = await fetch("/api/vault", { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as SavedState;
  } catch {
    return null;
  }
};

const syncToServer = async (
  data: { problems: Problem[]; groups: ProblemGroup[]; settings: UserSettings },
  mode: "replace" | "merge" = "replace"
): Promise<SavedState | null> => {
  if (typeof window === "undefined") return null;
  try {
    const res = await fetch("/api/vault", {
      method: mode === "merge" ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: mode === "merge" ? "merge" : undefined,
        version: 1,
        initialized: true,
        ...data
      })
    });
    if (!res.ok) return null;
    return (await res.json()) as SavedState;
  } catch {
    return null;
  }
};

type VaultStore = {
  problems: Problem[];
  groups: ProblemGroup[];
  todos: Todo[];
  settings: UserSettings;
  hydrated: boolean;
  serverSynced: boolean;
  load: () => Promise<void>;
  addProblem: (problem: Omit<Problem, "id" | "next_review_date">) => Promise<void>;
  updateProblem: (id: number, updates: Partial<Problem>) => Promise<void>;
  deleteProblem: (id: number) => Promise<void>;
  toggleProblem: (id: number) => Promise<void>;
  markRevised: (id: number, outcome: RevisionOutcome, extraNotes?: string) => Promise<void>;
  addGroup: (group: Omit<ProblemGroup, "id" | "created_at">) => Promise<void>;
  updateGroup: (id: number, updates: Partial<ProblemGroup>) => Promise<void>;
  deleteGroup: (id: number) => Promise<void>;
  addProblemToGroup: (groupId: number, problemId: number) => Promise<void>;
  removeProblemFromGroup: (groupId: number, problemId: number) => Promise<void>;
  updateSettings: (newSettings: Partial<UserSettings>) => Promise<void>;
  exportData: () => Promise<string>;
  importData: (jsonString: string) => Promise<{ success: boolean; error?: string }>;
  resetDatabase: () => Promise<void>;
};

const makeTodos = (problems: Problem[]): Todo[] => {
  const today = dateKey();
  return problems
    .filter((problem) => isDue(problem, today))
    .map((problem) => ({
      kind: "problem" as const,
      id: problem.id!,
      title: problem.name,
      subtitle: `${problem.topic} · ${problem.difficulty}`,
      meta: problem.review_frequency === "Weekend" ? "Weekend" : "Revision",
      href: problem.url
    }));
};

// Background Dexie sync helper (best effort, doesn't block localStorage)
const syncDexie = async (state: {
  problems: Problem[];
  groups: ProblemGroup[];
  settings: UserSettings;
}) => {
  try {
    await db.transaction("rw", [db.problems, db.settings, db.problem_groups], async () => {
      await db.problems.clear();
      await db.settings.clear();
      await db.problem_groups.clear();

      if (state.problems.length) await db.problems.bulkAdd(state.problems);
      if (state.groups.length) await db.problem_groups.bulkAdd(state.groups);
      await db.settings.add(state.settings);
    });
  } catch (err) {
    console.warn("Dexie background sync warning:", err);
  }
};

function createSeedVault(loadedSettings: UserSettings) {
  const intervals = toIntervals(loadedSettings);
  const seeded = [
    {
      name: "Two Sum",
      url: "https://leetcode.com/problems/two-sum/",
      notes: "Hash map lookup; watch for duplicate values.",
      difficulty: "Easy" as const,
      progress: "Mastered" as const,
      topic: "Array, Hash Table",
      time_complexity: "O(n)",
      space_complexity: "O(n)",
      time_spent: "15m",
      language: "TypeScript",
      date_solved: dateKey(),
      companies: "Amazon, Google",
      review_frequency: "Weekly" as const
    },
    {
      name: "LRU Cache",
      url: "https://leetcode.com/problems/lru-cache/",
      notes: "Combine Map with a doubly linked list.",
      difficulty: "Medium" as const,
      progress: "Review" as const,
      topic: "Hash Table, Linked List",
      time_complexity: "O(1)",
      space_complexity: "O(capacity)",
      time_spent: "45m",
      language: "Go",
      date_solved: dateKey(),
      companies: "Microsoft, Meta",
      review_frequency: "Daily" as const
    },
    {
      name: "Median of Two Sorted Arrays",
      url: "https://leetcode.com/problems/median-of-two-sorted-arrays/",
      notes: "Binary search the smaller partition.",
      difficulty: "Hard" as const,
      progress: "Attempted" as const,
      topic: "Array, Binary Search",
      time_complexity: "O(log(min(m,n)))",
      space_complexity: "O(1)",
      time_spent: "90m",
      language: "Java",
      date_solved: dateKey(),
      companies: "Google, Apple",
      review_frequency: "Monthly" as const
    },
    {
      name: "Merge Intervals",
      url: "https://leetcode.com/problems/merge-intervals/",
      notes: "Sort by start time before merging overlaps.",
      difficulty: "Medium" as const,
      progress: "Mastered" as const,
      topic: "Array, Sorting",
      time_complexity: "O(n log n)",
      space_complexity: "O(n)",
      time_spent: "25m",
      language: "TypeScript",
      date_solved: dateKey(),
      companies: "Amazon",
      review_frequency: "Null" as const
    }
  ].map((p, idx) => ({
    ...prepareProblem(p, intervals),
    id: idx + 1
  }));

  const seededGroups: ProblemGroup[] = [
    {
      id: 1,
      name: "DP & Spaced Repetition Core",
      description: "High-yield dynamic programming patterns and state transitions to review frequently.",
      category: "Dynamic Programming",
      problemIds: [1, 2],
      created_at: dateKey()
    },
    {
      id: 2,
      name: "OA & Company Assessment Favorites",
      description: "Frequently asked problems from Online Assessments (Google, Meta, Amazon).",
      category: "OA Prep",
      problemIds: [1, 2, 3, 4],
      created_at: dateKey()
    }
  ];

  return { problems: seeded, groups: seededGroups };
}

export const useVaultStore = create<VaultStore>((set, get) => {
  const persistState = (
    stateToSave: { problems: Problem[]; groups: ProblemGroup[]; settings: UserSettings },
    syncMode: "replace" | "merge" = "replace"
  ) => {
    saveToLocalStorage(stateToSave);
    void syncDexie(stateToSave);
    void syncToServer(stateToSave, syncMode).then((res) => {
      if (res) {
        set({ serverSynced: true });
      }
    });
  };

  return {
    problems: [],
    groups: [],
    todos: [],
    settings: defaultSettings,
    hydrated: false,
    serverSynced: false,
    load: async () => {
      const saved = getFromLocalStorage();
      const serverVault = await fetchServerVault();
      const alreadyMigrated =
        typeof window !== "undefined" &&
        Boolean(window.localStorage.getItem(SERVER_MIGRATED_KEY));

      if (serverVault) {
        let canonical: SavedState | null = null;

        if (saved && saved.initialized && saved.problems.length > 0 && !alreadyMigrated) {
          canonical = await syncToServer(
            {
              problems: saved.problems,
              groups: saved.groups || [],
              settings: { ...defaultSettings, ...saved.settings }
            },
            "merge"
          );
          if (typeof window !== "undefined") {
            window.localStorage.setItem(SERVER_MIGRATED_KEY, "1");
          }
        } else if (serverVault.initialized) {
          canonical = serverVault;
          if (typeof window !== "undefined" && !alreadyMigrated) {
            window.localStorage.setItem(SERVER_MIGRATED_KEY, "1");
          }
        } else if (saved && saved.initialized) {
          canonical = await syncToServer(
            {
              problems: saved.problems,
              groups: saved.groups || [],
              settings: { ...defaultSettings, ...saved.settings }
            },
            "replace"
          );
          if (typeof window !== "undefined") {
            window.localStorage.setItem(SERVER_MIGRATED_KEY, "1");
          }
        }

        if (canonical) {
          const loadedSettings = { ...defaultSettings, ...canonical.settings };
          const stateToSave = {
            problems: canonical.problems || [],
            groups: canonical.groups || [],
            settings: loadedSettings
          };
          saveToLocalStorage(stateToSave);
          void syncDexie(stateToSave);
          set({
            ...stateToSave,
            todos: makeTodos(stateToSave.problems),
            hydrated: true,
            serverSynced: true
          });
          return;
        }
      }

      if (saved && saved.initialized) {
        const loadedSettings = { ...defaultSettings, ...saved.settings };
        set({
          problems: saved.problems,
          groups: saved.groups || [],
          settings: loadedSettings,
          todos: makeTodos(saved.problems),
          hydrated: true,
          serverSynced: Boolean(serverVault)
        });
        void syncDexie({
          problems: saved.problems,
          groups: saved.groups || [],
          settings: loadedSettings
        });
        return;
      }

      // First-time setup: check Dexie or create initial seed data
      let problems: Problem[] = [];
      let groups: ProblemGroup[] = [];
      let loadedSettings = defaultSettings;

      try {
        [problems, groups] = await Promise.all([
          db.problems.toArray(),
          db.problem_groups.toArray()
        ]);
        const storedSettings = await db.settings.toArray();
        if (storedSettings.length > 0) {
          loadedSettings = { ...defaultSettings, ...storedSettings[0] };
        }
      } catch {
        // Dexie not initialized or error, fallback to seed
      }

      if (!problems.length) {
        const seeded = createSeedVault(loadedSettings);
        problems = seeded.problems;
        groups = seeded.groups;
      }

      const stateToSave = { problems, groups, settings: loadedSettings };
      persistState(stateToSave);

      set({
        problems,
        groups,
        settings: loadedSettings,
        todos: makeTodos(problems),
        hydrated: true
      });
    },
    addProblem: async (problemInput) => {
      const { settings } = get();
      const prepared = prepareProblem(problemInput, toIntervals(settings));
      const maxId = get().problems.reduce((max, p) => Math.max(max, p.id || 0), 0);
      const newProblem: Problem = {
        ...prepared,
        id: maxId + 1,
        revision_count: prepared.revision_count ?? 0,
        last_reviewed_date: prepared.last_reviewed_date ?? null,
        updated_at: new Date().toISOString()
      };
      const updatedProblems = [newProblem, ...get().problems];
      const newTodos = makeTodos(updatedProblems);

      set({ problems: updatedProblems, todos: newTodos });
      persistState({ problems: updatedProblems, groups: get().groups, settings });
    },
    updateProblem: async (id, updates) => {
      const current = get().problems.find((problem) => problem.id === id);
      if (!current) return;

      const { settings } = get();
      let nextReviewDate = current.next_review_date;
      const nextFreq = updates.review_frequency ?? current.review_frequency;
      const nextSolved = updates.date_solved ?? current.date_solved;

      if (updates.next_review_date !== undefined) {
        nextReviewDate = updates.next_review_date;
      } else if (
        (updates.review_frequency && updates.review_frequency !== current.review_frequency) ||
        (updates.date_solved && updates.date_solved !== current.date_solved)
      ) {
        nextReviewDate = calculateNextReviewDate(nextSolved, nextFreq, toIntervals(settings));
      }

      const updatedProblem: Problem = {
        ...current,
        ...updates,
        next_review_date: nextReviewDate,
        updated_at: new Date().toISOString()
      };

      const updatedProblems = get().problems.map((problem) =>
        problem.id === id ? updatedProblem : problem
      );
      set({ problems: updatedProblems, todos: makeTodos(updatedProblems) });
      persistState({ problems: updatedProblems, groups: get().groups, settings });
    },
    deleteProblem: async (id) => {
      const updatedProblems = get().problems.filter((p) => p.id !== id);
      const updatedGroups = get().groups.map((g) => ({
        ...g,
        problemIds: g.problemIds.filter((pid) => pid !== id)
      }));

      set({ problems: updatedProblems, groups: updatedGroups, todos: makeTodos(updatedProblems) });
      persistState({ problems: updatedProblems, groups: updatedGroups, settings: get().settings });
    },
    toggleProblem: async (id) => {
      const current = get().problems.find((problem) => problem.id === id);
      if (!current) return;
      const { settings } = get();
      const today = dateKey();
      const nextProgress: Problem["progress"] =
        current.progress === "Mastered" ? "Review" : "Mastered";
      const nextReview =
        nextProgress === "Mastered"
          ? null
          : calculateNextReviewDate(today, current.review_frequency, toIntervals(settings));

      const updatedProblems = get().problems.map((problem) =>
        problem.id === id
          ? {
              ...problem,
              next_review_date: nextReview,
              progress: nextProgress,
              last_reviewed_date: nextProgress === "Mastered" ? today : problem.last_reviewed_date,
              revision_count:
                nextProgress === "Mastered"
                  ? (problem.revision_count ?? 0) + 1
                  : problem.revision_count,
              updated_at: new Date().toISOString()
            }
          : problem
      );

      set({ problems: updatedProblems, todos: makeTodos(updatedProblems) });
      persistState({ problems: updatedProblems, groups: get().groups, settings });
    },
    markRevised: async (id, outcome, extraNotes) => {
      const current = get().problems.find((problem) => problem.id === id);
      if (!current) return;
      const { settings } = get();
      const today = dateKey();

      const nextProgress: Problem["progress"] =
        outcome === "mastered"
          ? "Mastered"
          : outcome === "attempted"
            ? "Attempted"
            : "Review";

      const nextReview =
        outcome === "mastered"
          ? null
          : calculateNextReviewDate(
              today,
              current.review_frequency === "Null" ? "Weekend" : current.review_frequency,
              toIntervals(settings)
            );

      const appendedNotes = extraNotes?.trim()
        ? current.notes
          ? `${current.notes.trimEnd()}\n\n[Revision ${today}]: ${extraNotes.trim()}`
          : `[Revision ${today}]: ${extraNotes.trim()}`
        : current.notes;

      const updatedProblems = get().problems.map((problem) =>
        problem.id === id
          ? {
              ...problem,
              progress: nextProgress,
              next_review_date: nextReview,
              last_reviewed_date: today,
              revision_count: (problem.revision_count ?? 0) + 1,
              notes: appendedNotes,
              updated_at: new Date().toISOString()
            }
          : problem
      );

      set({ problems: updatedProblems, todos: makeTodos(updatedProblems) });
      persistState({ problems: updatedProblems, groups: get().groups, settings });
    },
    addGroup: async (input) => {
      const maxGroupId = get().groups.reduce((max, g) => Math.max(max, g.id || 0), 0);
      const newGroup: ProblemGroup = { ...input, id: maxGroupId + 1, created_at: dateKey() };
      const updatedGroups = [...get().groups, newGroup];

      set({ groups: updatedGroups });
      persistState({ problems: get().problems, groups: updatedGroups, settings: get().settings });
    },
    updateGroup: async (id, updates) => {
      const updatedGroups = get().groups.map((g) => (g.id === id ? { ...g, ...updates } : g));
      set({ groups: updatedGroups });
      persistState({ problems: get().problems, groups: updatedGroups, settings: get().settings });
    },
    deleteGroup: async (id) => {
      const updatedGroups = get().groups.filter((g) => g.id !== id);
      set({ groups: updatedGroups });
      persistState({ problems: get().problems, groups: updatedGroups, settings: get().settings });
    },
    addProblemToGroup: async (groupId, problemId) => {
      const updatedGroups = get().groups.map((g) => {
        if (g.id !== groupId || g.problemIds.includes(problemId)) return g;
        return { ...g, problemIds: [...g.problemIds, problemId] };
      });
      set({ groups: updatedGroups });
      persistState({ problems: get().problems, groups: updatedGroups, settings: get().settings });
    },
    removeProblemFromGroup: async (groupId, problemId) => {
      const updatedGroups = get().groups.map((g) => {
        if (g.id !== groupId) return g;
        return { ...g, problemIds: g.problemIds.filter((pid) => pid !== problemId) };
      });
      set({ groups: updatedGroups });
      persistState({ problems: get().problems, groups: updatedGroups, settings: get().settings });
    },
    updateSettings: async (newSettings) => {
      const updated = { ...get().settings, ...newSettings };
      set({ settings: updated });
      persistState({ problems: get().problems, groups: get().groups, settings: updated });
    },
    exportData: async () => {
      const exportObject = {
        version: 1,
        exportedAt: new Date().toISOString(),
        problems: get().problems,
        groups: get().groups,
        settings: get().settings
      };
      return JSON.stringify(exportObject, null, 2);
    },
    importData: async (jsonString) => {
      try {
        const parsed = JSON.parse(jsonString);
        if (!parsed || !Array.isArray(parsed.problems)) {
          return { success: false, error: "Invalid backup format. Expected problems array." };
        }
        const problems: Problem[] = Array.isArray(parsed.problems) ? parsed.problems : [];
        const groups: ProblemGroup[] = Array.isArray(parsed.groups) ? parsed.groups : [];
        const settings: UserSettings = { ...defaultSettings, ...(parsed.settings || {}) };

        const stateToSave = { problems, groups, settings };
        saveToLocalStorage(stateToSave);
        void syncDexie(stateToSave);
        await syncToServer(stateToSave, "replace");

        await get().load();
        return { success: true };
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : "Failed to parse JSON file."
        };
      }
    },
    resetDatabase: async () => {
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(STORAGE_KEY);
      }
      try {
        await db.transaction("rw", [db.problems, db.settings, db.problem_groups], async () => {
          await db.problems.clear();
          await db.settings.clear();
          await db.problem_groups.clear();
        });
      } catch {
        // Ignore Dexie clear error
      }
      const seeded = createSeedVault(defaultSettings);
      const stateToSave = { ...seeded, settings: defaultSettings };
      saveToLocalStorage(stateToSave);
      void syncDexie(stateToSave);
      await syncToServer(stateToSave, "replace");
      await get().load();
    }
  };
});
