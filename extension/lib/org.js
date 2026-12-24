// Org context: API version, Organization record, org type (Production, Sandbox, Scratch…).

import { SfClient } from './sf-client.js';
import { isProductionKind } from './salesforce-hosts.js';

export function classifyOrg(organization, hostKind) {
  if (!organization) return hostKind || 'Unknown';
  if (hostKind === 'Scratch' || (organization.IsSandbox && organization.TrialExpirationDate)) return 'Scratch';
  if (organization.IsSandbox) return 'Sandbox';
  if (hostKind === 'Trailhead Playground') return 'Trailhead Playground';
  if (organization.OrganizationType === 'Developer Edition') return 'Developer Edition';
  if (organization.TrialExpirationDate) return 'Trial';
  return 'Production';
}

export function pickApiVersion(versions, preferred) {
  const available = (versions || []).map((entry) => entry.version);
  if (preferred && preferred !== 'latest' && available.includes(preferred)) return preferred;
  return available.sort((a, b) => Number(b) - Number(a))[0] || '60.0';
}

// detected: { orgId, apiHost, myDomain, kind } from the service worker.
export async function loadOrgContext(detected, settings, versionOverride) {
  const probe = new SfClient(detected.apiHost, '60.0');
  const versions = await probe.versions();
  const apiVersion = pickApiVersion(versions, versionOverride || settings.apiVersion);
  const client = new SfClient(detected.apiHost, apiVersion);
  client.cache.set('versions', Promise.resolve(versions));
  let organization = null;
  let organizationError = null;
  try {
    const result = await client.query('SELECT Id, Name, OrganizationType, IsSandbox, InstanceName, TrialExpirationDate, NamespacePrefix FROM Organization LIMIT 1');
    organization = result.records[0] || null;
  } catch (error) {
    // Users without "View Setup" may not read Organization; fall back to the host guess.
    organizationError = error.message;
  }
  const kind = classifyOrg(organization, detected.kind);
  return {
    host: detected.apiHost,
    orgId: detected.orgId,
    myDomain: detected.myDomain,
    hostKind: detected.kind,
    kind,
    isProduction: isProductionKind(kind),
    organization,
    organizationError,
    versions,
    apiVersion,
    label: organization?.Name ? `${organization.Name} · ${detected.myDomain}` : detected.myDomain,
    client
  };
}
