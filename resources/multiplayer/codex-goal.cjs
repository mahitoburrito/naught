'use strict';
// Shared by the desktop and isolated runners. Read one already-authorized
// thread only; never create, change, or resume a Codex goal.
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const statuses = new Set(['active', 'paused', 'blocked', 'usage_limited', 'budget_limited', 'complete']);
const count = value => Number.isSafeInteger(value) && value >= 0;
function normalizeGoal(value, threadId) {
  if (!value || typeof value !== 'object' || (threadId && value.threadId !== threadId)
    || typeof value.objective !== 'string' || !value.objective.trim() || !statuses.has(value.status)
    || !count(value.tokensUsed) || !count(value.timeUsedSeconds)
    || (value.tokenBudget != null && (!count(value.tokenBudget) || value.tokenBudget === 0))) return null;
  return { objective: value.objective.slice(0, 12000), status: value.status,
    tokensUsed: value.tokensUsed, timeUsedSeconds: value.timeUsedSeconds,
    tokenBudget: value.tokenBudget ?? null,
    ...(count(value.createdAt) ? { createdAt: value.createdAt } : {}),
    ...(count(value.updatedAt) ? { updatedAt: value.updatedAt } : {}) };
}
function readGoal(directory, threadId) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(threadId || '')) return { available: false, goal: null };
  const path = join(directory, 'goals_1.sqlite');
  if (!existsSync(path)) return { available: false, goal: null };
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50');
    const row = db.prepare('SELECT objective,status,token_budget,tokens_used,time_used_seconds,created_at_ms,updated_at_ms FROM thread_goals WHERE thread_id=?').get(threadId);
    if (!row) return { available: true, goal: null };
    const goal = normalizeGoal({ objective: row.objective, status: row.status, tokenBudget: row.token_budget,
      tokensUsed: row.tokens_used, timeUsedSeconds: row.time_used_seconds,
      createdAt: Math.floor(row.created_at_ms / 1000), updatedAt: Math.floor(row.updated_at_ms / 1000) });
    return { available: !!goal, goal };
  } catch { return { available: false, goal: null }; }
  finally { try { db?.close(); } catch {} }
}
module.exports = { readGoal, normalizeGoal };
