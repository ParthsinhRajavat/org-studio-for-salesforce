import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseSalesforceHost, isApiHost, isSalesforceHost, to18, isValidId, extractRecordId,
  orgIdFromSessionValue, isProductionKind
} from '../../extension/lib/salesforce-hosts.js';
import { tokenizeSoql, formatSoql, minifySoql, escapeSoqlString, escapeSoqlLike, mainObjectOf, isSafeApiName } from '../../extension/lib/soql.js';
import { highlightSoql, highlightApex, highlightJson, highlightXml, escapeHtml } from '../../extension/lib/highlight.js';
import { parseJson, formatJson, minifyJson, sortKeysDeep, tryParseJson, isLossyNumber } from '../../extension/lib/json-tools.js';
import { flattenRecord, collectColumns, toCsv, toTsv, rowMatches, cellText, stripAttributes } from '../../extension/lib/records.js';
import { describeMetadataBody, listMetadataBody, readMetadataBody, folderTypeFor } from '../../extension/lib/metadata-soap.js';
import { sanitizeSettings, sanitizeImport, DEFAULT_SETTINGS } from '../../extension/lib/storage.js';
import { classifyOrg, pickApiVersion } from '../../extension/lib/org.js';

test('host parsing: production, sandbox, scratch, developer, trailhead', () => {
  assert.deepEqual(parseSalesforceHost('acme.my.salesforce.com'), { myDomain: 'acme', kind: 'Production', apiHost: 'acme.my.salesforce.com' });
  assert.deepEqual(parseSalesforceHost('acme--dev.sandbox.lightning.force.com'), { myDomain: 'acme--dev', kind: 'Sandbox', apiHost: 'acme--dev.sandbox.my.salesforce.com' });
  assert.equal(parseSalesforceHost('fun-1234.scratch.lightning.force.com').kind, 'Scratch');
  assert.equal(parseSalesforceHost('me-dev-ed.develop.my.salesforce.com').kind, 'Developer Edition');
  assert.equal(parseSalesforceHost('old-dev-ed.my.salesforce.com').kind, 'Developer Edition');
  assert.equal(parseSalesforceHost('play.trailblaze.lightning.force.com').kind, 'Trailhead Playground');
  assert.equal(parseSalesforceHost('acme.my.salesforce-setup.com').apiHost, 'acme.my.salesforce.com');
  assert.equal(parseSalesforceHost('acme--dev--c.sandbox.vf.force.com').apiHost, 'acme--dev.sandbox.my.salesforce.com');
  assert.equal(parseSalesforceHost('my-co--c.vf.force.com').myDomain, 'my-co');
  assert.equal(parseSalesforceHost('example.com'), null);
});

test('API host allowlist', () => {
  assert.ok(isApiHost('acme.my.salesforce.com'));
  assert.ok(isApiHost('na123.salesforce.com'));
  assert.ok(!isApiHost('acme.lightning.force.com'));
  assert.ok(!isApiHost('login.salesforce.com'));
  assert.ok(!isApiHost('acme.my.salesforce-setup.com'));
  assert.ok(!isApiHost('evil.com'));
  assert.ok(!isApiHost('salesforce.com.evil.com'));
  assert.ok(!isApiHost('acme.my.salesforce.com/path'));
  assert.ok(isSalesforceHost('acme.lightning.force.com'));
  assert.ok(!isSalesforceHost('notsalesforce.com'));
});

test('record Ids', () => {
  assert.equal(to18('001000000000001'), '001000000000001AAA');
  assert.equal(to18('0015g00000ABCde'), '0015g00000ABCdeAAH');
  assert.ok(isValidId('001000000000001AAA'));
  assert.ok(isValidId('001000000000001'));
  assert.ok(!isValidId('001000000000001ZZZ'));
  assert.ok(!isValidId('abc'));
  assert.equal(extractRecordId('https://acme.lightning.force.com/lightning/r/Account/001000000000001AAA/view'), '001000000000001AAA');
  assert.equal(extractRecordId('https://acme.lightning.force.com/lightning/r/001000000000001AAA/view'), '001000000000001AAA');
  assert.equal(extractRecordId('https://acme.my.salesforce.com/001000000000001'), '001000000000001');
  assert.equal(extractRecordId('https://acme.lightning.force.com/lightning/o/Account/list'), null);
  assert.equal(extractRecordId('https://example.com/001000000000001'), null);
});

