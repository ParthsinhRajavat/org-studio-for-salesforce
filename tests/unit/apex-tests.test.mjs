import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  stripApexNoise, isTestClass, findTestMethods, buildRunBody, coveragePercent, coverageLevel, coverageLines, runProgress, summarizeResults
} from '../../extension/lib/apex-tests.js';
import {
  parseApiName, parseFieldReference, isCustomName, idList, dependencyQuery, dependencyRows, countByType, pickByNamespace, quote
} from '../../extension/lib/dependencies.js';

const TEST_CLASS = `/**
 * Not a test: @isTest in a comment above
 */
@IsTest(SeeAllData=false)
private class InvoiceServiceTest {
  @TestSetup static void makeData() {}
  @isTest static void sendsInvoice() { String url = 'https://x.com // not a comment'; }
  @IsTest
  private static void failsWithoutAccount() {}
  static testMethod void legacyStyle() {}
  private static void helper() {} // @isTest here does not count
  // @isTest static void commentedOut() {}
}`;

test('test classes: @isTest before class only, comments and strings ignored', () => {
  assert.equal(isTestClass(TEST_CLASS), true);
  assert.equal(isTestClass('public class InvoiceService {\n  // @isTest\n  String s = \'@isTest\';\n}'), false);
  assert.equal(isTestClass('/* @isTest */ public class Plain {}'), false);
  assert.equal(isTestClass(''), false);
  assert.equal(isTestClass(null), false);
});

test('test methods: annotated and testMethod, not setup, helpers or commented ones', () => {
  assert.deepEqual(findTestMethods(TEST_CLASS), ['sendsInvoice', 'failsWithoutAccount', 'legacyStyle']);
  assert.deepEqual(findTestMethods('@isTest private class Empty { static void helper() {} }'), []);
});

test('noise strip keeps line count and turns strings into empty quotes', () => {
  const source = "a /* x\ny */ b\n'it\\'s // here' c // gone";
  const stripped = stripApexNoise(source);
  assert.equal(stripped.split('\n').length, source.split('\n').length);
  assert.ok(!stripped.includes('gone') && !stripped.includes('here') && stripped.includes(" c "));
});

test('run body: whole classes as classids, method subsets as tests', () => {
  assert.deepEqual(buildRunBody([{ classId: '01pA', methods: null }, { classId: '01pB', methods: null }]), { classids: '01pA,01pB' });
  assert.deepEqual(buildRunBody([{ classId: '01pA', methods: ['one'] }, { classId: '01pB', methods: null }]),
    { tests: [{ classId: '01pA', testMethods: ['one'] }, { classId: '01pB' }] });
  assert.throws(() => buildRunBody([]), /at least one/);
  assert.throws(() => buildRunBody(null), /at least one/);
});

test('coverage math: percent rounded down, levels, clean line lists', () => {
  assert.equal(coveragePercent(9, 1), 90);
  assert.equal(coveragePercent(2, 1), 66.6);
  assert.equal(coveragePercent(0, 0), null);
  assert.equal(coverageLevel(74.9), 'low');
  assert.equal(coverageLevel(75), 'ok');
  assert.equal(coverageLevel(90), 'good');
  assert.equal(coverageLevel(null), 'none');
  assert.deepEqual(coverageLines({ coveredLines: [3, 1, 3, '2', -1, 'x'], uncoveredLines: [5] }), { covered: [1, 2, 3], uncovered: [5] });
  assert.deepEqual(coverageLines(null), { covered: [], uncovered: [] });
});

test('run progress and result summary', () => {
  assert.deepEqual(runProgress([{ Status: 'Completed' }, { Status: 'Processing' }]), { total: 2, done: 1, finished: false });
  assert.deepEqual(runProgress([{ Status: 'Completed' }, { Status: 'Failed' }, { Status: 'Aborted' }]), { total: 3, done: 3, finished: true });
  assert.equal(runProgress([]).finished, false);
  assert.deepEqual(summarizeResults([{ Outcome: 'Pass', RunTime: 10 }, { Outcome: 'Fail', RunTime: 5 }, { Outcome: 'CompileFail' }, { Outcome: 'Skip' }]),
    { total: 4, pass: 1, fail: 2, other: 1, timeMs: 15 });
});

