// Debug logging helpers: current user, trace flag status/changes, log list and body.
// Every write here (DebugLevel, TraceFlag, ApexLog delete) is only called after ctx.confirmWrite.

import { isValidId } from '../../lib/salesforce-hosts.js';

export const DEBUG_LEVEL_NAME = 'SFDW_Debug';
const DEBUG_LEVEL = {
  DeveloperName: DEBUG_LEVEL_NAME,
  MasterLabel: DEBUG_LEVEL_NAME,
  ApexCode: 'FINEST',
  ApexProfiling: 'INFO',
  Callout: 'INFO',
  Database: 'INFO',
  System: 'DEBUG',
  Validation: 'INFO',
  Visualforce: 'INFO',
  Workflow: 'INFO'
};

export async function currentUser(client) {
  const info = await client.cached('userinfo', () => client.get('/services/oauth2/userinfo'));
  if (!isValidId(info?.user_id)) throw new Error('Could not read the current user Id.');
  return { id: info.user_id, name: info.name || info.preferred_username || info.user_id };
}

function toFlag(record) {
  const now = new Date();
  const expires = new Date(record.ExpirationDate);
  // StartDate is optional on TraceFlag; empty means "from now".
  const started = !record.StartDate || new Date(record.StartDate) <= now;
  return { id: record.Id, logType: record.LogType, expires, active: expires > now && started, level: record.DebugLevel?.DeveloperName || '', debugLevelId: record.DebugLevelId };
}

// Debug logging state of this user. Logs are written when either trace flag type is active:
// USER_DEBUG (Setup > Debug Logs, or this tool) or DEVELOPER_LOG (created by the Developer Console).
// Returns { flag, consoleFlag, active }: flag = newest USER_DEBUG flag (active or not, the one this tool
// extends or turns off), consoleFlag = active DEVELOPER_LOG flag or null.
export async function debugLoggingState(client, userId) {
  const result = await client.tooling(`SELECT Id, LogType, StartDate, ExpirationDate, DebugLevelId, DebugLevel.DeveloperName FROM TraceFlag WHERE TracedEntityId = '${userId}' AND LogType IN ('USER_DEBUG', 'DEVELOPER_LOG') ORDER BY ExpirationDate DESC LIMIT 20`);
  const flags = result.records.map(toFlag);
  const flag = flags.find((entry) => entry.logType === 'USER_DEBUG') || null;
  const consoleFlag = flags.find((entry) => entry.logType === 'DEVELOPER_LOG' && entry.active) || null;
  return { flag, consoleFlag, active: Boolean(flag?.active || consoleFlag) };
}

export function traceFlagPlan(flag, minutes) {
  const now = new Date();
  const until = new Date(now.getTime() + minutes * 60000);
  if (flag) {
    return { action: 'update', text: `Update TraceFlag ${flag.id}\n  StartDate      = ${now.toISOString()}\n  ExpirationDate = ${until.toISOString()} (${minutes} min)` };
  }
  return { action: 'create', text: `Create DebugLevel ${DEBUG_LEVEL_NAME} if missing (Apex Code = FINEST, others INFO)\nCreate TraceFlag for you\n  LogType        = USER_DEBUG\n  ExpirationDate = ${until.toISOString()} (${minutes} min)` };
}

export async function enableTraceFlag(client, userId, flag, minutes) {
  const now = new Date();
  const until = new Date(now.getTime() + minutes * 60000).toISOString();
  const base = `${client.base}/tooling/sobjects`;
  if (flag) {
    await client.request('PATCH', `${base}/TraceFlag/${flag.id}`, { body: { StartDate: now.toISOString(), ExpirationDate: until }, confirmed: true });
    return;
  }
  const levels = await client.tooling(`SELECT Id FROM DebugLevel WHERE DeveloperName = '${DEBUG_LEVEL_NAME}' LIMIT 1`);
  let debugLevelId = levels.records[0]?.Id;
  if (!debugLevelId) debugLevelId = (await client.request('POST', `${base}/DebugLevel`, { body: DEBUG_LEVEL, confirmed: true })).id;
  await client.request('POST', `${base}/TraceFlag`, { body: { TracedEntityId: userId, DebugLevelId: debugLevelId, LogType: 'USER_DEBUG', StartDate: now.toISOString(), ExpirationDate: until }, confirmed: true });
}

export async function disableTraceFlag(client, flag) {
  await client.request('PATCH', `${client.base}/tooling/sobjects/TraceFlag/${flag.id}`, { body: { ExpirationDate: new Date(Date.now() + 1000).toISOString() }, confirmed: true });
}

export async function listLogs(client, { userId, limit = 100 } = {}) {
  const where = userId ? ` WHERE LogUserId = '${userId}'` : '';
  const result = await client.query(`SELECT Id, LogUser.Name, Operation, Request, Status, LogLength, StartTime, DurationMilliseconds, Application FROM ApexLog${where} ORDER BY StartTime DESC LIMIT ${limit}`);
  return result.records;
}

export async function logBody(client, logId) {
  if (!isValidId(logId)) throw new Error('Invalid log Id.');
  const response = await client.raw('GET', `${client.base}/sobjects/ApexLog/${logId}/Body`, { headers: { Accept: 'text/plain' } });
  if (response.status >= 400) throw new Error(`Could not load log body (HTTP ${response.status}).`);
  return response.body || '';
}

// Readable download name from the log's start time (local time, like the list) and Id:
// apex-log_2026-12-24_15-45-29_07L....log
export function logFileName(row) {
  const date = new Date(row.StartTime);
  const pad = (value) => String(value).padStart(2, '0');
  const stamp = Number.isNaN(date.getTime())
    ? 'unknown-time'
    : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return `apex-log_${stamp}_${row.Id}.log`;
}

// Deletes logs 200 at a time; returns the number deleted.
export async function deleteLogs(client, ids) {
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200).filter(isValidId);
    const results = await client.request('DELETE', `${client.base}/composite/sobjects?allOrNone=false&ids=${chunk.join(',')}`, { confirmed: true });
    deleted += (results || []).filter((entry) => entry.success).length;
  }
  return deleted;
}
