// End-to-end test: loads the unpacked extension in Chromium and drives every tool
// against a local HTTPS mock of Salesforce. No real org is contacted:
// Chromium resolves *.salesforce.com / *.force.com to 127.0.0.1 (host-resolver-rules).

import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { handle, requestLog, ORGS } from './mock-salesforce.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const extensionPath = join(root, 'extension');
const artifacts = join(root, 'tests', 'e2e', 'artifacts');
rmSync(artifacts, { recursive: true, force: true });
mkdirSync(artifacts, { recursive: true });

function findPlaywright() {
  if (process.env.PLAYWRIGHT_PATH) return process.env.PLAYWRIGHT_PATH;
  const npxDir = join(homedir(), '.npm', '_npx');
  for (const entry of existsSync(npxDir) ? readdirSync(npxDir) : []) {
    const candidate = join(npxDir, entry, 'node_modules', 'playwright-core');
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('Playwright not found. Set PLAYWRIGHT_PATH to a playwright-core folder.');
}

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const cache = join(homedir(), '.cache', 'ms-playwright');
  const dirs = existsSync(cache) ? readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort().reverse() : [];
  for (const dir of dirs) {
    const binary = join(cache, dir, 'chrome-linux64', 'chrome');
    if (existsSync(binary)) return binary;
  }
  throw new Error('Chromium not found. Set CHROMIUM_PATH.');
}

const require = createRequire(import.meta.url);
const { chromium } = require(findPlaywright());

// Self-signed certificate for the mock server (Chromium runs with --ignore-certificate-errors).
const keyFile = join(artifacts, 'key.pem');
const certFile = join(artifacts, 'cert.pem');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=mock.salesforce.com', '-days', '1', '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });

const server = createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const host = (req.headers.host || '').split(':')[0];
    const result = handle({ host, method: req.method, path: req.url, headers: req.headers, body });
    res.writeHead(result.status, result.headers);
    res.end(result.body);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const results = [];
const consoleErrors = [];
let failures = 0;
async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push(`  PASS ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failures++;
    results.push(`  FAIL ${name}\n      ${String(error.message).split('\n').slice(0, 6).join('\n      ')}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const userDataDir = join(artifacts, 'profile');
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: findChromium(),
  headless: !process.env.HEADED,
  viewport: { width: 1440, height: 900 },
  acceptDownloads: true,
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    `--host-resolver-rules=MAP *.salesforce.com 127.0.0.1:${port},MAP *.force.com 127.0.0.1:${port}`,
    '--ignore-certificate-errors',
    '--no-first-run'
  ]
});

let worker = context.serviceWorkers()[0];
if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15000 });
const extensionId = new URL(worker.url()).host;
const extUrl = (path) => `chrome-extension://${extensionId}/${path}`;

const cookies = [];
for (const [host, org] of Object.entries(ORGS)) {
  cookies.push({ name: 'sid', value: org.sid, domain: host, path: '/', secure: true, httpOnly: true, sameSite: 'None' });
}
cookies.push({ name: 'sid', value: ORGS['acme.my.salesforce.com'].sid.replace('fakeProduction', 'fakeLightning'), domain: 'acme.lightning.force.com', path: '/', secure: true, httpOnly: true, sameSite: 'None' });
await context.addCookies(cookies);