test('org id from session value, production kinds', () => {
  assert.equal(orgIdFromSessionValue('00D000000000001!AQ4AQabc'), '00D000000000001');
  assert.equal(orgIdFromSessionValue('garbage'), null);
  assert.ok(isProductionKind('Production'));
  assert.ok(isProductionKind('Unknown'));
  assert.ok(!isProductionKind('Developer Edition'));
  assert.ok(!isProductionKind('Trailhead Playground'));
  assert.ok(!isProductionKind('Trial'));
  assert.ok(!isProductionKind('Sandbox'));
  assert.ok(!isProductionKind('Scratch'));
});

test('SOQL tokenizer keeps literals and binds', () => {
  const types = tokenizeSoql("SELECT Id FROM Case WHERE CreatedDate = LAST_N_DAYS:30 AND Name = 'O\\'Brien' AND Id IN :ids")
    .filter((t) => t.type !== 'ws').map((t) => `${t.type}:${t.value}`);
  assert.ok(types.includes('word:LAST_N_DAYS:30'));
  assert.ok(types.includes("string:'O\\'Brien'"));
  assert.ok(types.includes('bind::ids'));
});

test('SOQL formatter: clauses, sub-queries, conditions', () => {
  const formatted = formatSoql("select id, name, industry, type, owner.name, (select id, email from contacts where email != null) from account where name like 'a%' and industry != null order by name limit 10");
  assert.equal(formatted, [
    'SELECT',
    '  Id,',
    '  Name,',
    '  Industry,',
    '  Type,',
    '  Owner.Name,',
    '  (',
    '    SELECT Id, Email',
    '    FROM Contacts',
    '    WHERE Email != NULL',
    '  )',
    'FROM Account',
    'WHERE',
    "  Name LIKE 'a%'",
    '  AND Industry != NULL',
    'ORDER BY Name',
    'LIMIT 10'
  ].join('\n').replace(/Id,\n  Name,\n  Industry,\n  Type,\n  Owner.Name,/, 'id,\n  name,\n  industry,\n  type,\n  owner.name,')
    .replace('SELECT Id, Email', 'SELECT id, email').replace('FROM Contacts', 'FROM contacts')
    .replace('WHERE Email', 'WHERE email').replace('FROM Account', 'FROM account')
    .replace("  Name LIKE", "  name LIKE").replace('AND Industry', 'AND industry').replace('ORDER BY Name', 'ORDER BY name'));
});