test('dependencies: API names, field references, custom check', () => {
  assert.deepEqual(parseApiName('ns__Invoice_Status__c'), { namespace: 'ns', developerName: 'Invoice_Status', suffix: 'c' });
  assert.deepEqual(parseApiName('Invoice__c'), { namespace: null, developerName: 'Invoice', suffix: 'c' });
  assert.deepEqual(parseApiName('Setting__mdt'), { namespace: null, developerName: 'Setting', suffix: 'mdt' });
  assert.deepEqual(parseApiName('Industry'), { namespace: null, developerName: 'Industry', suffix: '' });
  assert.deepEqual(parseFieldReference(' Account.Invoice_Status__c '), { object: 'Account', field: 'Invoice_Status__c' });
  assert.equal(parseFieldReference('Invoice_Status__c'), null);
  assert.equal(parseFieldReference("Account.X__c' OR Id != null"), null);
  assert.equal(isCustomName('Account'), false);
  assert.equal(isCustomName('Invoice__c'), true);
});

test('dependencies: queries take only valid Ids and escape names', () => {
  assert.equal(idList(['01p000000000001AAA', '01p000000000001AAA', "x' OR Id != null"]), "'01p000000000001AAA'");
  assert.throws(() => idList(['bad']), /No valid Ids/);
  assert.equal(quote("O'Brien"), "'O\\'Brien'");
  assert.match(dependencyQuery(['01p000000000001AAA'], 'usedBy'), /WHERE RefMetadataComponentId IN \('01p000000000001AAA'\) LIMIT 2000$/);
  assert.match(dependencyQuery(['01p000000000001AAA'], 'uses'), /SELECT RefMetadataComponentId.* WHERE MetadataComponentId IN/);
});

test('dependencies: rows deduplicated, self left out, sorted, counted; namespace pick', () => {
  const records = [
    { MetadataComponentId: '01q000000000001AAA', MetadataComponentName: 'CaseTrigger', MetadataComponentType: 'ApexTrigger' },
    { MetadataComponentId: '01p000000000002AAA', MetadataComponentName: 'CaseHandler', MetadataComponentType: 'ApexClass' },
    { MetadataComponentId: '01p000000000002AAA', MetadataComponentName: 'CaseHandler', MetadataComponentType: 'ApexClass' },
    { MetadataComponentId: '301000000000001AAA', MetadataComponentName: 'Old version', MetadataComponentType: 'Flow' }
  ];
  const rows = dependencyRows(records, 'usedBy', ['301000000000001AAA']);
  assert.deepEqual(rows.map((row) => row.name), ['CaseHandler', 'CaseTrigger']);
  assert.deepEqual(countByType([...rows, { type: 'ApexClass' }]), [['ApexClass', 2], ['ApexTrigger', 1]]);
  const found = [{ Id: 'a', NamespacePrefix: 'pkg' }, { Id: 'b', NamespacePrefix: null }];
  assert.deepEqual(pickByNamespace(found, null).map((r) => r.Id), ['b']);
  assert.deepEqual(pickByNamespace(found, 'PKG').map((r) => r.Id), ['a']);
  assert.deepEqual(pickByNamespace([{ Id: 'a', NamespacePrefix: 'pkg' }], null).map((r) => r.Id), ['a']);
});

import { sanitizeQueryTabs, sanitizeQueryTabStore, sanitizeSettings, MAX_QUERY_TAB_ORGS } from '../../extension/lib/storage.js';

test('remembered query tabs: text and switches only, bad input dropped, active kept in range', () => {
  assert.deepEqual(sanitizeQueryTabs({ tabs: [{ query: 'SELECT Id FROM Case', tooling: 1, all: true, records: [{ Id: 'x' }] }], active: 5, ts: 7 }),
    { tabs: [{ query: 'SELECT Id FROM Case', tooling: false, all: true }], active: 0, ts: 7 });
  assert.equal(sanitizeQueryTabs({ tabs: [] }), null);
  assert.equal(sanitizeQueryTabs({ tabs: [{ query: 42 }] }), null);
  assert.equal(sanitizeQueryTabs('nope'), null);
  assert.equal(sanitizeQueryTabs({ tabs: Array.from({ length: 30 }, () => ({ query: 'q' })) }).tabs.length, 20);
  assert.equal(sanitizeQueryTabs({ tabs: [{ query: 'x'.repeat(100001) }] }), null);
});

