import type { PlatformName } from "./types";

/**
 * Resolve a canonical platform name from an explicit override or problem URL.
 */
export function detectPlatform(url: string, explicitPlatform?: string): PlatformName {
  if (explicitPlatform && explicitPlatform.trim()) {
    const lower = explicitPlatform.toLowerCase();
    if (lower.includes("leetcode")) return "LeetCode";
    if (lower.includes("codechef")) return "CodeChef";
    if (lower.includes("codeforce")) return "CodeForces";
    if (lower.includes("atcoder")) return "AtCoder";
    if (lower.includes("geeks") || lower.includes("gfg")) return "GeeksforGeeks";
    if (lower.includes("hackerrank")) return "HackerRank";
  }

  const u = (url || "").toLowerCase();
  if (u.includes("leetcode.com") || u.includes("leetcode.cn")) return "LeetCode";
  if (u.includes("codechef.com")) return "CodeChef";
  if (u.includes("codeforces.com") || u.includes("codeforces.ru")) return "CodeForces";
  if (u.includes("atcoder.jp")) return "AtCoder";
  if (u.includes("geeksforgeeks.org")) return "GeeksforGeeks";
  if (u.includes("hackerrank.com")) return "HackerRank";

  return "Other";
}

/**
 * Normalize a problem URL for deduplication across UI, API, and MCP tools.
 */
export function normalizeProblemUrl(url: string): string {
  const trimmed = (url || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}