test('SOQL formatter keeps short queries on one line per clause and is idempotent', () => {
  const once = formatSoql('SELECT Id, Name FROM Account WHERE Id IN (SELECT AccountId FROM Contact) LIMIT 5');
  assert.equal(formatSoql(once), once);
  assert.match(once, /^SELECT Id, Name\nFROM Account\nWHERE Id IN \(\n/);
  assert.equal(minifySoql(once), 'SELECT Id, Name FROM Account WHERE Id IN (SELECT AccountId FROM Contact) LIMIT 5');
});

test('SOQL formatter handles TYPEOF, GROUP BY and functions', () => {
  const formatted = formatSoql('SELECT TYPEOF What WHEN Account THEN Id, Name ELSE Id END, COUNT(Id) FROM Event GROUP BY ROLLUP(Type)');
  assert.match(formatted, /TYPEOF What WHEN Account THEN Id, Name ELSE Id END/);
  assert.match(formatted, /COUNT\(Id\)/);
  assert.match(formatted, /GROUP BY ROLLUP \(Type\)|GROUP BY ROLLUP\(Type\)/);
});

test('SOQL escaping and helpers', () => {
  assert.equal(escapeSoqlString("O'Brien\\x"), "O\\'Brien\\\\x");
  assert.equal(escapeSoqlLike('50%_off'), '50\\%\\_off');
  assert.equal(mainObjectOf('SELECT Id, (SELECT Id FROM Contacts) FROM Account'), 'Account');
  assert.ok(isSafeApiName('My_Object__c'));
  assert.ok(isSafeApiName('ns__Obj__c'));
  assert.ok(!isSafeApiName("Account' OR"));
  assert.ok(!isSafeApiName(''));
});

test('highlighters escape HTML (no injection)', () => {
  const payload = "<img src=x onerror=alert(1)>";
  for (const html of [highlightSoql(`SELECT Id FROM A WHERE Name = '${payload}'`), highlightApex(`String s = '${payload}'; // ${payload}`), highlightJson(`{"a": "${payload}"}`), highlightXml(`<a>${payload.replace(/</g, '&lt;')}</a>`)]) {
    assert.ok(!html.includes('<img'), html);
  }
  assert.equal(escapeHtml('<"&\'>'), '&lt;&quot;&amp;&#39;&gt;');
  assert.match(highlightSoql('SELECT Id FROM Account'), /tok-kw">SELECT/);
  assert.match(highlightApex('public class X {}'), /tok-kw">public/);
  assert.match(highlightJson('{"a": 1}'), /tok-key">&quot;a&quot;/);
});

test('JSON tools', () => {
  assert.deepEqual(parseJson('{"a":1}'), { ok: true, value: { a: 1 } });
  const bad = parseJson('{\n  "a": 1,\n}');
  assert.equal(bad.ok, false);
  assert.equal(bad.line, 3);
  assert.equal(formatJson('{"b":1,"a":[1,2]}', { indent: 2, sortKeys: true }).text, '{\n  "a": [\n    1,\n    2\n  ],\n  "b": 1\n}');
  assert.equal(minifyJson('{ "a" : [ 1 , 2 ] }').text, '{"a":[1,2]}');
  assert.deepEqual(Object.keys(sortKeysDeep({ z: 1, a: { y: 1, b: 2 } }).a), ['b', 'y']);
  assert.equal(parseJson('   ').ok, false);
});

test('records: flatten, columns, CSV with formula guard', () => {
  const record = {
    attributes: { type: 'Contact' },
    Id: '003000000000001AAA',
    Name: 'Ann',
    Account: { attributes: { type: 'Account' }, Name: 'Acme', Owner: { attributes: {}, Name: 'Bob' } },
    Cases: { totalSize: 2, done: true, records: [{ attributes: {}, Id: 'a' }, { attributes: {}, Id: 'b' }] },
    MailingAddress: { city: 'Paris' },
    Note: null
  };
  const flat = flattenRecord(record);
  assert.equal(flat['Account.Name'], 'Acme');
  assert.equal(flat['Account.Owner.Name'], 'Bob');
  assert.equal(cellText(flat.Cases), '[2 records]');
  assert.deepEqual(collectColumns([flat, { Extra: 1 }]).slice(-1), ['Extra']);
  const csv = toCsv([{ a: '=SUM(1)', b: 'x,y', c: -5, d: 'line\nbreak', e: '"q"' }]);
  assert.equal(csv, 'a,b,c,d,e\r\n\'=SUM(1),"x,y",-5,"line\nbreak","""q"""');
  assert.deepEqual(stripAttributes({ attributes: 1, a: [{ attributes: 2, b: 1 }] }), { a: [{ b: 1 }] });
});

test('metadata SOAP builders escape values', () => {
  assert.equal(describeMetadataBody('62.0'), '<met:describeMetadata><met:asOfVersion>62.0</met:asOfVersion></met:describeMetadata>');
  assert.match(listMetadataBody('62.0', 'Report', 'My<Folder>'), /<met:folder>My&lt;Folder&gt;<\/met:folder>/);
  assert.match(readMetadataBody('CustomObject', ['A&B']), /<met:fullNames>A&amp;B<\/met:fullNames>/);
  assert.equal(folderTypeFor('EmailTemplate'), 'EmailFolder');
  assert.equal(folderTypeFor('Report'), 'ReportFolder');
});

test('settings and import sanitizing', () => {
  assert.deepEqual(sanitizeSettings({}), { ...DEFAULT_SETTINGS });
  const settings = sanitizeSettings({ apiVersion: 'evil', pageSize: 99999, historyLimit: -4, theme: 'neon', saveHistory: 0 });
  assert.equal(settings.apiVersion, 'latest');
  assert.equal(settings.pageSize, 2000);
  assert.equal(settings.historyLimit, 0);
  assert.equal(settings.theme, 'system');
  assert.equal(settings.saveHistory, false);
  assert.throws(() => sanitizeImport({ hello: 1 }), /Not an Org Studio backup/);
  const clean = sanitizeImport({
    app: 'sf-dev-workspace',
    data: {
      settings: { pageSize: 25 },
      'history.soql': [{ query: 'SELECT Id FROM Account', tooling: 1 }, { query: 5 }],
      'saved.rest': [{ method: 'get', path: '/services/data/' }],
      sessionToken: 'should be dropped'
    }
  });
  assert.equal(clean.settings.pageSize, 25);
  assert.equal(clean['history.soql'].length, 1);
  assert.equal(clean['history.soql'][0].tooling, true);
  assert.equal(clean['saved.rest'][0].method, 'GET');
  assert.ok(!('sessionToken' in clean));
});

test('org classification and API version pick', () => {
  assert.equal(classifyOrg({ IsSandbox: true }, 'Sandbox'), 'Sandbox');
  assert.equal(classifyOrg({ IsSandbox: true, TrialExpirationDate: '2030-01-01' }, 'Production'), 'Scratch');
  assert.equal(classifyOrg({ IsSandbox: false, OrganizationType: 'Developer Edition' }, 'Production'), 'Developer Edition');
  assert.equal(classifyOrg({ IsSandbox: false, OrganizationType: 'Developer Edition' }, 'Trailhead Playground'), 'Trailhead Playground');
  assert.equal(classifyOrg({ IsSandbox: false, OrganizationType: 'Enterprise Edition' }, 'Production'), 'Production');
  assert.equal(classifyOrg(null, 'Sandbox'), 'Sandbox');
  const versions = [{ version: '60.0' }, { version: '62.0' }, { version: '61.0' }];
  assert.equal(pickApiVersion(versions, 'latest'), '62.0');
  assert.equal(pickApiVersion(versions, '61.0'), '61.0');
  assert.equal(pickApiVersion(versions, '99.0'), '62.0');
});

test('records: TSV for Excel and row filter', () => {
  const rows = [{ Id: '001', Name: 'Acme\tCorp', Formula: '=1+1', Amount: -5 }, { Id: '002', Name: 'Globex', Formula: null, Amount: 7 }];
  const tsv = toTsv(rows, ['Id', 'Name', 'Formula', 'Amount']).split('\n');
  assert.equal(tsv[0], 'Id\tName\tFormula\tAmount');
  assert.equal(tsv[1], "001\tAcme Corp\t'=1+1\t-5");
  assert.equal(tsv[2], '002\tGlobex\t\t7');
  assert.ok(rowMatches(rows[1], 'glob'));
  assert.ok(!rowMatches(rows[1], 'acme'));
  assert.ok(rowMatches(rows[0], ''));
});

test('sortKeysDeep keeps a "__proto__" key as data', () => {
  const sorted = sortKeysDeep(JSON.parse('{"b":2,"__proto__":{"a":1}}'));
  assert.deepEqual(Object.keys(sorted), ['__proto__', 'b']);
  assert.equal(JSON.stringify(sorted), '{"__proto__":{"a":1},"b":2}');
});

test('SOQL Format and Minify keep signed and decimal numbers in one piece', () => {
  const query = 'SELECT Id FROM Opportunity WHERE Amount > -5 AND Probability <= .5 AND Stage__c IN (-1, -2.5, +3) AND Score__c = -.5';
  assert.equal(minifySoql(query), query);
  assert.match(formatSoql(query), /Amount > -5\n\s+AND Probability <= \.5\n\s+AND Stage__c IN \(-1, -2\.5, \+3\)\n\s+AND Score__c = -\.5/);
  assert.equal(minifySoql("SELECT Id FROM A WHERE Name = 'a-1' AND D > 2026-01-01T00:00:00Z"), "SELECT Id FROM A WHERE Name = 'a-1' AND D > 2026-01-01T00:00:00Z");
  assert.deepEqual(tokenizeSoql('x > -5').filter((token) => token.type !== 'ws').map((token) => token.value), ['x', '>', '-5']);
});

test('JSON keeps long numbers exact (formatter text, API answers as strings)', () => {
  assert.equal(isLossyNumber('12345678901234567890'), true);
  assert.equal(isLossyNumber('123456789012345'), false);
  assert.equal(isLossyNumber('1e400'), true);
  assert.equal(minifyJson('{"x": 12345678901234567890, "y": 1.5}').text, '{"x":12345678901234567890,"y":1.5}');
  assert.match(formatJson('{"b": 0.1000000000000000055511151231257827, "a": 1}', { sortKeys: true }).text, /"a": 1,\n {2}"b": 0\.1000000000000000055511151231257827/);
  assert.deepEqual(tryParseJson('{"Big__c": 123456789012345678, "n": 5}'), { Big__c: '123456789012345678', n: 5 });
});

test('JSON nested too deeply: a clear message, no crash', () => {
  const deep = '['.repeat(8000) + ']'.repeat(8000);
  const result = formatJson(deep, { sortKeys: true });
  assert.equal(result.ok, false);
  assert.match(result.message, /nested too deeply/);
});

test('SOQL formatter never drops a comma or AND; a word after a comma is a field', () => {
  const squash = (text) => text.replace(/\s+/g, '').toUpperCase();
  for (const query of ['SELECT Id, Order.Status, Offset FROM OrderItem', 'SELECT Id, Name, FROM Account', 'SELECT Id FROM A WHERE X = 1 AND', 'SELECT a,,b FROM X']) {
    assert.equal(squash(formatSoql(query)), squash(query), query);
    assert.equal(squash(minifySoql(query)), squash(query), query);
  }
  assert.equal(formatSoql('SELECT Id, Order.Status, Offset FROM OrderItem'), 'SELECT Id, Order.Status, OFFSET\nFROM OrderItem');
});