function watch(page, label) {
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`[${label}] ${message.text()}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(`[${label}] pageerror ${error.message}`));
}

const SANDBOX = 'acme--uat.sandbox.my.salesforce.com';
const PRODUCTION = 'acme.my.salesforce.com';
const RECORD = '001000000000001AAA';
const shot = (page, name) => page.screenshot({ path: join(artifacts, `${name}.png`), fullPage: false });
const nav = (page, label) => page.locator('.sidebar .nav-item', { hasText: label }).first().click();

await step('popup detects org, record and other orgs', async () => {
  const popup = await context.newPage();
  watch(popup, 'popup');
  await popup.setViewportSize({ width: 360, height: 520 });
  await popup.goto(extUrl(`popup/popup.html?url=${encodeURIComponent(`https://acme.lightning.force.com/lightning/r/Account/${RECORD}/view`)}`));
  await popup.getByText(`Inspect record ${RECORD}`).waitFor({ timeout: 10000 });
  const text = await popup.locator('#popup-main').innerText();
  assert(text.includes('acme') && text.includes('Production') && text.includes('00D000000000001'), `popup text: ${text}`);
  assert(text.includes('acme--uat'), 'other org listed');
  await shot(popup, '01-popup');
  const nonSf = await context.newPage();
  await nonSf.goto(extUrl(`popup/popup.html?url=${encodeURIComponent('https://example.com/')}`));
  await nonSf.getByText('not a Salesforce page').waitFor({ timeout: 10000 });
  await nonSf.close();
  await popup.close();
});

const page = await context.newPage();
watch(page, 'workspace');

await step('workspace opens sandbox org with banner and API version', async () => {
  await page.goto(extUrl(`workspace/workspace.html?host=${SANDBOX}&tool=soql`));
  await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor({ timeout: 15000 });
  const banner = await page.locator('#org-banner').innerText();
  assert(banner.includes('Acme UAT') && banner.includes('00D000000000002'), `banner: ${banner}`);
  assert(await page.locator('#org-banner select').inputValue() === '62.0', 'latest API version selected');
});

await step('SOQL: run, paginate, sub-query, no HTML injection, history', async () => {
  await page.getByTitle('Run query (Ctrl+Enter)').click();
  await page.getByText('2500 records total').waitFor({ timeout: 15000 });
  const rows = await page.locator('.tool[data-tool="soql"] .data-table tbody tr').count();
  assert(rows === 50, `expected 50 rows on page 1, got ${rows}`);
  assert(await page.locator('.tool[data-tool="soql"] img').count() === 0, 'injected <img> must not render');
  assert(await page.getByText('<img src=x onerror=alert(1)> Injected Name').count() === 1, 'injected name shown as text');
  assert(await page.locator('th', { hasText: 'Owner.Name' }).count() === 1, 'relationship column flattened');
  await page.getByRole('button', { name: '[2 records]' }).click();
  await page.getByText('Sub-query records (2)').waitFor();
  await page.locator('dialog .modal-actions .btn').click();
  await page.getByTitle('Last page').click();
  await page.getByText('2500 loaded').waitFor({ timeout: 15000 });
  await page.getByText('Page 50 of 50').waitFor();
  assert(requestLog.some((entry) => entry.path.includes('/query/01gMOCK-2000')), 'queryMore called');
  await page.getByRole('tab', { name: /History \(1\)/ }).waitFor();
  const soqlTool = page.locator('.tool[data-tool="soql"]');
  await soqlTool.locator('.results-filter').fill('Injected');
  await soqlTool.getByText(/of 2500 loaded rows match/).waitFor({ timeout: 5000 });
  assert(await soqlTool.locator('.data-table tbody tr').count() >= 1, 'filter keeps matching rows');
  assert(await soqlTool.locator('.data-table tbody tr').count() < 50, 'filter hides other rows');
  await soqlTool.getByRole('button', { name: 'Copy (Excel)' }).click();
  await page.locator('.toast', { hasText: /Copied \d+ rows? for Excel|Copy failed/ }).first().waitFor({ timeout: 5000 });
  await soqlTool.locator('.results-filter').fill('');
  await soqlTool.getByText('Page 1 of 50').waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Format', exact: true }).click();
  const formatted = await page.locator('.tool[data-tool="soql"] textarea').inputValue();
  assert(formatted.startsWith('SELECT Id, Name, CreatedDate\nFROM Account'), `formatted: ${formatted}`);
  await shot(page, '02-soql');
});

await step('Theme switch: Light / Dark / System saved and applied', async () => {
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  await page.locator('.theme-switch button[data-value="light"]').click();
  assert(await theme() === 'light', 'light applied');
  await page.waitForTimeout(400);
  await shot(page, '02a-light');
  await page.locator('.theme-switch button[data-value="dark"]').click();
  assert(await theme() === 'dark', 'dark applied');
  const stored = await page.evaluate(async () => (await chrome.storage.local.get('settings')).settings.theme);
  assert(stored === 'dark', 'dark saved');
  await page.mouse.move(5, 500);
  await page.waitForTimeout(400);
  await shot(page, '02b-dark');
  await page.locator('.theme-switch button[data-value="system"]').click();
  assert(await theme() === 'system', 'system applied');
  assert(await page.locator('.theme-switch button[aria-checked="true"]').getAttribute('data-value') === 'system', 'switch shows system');
});

await step('SOQL: CSV export downloads all loaded rows', async () => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '⬇ CSV' }).click()]);
  const file = join(artifacts, download.suggestedFilename());
  await download.saveAs(file);
  const csv = readFileSync(file, 'utf8');
  const lines = csv.trim().split('\r\n');
  assert(lines[0].replace('\ufeff', '').startsWith('Id,Name,CreatedDate,Industry,Owner.Name'), `header: ${lines[0]}`);
  assert(lines.length === 2501, `expected 2501 lines, got ${lines.length}`);
});

await step('SOQL: save query, saved list', async () => {
  await page.getByRole('button', { name: 'Save…' }).click();
  await page.locator('dialog input').fill('All accounts');
  await page.locator('dialog .btn', { hasText: 'OK' }).click();
  await page.getByRole('tab', { name: /Saved \(1\)/ }).waitFor();
  assert(await page.getByText('All accounts').count() >= 1, 'saved item shown');
});

await step('Record viewer: open from Id link, fields and labels', async () => {
  await page.getByRole('tab', { name: /History/ }).click();
  await page.locator('.tool[data-tool="soql"] .data-table a.mono').first().click();
  await page.locator('.tool[data-tool="record"]').getByText('Account Name').waitFor({ timeout: 10000 });
  const text = await page.locator('.tool[data-tool="record"]').innerText();
  assert(text.includes('Open in Salesforce') && text.includes('reference → User'), 'record details');
  await page.locator('.tool[data-tool="record"] input[type="search"]').fill('Revenue');
  await page.locator('.tool[data-tool="record"]').getByText('1 of ').first().waitFor();
  await shot(page, '03-record');
});

await step('Record lookup by name', async () => {
  const tool = page.locator('.tool[data-tool="record"]');
  await tool.locator('input[list]').fill('Account');
  await tool.locator('input[placeholder="Name contains…"]').fill('Account 6');
  await tool.locator('input[placeholder="Name contains…"]').press('Enter');
  await tool.getByText("LIKE '%Account 6%'").waitFor({ timeout: 10000 });
});

await step('REST: GET works, response tree, history', async () => {
  await nav(page, 'REST Explorer');
  const tool = page.locator('.tool[data-tool="rest"]');
  await tool.locator('input[aria-label="Request path"]').fill('/services/data/v62.0/sobjects/');
  await tool.getByRole('button', { name: 'Send' }).click();
  await tool.locator('.http-status', { hasText: '200' }).waitFor({ timeout: 10000 });
  await tool.getByRole('tab', { name: /History \(1\)/ }).waitFor();
  await shot(page, '04-rest');
});

await step('REST: PATCH on sandbox asks for confirmation; Cancel sends nothing', async () => {
  const tool = page.locator('.tool[data-tool="rest"]');
  const before = requestLog.filter((entry) => entry.method === 'PATCH').length;
  await tool.locator('select[aria-label="HTTP method"]').selectOption('PATCH');
  await tool.locator('input[aria-label="Request path"]').fill(`/services/data/v62.0/sobjects/Account/${RECORD}`);
  await tool.locator('textarea[aria-label="Request body (JSON)"]').fill('{"Name": "Changed"}');
  await tool.getByRole('button', { name: 'Send' }).click();
  await page.getByText('Confirm PATCH request').waitFor();
  assert(await page.locator('dialog input[placeholder="Type PRODUCTION"]').count() === 0, 'sandbox does not need typed confirmation');
  await page.locator('dialog .btn', { hasText: 'Cancel' }).click();
  await page.getByText('Request cancelled.').waitFor();
  assert(requestLog.filter((entry) => entry.method === 'PATCH').length === before, 'no PATCH sent after cancel');
});

await step('REST: invalid JSON body is blocked before sending', async () => {
  const tool = page.locator('.tool[data-tool="rest"]');
  await tool.locator('textarea[aria-label="Request body (JSON)"]').fill('{"Name": }');
  await tool.getByRole('button', { name: 'Send' }).click();
  await tool.getByText('Body is not valid JSON').waitFor();
});

await step('API Explorer: browse and endpoint tests', async () => {
  await nav(page, 'API Explorer');
  const tool = page.locator('.tool[data-tool="api"]');
  await tool.locator('td', { hasText: 'limits' }).first().waitFor({ timeout: 10000 });
  await tool.locator('td', { hasText: 'limits' }).first().click();
  await tool.getByText('DailyApiRequests').first().waitFor({ timeout: 10000 });
  await tool.getByRole('tab', { name: 'Endpoint tests' }).click();
  await tool.getByRole('button', { name: 'Run endpoint tests' }).click();
  await page.waitForFunction(() => /5 of 8 endpoints OK/.test(document.body.innerText), null, { timeout: 15000 });
  await shot(page, '05-api');
});

await step('Objects & Fields: list, describe, field dialog', async () => {
  await nav(page, 'Objects & Fields');
  const tool = page.locator('.tool[data-tool="objects"]');
  await tool.locator('.list-item', { hasText: 'Account' }).first().click();
  await tool.getByRole('tab', { name: /Fields \(7\)/ }).waitFor({ timeout: 10000 });
  await tool.locator('td', { hasText: 'Industry' }).first().click();
  await page.locator('dialog').getByText('Picklist values').waitFor();
  assert(await page.locator('dialog').getByText('Banking').count() >= 1, 'picklist values in dialog');
  await page.locator('dialog .modal-actions .btn').click();
  await tool.getByRole('tab', { name: /Record types \(2\)/ }).click();
  await tool.getByText('012000000000001AAA').waitFor();
  await shot(page, '06-objects');
});

await step('Describe: global and object', async () => {
  await nav(page, 'Describe');
  const tool = page.locator('.tool[data-tool="describe"]');
  await tool.getByText('Describe Global', { exact: true }).last().waitFor({ timeout: 10000 });
  await tool.locator('input[list]').fill('Account');
  await tool.locator('input[list]').press('Enter');
  await tool.getByText('Account describe').waitFor({ timeout: 10000 });
});

await step('Record Types & Picklists: per record type values (UI API)', async () => {
  await nav(page, 'Record Types & Picklists');
  const tool = page.locator('.tool[data-tool="picklists"]');
  await tool.locator('input[list]').fill('Account');
  await tool.locator('input[list]').press('Enter');
  await tool.getByText('Account · record types (2)').waitFor({ timeout: 10000 });
  await tool.locator('select[aria-label="Record type"]').selectOption('012000000000001AAA');
  await tool.getByText('1 of 2 active values for this record type').waitFor({ timeout: 10000 });
  await shot(page, '07-picklists');
});

await step('Validation rules: list and formula', async () => {
  await nav(page, 'Validation Rules');
  const tool = page.locator('.tool[data-tool="validation-rules"]');
  await tool.locator('td', { hasText: 'Industry_Required' }).click({ timeout: 10000 });
  await tool.locator('pre.code-view', { hasText: 'ISBLANK(Industry)' }).waitFor({ timeout: 10000 });
});

await step('Apex classes: managed hidden, code + coverage, code search', async () => {
  await nav(page, 'Apex Classes');
  const tool = page.locator('.tool[data-tool="apex-classes"]');
  await tool.locator('td', { hasText: 'InvoiceService' }).click({ timeout: 10000 });
  assert(await tool.locator('td', { hasText: 'ManagedThing' }).count() === 0, 'managed class hidden');
  await tool.getByText('90% (9/10 lines)').waitFor({ timeout: 10000 });
  assert(await tool.locator('.code-view .tok-kw', { hasText: 'class' }).count() >= 1, 'apex highlighted');
  await tool.getByRole('button', { name: 'Search in code…' }).click();
  await page.locator('dialog input').fill('sends');
  await page.locator('dialog .btn', { hasText: 'Search' }).click();
  await tool.getByText(/“sends”: 1 line/).waitFor({ timeout: 10000 });
  await shot(page, '08-apex');
});

await step('Apex triggers: events', async () => {
  await nav(page, 'Apex Triggers');
  const tool = page.locator('.tool[data-tool="apex-triggers"]');
  await tool.locator('td', { hasText: 'after insert' }).waitFor({ timeout: 10000 });
  await tool.locator('td', { hasText: 'CaseTrigger' }).click();
  await tool.getByText('CaseHandler.run').waitFor({ timeout: 10000 });
});

await step('Code browsers: Lightning Web Components files, Aura empty list, Visualforce page markup', async () => {
  await nav(page, 'Lightning Web Components');
  const lwc = page.locator('.tool[data-tool="lwc"]');
  await lwc.locator('td', { hasText: 'invoiceButton' }).click({ timeout: 10000 });
  assert(await lwc.locator('td', { hasText: 'pkgWidget' }).count() === 0, 'installed package component hidden');
  await lwc.locator('.file-pill', { hasText: 'invoiceButton.html' }).waitFor({ timeout: 10000 });
  assert(await lwc.locator('.file-pill.active').innerText() === 'invoiceButton.html', 'markup file first');
  await lwc.locator('.file-pill', { hasText: 'invoiceButton.js' }).click();
  await lwc.locator('.code-numbered', { hasText: 'User has clicked the button' }).waitFor({ timeout: 10000 });
  await lwc.getByText('Include installed packages').click();
  await lwc.locator('td', { hasText: 'pkgWidget' }).waitFor({ timeout: 10000 });

  await nav(page, 'Aura Components');
  await page.locator('.tool[data-tool="aura"]').getByText('No rows.').waitFor({ timeout: 10000 });

  await nav(page, 'Visualforce Pages');
  const vf = page.locator('.tool[data-tool="vf-pages"]');
  await vf.locator('td', { hasText: 'InvoicePdf' }).first().click({ timeout: 10000 });
  await vf.locator('.code-numbered', { hasText: '<h1>Invoice</h1>' }).waitFor({ timeout: 10000 });

  await nav(page, 'Visualforce Components');
  await page.locator('.tool[data-tool="vf-components"]').getByText('No rows.').waitFor({ timeout: 10000 });
});

await step('Flows: definitions, versions, metadata summary', async () => {
  await nav(page, 'Flows');
  const tool = page.locator('.tool[data-tool="flows"]');
  await tool.locator('td', { hasText: 'Case Router' }).first().click({ timeout: 10000 });
  await tool.getByText('decisions: 1, recordUpdates: 1').waitFor({ timeout: 10000 });
  assert(await tool.getByText('Open in Flow Builder').count() === 1, 'flow builder link');
  await shot(page, '09-flows');
});

await step('Metadata Explorer: describe, list, read, foldered types', async () => {
  await nav(page, 'Metadata Explorer');
  const tool = page.locator('.tool[data-tool="metadata"]');
  await tool.locator('.list-item', { hasText: 'CustomObject' }).first().click({ timeout: 10000 });
  await tool.locator('td', { hasText: 'Invoice__c' }).click({ timeout: 10000 });
  await tool.locator('.code-view', { hasText: '<label>Invoice</label>' }).waitFor({ timeout: 10000 });
  await tool.locator('.list-item', { hasText: 'Report' }).first().click();
  await tool.locator('td', { hasText: 'Finance/Monthly_Invoices' }).waitFor({ timeout: 10000 });
  await shot(page, '10-metadata');
});

await step('Profiles & Permission Sets: system/object/field perms, users', async () => {
  await nav(page, 'Profiles & Permission Sets');
  const tool = page.locator('.tool[data-tool="security"]');
  await tool.locator('td', { hasText: 'Invoice Access' }).click({ timeout: 10000 });
  await tool.getByRole('tab', { name: /System permissions \(1 on\)/ }).waitFor({ timeout: 10000 });
  await tool.getByRole('tab', { name: /Object permissions \(1\)/ }).click();
  await tool.getByRole('tab', { name: /Field permissions/ }).click();
  await tool.locator('input[list]').fill('Account');
  await tool.locator('input[list]').press('Enter');
  await tool.getByText('Account.Industry').waitFor({ timeout: 10000 });
  await tool.getByRole('tab', { name: /Assigned users \(1\)/ }).click();
  await tool.getByText('ada@example.com').waitFor();
  assert(await tool.locator('td', { hasText: 'System Administrator' }).count() === 1, 'profile name shown');
});

await step('Org Info: org, user, versions', async () => {
  await nav(page, 'Org Info');
  const tool = page.locator('.tool[data-tool="org-info"]');
  await tool.getByText('Acme UAT').first().waitFor({ timeout: 10000 });
  assert((await tool.innerText()).includes('14000 used of 15000'), 'API usage shown');
  await tool.getByRole('tab', { name: 'Current user' }).click();
  await tool.getByText('ada@example.com').first().waitFor();
  await shot(page, '11-org-info');
});

await step('Limits: bars, high usage warning', async () => {
  await nav(page, 'Limits');
  const tool = page.locator('.tool[data-tool="limits"]');
  await tool.getByText('limit(s) at 80% or more: DailyApiRequests').waitFor({ timeout: 10000 });
  assert(await tool.locator('.meter.high').count() >= 1, 'high meter');
  await shot(page, '12-limits');
});

await step('JSON formatter: error position and formatting', async () => {
  await nav(page, 'JSON Formatter');
  const tool = page.locator('.tool[data-tool="json"]');
  await tool.locator('textarea[aria-label="JSON input"]').fill('{\n "b": 1,\n}');
  await tool.getByRole('button', { name: 'Format' }).click();
  await tool.getByText(/Invalid JSON at line 3/).waitFor();
  await tool.locator('textarea[aria-label="JSON input"]').fill('{"b":1,"a":[true,null]}');
  await tool.getByText('Sort keys').click();
  await tool.getByRole('button', { name: 'Format' }).click();
  const out = await tool.locator('textarea[aria-label="JSON output"]').inputValue();
  assert(out === '{\n  "a": [\n    true,\n    null\n  ],\n  "b": 1\n}', `output: ${out}`);
});

await step('SOQL formatter', async () => {
  await nav(page, 'SOQL Formatter');
  const tool = page.locator('.tool[data-tool="soql-format"]');
  await tool.locator('textarea[aria-label="SOQL input"]').fill('select id from account where name = \'x\' and type = null');
  await tool.getByRole('button', { name: 'Format' }).click();
  const out = await tool.locator('textarea[aria-label="Formatted SOQL"]').inputValue();
  assert(out === "SELECT id\nFROM account\nWHERE\n  name = 'x'\n  AND type = NULL", `output: ${out}`);
});

await step('Apex formatter', async () => {
  await nav(page, 'Apex Formatter');
  const tool = page.locator('.tool[data-tool="apex-format"]');
  await tool.locator('textarea[aria-label="Apex input"]').fill("public class A{\npublic void run(){if(x){y();}else{z();}}\n}");
  await tool.getByRole('button', { name: 'Format' }).click();
  const out = await tool.locator('textarea[aria-label="Formatted Apex"]').inputValue();
  assert(out === 'public class A {\n    public void run() {\n        if (x) {\n            y();\n        } else {\n            z();\n        }\n    }\n}\n', `output: ${out}`);
});

await step('Settings: save page size, backup export, clear history', async () => {
  await nav(page, 'Settings & Data');
  const tool = page.locator('.tool[data-tool="settings"]');
  await tool.locator('input[aria-label="SOQL rows per page"]').fill('25');
  await tool.getByRole('button', { name: 'Save settings' }).click();
  await page.getByText('Settings saved.').waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), tool.getByRole('button', { name: 'Export backup' }).click()]);
  const file = join(artifacts, download.suggestedFilename());
  await download.saveAs(file);
  const backup = JSON.parse(readFileSync(file, 'utf8'));
  assert(backup.app === 'sf-dev-workspace' && backup.data.settings.pageSize === 25, 'backup content');
  assert(!JSON.stringify(backup).includes('Session'), 'no session in backup');
  await tool.getByRole('button', { name: 'Clear SOQL history' }).click();
  await page.locator('dialog .btn', { hasText: 'Delete' }).click();
  await page.getByText('Deleted SOQL history.').waitFor();
  await nav(page, 'SOQL Editor');
  await page.getByTitle('Run query (Ctrl+Enter)').click();
  await page.getByText('Page 1 of 100').waitFor({ timeout: 10000 });
  await shot(page, '13-settings-applied');
});

await step('SOQL autocomplete: objects, fields, relationships, picklist values', async () => {
  await nav(page, 'SOQL Editor');
  const tool = page.locator('.tool[data-tool="soql"]:visible');
  const input = tool.locator('textarea[aria-label="SOQL query"]');
  await input.fill('');
  await input.pressSequentially('SELECT Id FROM Acc', { delay: 25 });
  await page.locator('.suggest:not([hidden]) .suggest-item.active', { hasText: 'Account' }).waitFor({ timeout: 5000 });
  await shot(page, '15a-autocomplete-object');
  await input.press('Enter');
  await input.pressSequentially("WHERE Industry = '", { delay: 25 });
  await page.locator('.suggest:not([hidden]) .suggest-item', { hasText: 'Technology' }).waitFor({ timeout: 5000 });
  assert(await page.locator('.suggest:not([hidden]) .suggest-item', { hasText: 'Old' }).count() === 0, 'inactive picklist value hidden');
  await input.press('Tab');
  let value = await input.inputValue();
  assert(value === "SELECT Id FROM Account WHERE Industry = 'Technology'", `value: ${value}`);
  await input.fill('SELECT Id,  FROM Account');
  await input.evaluate((el) => { el.setSelectionRange(11, 11); });
  await input.press('Control+Space');
  await page.locator('.suggest:not([hidden]) .suggest-item', { hasText: 'Industry' }).waitFor({ timeout: 5000 });
  await page.locator('.suggest:not([hidden]) .suggest-item', { hasText: 'Owner.' }).click();
  value = await input.inputValue();
  assert(value.startsWith('SELECT Id, Owner. FROM'), `value: ${value}`);
  await tool.getByRole('tab', { name: 'Fields' }).click();
  await tool.locator('.field-row', { hasText: 'AnnualRevenue' }).waitFor({ timeout: 5000 });
  await shot(page, '15b-fields-panel');
  await input.fill('SELECT Id, Name FROM Account');
});

await step('Query tabs inside the SOQL Editor, work tabs menu, wheel scroll, collapsible menu', async () => {
  await nav(page, 'SOQL Editor');
  const soql = page.locator('.tool[data-tool="soql"]:visible');
  const queryTabs = () => soql.locator('.query-tab').count();
  const editor = soql.locator('.query-pane:not([hidden]) textarea[aria-label="SOQL query"]');
  const before = await queryTabs();
  await page.locator('#work-tabs .work-tab-add').click();
  await page.locator('.tab-menu-item', { hasText: 'New SOQL query' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.tool[data-tool="soql"] .query-tab').length === n, before + 1);
  assert(await page.evaluate(() => document.querySelectorAll('.tool[data-tool="soql"]').length) === 1, 'still one SOQL work tab');
  await editor.fill('SELECT Id FROM Contact');
  await soql.locator('.query-tab.active', { hasText: 'Contact' }).waitFor();
  assert(await soql.locator('.query-tab.active .query-tab-close.dirty').count() === 1, 'unsaved dot on query tab');
  await soql.locator('.query-tab-add').click();
  await editor.fill('SELECT Id, Name FROM Contact');
  await soql.locator('.query-tab.active', { hasText: 'Contact (1)' }).waitFor();
  await page.locator('#work-tabs .work-tab.active', { hasText: /SOQL \(\d+\)/ }).waitFor();
  await shot(page, '15c-query-tabs');
  await soql.locator('.query-tab-main', { hasText: /^Contact$/ }).click();
  assert(await editor.inputValue() === 'SELECT Id FROM Contact', 'query tab keeps its text');

  await page.locator('.sidebar .nav-item', { hasText: 'Anonymous Apex' }).click({ modifiers: ['Control'] });
  await page.locator('#work-tabs .work-tab.active', { hasText: 'anonymous.apex' }).waitFor();
  const soqlTab = page.locator('#work-tabs .work-tab').filter({ has: page.locator('.work-tab-title', { hasText: /^SOQL( Editor| \(\d+\))$/ }) }).locator('.work-tab-main');
  await soqlTab.click({ button: 'right' });
  await page.locator('.tab-context .tab-menu-item', { hasText: 'Close tabs to the right' }).waitFor();
  assert(await page.locator('.tab-context .tab-menu-item', { hasText: 'New SOQL query' }).count() === 1, 'new query offered');
  await page.keyboard.press('Escape');
  assert(await page.locator('.tab-context').count() === 0, 'Escape closes the menu');
  await soqlTab.click();
  await page.waitForTimeout(500);
  await soqlTab.dblclick();
  await page.locator('.tab-context .tab-menu-title', { hasText: 'SOQL' }).waitFor();
  await page.locator('.tab-context .tab-menu-item', { hasText: 'Close tabs to the right' }).click();
  if (await page.locator('dialog .btn', { hasText: 'Close tabs' }).count()) await page.locator('dialog .btn', { hasText: 'Close tabs' }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll('#work-tabs .work-tab')].some((el) => el.textContent.includes('anonymous.apex')));

  await page.locator('#work-tabs').evaluate((el) => { el.scrollLeft = 0; });
  await page.locator('#work-tabs').hover();
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(400);
  assert(await page.locator('#work-tabs').evaluate((el) => el.scrollWidth <= el.clientWidth || el.scrollLeft > 0), 'mouse wheel scrolls tabs sideways');

  await page.locator('#work-tabs .work-tab').filter({ has: page.locator('.work-tab-title', { hasText: /^SOQL( Editor| \(\d+\))$/ }) }).locator('.work-tab-main').click();
  for (const name of ['Contact (1)', 'Contact']) {
    await soql.locator('.query-tab', { has: page.locator('.query-tab-main', { hasText: new RegExp(`^${name.replace(/[()]/g, '\\$&')}$`) }) }).locator('.query-tab-close').click();
    await page.locator('dialog .btn', { hasText: 'Close' }).click();
  }
  await page.waitForFunction((n) => document.querySelectorAll('.tool[data-tool="soql"] .query-tab').length === n, before);

  await page.locator('#toggle-sidebar').click();
  assert(!(await page.locator('.sidebar').isVisible()), 'menu hidden');
  assert(await page.locator('#toggle-sidebar').isVisible(), 'handle stays to open it again');
  await shot(page, '15d-menu-collapsed');
  await page.reload();
  await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor({ timeout: 15000 });
  assert(await page.evaluate(() => document.body.classList.contains('sidebar-collapsed')), 'collapsed state remembered');
  await page.locator('#toggle-sidebar').click();
  assert(await page.locator('.sidebar').evaluate((el) => el.getBoundingClientRect().width) > 200, 'menu opens again');
});

await step('Debug Logs: turn on logging (confirmed), list, read with Debug-only filter', async () => {
  await nav(page, 'Debug Logs');
  const tool = page.locator('.tool[data-tool="debug-logs"]:visible');
  await tool.getByText('Debug logging is OFF').waitFor({ timeout: 10000 });
  await tool.getByRole('button', { name: 'Turn on' }).click();
  await page.locator('dialog .confirm-details', { hasText: 'Create TraceFlag' }).waitFor();
  await page.locator('dialog .btn', { hasText: 'Run change' }).click();
  await tool.getByText('Debug logging is ON').waitFor({ timeout: 10000 });
  assert(requestLog.some((entry) => entry.method === 'POST' && entry.path.endsWith('/tooling/sobjects/TraceFlag')), 'trace flag created');
  await tool.locator('.data-table tbody tr').first().click();
  await tool.locator('.log-row.log-debug', { hasText: 'Found 5 accounts' }).waitFor({ timeout: 10000 });
  assert(await tool.locator('.log-row.log-debug').count() === 2, 'two debug rows');
  assert((await tool.locator('.log-row.log-debug').nth(1).innerText()).includes('line two'), 'multi-line debug kept');
  await tool.getByRole('radio', { name: 'Errors' }).click();
  await tool.locator('.log-row.log-error', { hasText: 'NullPointerException' }).waitFor();
  await shot(page, '16-debug-logs');
});

await step('Code Search: one top search bar, names + code together, debug message found, Find in code', async () => {
  const before = requestLog.length;
  assert(await page.locator('.sidebar .nav-item', { hasText: 'Code Search' }).count() === 0, 'no second search entry in the left menu');
  await page.locator('#global-search-input').fill('invoice');
  await page.locator('#global-search-input').press('Enter');
  const tool = page.locator('.tool[data-tool="code-search"]:visible');
  await tool.locator('.tree-item', { hasText: 'invoiceButton' }).waitFor({ timeout: 10000 });
  await tool.locator('.tree-item', { hasText: 'InvoicePdf' }).waitFor();
  await tool.locator('.tree-item', { hasText: 'InvoiceService' }).waitFor();
  assert(await tool.locator('input[type="search"], textarea').count() === 0, 'no search box inside the page');
  assert(await tool.locator('.tree-item', { hasText: 'pkgWidget' }).count() === 0, 'installed package code left out');
  await tool.locator('.hit-group').first().waitFor({ timeout: 10000 });
  assert(await page.locator('.work-tab', { hasText: 'Search: invoice' }).count() === 1, 'tab named after the search');
  await tool.locator('.tree-item', { hasText: 'invoiceButton' }).click();
  await tool.locator('.file-pill', { hasText: 'invoiceButton.html' }).waitFor({ timeout: 10000 });
  assert(await tool.locator('.file-pill').count() === 2, 'both bundle files listed');

  await page.locator('#global-search-input').fill('09:00:00.0 (400)|USER_DEBUG|[4]|DEBUG|User has clicked the button 001000000000001AAA');
  await page.locator('#global-search-input').press('Enter');
  await tool.locator('.detail-head h2', { hasText: 'InvoiceService' }).waitFor({ timeout: 10000 });
  assert((await tool.locator('.hit-group').first().innerText()).includes('InvoiceService'), 'class that printed the message ranks first');
  assert(await tool.locator('.hit-group').count() === 2, 'Apex and LWC matches');
  await tool.locator('.code-mark.focus').waitFor();
  await tool.getByText('log says line 4').waitFor();
  await shot(page, '18-code-search');

  await tool.getByText('Include installed packages').click();
  await tool.locator('.tree-item', { hasText: 'pkgWidget' }).count();
  await tool.getByText('Include installed packages').click();
  assert(requestLog.slice(before).every((entry) => entry.method === 'GET'), 'code search only reads');

  await page.locator('.work-tab', { hasText: 'Debug Logs' }).click();
  assert(await page.locator('#global-search-input').inputValue() === '', 'top bar cleared on other tabs');
  const logs = page.locator('.tool[data-tool="debug-logs"]:visible');
  await logs.getByRole('radio', { name: 'Debug only' }).click();
  const row = logs.locator('.log-row.log-debug', { hasText: 'Found 5 accounts' });
  await row.hover();
  await row.getByRole('button', { name: 'Find in code' }).click();
  await tool.locator('.code-section', { hasText: 'Found in code' }).waitFor({ timeout: 10000 });
  assert((await page.locator('#global-search-input').inputValue()).includes('Found 5 accounts'), 'debug line shown in the top bar');
  await tool.getByText(/Not found in your own Apex/).waitFor({ timeout: 10000 });
});

await step('Anonymous Apex: confirm, run with rollback, show debug output', async () => {
  await nav(page, 'Anonymous Apex');
  const tool = page.locator('.tool[data-tool="anonymous-apex"]:visible');
  await tool.getByRole('button', { name: 'Execute' }).click();
  await page.locator('dialog .confirm-details', { hasText: 'rolled back' }).waitFor();
  await page.locator('dialog .btn', { hasText: 'Cancel' }).click();
  assert(!requestLog.some((entry) => entry.path.includes('executeAnonymous')), 'cancel does not run');
  await tool.getByRole('button', { name: 'Execute' }).click();
  await page.locator('dialog .btn', { hasText: 'Run change' }).click();
  await tool.getByText('✓ Success').waitFor({ timeout: 10000 });
  await tool.locator('.log-row.log-debug', { hasText: 'Found 5 accounts' }).waitFor({ timeout: 10000 });
  const run = requestLog.find((entry) => entry.path.includes('executeAnonymous'));
  assert(decodeURIComponent(run.path).includes('Database.rollback(sfdwSavepoint)'), 'code wrapped with rollback');
  await shot(page, '17-anonymous-apex');
});

await step('Org tabs: open production org, warning banner, PRODUCTION typed confirmation', async () => {
  await page.locator('.context-add').click();
  await page.locator('dialog .org-choice', { hasText: 'acme' }).first().click();
  await page.locator('.org-banner .badge', { hasText: 'Production' }).waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('#org-banner .badge')?.title.includes('type PRODUCTION'), null, { timeout: 15000 });
  assert(await page.locator('.org-strip .org-tab').count() === 2, 'two orgs side by side');
  await nav(page, 'REST Explorer');
  const tool = page.locator('.tool[data-tool="rest"]:visible');
  await tool.locator('select[aria-label="HTTP method"]').selectOption('PATCH');
  await tool.locator('input[aria-label="Request path"]').fill(`/services/data/v62.0/sobjects/Account/${RECORD}`);
  await tool.locator('textarea[aria-label="Request body (JSON)"]').fill('{"Name": "Changed"}');
  await tool.getByRole('button', { name: 'Send' }).click();
  const input = page.locator('dialog input[placeholder="Type PRODUCTION"]');
  await input.waitFor();
  await page.locator('dialog .btn', { hasText: 'Run change' }).click();
  assert(await page.locator('dialog').count() === 1, 'dialog stays open without typed confirmation');
  await input.fill('PRODUCTION');
  await page.locator('dialog .btn', { hasText: 'Run change' }).click();
  await tool.locator('.http-status', { hasText: '204' }).waitFor({ timeout: 10000 });
  const patch = requestLog.filter((entry) => entry.method === 'PATCH');
  assert(patch.length === 1 && patch[0].host === PRODUCTION, 'exactly one confirmed PATCH to the mock production org');
  await shot(page, '14-production-confirm');
  await page.locator('.org-tab-main', { hasText: 'acme--uat' }).click();
  await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor();
});

await step('Security: session only in Authorization header to its own host, never stored or shown', async () => {
  for (const entry of requestLog) {
    const org = ORGS[entry.host];
    if (entry.path.startsWith('/services/Soap/')) continue;
    assert(entry.auth === `Bearer ${org.sid}`, `wrong auth for ${entry.host}${entry.path}`);
    assert(entry.cookie === '', `cookie sent to ${entry.path}`);
  }
  const html = await page.content();
  assert(!html.includes('fakeSandboxSession') && !html.includes('fakeProductionSession'), 'session not in DOM');
  const stored = await page.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)) + JSON.stringify(sessionStorage) + JSON.stringify(localStorage));
  assert(!stored.includes('Session!') && !stored.includes('fakeSandboxSession'), 'session not stored');
  const blocked = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'sf-request', host: 'evil.example.com', method: 'GET', path: '/services/data/' }));
  assert(!blocked.ok && blocked.error.code === 'BLOCKED_HOST', 'non-Salesforce host blocked');
  const badPath = await page.evaluate((host) => chrome.runtime.sendMessage({ type: 'sf-request', host, method: 'GET', path: 'https://evil.example.com/' }), SANDBOX);
  assert(!badPath.ok && badPath.error.code === 'BLOCKED_PATH', 'absolute URL blocked');
});

await step('Expired session shows a clear message', async () => {
  await context.clearCookies({ domain: SANDBOX });
  await nav(page, 'Limits');
  await page.locator('.tool[data-tool="limits"]').getByRole('button', { name: 'Refresh' }).click();
  await page.getByText(/No active Salesforce session/).waitFor({ timeout: 10000 });
});

await step('No console errors in extension pages', async () => {
  const unexpected = consoleErrors.filter((line) => !/Failed to load resource/.test(line));
  assert(!unexpected.length, unexpected.join('\n'));
});

await context.close();
server.close();
console.log(`\nE2E results (${results.length - failures}/${results.length} passed)\n${results.join('\n')}`);
console.log(`Screenshots: ${artifacts}`);
process.exit(failures ? 1 : 0);
