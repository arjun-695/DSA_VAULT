import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { UserSettings, VaultData } from "./types";

export const DEFAULT_VAULT_SETTINGS: UserSettings = {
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

export function getVaultFilePath(): string {
  const override = process.env.DSA_VAULT_DATA_FILE?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), ".dsa-vault", "vault.json");
}

export function createEmptyVault(initialized = false): VaultData {
  return {
    version: 1,
    initialized,
    updatedAt: new Date().toISOString(),
    problems: [],
    groups: [],
    settings: { ...DEFAULT_VAULT_SETTINGS }
  };
}

function normalizeVault(raw: unknown): VaultData {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Partial<VaultData>;
  const rawSettings = (obj.settings && typeof obj.settings === "object" ? obj.settings : {}) as Partial<UserSettings>;
  return {
    version: typeof obj.version === "number" ? obj.version : 1,
    initialized: Boolean(obj.initialized),
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date().toISOString(),
    problems: Array.isArray(obj.problems) ? obj.problems : [],
    groups: Array.isArray(obj.groups) ? obj.groups : [],
    settings: {
      ...DEFAULT_VAULT_SETTINGS,
      ...rawSettings,
      profiles: {
        ...DEFAULT_VAULT_SETTINGS.profiles,
        ...(rawSettings.profiles ?? {})
      }
    }
  };
}

export async function readVaultData(filePath = getVaultFilePath()): Promise<VaultData> {
  try {
    const content = await fs.readFile(filePath, "utf-8");
    return normalizeVault(JSON.parse(content));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return createEmptyVault(false);
    }
    throw err;
  }
}

export async function writeVaultData(data: VaultData, filePath = getVaultFilePath()): Promise<VaultData> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const normalized: VaultData = normalizeVault({
    ...data,
    initialized: true,
    updatedAt: new Date().toISOString()
  });
  const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf-8");
  await fs.rename(tmpPath, filePath);
  return normalized;
}

// Simple per-process promise queue to serialize read-modify-write updates safely.
let writeQueue: Promise<unknown> = Promise.resolve();

export async function updateVaultData<T>(
  mutator: (current: VaultData) => Promise<{ vault: VaultData; result: T }> | { vault: VaultData; result: T },
  filePath = getVaultFilePath()
): Promise<T> {
  const run = writeQueue.then(async () => {
    const current = await readVaultData(filePath);
    const { vault, result } = await mutator(current);
    await writeVaultData(vault, filePath);
    return result;
  });
  writeQueue = run.catch(() => undefined);
  return run;
}
