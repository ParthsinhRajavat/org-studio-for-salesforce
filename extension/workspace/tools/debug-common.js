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

// Newest USER_DEBUG trace flag for this user (active or not), or null.
export async function userTraceFlag(client, userId) {
  const result = await client.tooling(`SELECT Id, LogType, StartDate, ExpirationDate, DebugLevelId, DebugLevel.DeveloperName FROM TraceFlag WHERE TracedEntityId = '${userId}' AND LogType = 'USER_DEBUG' ORDER BY ExpirationDate DESC LIMIT 1`);
  const flag = result.records[0];
  if (!flag) return null;
  const expires = new Date(flag.ExpirationDate);
  return { id: flag.Id, expires, active: expires > new Date() && new Date(flag.StartDate) <= new Date(), level: flag.DebugLevel?.DeveloperName || '', debugLevelId: flag.DebugLevelId };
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
    await client.request('PATCH', `${base}/TraceFlag/${flag.id}`, { body: { StartDate: now.toISOString(), ExpirationDate: until } });
    return;
  }
  const levels = await client.tooling(`SELECT Id FROM DebugLevel WHERE DeveloperName = '${DEBUG_LEVEL_NAME}' LIMIT 1`);
  let debugLevelId = levels.records[0]?.Id;
  if (!debugLevelId) debugLevelId = (await client.request('POST', `${base}/DebugLevel`, { body: DEBUG_LEVEL })).id;
  await client.request('POST', `${base}/TraceFlag`, { body: { TracedEntityId: userId, DebugLevelId: debugLevelId, LogType: 'USER_DEBUG', StartDate: now.toISOString(), ExpirationDate: until } });
}

export async function disableTraceFlag(client, flag) {
  await client.request('PATCH', `${client.base}/tooling/sobjects/TraceFlag/${flag.id}`, { body: { ExpirationDate: new Date(Date.now() + 1000).toISOString() } });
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

// Deletes logs 200 at a time; returns the number deleted.
export async function deleteLogs(client, ids) {
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200).filter(isValidId);
    const results = await client.request('DELETE', `${client.base}/composite/sobjects?allOrNone=false&ids=${chunk.join(',')}`);
    deleted += (results || []).filter((entry) => entry.success).length;
  }
  return deleted;
}
