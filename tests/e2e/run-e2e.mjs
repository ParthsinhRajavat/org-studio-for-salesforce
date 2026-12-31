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
import { handle, requestLog, ORGS, debugState, faults, testState } from './mock-salesforce.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const extensionPath = join(root, 'extension');
const artifacts = join(root, 'tests', 'e2e', 'artifacts');
rmSync(artifacts, { recursive: true, force: true });
mkdirSync(artifacts, { recursive: true });

// Test code runs with your user rights, so the Playwright copy is chosen on purpose, not "first found":
// PLAYWRIGHT_PATH wins; otherwise the newest real playwright-core package in the npx cache. Set
// PLAYWRIGHT_VERSION to require one exact version. The chosen copy is printed before the run.
function playwrightVersion(folder) {
  try {
    const pkg = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    return pkg.name === 'playwright-core' && typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

function compareVersions(a, b) {
  const parts = (value) => value.split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (x[i] === undefined) return 1; // 1.2.0 is newer than 1.2.0-alpha
    if (y[i] === undefined) return -1;
    return typeof x[i] === 'number' && typeof y[i] === 'number' ? x[i] - y[i] : String(x[i]).localeCompare(String(y[i]));
  }
  return 0;
}

function findPlaywright() {
  const wanted = process.env.PLAYWRIGHT_VERSION;
  const candidates = [];
  if (process.env.PLAYWRIGHT_PATH) {
    candidates.push(process.env.PLAYWRIGHT_PATH);
  } else {
    const npxDir = join(homedir(), '.npm', '_npx');
    for (const entry of existsSync(npxDir) ? readdirSync(npxDir) : []) {
      candidates.push(join(npxDir, entry, 'node_modules', 'playwright-core'));
    }
  }
  const found = candidates
    .map((folder) => ({ folder, version: playwrightVersion(folder) }))
    .filter((entry) => entry.version && (!wanted || entry.version === wanted))
    .sort((a, b) => compareVersions(b.version, a.version));
  if (!found.length) {
    throw new Error(`Playwright not found${wanted ? ` in version ${wanted}` : ''}. Set PLAYWRIGHT_PATH to a playwright-core folder.`);
  }
  console.log(`Using playwright-core ${found[0].version} from ${found[0].folder}`);
  return found[0].folder;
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
    setTimeout(() => {
      res.writeHead(result.status, result.headers);
      res.end(result.body);
    }, result.delayMs || 0);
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
    // Screenshot of the moment it failed, to see the cause without re-running.
    await globalThis.e2ePage?.screenshot({ path: join(artifacts, `FAILED-${failures}.png`) }).catch(() => {});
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
globalThis.e2ePage = page;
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

await step('SOQL: Fields / History / Saved panel hides and shows with its handle, remembered, editor gets the space', async () => {
  await nav(page, 'SOQL Editor');
  const tool = page.locator('.tool[data-tool="soql"]');
  const pane = tool.locator('.query-pane:visible');
  const handle = pane.locator('.side-handle');
  await pane.locator('.side-card').waitFor();
  assert(await handle.getAttribute('aria-expanded') === 'true', 'panel open by default');
  const wideBefore = (await pane.locator('.cm-wrap, .code-editor, textarea').first().boundingBox()).width;
  await handle.click();
  await pane.locator('.side-card').waitFor({ state: 'hidden' });
  assert(await handle.getAttribute('aria-expanded') === 'false' && await handle.getAttribute('title') === 'Show Fields, History and Saved', 'handle says Show when hidden');
  await pane.locator('.side-handle-label', { hasText: 'Fields · History · Saved' }).waitFor();
  await shot(page, '02c-soql-panel-hidden');
  const wideAfter = (await pane.locator('.cm-wrap, .code-editor, textarea').first().boundingBox()).width;
  assert(wideAfter > wideBefore + 200, `editor gets the space (${Math.round(wideBefore)} -> ${Math.round(wideAfter)} px)`);
  assert(await page.evaluate(() => localStorage.getItem('orgStudio.soqlSideCollapsed')) === '1', 'choice remembered');
  // A new query tab follows the same choice.
  await tool.locator('.query-pane:visible .query-tab-add').click();
  await tool.locator('.query-pane:visible .side-handle[aria-expanded="false"]').waitFor();
  assert(await tool.locator('.query-pane:visible .side-card').isHidden(), 'new query tab also hidden');
  await tool.locator('.query-pane:visible .side-handle').click();
  await tool.locator('.query-pane:visible .side-card').waitFor();
  assert(await page.evaluate(() => localStorage.getItem('orgStudio.soqlSideCollapsed')) === '0', 'shown again and remembered');
  await tool.locator('.query-pane:visible .side-card .tab', { hasText: 'History' }).waitFor();
  await shot(page, '02d-soql-panel-shown');
  // Close the extra query tab again (it may ask because its text was not run yet).
  const tabsBefore = await tool.locator('.query-tab').count();
  await tool.locator('.query-tab.active .query-tab-close').click();
  if (await page.locator('dialog .btn', { hasText: 'Close' }).isVisible().catch(() => false)) await page.locator('dialog .btn', { hasText: 'Close' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.tool[data-tool="soql"] .query-tab').length === n - 1, tabsBefore);
});

await step('SOQL: query part stays in place, only the results scroll', async () => {
  const pane = page.locator('.tool[data-tool="soql"] .query-pane:visible');
  await pane.getByText('2500 records total').waitFor({ timeout: 10000 });
  const queryTop = (await pane.locator('.query-card').boundingBox()).y;
  const scroller = pane.locator('.results-body .table-scroll');
  await scroller.hover();
  await page.mouse.wheel(0, 1500);
  await page.waitForTimeout(300);
  assert(await scroller.evaluate((el) => el.scrollTop) > 0, 'results table scrolls inside');
  assert(await page.locator('#tool-host').evaluate((el) => el.scrollTop) === 0, 'page itself does not scroll');
  assert(Math.abs((await pane.locator('.query-card').boundingBox()).y - queryTop) < 1, 'query part stays in place');
  const card = await pane.locator('.results-card').boundingBox();
  assert(card.y + card.height <= 900 + 1, `results card fits the window (bottom ${Math.round(card.y + card.height)})`);
  await shot(page, '02e-soql-fixed-query');
});

await step('SOQL compact layout: tabs in the query card, one-row results header, one-line cells, wrap, expand, drag bar', async () => {
  const pane = page.locator('.tool[data-tool="soql"] .query-pane:visible');
  // 1 + 2: query tabs and switches share the query card head; no separate tab card or "Query" title.
  assert(await pane.locator('.query-card .query-tabs').count() === 1, 'query tabs inside the query card');
  assert(await page.locator('.query-tabs-card').count() === 0, 'no separate tab card');
  assert(await pane.locator('.query-card h2').count() === 0, 'no "Query" title row');
  assert((await pane.locator('.results-head').boundingBox()).height < 90, 'results header at most two rows with the side panel open');
  await pane.locator('.side-handle').click();
  try {
    const head = await pane.locator('.results-head').boundingBox();
    assert(head.height < 48, `results header is one row with the side panel hidden (${Math.round(head.height)} px)`);
    assert(await pane.locator('.results-head .results-bar .btn-group').count() === 1 && await pane.locator('.results-head .pager').count() === 1, 'copy buttons and pages in that row');
    // 4: long values stay on one line, click shows them whole with Copy.
    await pane.locator('.results-body .table-scroll').evaluate((el) => { el.scrollTop = 0; });
    const longCell = pane.locator('.cell-long', { hasText: 'Account ID:' });
    const rowHeight = (await longCell.boundingBox()).height;
    assert(rowHeight < 30, `long value is one line (${Math.round(rowHeight)} px)`);
    assert((await longCell.getAttribute('title')).includes('SECOND LINE MARKER'), 'hover shows the full value');
    await longCell.click();
    await page.locator('dialog .cell-full', { hasText: 'SECOND LINE MARKER' }).waitFor();
    await shot(page, '02f-soql-cell-popup');
    await page.locator('dialog .btn', { hasText: 'Close' }).click();
    await pane.locator('.wrap-toggle input').check({ force: true });
    assert((await longCell.boundingBox()).height > 50, 'Wrap shows the value in full');
    await pane.locator('.wrap-toggle input').uncheck({ force: true });
    assert((await longCell.boundingBox()).height < 30, 'back to one line');
    assert(await page.evaluate(() => localStorage.getItem('orgStudio.soqlWrap')) === '0', 'wrap choice remembered');
    // 5: expand results; Esc goes back.
    const tableBefore = (await pane.locator('.results-body .table-scroll').boundingBox()).height;
    await pane.locator('.expand-results').click();
    assert(!(await pane.locator('.query-card').isVisible()), 'query part steps aside');
    const tableExpanded = (await pane.locator('.results-body .table-scroll').boundingBox()).height;
    assert(tableExpanded > tableBefore + 150, `table much taller (${Math.round(tableBefore)} -> ${Math.round(tableExpanded)} px)`);
    await shot(page, '02g-soql-expanded');
    await page.keyboard.press('Escape');
    await pane.locator('.query-card').waitFor();
    assert(await pane.locator('textarea.editor-input').evaluate((el) => el === document.activeElement), 'editor focused again');
    // 6: drag bar changes the editor height, remembered; double-click resets.
    const editorBox = pane.locator('.code-editor');
    const startHeight = (await editorBox.boundingBox()).height;
    const bar = await pane.locator('.query-splitter').boundingBox();
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
    await page.mouse.down();
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2 + 80, { steps: 5 });
    await page.mouse.up();
    const dragged = (await editorBox.boundingBox()).height;
    assert(Math.abs(dragged - startHeight - 80) < 4, `editor grew by the drag (${Math.round(startHeight)} -> ${Math.round(dragged)})`);
    assert(Number(await page.evaluate(() => localStorage.getItem('orgStudio.soqlEditorHeight'))) === Math.round(dragged), 'height remembered');
    await pane.locator('.query-splitter').dblclick();
    assert(Math.abs((await editorBox.boundingBox()).height - 130) < 2, 'double-click resets');
    assert((await pane.locator('.results-body .table-scroll').boundingBox()).height > 300, 'table has room on a 900 px window');
    await shot(page, '02h-soql-compact');
  } finally {
    // Later steps use the side panel: always show it again, also when a check above failed.
    if (await page.locator('.side-handle[aria-expanded="false"]:visible').count()) await pane.locator('.side-handle').click();
    if (await page.locator('dialog[open] .btn', { hasText: 'Close' }).count()) await page.locator('dialog[open] .btn', { hasText: 'Close' }).click();
    if (await pane.locator('.expand-results[aria-pressed="true"]').count()) await pane.locator('.expand-results').click();
  }
});

await step('SOQL: open query tabs come back after closing the workspace, per org, without results', async () => {
  const tool = page.locator('.tool[data-tool="soql"]');
  const editorOf = () => tool.locator('.query-pane:visible textarea.editor-input');
  await editorOf().fill('SELECT Id FROM Contact LIMIT 7');
  await tool.locator('.query-tab-add').click();
  await editorOf().fill('SELECT Id, Subject FROM Case');
  await tool.locator('.query-pane:visible .check', { hasText: 'Include deleted/archived' }).locator('input').check();
  await page.waitForTimeout(900);
  const stored = await page.evaluate(() => chrome.storage.local.get('tabs.soql'));
  const entry = stored['tabs.soql']?.['00D000000000002'];
  assert(entry && entry.tabs.length === 2 && entry.tabs[1].query === 'SELECT Id, Subject FROM Case' && entry.tabs[1].all === true && entry.active === 1, `saved per org: ${JSON.stringify(stored)}`);
  assert(!JSON.stringify(stored).includes('Account 1') && !('records' in entry.tabs[0]), 'no results stored');
  await page.reload();
  await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor({ timeout: 15000 });
  await tool.locator('.query-tab.active', { hasText: 'Case' }).waitFor({ timeout: 10000 });
  await tool.locator('.query-tab', { hasText: 'Contact' }).waitFor();
  assert(await editorOf().inputValue() === 'SELECT Id, Subject FROM Case', 'text back');
  assert(await tool.locator('.query-pane:visible .check', { hasText: 'Include deleted/archived' }).locator('input').isChecked(), 'switch back');
  assert(await tool.locator('.query-tab-close.dirty').count() === 0, 'reopened tabs are not marked as changed');
  await tool.locator('.query-pane:visible').getByText('Run a query to see results here.').waitFor();
  // Back to the state the next steps expect: one Account query with results.
  await tool.locator('.query-tab.active .query-tab-close').click();
  await tool.locator('.query-tab.active', { hasText: 'Contact' }).waitFor();
  await editorOf().fill('SELECT Id, Name, CreatedDate\nFROM Account\nORDER BY CreatedDate DESC\nLIMIT 100');
  await page.getByTitle('Run query (Ctrl+Enter)').click();
  await tool.locator('.query-pane:visible').getByText('2500 records total').waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
  const after = (await page.evaluate(() => chrome.storage.local.get('tabs.soql')))['tabs.soql']['00D000000000002'];
  assert(after.tabs.length === 1 && after.tabs[0].query.includes('FROM Account'), 'closing a tab is remembered too');
});

await step('Work tabs come back after closing the workspace: order, active tab, typed text; tools load only when opened', async () => {
  try {
    await nav(page, 'Anonymous Apex');
    const apex = page.locator('.tool[data-tool="anonymous-apex"]:visible');
    await apex.locator('textarea[aria-label="Anonymous Apex"]').fill("System.debug('remember me');");
    await apex.locator('.check', { hasText: 'Roll back all changes' }).locator('input').uncheck({ force: true });
    await nav(page, 'Validation Rules');
    await page.locator('.tool[data-tool="validation-rules"]:visible').waitFor();
    await nav(page, 'REST Explorer');
    const rest = page.locator('.tool[data-tool="rest"]:visible');
    await rest.locator('input[aria-label="Request path"]').fill('/services/data/v62.0/limits/');
    await rest.getByRole('tab', { name: 'Headers', exact: true }).click();
    await rest.locator('textarea[aria-label="Request headers"]').fill('X-Test: 1\nAuthorization: Bearer secret-value');
    const titles = () => page.locator('#work-tabs .work-tab-title').allTextContents();
    const before = await titles();
    await page.waitForTimeout(800);
    const saved = (await page.evaluate(() => chrome.storage.local.get('tabs.work')))['tabs.work']?.['00D000000000002'];
    assert(saved && saved.tabs.map((tab) => tab.tool).join() === 'soql,anonymous-apex,validation-rules,rest', `saved tabs: ${JSON.stringify(saved)}`);
    assert(saved.tabs[1].state.code === "System.debug('remember me');" && saved.tabs[1].state.rollback === false, 'Apex code saved');
    assert(saved.tabs[3].state.path === '/services/data/v62.0/limits/' && saved.active === 3, 'REST request + active tab saved');
    assert(!JSON.stringify(saved).includes('secret-value'), 'Authorization header never stored');

    await page.reload();
    await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor({ timeout: 15000 });
    const logStart = requestLog.length;
    await page.locator('#work-tabs .work-tab.active', { hasText: 'REST Explorer' }).waitFor({ timeout: 10000 });
    assert((await titles()).join() === before.join(), `same tabs, same order: ${await titles()} vs ${before}`);
    assert(await rest.locator('input[aria-label="Request path"]').inputValue() === '/services/data/v62.0/limits/', 'REST path back');
    await rest.getByRole('tab', { name: 'Headers', exact: true }).click();
    assert(await rest.locator('textarea[aria-label="Request headers"]').inputValue() === 'X-Test: 1', 'headers back without the secret one');
    assert(await page.locator('#work-tabs .work-tab-close.dirty').count() === 0, 'no orange dots on reopened tabs');
    await page.waitForTimeout(500);
    assert(!requestLog.slice(logStart).some((entry) => /ValidationRule/i.test(entry.path)), 'Validation Rules not loaded until its tab is opened');
    await page.locator('#work-tabs .work-tab', { hasText: 'anonymous.apex' }).click();
    assert(await apex.locator('textarea[aria-label="Anonymous Apex"]').inputValue() === "System.debug('remember me');", 'Apex code back');
    assert(!(await apex.locator('.check', { hasText: 'Roll back all changes' }).locator('input').isChecked()), 'switch back');
    await page.locator('#work-tabs .work-tab', { hasText: 'Validation Rules' }).click();
    await page.waitForTimeout(500);
    assert(requestLog.slice(logStart).some((entry) => /ValidationRule/i.test(decodeURIComponent(entry.path))), 'Validation Rules loads when opened');
    await shot(page, '02i-work-tabs-back');
  } finally {
    // Back to the state later steps expect: only the SOQL work tab (also when a check above failed).
    for (const title of ['anonymous', 'Validation Rules', 'REST Explorer']) {
      while (await page.locator('#work-tabs .work-tab', { hasText: title }).count()) {
        await page.locator('#work-tabs .work-tab', { hasText: title }).first().locator('.work-tab-close').click();
        if (await page.locator('dialog .btn', { hasText: 'Close tab' }).count()) await page.locator('dialog .btn', { hasText: 'Close tab' }).click();
      }
    }
    // The page was reloaded, so SOQL results are gone (never stored): run the Account query again.
    await page.waitForFunction(() => document.querySelectorAll('#work-tabs .work-tab').length === 1);
    await page.locator('.tool[data-tool="soql"] .query-pane:visible textarea.editor-input').waitFor();
    if (!(await page.locator('.tool[data-tool="soql"] .query-pane:visible').getByText('2500 records total').count())) {
      await page.locator('.tool[data-tool="soql"] .query-pane:visible').getByTitle('Run query (Ctrl+Enter)').click();
      await page.locator('.tool[data-tool="soql"] .query-pane:visible').getByText('2500 records total').waitFor({ timeout: 15000 });
    }
  }
  await page.waitForTimeout(600);
  const after = (await page.evaluate(() => chrome.storage.local.get('tabs.work')))['tabs.work']['00D000000000002'];
  assert(after.tabs.length === 1 && after.tabs[0].tool === 'soql', 'closing tabs is remembered too');
});

await step('Record viewer: open from Id link, fields and labels', async () => {
  await page.getByRole('tab', { name: /History/ }).click();
  const idCell = page.locator('.tool[data-tool="soql"] .data-table a.mono').first();
  const firstId = (await idCell.textContent()).trim();
  // Links go to Lightning Experience, never the Classic "/<Id>" page.
  assert(await idCell.getAttribute('href') === `https://${SANDBOX}/lightning/r/${firstId}/view`, `Id link opens Lightning: ${await idCell.getAttribute('href')}`);
  await idCell.click();
  const menuItems = await page.locator('.popup-menu .tab-menu-item > span:first-child').allTextContents();
  assert(menuItems.join() === 'Show all data,Query record,View in Salesforce,Copy Id', `Id menu: ${menuItems}`);
  await shot(page, '03a-id-menu');
  await page.keyboard.press('Escape');
  assert(await page.locator('.popup-menu').count() === 0, 'Escape closes the menu');
  // Query record: a new query tab for that record, already run.
  const soqlTool = page.locator('.tool[data-tool="soql"]');
  const tabsBefore = await soqlTool.locator('.query-tab').count();
  await idCell.click();
  await page.locator('.popup-menu .tab-menu-item', { hasText: 'Query record' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.tool[data-tool="soql"] .query-tab').length === n, tabsBefore + 1);
  assert((await soqlTool.locator('.query-pane:visible textarea.editor-input').inputValue()) === `SELECT FIELDS(ALL)\nFROM Account\nWHERE Id = '${firstId}'\nLIMIT 1`, 'query for that record');
  await page.waitForTimeout(300);
  assert(requestLog.some((entry) => entry.path.includes('/query') && (new URL(`https://x${entry.path}`).searchParams.get('q') || '').includes(`WHERE Id = '${firstId}'`)), 'query was run');
  await soqlTool.locator('.query-tab.active .query-tab-close').click();
  if (await page.locator('dialog .btn', { hasText: 'Close' }).count()) await page.locator('dialog .btn', { hasText: 'Close' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('.tool[data-tool="soql"] .query-tab').length === n, tabsBefore);
  await page.locator('.tool[data-tool="soql"] .data-table a.mono').first().click();
  await page.locator('.popup-menu .tab-menu-item', { hasText: 'Show all data' }).click();
  await page.locator('.tool[data-tool="record"]').getByText('Account Name').waitFor({ timeout: 10000 });
  const text = await page.locator('.tool[data-tool="record"]').innerText();
  assert(text.includes('Open in Salesforce') && text.includes('reference → User'), 'record details');
  const openHref = await page.locator('.tool[data-tool="record"] a', { hasText: 'Open in Salesforce' }).getAttribute('href');
  assert(openHref === `https://${SANDBOX}/lightning/r/Account/${firstId}/view`, `Open in Salesforce uses Lightning: ${openHref}`);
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

await step('Apex Tests: test classes found, Cancel sends nothing, confirmed run with single methods, pass/fail, recent runs', async () => {
  await nav(page, 'Apex Tests & Coverage');
  const tool = page.locator('.tool[data-tool="apex-tests"]');
  const classRow = (name) => tool.locator('.test-class', { has: page.locator('.test-class-name', { hasText: new RegExp(`^${name}$`) }) });
  await classRow('InvoiceServiceTest').waitFor({ timeout: 10000 });
  assert(await classRow('InvoiceService').count() === 0, 'normal class (with @isTest only in a comment) is not a test class');
  assert(await classRow('TestDataFactory').count() === 0, 'test helper without test methods is not listed');
  const runButton = tool.getByRole('button', { name: /^Run (tests|\d+ tests?)$/ });
  assert(await runButton.isDisabled(), 'Run is off until a test is selected');
  // The filter also finds method names and opens their class.
  await tool.locator('.test-picker-filter').fill('sendsinv');
  await tool.locator('.test-method', { hasText: 'sendsInvoice' }).waitFor();
  await tool.locator('.test-picker-filter').fill('');
  await classRow('InvoiceServiceTest').locator('.test-expand').click();
  await tool.locator('.test-method', { hasText: 'failsWithoutAccount' }).waitFor();
  // Tick only one method: the run asks for that method only.
  await tool.locator('.test-method', { hasText: 'sendsInvoice' }).locator('input').check();
  await tool.getByText('1 of 2 tests').waitFor();
  await tool.getByText('1 test in 1 class selected').waitFor();
  assert(await classRow('InvoiceServiceTest').locator('.test-class-name input').evaluate((box) => box.indeterminate), 'class box shows part selected');
  const before = requestLog.filter((entry) => entry.method === 'POST').length;
  await tool.getByRole('button', { name: 'Run 1 test', exact: true }).click();
  await page.locator('dialog .confirm-details', { hasText: 'InvoiceServiceTest (sendsInvoice)' }).waitFor();
  await page.locator('dialog .btn', { hasText: 'Cancel' }).click();
  assert(requestLog.filter((entry) => entry.method === 'POST').length === before, 'Cancel sends nothing');
  await tool.locator('.test-method', { hasText: 'failsWithoutAccount' }).locator('input').check();
  await tool.getByText('2 tests in 1 class selected').waitFor();
  await tool.getByRole('button', { name: 'Run 2 tests' }).click();
  await page.locator('dialog .btn', { hasText: 'Run change' }).click();
  await tool.getByText('Running: 0 of 1 classes done').waitFor({ timeout: 10000 });
  await tool.locator('.test-run .badge', { hasText: /^Failed$/ }).waitFor({ timeout: 15000 });
  assert(testState.runs[0].body.classids === '01p000000000003AAA', `whole class sent as classids: ${JSON.stringify(testState.runs[0].body)}`);
  await tool.getByText('1 passed · 1 failed').waitFor();
  // Failures come first with message and stack trace shown at once; passed tests are folded.
  await tool.locator('.test-failure', { hasText: 'InvoiceServiceTest.failsWithoutAccount' }).locator('.test-stack', { hasText: 'Class.InvoiceServiceTest.failsWithoutAccount: line 4' }).waitFor();
  assert(await tool.locator('.test-failure', { hasText: 'sendsInvoice' }).count() === 0, 'a passing test is not shown as a failure');
  await tool.locator('.test-passed summary', { hasText: 'Passed (1)' }).click();
  await tool.locator('.test-pass-row', { hasText: 'InvoiceServiceTest.sendsInvoice' }).waitFor();
  // Run failed tests again asks for exactly the failed method.
  await tool.getByRole('button', { name: 'Run 1 failed test again' }).click();
  await page.locator('dialog .confirm-details', { hasText: 'InvoiceServiceTest (failsWithoutAccount)' }).waitFor();
  await page.locator('dialog .btn', { hasText: 'Cancel' }).click();
  await tool.locator('.test-history summary', { hasText: 'Recent test runs' }).waitFor({ timeout: 10000 });
  await tool.locator('.test-history summary').click();
  await tool.locator('.test-history td', { hasText: '2 of 2' }).first().waitFor();
  await shot(page, '09-apex-tests');
});

await step('Apex Coverage: org-wide percent, low coverage filter, covered and not covered lines, covering tests', async () => {
  const tool = page.locator('.tool[data-tool="apex-tests"]');
  await tool.locator('.tab', { hasText: 'Coverage' }).click();
  await tool.getByText(/Org-wide coverage: 78%\. 2 with coverage data, 1 below 75%/).waitFor({ timeout: 10000 });
  await tool.getByText('Below 75% only').click();
  assert(await tool.locator('td', { hasText: 'InvoiceService' }).count() === 0, 'filter keeps only low coverage');
  await tool.locator('td', { hasText: 'CaseTrigger' }).waitFor();
  await tool.getByText('Below 75% only').click();
  await tool.locator('td', { hasText: 'InvoiceService' }).first().click();
  await tool.locator('.code-mark-covered').first().waitFor({ timeout: 10000 });
  assert(await tool.locator('.code-mark-covered').count() === 3 && await tool.locator('.code-mark-uncovered').count() === 1, '3 green lines and 1 red line');
  await tool.getByText('3 covered').waitFor();
  await tool.locator('td', { hasText: 'sendsInvoice' }).waitFor();
  await shot(page, '09-apex-coverage');
  await tool.getByRole('button', { name: 'Select its 1 test class' }).click();
  await tool.getByRole('button', { name: 'Run 2 tests' }).waitFor();
});

await step('Where Is This Used: Apex class used by / uses, custom field, standard field and unknown names explained, read-only', async () => {
  const writes = requestLog.filter((entry) => entry.method !== 'GET').length;
  await nav(page, 'Where Is This Used');
  const tool = page.locator('.tool[data-tool="dependencies"]');
  await tool.locator('input[aria-label="Component name"]').fill('InvoiceService');
  await tool.getByRole('button', { name: 'Find usage' }).click();
  await tool.getByText('Used by 3').waitFor({ timeout: 10000 });
  for (const name of ['CaseTrigger', 'InvoicePdf', 'invoiceButton']) await tool.locator('td', { hasText: name }).waitFor();
  await tool.locator('.tab', { hasText: 'Uses (1)' }).click();
  await tool.locator('td', { hasText: 'Score__c' }).waitFor();
  await tool.locator('select[aria-label="Component type"]').selectOption('CustomField');
  await tool.locator('input[aria-label="Component name"]').fill('Account.Score__c');
  await tool.locator('input[aria-label="Component name"]').press('Enter');
  await tool.getByText('Used by 2').waitFor({ timeout: 10000 });
  await tool.locator('td', { hasText: 'Industry_Required' }).waitFor();
  await tool.locator('td', { hasText: 'Validation Rule' }).waitFor();
  await tool.locator('input[aria-label="Component name"]').fill('Account.Industry');
  await tool.getByRole('button', { name: 'Find usage' }).click();
  await tool.getByText(/standard field/).waitFor({ timeout: 10000 });
  await tool.getByRole('button', { name: 'Search code for “Industry”' }).waitFor();
  await tool.locator('select[aria-label="Component type"]').selectOption('ApexClass');
  await tool.locator('input[aria-label="Component name"]').fill("Nope' OR Name != '");
  await tool.getByRole('button', { name: 'Find usage' }).click();
  await tool.getByText(/No ApexClass named/).waitFor({ timeout: 10000 });
  assert(requestLog.some((entry) => decodeURIComponent(entry.path).includes("Name = 'Nope\\' OR Name != \\''")), 'typed name is escaped in the query');
  assert(requestLog.filter((entry) => entry.method !== 'GET').length === writes, 'only reads');
  // From an Apex class: "Where is this used" opens this tool with the class filled in.
  await nav(page, 'Apex Classes');
  const apex = page.locator('.tool[data-tool="apex-classes"]');
  await apex.locator('td', { hasText: 'InvoiceService' }).first().click();
  await apex.getByRole('button', { name: 'Where is this used' }).click();
  await tool.getByText('Used by 3').waitFor({ timeout: 10000 });
  await shot(page, '09-where-used');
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
  await tool.locator('td', { hasText: 'unfiled$public/Pipeline_Unfiled' }).waitFor({ timeout: 10000 });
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

await step('Formatters fill the page, left menu keeps its scroll, JSON tree inside the output box', async () => {
  try {
    await formatterLayoutChecks();
  } finally {
    // Leave the tab row as the next steps expect: the two formatter tabs are closed again
    // (otherwise the 12-tab limit closes an older tab such as the SOQL Editor later on).
    for (const title of ['SOQL Formatter', 'Apex Formatter']) {
      const tab = page.locator('#work-tabs .work-tab').filter({ has: page.locator('.work-tab-title', { hasText: title }) });
      if (await tab.count()) await tab.first().locator('.work-tab-close').click();
    }
  }
});

async function formatterLayoutChecks() {
  const menu = page.locator('.sidebar');
  for (const [label, id] of [['SOQL Formatter', 'soql-format'], ['Apex Formatter', 'apex-format'], ['JSON Formatter', 'json']]) {
    await menu.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const before = await menu.evaluate((el) => el.scrollTop);
    assert(before > 100, `menu can scroll (${before})`);
    await page.locator('.sidebar .nav-item', { hasText: label }).first().dispatchEvent('click');
    const tool = page.locator(`.tool[data-tool="${id}"]`);
    await tool.waitFor();
    const after = await menu.evaluate((el) => el.scrollTop);
    assert(Math.abs(after - before) < 2, `${label}: menu jumped from ${before} to ${after}`);
    // Input and output share the full width and reach the bottom of the window (1440x900).
    const boxes = await tool.locator('.code-pane').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
    const content = await page.locator('.content').evaluate((el) => el.getBoundingClientRect().toJSON());
    assert(boxes.length === 2, `${label}: two panes`);
    assert(boxes[1].right > content.right - 40 && boxes[0].left < content.left + 40, `${label}: panes do not use the width ${JSON.stringify(boxes)}`);
    assert(Math.abs(boxes[0].width - boxes[1].width) < 2, `${label}: panes not equal`);
    assert(boxes[0].bottom > content.bottom - 40 && boxes[0].bottom <= content.bottom + 1, `${label}: panes do not fill the height (${boxes[0].bottom} of ${content.bottom})`);
    assert(await page.locator('.content').evaluate((el) => el.scrollHeight <= el.clientHeight + 1), `${label}: page scrolls`);
  }
  const json = page.locator('.tool[data-tool="json"]');
  await json.getByRole('button', { name: 'Clear', exact: true }).click();
  await json.locator('textarea[aria-label="JSON input"]').fill('{"outer":{"inner":[1,2]}}');
  await json.locator('.code-pane-meta').first().filter({ hasText: '1 line · 25 chars' }).waitFor();
  await json.getByRole('button', { name: 'Tree', exact: true }).click();
  await json.locator('.code-pane-tree').getByText('"outer":').waitFor();
  assert(await json.locator('textarea[aria-label="JSON output"]').isHidden(), 'text output hidden in tree view');
  await json.getByRole('button', { name: 'Format', exact: true }).click();
  await json.locator('.code-pane-tree').getByText('"inner":').waitFor();
  await json.getByRole('button', { name: 'Text', exact: true }).click();
  assert((await json.locator('textarea[aria-label="JSON output"]').inputValue()).includes('"inner": ['), 'formatted text');
  assert((await json.locator('.code-pane-meta').nth(1).innerText()).startsWith('8 lines'), 'output count');
  await shot(page, '13b-formatter-full');
  // Tab row: the last tab's close button is never under the ＋ button, and no scrollbar shows.
  const strip = page.locator('.work-tabs');
  const overlap = await strip.evaluate((el) => {
    const add = el.querySelector('.work-tab-add').getBoundingClientRect();
    const close = el.querySelector('.work-tab.active .work-tab-close').getBoundingClientRect();
    return { covered: close.right > add.left + 1, bg: getComputedStyle(el.querySelector('.work-tab-add')).backgroundColor, overflowY: getComputedStyle(el).overflowY };
  });
  assert(!overlap.covered, 'active tab close button under ＋');
  assert(overlap.bg !== 'rgba(0, 0, 0, 0)', '＋ button is see-through');
  assert(overlap.overflowY === 'hidden', 'tab row scrolls up/down');
}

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
  // Logging started elsewhere (Developer Console) while the tab is open: coming back to the tab shows ON.
  await nav(page, 'Limits');
  debugState.consoleUntil = new Date(Date.now() + 30 * 60000).toISOString();
  await page.locator('.work-tab', { hasText: 'Debug Logs' }).click();
  await tool.getByText('Debug logging is ON').waitFor({ timeout: 10000 });
  await tool.getByText('started by the Developer Console').waitFor();
  assert(await tool.getByRole('button', { name: 'Turn off' }).count() === 0, 'Developer Console flag is not turned off by this tool');
  debugState.consoleUntil = null;
  await tool.getByRole('button', { name: 'Refresh' }).click();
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
  // Downloads: one log from its row, and every listed log in one file with a header per log.
  const getsBefore = requestLog.filter((entry) => entry.method !== 'GET').length;
  const [single] = await Promise.all([page.waitForEvent('download'), tool.getByRole('button', { name: 'Download this log' }).first().click()]);
  assert(/^apex-log_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_07L\w+\.log$/.test(single.suggestedFilename()), `readable log file name: ${single.suggestedFilename()}`);
  const singleFile = join(artifacts, single.suggestedFilename());
  await single.saveAs(singleFile);
  assert(readFileSync(singleFile, 'utf8').includes('Found 5 accounts'), 'single download has the log text');
  const [all] = await Promise.all([page.waitForEvent('download'), tool.getByRole('button', { name: /^Download \d+ shown$/ }).click()]);
  const allFile = join(artifacts, all.suggestedFilename());
  await all.saveAs(allFile);
  const allText = readFileSync(allFile, 'utf8');
  assert(/^apex-logs_.*\.log$/.test(all.suggestedFilename()) && allText.includes('| Api | Success |') && allText.includes('Found 5 accounts'), 'combined download has header and log text');
  assert(requestLog.filter((entry) => entry.method !== 'GET').length === getsBefore, 'downloads only read');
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
  // No confirmation box (user decision 2026-12-28): Execute runs at once.
  await tool.getByRole('button', { name: 'Execute' }).click();
  await tool.getByText('✓ Success').waitFor({ timeout: 10000 });
  assert(await page.locator('dialog[open]').count() === 0, 'no confirmation box');
  await tool.locator('.log-row.log-debug', { hasText: 'Found 5 accounts' }).waitFor({ timeout: 10000 });
  const run = requestLog.find((entry) => entry.path.includes('executeAnonymous'));
  assert(decodeURIComponent(run.path).includes('Database.rollback(sfdwSavepoint)'), 'code wrapped with rollback');
  await shot(page, '17-anonymous-apex');
});

await step('Anonymous Apex: "Open log" turns debug logging on when it is off', async () => {
  debugState.traceUntil = '2026-01-01T00:00:00.000+0000';
  const tool = page.locator('.tool[data-tool="anonymous-apex"]:visible');
  const patchesBefore = requestLog.filter((entry) => entry.method === 'PATCH' && entry.path.includes('/TraceFlag/')).length;
  const runsBefore = requestLog.filter((entry) => entry.path.includes('executeAnonymous')).length;
  await tool.getByRole('button', { name: 'Execute' }).click();
  // The last run's log is still on screen: wait for this run's call, then for its log.
  for (let i = 0; i < 100 && requestLog.filter((entry) => entry.path.includes('executeAnonymous')).length === runsBefore; i++) await page.waitForTimeout(100);
  await tool.getByRole('button', { name: 'Execute' }).and(page.locator(':enabled')).waitFor({ timeout: 10000 });
  await tool.locator('.log-row.log-debug', { hasText: 'Found 5 accounts' }).waitFor({ timeout: 10000 });
  assert(requestLog.filter((entry) => entry.method === 'PATCH' && entry.path.includes('/TraceFlag/')).length === patchesBefore + 1, 'trace flag extended once');
  assert(new Date(debugState.traceUntil) > new Date(), 'logging is on after the run');
  // Unticked: no log lookup, no logging change, only the result.
  debugState.traceUntil = '2026-01-01T00:00:00.000+0000';
  await tool.getByText('Open log').click();
  await tool.getByRole('button', { name: 'Execute' }).click();
  await tool.getByText('✓ Success').waitFor({ timeout: 10000 });
  assert(new Date(debugState.traceUntil) < new Date(), 'no logging change when unticked');
  assert(await tool.locator('.log-row').count() === 0, 'no log shown when unticked');
  await tool.getByText('Open log').click();
  // Compile error: shown at once, no wait for a log (Salesforce saves none), Execute usable again.
  const editor = tool.locator('textarea').first();
  const original = await editor.inputValue();
  await editor.fill("System.debug('a' syntax error);");
  const started = Date.now();
  await tool.getByRole('button', { name: 'Execute' }).click();
  await tool.getByText('✕ Compile error').waitFor({ timeout: 10000 });
  await tool.getByText('Compile errors stop the code before it runs').waitFor();
  assert(Date.now() - started < 4000, 'no 10 s log wait after a compile error');
  assert(await tool.getByText('Looking for the debug log').count() === 0, 'no log spinner');
  assert(await tool.getByRole('button', { name: 'Execute' }).isEnabled(), 'Execute enabled again');
  await editor.fill(original);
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
  const patch = requestLog.filter((entry) => entry.method === 'PATCH' && entry.host === PRODUCTION);
  assert(patch.length === 1 && patch[0].path.includes('/sobjects/Account/'), 'exactly one confirmed PATCH to the mock production org');
  await shot(page, '14-production-confirm');
  await page.locator('.org-tab-main', { hasText: 'acme--uat' }).click();
  await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor();
});

await step('Drag to reorder: org pills, work tabs and query tabs (mouse and Ctrl+Shift+arrow)', async () => {
  const orgNames = () => page.locator('.org-strip .org-tab-name').allTextContents();
  assert((await orgNames()).join() === 'acme--uat,acme', `start order: ${await orgNames()}`);
  const prodPill = page.locator('.org-tab').filter({ has: page.locator('.org-tab-name', { hasText: /^acme$/ }) });
  const prodBox = await prodPill.boundingBox();
  await page.locator('.org-tab', { hasText: 'acme--uat' }).dragTo(prodPill, { targetPosition: { x: prodBox.width - 6, y: prodBox.height / 2 } });
  assert((await orgNames()).join() === 'acme,acme--uat', `org pills moved: ${await orgNames()}`);
  const openOrgs = JSON.parse(await page.evaluate(() => sessionStorage.getItem('openOrgs')));
  assert(openOrgs[1].startsWith('acme--uat'), `order kept for reload: ${openOrgs}`);
  await page.locator('.org-tab-main', { hasText: 'acme--uat' }).focus();
  await page.keyboard.press('Control+Shift+ArrowLeft');
  assert((await orgNames()).join() === 'acme--uat,acme', 'keyboard moves it back');
  await page.locator('.org-tab-main', { hasText: 'acme--uat' }).click();
  await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor();

  // Work tabs: SOQL and REST Explorer swap places.
  await nav(page, 'REST Explorer');
  const workTitles = () => page.locator('#work-tabs .work-tab-title').allTextContents();
  const before = await workTitles();
  const soqlIndex = before.findIndex((t) => /^SOQL/.test(t));
  const restIndex = before.indexOf('REST Explorer');
  assert(soqlIndex >= 0 && restIndex > soqlIndex, `work tabs: ${before}`);
  const workTab = (title) => page.locator('#work-tabs .work-tab').filter({ has: page.locator('.work-tab-title', { hasText: title }) });
  const restBox = await workTab('REST Explorer').boundingBox();
  await workTab(/^SOQL/).dragTo(workTab('REST Explorer'), { targetPosition: { x: restBox.width - 6, y: restBox.height / 2 } });
  const after = await workTitles();
  assert(after.indexOf('REST Explorer') < after.findIndex((t) => /^SOQL/.test(t)), `work tab moved: ${after}`);

  // Query tabs: names stay with their tab, order is remembered.
  await nav(page, 'SOQL Editor');
  const tool = page.locator('.tool[data-tool="soql"]:visible');
  await tool.locator('.query-tab-add').click();
  await tool.locator('.query-pane:visible textarea.editor-input').fill('SELECT Id FROM Contact');
  await tool.locator('.query-tab.active', { hasText: 'Contact' }).waitFor();
  const queryNames = () => tool.locator('.query-tab-main').allTextContents();
  const first = (await queryNames())[0];
  await tool.locator('.query-tab', { hasText: 'Contact' }).dragTo(tool.locator('.query-tab').first(), { targetPosition: { x: 5, y: 10 } });
  assert((await queryNames()).join() === `Contact,${first}`, `query tab moved: ${await queryNames()}`);
  assert(await tool.locator('.query-pane:visible textarea.editor-input').inputValue() === 'SELECT Id FROM Contact', 'moved tab keeps its text');
  await page.waitForTimeout(600);
  const saved = (await page.evaluate(() => chrome.storage.local.get('tabs.soql')))['tabs.soql']['00D000000000002'];
  assert(saved.tabs[0].query === 'SELECT Id FROM Contact', 'new order remembered');
  await shot(page, '15e-drag-reorder');
  await tool.locator('.query-tab', { hasText: 'Contact' }).locator('.query-tab-close').click();
  await page.locator('dialog .btn', { hasText: 'Close' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.tool[data-tool="soql"] .query-tab').length === 1);
});

await step('Invalid and empty input: SOQL, record Id, REST path, JSON', async () => {
  await nav(page, 'SOQL Editor');
  const soql = page.locator('.tool[data-tool="soql"]:visible');
  const editor = soql.locator('textarea').first();
  const original = await editor.inputValue();
  const before = requestLog.length;
  await editor.fill('   ');
  await soql.getByTitle('Run query (Ctrl+Enter)').click();
  await page.waitForTimeout(300);
  assert(!requestLog.slice(before).some((entry) => entry.path.includes('/query')), 'empty query sends nothing');
  await editor.fill('SELECT Nope FROM Nothing');
  await soql.getByTitle('Run query (Ctrl+Enter)').click();
  await soql.getByText(/MALFORMED_QUERY/).waitFor({ timeout: 10000 });
  assert(await soql.getByTitle('Run query (Ctrl+Enter)').isEnabled(), 'Run usable again after an error');
  await editor.fill(original);

  await nav(page, 'Record Viewer');
  const record = page.locator('.tool[data-tool="record"]:visible');
  const beforeRecord = requestLog.length;
  for (const bad of ['', 'abc', '001000000000001AAX', "001' OR 1=1"]) {
    await record.locator('input[aria-label="Record Id"]').fill(bad);
    await record.getByRole('button', { name: 'View', exact: true }).click();
    await record.getByText('Not a valid 15 or 18 character Salesforce Id.').waitFor({ timeout: 5000 });
  }
  const recordCalls = requestLog.slice(beforeRecord).filter((entry) => /\/sobjects\/\w+\/\w{15}/.test(entry.path));
  assert(!recordCalls.length, `invalid Ids send nothing: ${recordCalls.map((entry) => entry.path).join(', ')}`);
  faults.push({ match: /\/sobjects\/Account\/001000000000002AAA/, status: 404, body: [{ errorCode: 'NOT_FOUND', message: 'The requested resource does not exist' }] });
  await record.locator('input[aria-label="Record Id"]').fill('001000000000002AAA');
  await record.getByRole('button', { name: 'View', exact: true }).click();
  await record.getByText(/NOT_FOUND|does not exist/).first().waitFor({ timeout: 10000 });
  faults.length = 0;

  await nav(page, 'REST Explorer');
  const rest = page.locator('.tool[data-tool="rest"]:visible');
  await rest.locator('select[aria-label="HTTP method"]').selectOption('GET');
  await rest.locator('textarea[aria-label="Request body (JSON)"]').fill('');
  for (const bad of ['/secur/frontdoor.jsp', 'https://evil.example.com/services/data/', '/services/../secur/frontdoor.jsp']) {
    const beforeRest = requestLog.length;
    await rest.locator('input[aria-label="Request path"]').fill(bad);
    await rest.getByRole('button', { name: 'Send' }).click();
    await rest.locator('.error-box, .http-status').first().waitFor({ timeout: 10000 });
    assert(!requestLog.slice(beforeRest).some((entry) => !entry.path.startsWith('/services/')), `blocked path reached the server: ${bad}`);
  }
  await rest.locator('input[aria-label="Request path"]').fill('/services/data/v62.0/sobjects/Nothing__c/describe');
  await rest.getByRole('button', { name: 'Send' }).click();
  await rest.locator('.http-status', { hasText: '404' }).waitFor({ timeout: 10000 });

  await nav(page, 'JSON Formatter');
  const json = page.locator('.tool[data-tool="json"]:visible');
  await json.locator('textarea').first().fill('');
  await json.getByRole('button', { name: 'Format', exact: true }).click();
  await json.locator('.error-box, .info-box').first().waitFor({ timeout: 5000 });
});

await step('API errors and permission failures: clear messages, no endless spinners', async () => {
  // A user without "View Setup" cannot read Organization: the org still opens, kind guessed from the host.
  faults.push({ host: SANDBOX, match: /FROM Organization/, status: 400, body: [{ errorCode: 'INVALID_TYPE', message: "sObject type 'Organization' is not supported." }] });
  await page.getByTitle('Reconnect: re-read the browser session and reload org info').click();
  // Tabs with unrun text: reconnect asks first, because their content is reset.
  const reconnect = page.locator('dialog .btn', { hasText: 'Reconnect' });
  if (await reconnect.isVisible().catch(() => false)) await reconnect.click();
  await page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 5000 });
  await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor({ timeout: 15000 });
  // The badge can show (kind from the host) before the Organization query ran: wait until the fault
  // was used, then reconnect cleanly so later steps see the org name again.
  for (let i = 0; i < 50 && faults.length; i += 1) await page.waitForTimeout(100);
  faults.length = 0;
  await page.getByTitle('Reconnect: re-read the browser session and reload org info').click();
  if (await reconnect.isVisible().catch(() => false)) await reconnect.click();
  await page.locator('.org-banner').getByText('Acme UAT').waitFor({ timeout: 15000 });
  // Permission failure on a tool.
  faults.push({ host: SANDBOX, match: /\/limits/, status: 403, body: [{ errorCode: 'INSUFFICIENT_ACCESS', message: 'You do not have access to this resource.' }] });
  await nav(page, 'Limits');
  const limits = page.locator('.tool[data-tool="limits"]:visible');
  await limits.getByRole('button', { name: 'Refresh' }).click();
  await limits.getByText(/INSUFFICIENT_ACCESS/).waitFor({ timeout: 10000 });
  assert(await limits.locator('.loading').count() === 0, 'no spinner left after a permission error');
  faults.length = 0;
  // Server error on a query.
  faults.push({ host: SANDBOX, match: /\/query/, status: 500, body: [{ errorCode: 'UNKNOWN_EXCEPTION', message: 'An unexpected error occurred.' }] });
  await nav(page, 'SOQL Editor');
  const soql = page.locator('.tool[data-tool="soql"]:visible');
  await soql.getByTitle('Run query (Ctrl+Enter)').click();
  await soql.getByText(/UNKNOWN_EXCEPTION/).waitFor({ timeout: 10000 });
  assert(await soql.locator('.loading').count() === 0, 'no spinner left after a server error');
  faults.length = 0;
  // API disabled for the user.
  faults.push({ host: SANDBOX, match: /\/limits/, status: 403, body: [{ errorCode: 'API_DISABLED_FOR_ORG', message: 'API is not enabled for this Organization or Partner' }] });
  await nav(page, 'Limits');
  await limits.getByRole('button', { name: 'Refresh' }).click();
  await limits.getByText(/API_DISABLED_FOR_ORG/).waitFor({ timeout: 10000 });
  faults.length = 0;
  await limits.getByRole('button', { name: 'Refresh' }).click();
  await limits.getByText(/limit\(s\) at 80% or more/).waitFor({ timeout: 10000 });
});

await step('Org switching: each org keeps its own tabs and text, calls go to the right org', async () => {
  await nav(page, 'SOQL Editor');
  const soql = () => page.locator('.tool[data-tool="soql"]:visible');
  await soql().locator('textarea').first().fill('SELECT Id FROM Account WHERE Name LIKE \'%sandbox%\'');
  await page.locator('.org-tab-main', { hasText: /^acme$|acme(?!--)/ }).first().click();
  await page.locator('.org-banner .badge', { hasText: 'Production' }).waitFor({ timeout: 10000 });
  await nav(page, 'SOQL Editor');
  assert(!(await soql().locator('textarea').first().inputValue()).includes('%sandbox%'), 'sandbox text does not leak into production');
  const before = requestLog.length;
  await soql().getByTitle('Run query (Ctrl+Enter)').click();
  await soql().locator('.data-table tbody tr').first().waitFor({ timeout: 15000 });
  const queries = requestLog.slice(before).filter((entry) => entry.path.includes('/query'));
  assert(queries.length && queries.every((entry) => entry.host === PRODUCTION), 'query sent to the production host only');
  await page.locator('.org-tab-main', { hasText: 'acme--uat' }).click();
  await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor({ timeout: 10000 });
  await nav(page, 'SOQL Editor');
  assert((await soql().locator('textarea').first().inputValue()).includes('%sandbox%'), 'sandbox text kept after switching back');
});

await step('Service worker gates: methods, hosts, paths, headers, message types', async () => {
  const send = (message) => page.evaluate((msg) => chrome.runtime.sendMessage(msg), message);
  const bad = async (message, code, label) => {
    const result = await send(message);
    assert(result && !result.ok && result.error.code === code, `${label}: expected ${code}, got ${JSON.stringify(result)}`);
  };
  const before = requestLog.length;
  await bad({ type: 'sf-request', host: SANDBOX, method: 'TRACE', path: '/services/data/' }, 'BAD_METHOD', 'TRACE');
  for (const host of ['acme.my.salesforce.com.evil.com', 'evil.com#.my.salesforce.com', 'evil.com/.my.salesforce.com', 'user@evil.com', 'login.salesforce.com', 'test.salesforce.com', 'salesforce.com', 'evil-salesforce.com', '']) {
    await bad({ type: 'sf-request', host, method: 'GET', path: '/services/data/' }, 'BLOCKED_HOST', `host ${host}`);
  }
  for (const path of ['/secur/frontdoor.jsp', '/services/../secur/frontdoor.jsp', '/services/%2e%2e/secur/frontdoor.jsp', '/services/data/ x', '\\\\evil.com/services/', '//evil.com/services/', '/services\\..\\secur']) {
    await bad({ type: 'sf-request', host: SANDBOX, method: 'GET', path }, 'BLOCKED_PATH', `path ${path}`);
  }
  await bad({ type: 'nope' }, 'BAD_MESSAGE', 'unknown type');
  await bad({ type: 'sf-metadata', host: SANDBOX, apiVersion: '62.0', bodyXml: '<evil/>' }, 'BAD_BODY', 'metadata body');
  await bad({ type: 'sf-metadata', host: SANDBOX, apiVersion: '62.0/../x', bodyXml: '<met:listMetadata/>' }, 'BAD_VERSION', 'metadata version');
  assert(requestLog.length === before, 'no blocked request reached any server');
  // Page-supplied Authorization / Cookie headers are dropped; the real session is used.
  const ok = await send({ type: 'sf-request', host: SANDBOX, method: 'GET', path: '/services/data/', headers: { Authorization: 'Bearer stolen', Cookie: 'sid=stolen' } });
  assert(ok.ok && ok.result.status === 200, 'request with fake headers still works');
  const last = requestLog[requestLog.length - 1];
  assert(last.auth === `Bearer ${ORGS[SANDBOX].sid}` && last.cookie === '', 'fake Authorization/Cookie ignored');
  assert(!JSON.stringify(ok).includes(ORGS[SANDBOX].sid), 'session not in the response to the page');
  // A normal web page cannot talk to the extension at all.
  const web = await context.newPage();
  const beforeWeb = requestLog.length;
  await web.goto(`https://${SANDBOX}/services/data/`);
  const reachable = await web.evaluate(() => typeof globalThis.chrome?.runtime?.sendMessage === 'function');
  await web.close();
  // That was the browser's own page load (and favicon), not extension calls: keep them out of the session checks below.
  requestLog.splice(beforeWeb);
  assert(!reachable, 'web page has no extension messaging');
});

await step('Security: Anonymous Apex via REST is confirmed, links never run it, unconfirmed writes, Metadata writes and redirects refused', async () => {
  const APEX = '/services/data/v62.0/tooling/executeAnonymous/?anonymousBody=delete%20%5BSELECT%20Id%20FROM%20Account%5D%3B';
  const send = (message) => page.evaluate((msg) => chrome.runtime.sendMessage(msg), message);
  const apexCalls = () => requestLog.filter((entry) => /executeanonymous/i.test(decodeURIComponent(entry.path))).length;
  const before = requestLog.length;
  // Service worker safety net: writes and Apex runs without the confirmed flag never leave the browser.
  for (const message of [
    { type: 'sf-request', host: SANDBOX, method: 'PATCH', path: `/services/data/v62.0/sobjects/Account/${RECORD}`, body: '{}' },
    { type: 'sf-request', host: SANDBOX, method: 'DELETE', path: `/services/data/v62.0/sobjects/Account/${RECORD}`, confirmed: 'yes' },
    { type: 'sf-request', host: SANDBOX, method: 'GET', path: APEX },
    { type: 'sf-request', host: SANDBOX, method: 'GET', path: '/services/data/v62.0/tooling/%65xecuteAnonymous/?anonymousBody=x' }
  ]) {
    const result = await send(message);
    assert(!result.ok && result.error.code === 'NOT_CONFIRMED', `unconfirmed ${message.method} ${message.path}: ${JSON.stringify(result)}`);
  }
  for (const bodyXml of [
    '<met:deleteMetadata><met:type>ApexClass</met:type><met:fullNames>A</met:fullNames></met:deleteMetadata>',
    '<met:deploy><met:ZipFile>x</met:ZipFile></met:deploy>',
    '<met:readMetadata><met:type>A</met:type></met:readMetadata><met:deleteMetadata></met:deleteMetadata>'
  ]) {
    const result = await send({ type: 'sf-metadata', host: SANDBOX, apiVersion: '62.0', bodyXml });
    assert(!result.ok && result.error.code === 'BAD_BODY', `metadata write refused: ${bodyXml}`);
  }
  assert(requestLog.length === before, 'nothing unconfirmed reached the server');
  // Redirects are not followed with the session.
  const redirect = await send({ type: 'sf-request', host: SANDBOX, method: 'GET', path: '/services/data/v62.0/redirect-test' });
  assert(!redirect.ok && redirect.error.code === 'REDIRECT', `redirect refused: ${JSON.stringify(redirect)}`);
  assert(!requestLog.some((entry) => /evil/.test(entry.host)), 'redirect target never called');

  // REST Explorer: a GET that runs Anonymous Apex shows the confirmation; Cancel sends nothing.
  await nav(page, 'REST Explorer');
  const tool = page.locator('.tool[data-tool="rest"]:visible');
  const apexBefore = apexCalls();
  await tool.locator('select[aria-label="HTTP method"]').selectOption('GET');
  await tool.locator('input[aria-label="Request path"]').fill(APEX);
  await tool.getByRole('button', { name: 'Send' }).click();
  await page.locator('dialog h2', { hasText: 'Run Anonymous Apex' }).waitFor({ timeout: 5000 });
  assert((await page.locator('dialog .confirm-details').textContent()).includes('runs Anonymous Apex'), 'dialog explains the Apex run');
  await page.locator('dialog .btn', { hasText: 'Cancel' }).click();
  await page.getByText('Request cancelled.').last().waitFor();
  assert(apexCalls() === apexBefore, 'no Apex run after cancel');

  // A link inside org data that would run Apex (or custom Apex REST) is only filled in, never sent.
  faults.push({ method: 'GET', match: /\/sobjects\/Account\/001LINKTEST/, status: 200, body: { Description: APEX, Other: '/services/apexrest/doThings' } });
  await tool.locator('input[aria-label="Request path"]').fill('/services/data/v62.0/sobjects/Account/001LINKTEST');
  await tool.getByRole('button', { name: 'Send' }).click();
  const link = tool.locator('.json-link', { hasText: 'executeAnonymous' });
  await link.waitFor({ timeout: 10000 });
  const callsBeforeClick = requestLog.length;
  await link.click();
  await page.getByText('Link filled in but not sent').last().waitFor({ timeout: 5000 });
  await tool.locator('.json-link', { hasText: 'apexrest' }).click();
  await page.waitForTimeout(300);
  assert(requestLog.length === callsBeforeClick, 'clicking Apex / Apex REST links sent nothing');
  assert(await page.locator('dialog[open]').count() === 0, 'no dialog opened by a link');
  assert((await tool.locator('input[aria-label="Request path"]').inputValue()) === '/services/apexrest/doThings', 'link only filled the path');
  faults.length = 0;
});

await step('Manifest: minimal permissions, no content scripts, strict CSP', async () => {
  const manifest = JSON.parse(readFileSync(join(extensionPath, 'manifest.json'), 'utf8'));
  assert(manifest.manifest_version === 3, 'MV3');
  assert(JSON.stringify([...manifest.permissions].sort()) === JSON.stringify(['activeTab', 'cookies', 'storage']), `permissions: ${manifest.permissions}`);
  assert(manifest.host_permissions.every((host) => /^https:\/\/\*\.(salesforce|force|salesforce-setup|visualforce|cloudforce|crmforce)\.(com|mil)\/\*$/.test(host)), `host permissions: ${manifest.host_permissions}`);
  for (const key of ['content_scripts', 'externally_connectable', 'web_accessible_resources', 'optional_permissions']) {
    assert(!(key in manifest), `manifest must not have ${key}`);
  }
  const csp = manifest.content_security_policy?.extension_pages || '';
  for (const directive of ["script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]) {
    assert(csp.includes(directive), `CSP has ${directive}: ${csp}`);
  }
  assert(!/unsafe-|https?:|\*/.test(csp), `CSP allows nothing remote or unsafe: ${csp}`);
  assert(!Object.keys(manifest.content_security_policy).some((key) => key !== 'extension_pages'), 'no sandbox CSP');
  const sources = readdirSync(join(extensionPath, 'lib')).map((file) => readFileSync(join(extensionPath, 'lib', file), 'utf8')).join('\n')
    + readFileSync(join(extensionPath, 'background', 'service-worker.js'), 'utf8');
  assert(!/\beval\(|new Function\(|https:\/\/(?!\$\{)[a-z0-9.-]+\.(?:com|net|io)\/[^'"`]*\.js/.test(sources), 'no eval or remote scripts');
  assert(!/console\.(log|debug|info)\([^)]*(session|sid|cookie)/i.test(sources), 'session never logged');
});

await step('Performance: 2,000-row query and page change stay fast', async () => {
  await nav(page, 'SOQL Editor');
  const soql = page.locator('.tool[data-tool="soql"]:visible');
  await soql.locator('textarea').first().fill('SELECT Id, Name, CreatedDate FROM Account');
  const started = Date.now();
  await soql.getByTitle('Run query (Ctrl+Enter)').click();
  await soql.getByText('2500 records total').waitFor({ timeout: 15000 });
  const runMs = Date.now() - started;
  const pageStart = Date.now();
  await soql.getByTitle('Next page').click();
  await soql.getByText('Page 2 of').waitFor({ timeout: 5000 });
  const pageMs = Date.now() - pageStart;
  results.push(`      (timing: 2,000-row query ${runMs} ms, page change ${pageMs} ms)`);
  assert(runMs < 5000, `2,000-row query took ${runMs} ms`);
  assert(pageMs < 1000, `page change took ${pageMs} ms`);
});

await step('Regressions: slow answer never replaces a newer one, close org asks, word is not an Id', async () => {
  // Contact is slow; the user clicks Account right after. Account must stay on screen.
  await nav(page, 'Objects & Fields');
  const objects = page.locator('.tool[data-tool="objects"]:visible');
  faults.push({ host: SANDBOX, match: /\/sobjects\/Contact\/describe/, delayMs: 1500 });
  await objects.locator('.list-item', { hasText: 'Contact' }).first().click();
  await objects.locator('.list-item', { hasText: 'Account' }).first().click();
  await objects.locator('h2', { hasText: 'Account' }).first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(2000);
  assert(await objects.locator('h2', { hasText: 'Contact' }).count() === 0, 'slow Contact answer did not replace Account');
  assert(await objects.locator('h2', { hasText: 'Account' }).count() >= 1, 'Account still shown');
  faults.length = 0;

  // Closing an org with unrun text asks first; Cancel keeps everything.
  await nav(page, 'Anonymous Apex');
  const apex = page.locator('.tool[data-tool="anonymous-apex"]:visible');
  await apex.locator('textarea').first().fill("System.debug('not run yet');");
  await page.locator(`.org-tab-close[aria-label="Close ${SANDBOX}"]`).click({ force: true });
  await page.locator('dialog', { hasText: 'not run or saved' }).waitFor({ timeout: 5000 });
  await page.locator('dialog .btn', { hasText: 'Cancel' }).click();
  assert(await page.locator('.org-tab-main', { hasText: 'acme--uat' }).count() === 1, 'org kept after Cancel');
  assert((await apex.locator('textarea').first().inputValue()).includes('not run yet'), 'text kept after Cancel');

  // A 15-letter word in Record Lookup is a name search, not a record Id.
  await nav(page, 'Record Viewer');
  const record = page.locator('.tool[data-tool="record"]:visible');
  await record.locator('input[list]').fill('Account');
  await record.locator('input[placeholder="Name contains…"]').fill('Internationally');
  await record.locator('input[placeholder="Name contains…"]').press('Enter');
  await record.getByText("LIKE '%Internationally%'").waitFor({ timeout: 10000 });
});

await step('Expired session on writes and Metadata API: clear message, nothing sent', async () => {
  const saved = (await context.cookies(`https://${PRODUCTION}`)).filter((cookie) => cookie.name === 'sid');
  await context.clearCookies({ domain: PRODUCTION });
  const result = await page.evaluate((host) => chrome.runtime.sendMessage({ type: 'sf-metadata', host, apiVersion: '62.0', bodyXml: '<met:describeMetadata><met:asOfVersion>62.0</met:asOfVersion></met:describeMetadata>' }), PRODUCTION);
  assert(!result.ok && result.error.code === 'NO_SESSION', `metadata without session: ${JSON.stringify(result)}`);
  const write = await page.evaluate((host) => chrome.runtime.sendMessage({ type: 'sf-request', host, method: 'PATCH', path: '/services/data/v62.0/sobjects/Account/001000000000001AAA', body: '{}', confirmed: true }), PRODUCTION);
  assert(!write.ok && write.error.code === 'NO_SESSION' && /Log in/.test(write.error.message), 'write without session refused with a login hint');
  await context.addCookies(saved);
  // Session replaced by an invalid one (expired on the Salesforce side): 401 → friendly message.
  faults.push({ host: SANDBOX, match: /\/limits/, status: 401, body: [{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired or invalid' }] });
  await nav(page, 'Limits');
  const limits = page.locator('.tool[data-tool="limits"]:visible');
  await limits.getByRole('button', { name: 'Refresh' }).click();
  await limits.getByText(/session expired or not valid/i).waitFor({ timeout: 10000 });
  faults.length = 0;
});

await step('Org aliases: double-click / F2 / right-click to rename, shown on pill, banner and popup, kept per Org Id, text only, back to default', async () => {
  const pill = page.locator('.org-tab').filter({ has: page.locator('.org-tab-name', { hasText: /^acme--uat$/ }) });
  const main = pill.locator('.org-tab-main');
  await main.click();
  await page.locator('.org-banner .badge', { hasText: 'Sandbox' }).waitFor();
  // Two separate single clicks are not a double-click: no rename box.
  await main.click();
  await page.waitForTimeout(50);
  await main.click();
  await page.waitForTimeout(100);
  assert(await page.locator('dialog input[aria-label="Org alias"]').count() === 0, 'single clicks never open the rename box');
  // A real double-click (browser click count 2) opens it.
  await main.dblclick();
  const input = page.locator('dialog input[aria-label="Org alias"]');
  await input.waitFor();
  assert(await input.getAttribute('maxlength') === '30', 'alias length limited');
  await input.fill('  QA   Sandbox ');
  await input.press('Enter');
  const aliased = page.locator('.org-tab-name.has-alias', { hasText: 'QA Sandbox' });
  await aliased.waitFor();
  assert(await aliased.evaluate((el) => getComputedStyle(el).textTransform) === 'none', 'alias shown as typed');
  assert((await page.locator('.org-tab-main', { hasText: 'QA Sandbox' }).getAttribute('title')).includes('acme--uat'), 'default name kept in the hover text');
  const bannerName = page.locator('.org-banner .banner-name.has-alias', { hasText: 'QA Sandbox' });
  await bannerName.waitFor();
  assert(await page.locator('.org-banner').getByText('Acme UAT').count() === 0, 'only one name in the banner');
  const bannerTitle = await bannerName.getAttribute('title');
  assert(bannerTitle.includes('Org name: Acme UAT') && bannerTitle.includes('My Domain: acme--uat'), `other names on hover: ${bannerTitle}`);
  const stored = (await page.evaluate(() => chrome.storage.local.get('orgAliases'))).orgAliases;
  assert(JSON.stringify(stored) === JSON.stringify({ '00D000000000002': 'QA Sandbox' }), `stored per Org Id: ${JSON.stringify(stored)}`);
  assert(await page.locator('.org-tab-name', { hasText: /^acme$/ }).count() === 1, 'other org keeps its default name');

  // Popup shows the alias for that org.
  const popup = await context.newPage();
  watch(popup, 'popup');
  await popup.goto(extUrl(`popup/popup.html?url=${encodeURIComponent('https://acme--uat.sandbox.lightning.force.com/lightning/page/home')}`));
  await popup.locator('.org-name', { hasText: 'QA Sandbox' }).waitFor({ timeout: 10000 });
  await popup.close();

  // Kept after the workspace is opened again.
  await page.reload();
  await page.locator('.org-tab-name.has-alias', { hasText: 'QA Sandbox' }).waitFor({ timeout: 15000 });

  // Right-click menu: back to the default name.
  await page.locator('.org-tab-main', { hasText: 'QA Sandbox' }).click({ button: 'right' });
  await page.locator('.popup-menu .tab-menu-item', { hasText: 'Copy Org Id' }).waitFor();
  await page.locator('.popup-menu .tab-menu-item', { hasText: 'Use default name' }).click();
  await page.locator('.org-tab-name', { hasText: /^acme--uat$/ }).waitFor();
  await page.locator('.org-banner .banner-name:not(.has-alias)', { hasText: 'Acme UAT' }).waitFor();

  // F2 on a focused pill; markup is kept as plain text and long names are cut to 30 characters.
  await page.locator('.org-tab-main', { hasText: 'acme--uat' }).focus();
  await page.keyboard.press('F2');
  await input.waitFor();
  await input.evaluate((el) => { el.removeAttribute('maxlength'); });
  await input.fill(`<img src=x onerror="window.__pwned=1">${'y'.repeat(40)}`);
  await page.locator('dialog .btn', { hasText: 'Save' }).click();
  const odd = page.locator('.org-tab-name.has-alias');
  await odd.waitFor();
  assert((await odd.textContent()).length === 30 && (await odd.textContent()).startsWith('<img'), `cut and shown as text: ${await odd.textContent()}`);
  assert(await page.locator('.org-strip img, .org-banner img').count() === 0 && !(await page.evaluate(() => window.__pwned)), 'no markup run');

  // Settings "Delete org aliases" clears them; the open workspace updates by itself.
  await nav(page, 'Settings & Data');
  const settings = page.locator('.tool[data-tool="settings"]');
  await settings.getByRole('button', { name: 'Delete org aliases' }).click();
  await page.locator('dialog .btn', { hasText: 'Delete' }).click();
  await page.locator('.org-tab-name', { hasText: /^acme--uat$/ }).waitFor();
  assert(!(await page.evaluate(() => chrome.storage.local.get('orgAliases'))).orgAliases, 'aliases deleted');
  await shot(page, '16-org-alias');
});

await step('Remembered tabs: a tab asked for on purpose survives 12 remembered tabs; switching "Reopen my tabs" off stops SOQL saving at once', async () => {
  const PROD_ID = '00D000000000001';
  const tools = ['limits', 'org-info', 'objects', 'describe', 'picklists', 'validation-rules', 'apex-classes', 'apex-triggers', 'flows', 'metadata', 'security', 'debug-logs'];
  await page.evaluate(async ({ id, tabs }) => {
    const all = (await chrome.storage.local.get('tabs.work'))['tabs.work'] || {};
    all[id] = { tabs, active: 0, ts: Date.now() };
    await chrome.storage.local.set({ 'tabs.work': all });
  }, { id: PROD_ID, tabs: tools.map((tool) => ({ tool, title: '', state: null })) });
  const second = await context.newPage();
  watch(second, 'workspace-2');
  try {
    await second.goto(extUrl(`workspace/workspace.html?host=${PRODUCTION}&tool=record&recordId=${RECORD}`));
    await second.locator('.tool[data-tool="record"]:visible').getByText('Account Name').waitFor({ timeout: 15000 });
    const titles = await second.locator('#work-tabs .work-tab-title').allTextContents();
    assert(titles.length === 12, `still 12 tabs: ${titles}`);
    assert(await second.locator('#work-tabs .work-tab.active, #work-tabs .work-tab[aria-selected="true"]').filter({ hasText: /Record/ }).count() === 1, `record tab kept and shown: ${titles}`);

    await second.locator('.sidebar .nav-item', { hasText: 'Settings & Data' }).first().click();
    const settingsTool = second.locator('.tool[data-tool="settings"]:visible');
    await settingsTool.locator('label.check', { hasText: 'Reopen my tabs' }).locator('input').uncheck({ force: true });
    await settingsTool.getByRole('button', { name: 'Save settings' }).click();
    await second.locator('.toast', { hasText: 'Settings saved' }).first().waitFor({ timeout: 5000 });
    await second.locator('.sidebar .nav-item', { hasText: 'SOQL Editor' }).first().click();
    const input = second.locator('.tool[data-tool="soql"]:visible textarea[aria-label="SOQL query"]');
    await input.fill('SELECT Id FROM Contact');
    await second.waitForTimeout(700);
    await second.close();
    const stored = await page.evaluate(() => chrome.storage.local.get(['tabs.soql', 'tabs.work']));
    assert(!stored['tabs.soql']?.[PROD_ID], `SOQL tabs not saved after switching off: ${JSON.stringify(stored['tabs.soql'])}`);
    assert(!stored['tabs.work']?.[PROD_ID], 'work tabs not saved after switching off');
  } finally {
    if (!second.isClosed()) await second.close();
    await page.evaluate(async () => {
      const settings = (await chrome.storage.local.get('settings')).settings || {};
      await chrome.storage.local.set({ settings: { ...settings, rememberQueryTabs: true } });
    });
  }
});

await step('Review fixes: Delete/Download shown follow the log filter; a failed query drops the previous rows', async () => {
  await nav(page, 'Debug Logs');
  const logs = page.locator('.tool[data-tool="debug-logs"]:visible');
  await logs.locator('.data-table tbody tr').first().waitFor({ timeout: 10000 });
  const filter = logs.locator('input[placeholder="Filter logs…"]');
  await filter.fill('no-such-log-xyz');
  const deleteBtn = logs.getByRole('button', { name: /^Delete \d+ shown$/ });
  await logs.getByRole('button', { name: 'Delete 0 shown' }).waitFor({ timeout: 5000 });
  assert(await deleteBtn.isDisabled(), 'nothing shown: delete is off');
  assert(await logs.getByRole('button', { name: 'Download 0 shown' }).isDisabled(), 'nothing shown: download is off');
  await filter.fill('');
  await logs.getByRole('button', { name: /^Delete [1-9]\d* shown$/ }).waitFor({ timeout: 5000 });

  await nav(page, 'SOQL Editor');
  const pane = page.locator('.tool[data-tool="soql"] .query-pane:visible');
  const input = pane.locator('textarea[aria-label="SOQL query"]');
  await input.fill('SELECT Id, Name FROM Account');
  await pane.getByTitle('Run query (Ctrl+Enter)').click();
  await pane.getByText('2500 records total').waitFor({ timeout: 15000 });
  faults.push({ host: SANDBOX, match: /FROM Nope__c/, status: 400, body: [{ errorCode: 'INVALID_TYPE', message: "sObject type 'Nope__c' is not supported." }] });
  await input.fill('SELECT Id FROM Nope__c');
  await pane.getByTitle('Run query (Ctrl+Enter)').click();
  await pane.getByText(/Nope__c' is not supported/).waitFor({ timeout: 10000 });
  assert(await pane.locator('.results-bar').isHidden(), 'copy / download bar hidden after a failed query');
  await pane.locator('.results-filter').fill('Acme', { force: true }).catch(() => {});
  await page.waitForTimeout(300);
  assert(await pane.locator('.data-table').count() === 0, 'the old table does not come back');
  assert(await pane.getByText(/Nope__c' is not supported/).count() === 1, 'error stays');
});

await step('Speed: a big JSON paste stays plain while typing (no freeze), colors come back for normal sizes; long numbers exact', async () => {
  await nav(page, 'JSON Formatter');
  const json = page.locator('.tool[data-tool="json"]:visible');
  const editor = json.locator('.code-editor').first();
  const input = editor.locator('.editor-input');
  // 400 KB: above the plain limit. Real key presses (setting the whole value re-lays out all text and is not typing).
  const big = JSON.stringify({ records: Array.from({ length: 2400 }, (_, i) => ({ Id: `001${i}`, Name: `Acc ${i}`, nested: { a: i, b: [1, 2, 3] } })) }, null, 2);
  await input.evaluate((el, text) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }, big);
  assert(await editor.evaluate((el) => el.classList.contains('plain')), 'very big text is shown plain');
  assert(await editor.locator('.editor-highlight').evaluate((el) => el.textContent === ''), 'no color layer for very big text');
  await input.click();
  await page.keyboard.press('Control+End');
  const started = Date.now();
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('x');
  await input.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0))));
  const keyMs = (Date.now() - started) / 5;
  assert(keyMs < 400, `typing in ${Math.round(big.length / 1000)} KB stays fast: ${Math.round(keyMs)} ms per key`);
  // 50 KB: plain while typing, colors back after a short pause.
  const medium = big.slice(0, 50000);
  await input.evaluate((el, text) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }, medium);
  assert(await editor.evaluate((el) => el.classList.contains('plain')), 'medium text plain right after typing');
  await page.waitForTimeout(600);
  assert(!(await editor.evaluate((el) => el.classList.contains('plain'))), 'medium text colored after a pause');
  await input.fill('{"x": 12345678901234567890}');
  await json.getByRole('button', { name: 'Format', exact: true }).click();
  await page.waitForTimeout(400);
  assert(!(await editor.evaluate((el) => el.classList.contains('plain'))), 'normal text is colored again');
  const output = json.locator('.code-editor').nth(1).locator('.editor-input');
  assert((await output.inputValue()).includes('12345678901234567890'), 'long number kept exactly');
  await input.fill('');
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