test('remembered query tabs store: valid Org Ids only, newest orgs kept', () => {
  const store = sanitizeQueryTabStore({
    '00D000000000001': { tabs: [{ query: 'a' }], ts: 1 },
    '00D000000000002AAA': { tabs: [{ query: 'b' }], ts: 2 },
    'evil': { tabs: [{ query: 'c' }], ts: 3 },
    '__proto__': { tabs: [{ query: 'd' }], ts: 4 }
  });
  assert.deepEqual(Object.keys(store), ['00D000000000002AAA', '00D000000000001']);
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`00D0000000000${String(i).padStart(2, '0')}`, { tabs: [{ query: 'q' }], ts: i }]));
  const kept = sanitizeQueryTabStore(many);
  assert.equal(Object.keys(kept).length, MAX_QUERY_TAB_ORGS);
  assert.ok(kept['00D000000000039'] && !kept['00D000000000000'], 'oldest orgs dropped');
  assert.deepEqual(sanitizeQueryTabStore(null), {});
  assert.equal(sanitizeSettings({}).rememberQueryTabs, true);
  assert.equal(sanitizeSettings({ rememberQueryTabs: 0 }).rememberQueryTabs, false);
});

import { reorderTarget, moveItem } from '../../extension/lib/dom.js';

test('drag to reorder: drop position and move', () => {
  assert.equal(reorderTarget(0, 2), 1, 'drop after the next tab');
  assert.equal(reorderTarget(2, 0), 0, 'drop before the first tab');
  assert.equal(reorderTarget(1, 1), 1, 'drop on its own place: no change');
  assert.equal(reorderTarget(1, 2), 1, 'drop just after itself: no change');
  assert.deepEqual(moveItem(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  assert.deepEqual(moveItem(['a', 'b'], 0, 5), ['a', 'b'], 'out of range ignored');
});

import { sanitizeWorkTabs, sanitizeWorkTabStore } from '../../extension/lib/storage.js';

test('remembered work tabs: tool ids, names and small typed state only; secret headers dropped', () => {
  const clean = sanitizeWorkTabs({
    tabs: [
      { tool: 'soql', title: 'SOQL (2)', state: null },
      { tool: 'rest', title: 'REST Explorer', state: { method: 'GET', path: '/services/data/', headers: 'X-A: 1\nAuthorization: Bearer abc\nCookie: sid=1', body: '', nested: { no: 1 }, records: [1] } },
      { tool: 'Bad Tool!', state: { code: 'x' } },
      { tool: 'anonymous-apex', title: 'x'.repeat(500), state: { code: 'y'.repeat(100001) } }
    ],
    active: 9
  });
  assert.deepEqual(clean.tabs.map((tab) => tab.tool), ['soql', 'rest', 'anonymous-apex']);
  assert.deepEqual(clean.tabs[1].state, { method: 'GET', path: '/services/data/', headers: 'X-A: 1', body: '' });
  assert.equal(clean.tabs[2].state, null, 'too large text is not remembered');
  assert.equal(clean.tabs[2].title, '', 'overlong name dropped');
  assert.equal(clean.active, 0);
  assert.equal(sanitizeWorkTabs({ tabs: Array.from({ length: 20 }, () => ({ tool: 'json' })) }).tabs.length, 12);
  assert.equal(sanitizeWorkTabs({ tabs: [] }), null);
  assert.deepEqual(Object.keys(sanitizeWorkTabStore({ '00D000000000001': { tabs: [{ tool: 'rest' }] }, nope: { tabs: [{ tool: 'rest' }] } })), ['00D000000000001']);
});

test('findTestMethods: @isTest next to other annotations, in any order; @TestSetup is not a test', () => {
  const source = `@isTest
private class X {
  @isTest
  @SuppressWarnings('PMD.ApexUnitTestClassShouldHaveAsserts')
  static void a() {}
  @SuppressWarnings('PMD') @IsTest(SeeAllData=false) static void b() {}
  @TestSetup static void setup() {}
  static testMethod void c() {}
  @Future static void notATest() {}
}`;
  assert.deepEqual(findTestMethods(source), ['a', 'b', 'c']);
});
