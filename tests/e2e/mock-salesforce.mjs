// Local mock of the Salesforce APIs used by the extension. Test data only; no real org.

export const ORGS = {
  'acme.my.salesforce.com': { orgId: '00D000000000001', sid: '00D000000000001!AQ.fakeProductionSession', name: 'Acme Corp', sandbox: false, type: 'Enterprise Edition' },
  'acme--uat.sandbox.my.salesforce.com': { orgId: '00D000000000002', sid: '00D000000000002!AQ.fakeSandboxSession', name: 'Acme UAT', sandbox: true, type: 'Enterprise Edition' }
};

const V = '62.0';
const BASE = `/services/data/v${V}`;
export const requestLog = [];
// Fault injection for tests: { host?, method?, match: RegExp on the decoded path+query, status, body, delayMs? }.
// An entry with only delayMs delays the normal answer once.
// The first matching entry answers instead of the normal mock (after the session check).
export const faults = [];

const ACCOUNT_IDS = Array.from({ length: 2500 }, (_, i) => `001${String(i + 1).padStart(12, '0')}`);
function id18(id15) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
  let suffix = '';
  for (let block = 0; block < 3; block++) {
    let flags = 0;
    for (let p = 0; p < 5; p++) {
      const ch = id15[block * 5 + p];
      if (ch >= 'A' && ch <= 'Z') flags += 1 << p;
    }
    suffix += chars[flags];
  }
  return id15 + suffix;
}
const account = (i) => ({
  attributes: { type: 'Account', url: `${BASE}/sobjects/Account/${id18(ACCOUNT_IDS[i])}` },
  Id: id18(ACCOUNT_IDS[i]),
  Name: i === 0 ? '<img src=x onerror=alert(1)> Injected Name' : `Account ${i + 1}`,
  CreatedDate: '2026-01-01T10:00:00.000+0000',
  Industry: i % 2 ? 'Technology' : null,
  Owner: { attributes: { type: 'User' }, Name: 'Ada Admin' },
  Contacts: i === 1 ? { totalSize: 2, done: true, records: [{ attributes: { type: 'Contact' }, Id: '003000000000001AAA', Email: 'a@example.com' }, { attributes: { type: 'Contact' }, Id: '003000000000002AAA', Email: 'b@example.com' }] } : null,
  // A long multi-line text value (like an API log field) to test one-line cells.
  Description: i === 2 ? `Account ID: ${id18(ACCOUNT_IDS[i])}\nRecent activity in the last 7 days (newest first):\n- December 25, 2026: Customer email received about the open invoice and the payment plan\nSECOND LINE MARKER: evaluate this account and recommend the next step.` : null
});

const field = (name, type, extra = {}) => ({
  name, label: extra.label || name, type, length: 255, precision: 18, scale: 2, nillable: true, createable: true,
  updateable: true, defaultedOnCreate: false, custom: name.endsWith('__c'), unique: false, externalId: false,
  calculated: false, nameField: false, referenceTo: [], relationshipName: null, picklistValues: [], sortable: true, filterable: true, ...extra
});

const describes = {
  Account: {
    name: 'Account', label: 'Account', labelPlural: 'Accounts', keyPrefix: '001', custom: false, createable: true, updateable: true,
    deletable: true, queryable: true, searchable: true, triggerable: true, feedEnabled: true, urls: { sobject: `${BASE}/sobjects/Account` },
    fields: [
      field('Id', 'id', { label: 'Account ID', nillable: false, createable: false, defaultedOnCreate: true }),
      field('Name', 'string', { label: 'Account Name', nillable: false, nameField: true }),
      field('Industry', 'picklist', {
        picklistValues: [
          { value: 'Technology', label: 'Technology', active: true, defaultValue: false },
          { value: 'Banking', label: 'Banking', active: true, defaultValue: true },
          { value: 'Old', label: 'Old', active: false, defaultValue: false }
        ]
      }),
      field('OwnerId', 'reference', { label: 'Owner ID', referenceTo: ['User'], relationshipName: 'Owner' }),
      field('AnnualRevenue', 'currency'),
      field('Score__c', 'double', { calculated: true, calculatedFormula: 'AnnualRevenue / 1000', label: 'Score' }),
      field('CreatedDate', 'datetime', { createable: false })
    ],
    childRelationships: [{ childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts', cascadeDelete: false }],
    recordTypeInfos: [
      { name: 'Customer', developerName: 'Customer', recordTypeId: '012000000000001AAA', active: true, available: true, defaultRecordTypeMapping: true, master: false },
      { name: 'Master', developerName: 'Master', recordTypeId: '012000000000000AAA', active: true, available: true, defaultRecordTypeMapping: false, master: true }
    ]
  },
  Contact: {
    name: 'Contact', label: 'Contact', labelPlural: 'Contacts', keyPrefix: '003', custom: false, queryable: true, createable: true, updateable: true, deletable: true,
    fields: [field('Id', 'id'), field('Name', 'string', { nameField: true }), field('Email', 'email')], childRelationships: [], recordTypeInfos: [], urls: {}
  },
  Organization: {
    name: 'Organization', label: 'Organization', labelPlural: 'Organizations', keyPrefix: '00D', custom: false, queryable: true,
    fields: [field('Id', 'id'), field('Name', 'string', { nameField: true }), field('OrganizationType', 'picklist'), field('IsSandbox', 'boolean'), field('Address', 'address')],
    childRelationships: [], recordTypeInfos: [], urls: {}
  },
  PermissionSet: {
    name: 'PermissionSet', label: 'Permission Set', labelPlural: 'Permission Sets', keyPrefix: '0PS', custom: false, queryable: true,
    fields: [field('Id', 'id'), field('Name', 'string'), field('PermissionsApiEnabled', 'boolean', { label: 'API Enabled' }), field('PermissionsModifyAllData', 'boolean', { label: 'Modify All Data' })],
    childRelationships: [], recordTypeInfos: [], urls: {}
  }
};

const orgRecord = (org) => ({ attributes: { type: 'Organization' }, Id: id18(org.orgId), Name: org.name, OrganizationType: org.type, IsSandbox: org.sandbox, InstanceName: 'CS42', TrialExpirationDate: null, NamespacePrefix: null });

function queryResult(records, { totalSize = records.length, done = true, next } = {}) {
  return { totalSize, done, ...(next ? { nextRecordsUrl: next } : {}), records };
}

// consoleUntil: a DEVELOPER_LOG trace flag as the Developer Console creates it (set by tests).
export const debugState = { traceUntil: null, consoleUntil: null, logs: [id18('07L000000000001')] };
const LOG_BODY = '62.0 APEX_CODE,FINEST;DB,INFO\n09:00:00.0 (100)|EXECUTION_STARTED\n09:00:00.0 (200)|CODE_UNIT_STARTED|[EXTERNAL]|execute_anonymous_apex\n09:00:00.0 (300)|SOQL_EXECUTE_BEGIN|[1]|Aggregations:0|SELECT Id FROM Account\n09:00:00.0 (400)|USER_DEBUG|[4]|DEBUG|Found 5 accounts\n09:00:00.0 (450)|USER_DEBUG|[5]|DEBUG|line one\nline two\n09:00:00.0 (500)|EXCEPTION_THROWN|[7]|System.NullPointerException: boom\n09:00:00.0 (600)|CODE_UNIT_FINISHED|execute_anonymous_apex\n';

// Apex test runs (set by runTestsAsynchronous): queue polls go Processing -> Completed.
export const testState = { runs: [], polls: 0 };
const TEST_CLASS_BODY = '@isTest\nprivate class InvoiceServiceTest {\n  @isTest static void sendsInvoice() {}\n  @isTest static void failsWithoutAccount() {}\n}';
const TEST_RESULTS = [
  { attributes: {}, Id: '07M000000000001AAA', ApexClassId: '01p000000000003AAA', ApexClass: { Name: 'InvoiceServiceTest' }, MethodName: 'sendsInvoice', Outcome: 'Pass', Message: null, StackTrace: null, RunTime: 40 },
  { attributes: {}, Id: '07M000000000002AAA', ApexClassId: '01p000000000003AAA', ApexClass: { Name: 'InvoiceServiceTest' }, MethodName: 'failsWithoutAccount', Outcome: 'Fail', Message: 'System.AssertException: Assertion Failed: Expected: 1, Actual: 0', StackTrace: 'Class.InvoiceServiceTest.failsWithoutAccount: line 4, column 1', RunTime: 25 }
];
// Salesforce dependency list (MetadataComponentDependency) for the mock components.
const DEPENDENCIES = [
  { from: ['01q000000000001AAA', 'CaseTrigger', 'ApexTrigger'], to: ['01p000000000001AAA', 'InvoiceService', 'ApexClass'] },
  { from: ['066000000000001AAA', 'InvoicePdf', 'ApexPage'], to: ['01p000000000001AAA', 'InvoiceService', 'ApexClass'] },
  { from: ['0Rb000000000001CAA', 'invoiceButton', 'LightningComponentBundle'], to: ['01p000000000001AAA', 'InvoiceService', 'ApexClass'] },
  { from: ['01p000000000001AAA', 'InvoiceService', 'ApexClass'], to: ['00N000000000001AAA', 'Score__c', 'CustomField'] },
  { from: ['03d000000000001AAA', 'Industry_Required', 'ValidationRule'], to: ['00N000000000001AAA', 'Score__c', 'CustomField'] }
];
function dependencyAnswer(q) {
  const ids = [...q.matchAll(/'(\w{15,18})'/g)].map((match) => match[1]);
  const uses = /WHERE MetadataComponentId/i.test(q);
  return queryResult(DEPENDENCIES.filter((dep) => ids.includes(uses ? dep.from[0] : dep.to[0])).map((dep) => ({
    attributes: {},
    MetadataComponentId: dep.from[0], MetadataComponentName: dep.from[1], MetadataComponentType: dep.from[2], MetadataComponentNamespace: null,
    RefMetadataComponentId: dep.to[0], RefMetadataComponentName: dep.to[1], RefMetadataComponentType: dep.to[2], RefMetadataComponentNamespace: null
  })));
}

function soqlResponse(soql, org, tooling) {
  const q = soql.replace(/\s+/g, ' ');
  if (/SELECT Id, Name, Body, LengthWithoutComments FROM ApexClass/i.test(q)) return queryResult([
    { attributes: {}, Id: '01p000000000001AAA', Name: 'InvoiceService', Body: 'public with sharing class InvoiceService {\n  // @isTest in a comment\n}', LengthWithoutComments: 50 },
    { attributes: {}, Id: '01p000000000003AAA', Name: 'InvoiceServiceTest', Body: TEST_CLASS_BODY, LengthWithoutComments: 80 },
    { attributes: {}, Id: '01p000000000004AAA', Name: 'TestDataFactory', Body: '@isTest\npublic class TestDataFactory {\n  public static Account account() { return new Account(); }\n}', LengthWithoutComments: 60 }]);
  if (/FROM ApexTestQueueItem/i.test(q)) {
    const run = testState.runs.find((entry) => q.includes(entry.jobId));
    if (!run) return queryResult([]);
    testState.polls++;
    return queryResult([{ attributes: {}, Id: '709000000000001AAA', ApexClassId: '01p000000000003AAA', ApexClass: { Name: 'InvoiceServiceTest' }, Status: testState.polls > 1 ? 'Completed' : 'Processing', ExtendedStatus: '(2/2)' }]);
  }
  if (/FROM ApexTestResult/i.test(q)) return queryResult(testState.runs.some((entry) => q.includes(entry.jobId)) && testState.polls > 1 ? TEST_RESULTS : []);
  if (/FROM ApexTestRunResult/i.test(q)) return queryResult(testState.runs.map((run) => ({ attributes: {}, Id: '05m000000000001AAA', AsyncApexJobId: run.jobId, Status: 'Completed', StartTime: '2026-12-25T09:00:00.000+0000', EndTime: '2026-12-25T09:01:00.000+0000', ClassesEnqueued: 1, MethodsEnqueued: 2, MethodsCompleted: 2, MethodsFailed: 1 })));
  if (tooling && /ApexOrgWideCoverage/i.test(q)) return queryResult([{ attributes: {}, PercentCovered: 78 }]);
  if (tooling && /SELECT Coverage FROM ApexCodeCoverageAggregate/i.test(q)) return queryResult([{ attributes: {}, Coverage: { coveredLines: [1, 3, 4], uncoveredLines: [2] } }]);
  if (tooling && /ApexClassOrTrigger\.Name.* FROM ApexCodeCoverageAggregate/i.test(q)) return queryResult([
    { attributes: {}, ApexClassOrTriggerId: '01p000000000001AAA', ApexClassOrTrigger: { Name: 'InvoiceService' }, NumLinesCovered: 3, NumLinesUncovered: 1 },
    { attributes: {}, ApexClassOrTriggerId: '01q000000000001AAA', ApexClassOrTrigger: { Name: 'CaseTrigger' }, NumLinesCovered: 1, NumLinesUncovered: 2 }]);
  if (tooling && /FROM ApexCodeCoverage WHERE/i.test(q)) return queryResult([{ attributes: {}, ApexTestClassId: '01p000000000003AAA', ApexTestClass: { Name: 'InvoiceServiceTest' }, TestMethodName: 'sendsInvoice', NumLinesCovered: 3, NumLinesUncovered: 1 }]);
  if (tooling && /FROM MetadataComponentDependency/i.test(q)) return dependencyAnswer(q);
  if (/FROM ApexClass WHERE Name = /i.test(q)) return queryResult(/'InvoiceService'/.test(q) ? [{ attributes: {}, Id: '01p000000000001AAA', Name: 'InvoiceService', NamespacePrefix: null }] : []);
  if (tooling && /FROM CustomField WHERE DeveloperName = 'Score' AND TableEnumOrId IN \('Account'\)/i.test(q)) return queryResult([{ attributes: {}, Id: '00N000000000001AAA', DeveloperName: 'Score', NamespacePrefix: null, TableEnumOrId: 'Account' }]);
  if (tooling && /FROM CustomField/i.test(q)) return queryResult([]);
  if (/FROM ApexLog/i.test(q)) return queryResult(debugState.logs.map((id, i) => ({ attributes: {}, Id: id, LogUser: { Name: 'Ada Admin' }, Operation: i === 0 && debugState.logs.length > 1 ? '/services/data/v62.0/tooling/executeAnonymous/' : 'Api', Request: 'Api', Status: 'Success', LogLength: 2048, StartTime: '2026-12-23T09:00:00.000+0000', DurationMilliseconds: 42, Application: 'Unknown' })).slice(0, /LIMIT 1\b/.test(q) ? 1 : 100));
  if (tooling && /FROM TraceFlag/i.test(q)) {
    const flags = [];
    if (debugState.traceUntil) flags.push({ attributes: {}, Id: '7tf000000000001AAA', LogType: 'USER_DEBUG', StartDate: '2026-01-01T00:00:00.000+0000', ExpirationDate: debugState.traceUntil, DebugLevelId: '7dl000000000001AAA', DebugLevel: { DeveloperName: 'SFDW_Debug' } });
    if (debugState.consoleUntil && /DEVELOPER_LOG/.test(q)) flags.push({ attributes: {}, Id: '7tf000000000002AAA', LogType: 'DEVELOPER_LOG', StartDate: null, ExpirationDate: debugState.consoleUntil, DebugLevelId: '7dl000000000002AAA', DebugLevel: { DeveloperName: 'SFDC_DevConsole' } });
    return queryResult(flags);
  }
  if (tooling && /FROM DebugLevel/i.test(q)) return queryResult([]);
  if (/FROM Organization/i.test(q)) return queryResult([orgRecord(org)]);
  if (/FROM Account WHERE Name LIKE/i.test(q)) return queryResult([account(5)].map((record) => ({ ...record, LastModifiedDate: '2026-02-01T00:00:00.000+0000' })));
  if (/FROM Account/i.test(q)) return queryResult(Array.from({ length: 2000 }, (_, i) => account(i)), { totalSize: 2500, done: false, next: `${BASE}/query/01gMOCK-2000` });
  if (/NamespacePrefix, Body FROM ApexClass/i.test(q)) return queryResult([
    { attributes: {}, Id: '01p000000000001AAA', Name: 'InvoiceService', NamespacePrefix: null, Body: 'public with sharing class InvoiceService {\n  // Sends invoices\n  public static void send(Id recordId) {\n    System.debug(\'User has clicked the button \' + recordId);\n  }\n}' },
    { attributes: {}, Id: '01p000000000002AAA', Name: 'CaseHandler', NamespacePrefix: null, Body: 'public class CaseHandler {\n  public static void run(List<Case> cases) {}\n}' }]);
  if (/NamespacePrefix, Body FROM ApexTrigger/i.test(q)) return queryResult([{ attributes: {}, Id: '01q000000000001AAA', Name: 'CaseTrigger', NamespacePrefix: null, Body: 'trigger CaseTrigger on Case (after insert) {\n  CaseHandler.run(Trigger.new);\n}' }]);
  if (/NamespacePrefix, Markup FROM ApexPage/i.test(q)) return queryResult([{ attributes: {}, Id: '066000000000001AAA', Name: 'InvoicePdf', NamespacePrefix: null, Markup: '<apex:page controller="InvoiceService">\n  <h1>Invoice</h1>\n</apex:page>' }]);
  if (/NamespacePrefix, Markup FROM ApexComponent/i.test(q)) return queryResult([]);
  if (/FROM ApexPage/i.test(q)) return queryResult([{ attributes: {}, Id: '066000000000001AAA', Name: 'InvoicePdf', NamespacePrefix: null, MasterLabel: 'InvoicePdf', ApiVersion: 62, LastModifiedDate: '2026-03-01T00:00:00.000+0000', LastModifiedBy: { Name: 'Ada Admin' } }]);
  if (/FROM ApexComponent/i.test(q)) return queryResult([]);
  if (/FROM StaticResource/i.test(q)) return queryResult([{ attributes: {}, Id: '081000000000001AAA', Name: 'invoiceStyles', NamespacePrefix: null, ContentType: 'text/css', BodyLength: 120, CacheControl: 'Public', LastModifiedDate: '2026-03-01T00:00:00.000+0000', LastModifiedBy: { Name: 'Ada Admin' } }]);
  if (tooling && /FROM LightningComponentBundle/i.test(q)) return queryResult([
    { attributes: {}, Id: '0Rb000000000001CAA', DeveloperName: 'invoiceButton', NamespacePrefix: null, MasterLabel: 'Invoice Button', ApiVersion: 62, Description: 'Sends invoices', LastModifiedDate: '2026-03-01T00:00:00.000+0000' },
    { attributes: {}, Id: '0Rb000000000002CAA', DeveloperName: 'pkgWidget', NamespacePrefix: 'pkg', MasterLabel: 'pkgWidget', ApiVersion: 62, LastModifiedDate: '2026-03-01T00:00:00.000+0000' }]);
  if (tooling && /FROM LightningComponentResource/i.test(q)) return queryResult([
    { attributes: {}, Id: '0Rd000000000001AAA', LightningComponentBundleId: '0Rb000000000001CAA', FilePath: 'lwc/invoiceButton/invoiceButton.js', Format: 'js', Source: "import { LightningElement } from 'lwc';\nexport default class InvoiceButton extends LightningElement {\n  handleClick() {\n    console.log('User has clicked the button');\n  }\n}" },
    { attributes: {}, Id: '0Rd000000000002AAA', LightningComponentBundleId: '0Rb000000000001CAA', FilePath: 'lwc/invoiceButton/invoiceButton.html', Format: 'html', Source: '<template>\n  <lightning-button label="Send" onclick={handleClick}></lightning-button>\n</template>' }]);
  if (tooling && /FROM AuraDefinitionBundle/i.test(q)) return queryResult([]);
  if (tooling && /FROM AuraDefinition\b/i.test(q)) return queryResult([]);
  if (/FROM ApexClass WHERE Id/i.test(q)) return queryResult([{ attributes: {}, Id: '01p000000000001AAA', Body: 'public with sharing class InvoiceService {\n  // Sends invoices\n  public static Integer total = 42;\n  List<Account> accounts = [SELECT Id FROM Account];\n}' }]);
  if (/SELECT Id, Name, Body FROM ApexClass/i.test(q)) return queryResult([{ attributes: {}, Id: '01p000000000001AAA', Name: 'InvoiceService', Body: 'public with sharing class InvoiceService {\n  // Sends invoices\n}' }]);
  if (/FROM ApexClass/i.test(q)) return queryResult([
    { attributes: {}, Id: '01p000000000001AAA', Name: 'InvoiceService', NamespacePrefix: null, ApiVersion: 62, Status: 'Active', IsValid: true, LengthWithoutComments: 120, LastModifiedDate: '2026-03-01T00:00:00.000+0000', LastModifiedBy: { Name: 'Ada Admin' } },
    { attributes: {}, Id: '01p000000000002AAA', Name: 'ManagedThing', NamespacePrefix: 'pkg', ApiVersion: 60, Status: 'Active', IsValid: true, LengthWithoutComments: 50, LastModifiedDate: '2026-03-01T00:00:00.000+0000', LastModifiedBy: { Name: 'Pkg' } }
  ]);
  if (/FROM ApexTrigger WHERE Id/i.test(q)) return queryResult([{ attributes: {}, Id: '01q000000000001AAA', Body: 'trigger CaseTrigger on Case (after insert) {\n  CaseHandler.run(Trigger.new);\n}' }]);
  if (/FROM ApexTrigger/i.test(q)) return queryResult([{ attributes: {}, Id: '01q000000000001AAA', Name: 'CaseTrigger', TableEnumOrId: 'Case', NamespacePrefix: null, ApiVersion: 62, Status: 'Active', IsValid: true, LengthWithoutComments: 60, UsageAfterInsert: true, UsageBeforeInsert: false, LastModifiedDate: '2026-03-01T00:00:00.000+0000', LastModifiedBy: { Name: 'Ada Admin' } }]);
  if (/FROM FlowDefinitionView/i.test(q)) return queryResult([{ attributes: {}, Id: '300000000000001AAA', DurableId: '300000000000001AAA', ApiName: 'Case_Router', Label: 'Case Router', ProcessType: 'AutoLaunchedFlow', TriggerType: 'RecordAfterSave', IsActive: true, ActiveVersionId: '301000000000002AAA', LatestVersionId: '301000000000002AAA', NamespacePrefix: null, Description: 'Routes cases', LastModifiedDate: '2026-03-01T00:00:00.000+0000' }]);
  if (/FROM PermissionSetAssignment/i.test(q)) return queryResult([{ attributes: {}, Id: '0Pa000000000001AAA', Assignee: { Name: 'Ada Admin', Username: 'ada@example.com', IsActive: true } }]);
  if (/FROM ObjectPermissions/i.test(q)) return queryResult([{ attributes: {}, SobjectType: 'Account', PermissionsRead: true, PermissionsCreate: true, PermissionsEdit: true, PermissionsDelete: false, PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false }]);
  if (/FROM FieldPermissions/i.test(q)) return queryResult([{ attributes: {}, Field: 'Account.Industry', PermissionsRead: true, PermissionsEdit: false }]);
  if (/SELECT PermissionsApiEnabled/i.test(q)) return queryResult([{ attributes: {}, PermissionsApiEnabled: true, PermissionsModifyAllData: false }]);
  if (/FROM PermissionSet/i.test(q)) return queryResult([
    { attributes: {}, Id: '0PS000000000001AAA', Name: 'X00e000000000001', Label: '00e000000000001', Type: 'Profile', IsOwnedByProfile: true, IsCustom: false, Profile: { Name: 'System Administrator' }, License: { Name: 'Salesforce' }, NamespacePrefix: null, Description: null, LastModifiedDate: '2026-03-01T00:00:00.000+0000' },
    { attributes: {}, Id: '0PS000000000002AAA', Name: 'Invoice_Access', Label: 'Invoice Access', Type: 'Regular', IsOwnedByProfile: false, IsCustom: true, Profile: null, License: null, NamespacePrefix: null, Description: 'Invoice app', LastModifiedDate: '2026-03-01T00:00:00.000+0000' }
  ]);
  if (/FROM User/i.test(q)) return queryResult([{ attributes: {}, Id: '005000000000001AAA', Name: 'Ada Admin', Username: 'ada@example.com', Email: 'ada@example.com', Profile: { Name: 'System Administrator' }, UserRole: null, LanguageLocaleKey: 'en_US', TimeZoneSidKey: 'Europe/Paris', UserType: 'Standard', LastLoginDate: '2026-12-01T09:00:00.000+0000' }]);
  if (tooling && /FROM ValidationRule WHERE Id/i.test(q)) return queryResult([{ attributes: {}, Id: '03d000000000001AAA', Metadata: { errorConditionFormula: 'ISBLANK(Industry)', active: true } }]);
  if (tooling && /FROM ValidationRule/i.test(q)) return queryResult([{ attributes: {}, Id: '03d000000000001AAA', ValidationName: 'Industry_Required', Active: true, Description: 'Need industry', ErrorDisplayField: 'Industry', ErrorMessage: 'Industry is required', NamespacePrefix: null, LastModifiedDate: '2026-03-01T00:00:00.000+0000', EntityDefinition: { QualifiedApiName: 'Account' } }]);
  if (tooling && /FROM Flow WHERE DefinitionId/i.test(q)) return queryResult([
    { attributes: {}, Id: '301000000000002AAA', VersionNumber: 2, Status: 'Active', ProcessType: 'AutoLaunchedFlow', MasterLabel: 'Case Router', Description: null, LastModifiedDate: '2026-03-01T00:00:00.000+0000' },
    { attributes: {}, Id: '301000000000001AAA', VersionNumber: 1, Status: 'Obsolete', ProcessType: 'AutoLaunchedFlow', MasterLabel: 'Case Router', Description: null, LastModifiedDate: '2026-02-01T00:00:00.000+0000' }
  ]);
  if (tooling && /FROM Flow WHERE Id/i.test(q)) return queryResult([{ attributes: {}, Id: '301000000000002AAA', Metadata: { label: 'Case Router', processType: 'AutoLaunchedFlow', status: 'Active', apiVersion: 62, start: { object: 'Case', triggerType: 'RecordAfterSave', recordTriggerType: 'Create' }, decisions: [{ name: 'Is_Urgent' }], recordUpdates: [{ name: 'Set_Owner' }] } }]);
  if (tooling && /ApexCodeCoverageAggregate/i.test(q)) return queryResult([{ attributes: {}, NumLinesCovered: 9, NumLinesUncovered: 1 }]);
  return null;
}

const SOAP_DESCRIBE = `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata"><soapenv:Body><describeMetadataResponse><result>
<metadataObjects><directoryName>objects</directoryName><inFolder>false</inFolder><metaFile>false</metaFile><suffix>object</suffix><xmlName>CustomObject</xmlName><childXmlNames>CustomField</childXmlNames><childXmlNames>ValidationRule</childXmlNames></metadataObjects>
<metadataObjects><directoryName>reports</directoryName><inFolder>true</inFolder><metaFile>false</metaFile><suffix>report</suffix><xmlName>Report</xmlName></metadataObjects>
<metadataObjects><directoryName>classes</directoryName><inFolder>false</inFolder><metaFile>true</metaFile><suffix>cls</suffix><xmlName>ApexClass</xmlName></metadataObjects>
</result></describeMetadataResponse></soapenv:Body></soapenv:Envelope>`;

const listResponse = (items) => `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata"><soapenv:Body><listMetadataResponse>${items.map((item) => `<result><createdByName>Ada Admin</createdByName><fileName>${item.file}</fileName><fullName>${item.name}</fullName><id>${item.id}</id><lastModifiedByName>Ada Admin</lastModifiedByName><lastModifiedDate>2026-03-01T00:00:00.000Z</lastModifiedDate><manageableState>unmanaged</manageableState><type>${item.type}</type></result>`).join('')}</listMetadataResponse></soapenv:Body></soapenv:Envelope>`;

const READ_RESPONSE = `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body><readMetadataResponse><result><records xsi:type="CustomObject"><fullName>Invoice__c</fullName><label>Invoice</label><pluralLabel>Invoices</pluralLabel><sharingModel>ReadWrite</sharingModel><fields><fullName>Amount__c</fullName><type>Currency</type></fields></records></result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;

function soap(body) {
  if (body.includes('<met:describeMetadata>')) return SOAP_DESCRIBE;
  if (body.includes('<met:listMetadata>')) {
    if (body.includes('<met:type>ReportFolder</met:type>')) return listResponse([{ name: 'Finance', file: 'reports/Finance', id: '00l000000000001AAA', type: 'ReportFolder' }]);
    if (body.includes('<met:type>Report</met:type>')) {
      // Answers per folder, like Salesforce: "unfiled$public" is never listed as a ReportFolder but holds reports.
      if (body.includes('<met:folder>unfiled$public</met:folder>')) return listResponse([{ name: 'unfiled$public/Pipeline_Unfiled', file: 'reports/unfiled$public/Pipeline_Unfiled.report', id: '00O000000000002AAA', type: 'Report' }]);
      return listResponse([{ name: 'Finance/Monthly_Invoices', file: 'reports/Finance/Monthly_Invoices.report', id: '00O000000000001AAA', type: 'Report' }]);
    }
    if (body.includes('<met:type>CustomObject</met:type>')) return listResponse([{ name: 'Invoice__c', file: 'objects/Invoice__c.object', id: '01I000000000001AAA', type: 'CustomObject' }, { name: 'Account', file: 'objects/Account.object', id: '', type: 'CustomObject' }]);
    return listResponse([]);
  }
  if (body.includes('<met:readMetadata>')) return READ_RESPONSE;
  return null;
}

// Returns { status, headers, body } for one request.
export function handle({ host, method, path, headers, body }) {
  const org = ORGS[host];
  const url = new URL(`https://${host}${path}`);
  requestLog.push({ host, method, path, auth: headers.authorization || '', cookie: headers.cookie || '' });
  const json = (status, data, extra = {}) => ({ status, headers: { 'content-type': 'application/json;charset=UTF-8', ...extra }, body: data === undefined ? '' : JSON.stringify(data) });
  if (!org) return json(404, [{ errorCode: 'NOT_FOUND', message: 'Unknown host' }]);

  if (url.pathname.startsWith('/services/Soap/m/')) {
    if (!body.includes(`<met:sessionId>${org.sid}</met:sessionId>`)) {
      return { status: 500, headers: { 'content-type': 'text/xml' }, body: '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><soapenv:Fault><faultcode>INVALID_SESSION_ID</faultcode><faultstring>INVALID_SESSION_ID: bad session</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>' };
    }
    const xml = soap(body);
    return xml ? { status: 200, headers: { 'content-type': 'text/xml;charset=UTF-8' }, body: xml } : { status: 500, headers: { 'content-type': 'text/xml' }, body: '<x/>' };
  }

  if (headers.authorization !== `Bearer ${org.sid}`) {
    return json(401, [{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired or invalid' }]);
  }
  const p = url.pathname.replace(/\/$/, '');
  const fault = faults.find((entry) => (!entry.host || entry.host === host) && (!entry.method || entry.method === method) && entry.match.test(decodeURIComponent(path)));
  // delayMs only: the normal answer, sent later (to test slow responses). With status: that answer instead.
  if (fault?.status) return { ...json(fault.status, fault.body), delayMs: fault.delayMs || 0 };
  if (fault?.delayMs) {
    faults.splice(faults.indexOf(fault), 1);
    const answer = handle({ host, method, path, headers, body });
    requestLog.pop(); // the nested call logged the same request again
    return { ...answer, delayMs: fault.delayMs };
  }

  // Used by the security test: the extension must not follow this redirect with the session.
  if (p === `${BASE}/redirect-test`) return { status: 302, headers: { location: 'https://evil.example.com/steal' }, body: '' };
  if (p === '/services/data') {
    return json(200, ['60.0', '61.0', '62.0'].map((version) => ({ label: version === '62.0' ? "Winter '25" : `Release ${version}`, url: `/services/data/v${version}`, version })));
  }
  if (p === '/services/oauth2/userinfo') {
    return json(200, { user_id: '005000000000001AAA', preferred_username: 'ada@example.com', name: 'Ada Admin', email: 'ada@example.com', locale: 'en_US', zoneinfo: 'Europe/Paris', organization_id: org.orgId });
  }
  if (p === BASE) {
    return json(200, { sobjects: `${BASE}/sobjects`, query: `${BASE}/query`, limits: `${BASE}/limits`, tooling: `${BASE}/tooling`, recent: `${BASE}/recent`, missing: `${BASE}/missing-resource` });
  }
  if (p === `${BASE}/limits`) {
    return json(200, {
      DailyApiRequests: { Max: 15000, Remaining: 1000, 'Salesforce CLI': { Max: 0, Remaining: 0 } },
      DataStorageMB: { Max: 1000, Remaining: 600 },
      DailyAsyncApexExecutions: { Max: 250000, Remaining: 250000 },
      SingleEmail: { Max: 5000, Remaining: 4999 }
    });
  }
  if (p === `${BASE}/sobjects` || p === `${BASE}/tooling/sobjects`) {
    return json(200, {
      encoding: 'UTF-8', maxBatchSize: 200,
      sobjects: Object.values(describes).map((d) => ({ name: d.name, label: d.label, keyPrefix: d.keyPrefix, custom: false, queryable: true, createable: true }))
        .concat([{ name: 'Invoice__c', label: 'Invoice', keyPrefix: 'a00', custom: true, queryable: true, createable: true }])
    });
  }
  const describeMatch = p.match(/^\/services\/data\/v62\.0\/(?:tooling\/)?sobjects\/(\w+)\/describe$/);
  if (describeMatch) {
    return describes[describeMatch[1]] ? json(200, describes[describeMatch[1]]) : json(404, [{ errorCode: 'NOT_FOUND', message: `The requested resource does not exist: ${describeMatch[1]}` }]);
  }
  const recordMatch = p.match(/^\/services\/data\/v62\.0\/sobjects\/Account\/(\w{15,18})$/);
  if (recordMatch) {
    if (method === 'GET') {
      const record = account(0);
      return json(200, { ...record, Id: recordMatch[1], OwnerId: '005000000000001AAA', AnnualRevenue: 1000000, Score__c: 1000, Owner: undefined, Contacts: undefined });
    }
    if (method === 'PATCH' || method === 'DELETE') return json(204, undefined);
  }
  if (method === 'POST' && p === `${BASE}/sobjects/Account`) {
    return json(201, { id: '001000000009999AAA', success: true, errors: [] });
  }
  if (p.startsWith(`${BASE}/ui-api/object-info/Account/picklist-values/`)) {
    return json(200, { picklistFieldValues: { Industry: { defaultValue: null, values: [{ value: 'Technology', label: 'Technology' }] } } });
  }
  if (p === `${BASE}/query/01gMOCK-2000`) {
    return json(200, queryResult(Array.from({ length: 500 }, (_, i) => account(2000 + i)), { totalSize: 2500 }));
  }
  if (p === `${BASE}/query` || p === `${BASE}/queryAll` || p === `${BASE}/tooling/query`) {
    const result = soqlResponse(url.searchParams.get('q') || '', org, p.includes('/tooling/'));
    return result ? json(200, result) : json(400, [{ errorCode: 'MALFORMED_QUERY', message: `Mock does not know this query: ${url.searchParams.get('q')}` }]);
  }
  if (p === `${BASE}/recent`) return json(200, []);
  if (/^\/services\/data\/v62\.0\/sobjects\/PermissionSet\/0PS\w+$/.test(p)) return json(200, { attributes: { type: 'PermissionSet' }, Id: p.split('/').pop(), PermissionsApiEnabled: true, PermissionsModifyAllData: false });
  if (/^\/services\/data\/v62\.0\/sobjects\/ApexLog\/\w+\/Body$/.test(p)) return { status: 200, headers: { 'content-type': 'text/plain' }, body: LOG_BODY };
  if (p === `${BASE}/tooling/executeAnonymous`) {
    const code = url.searchParams.get('anonymousBody') || '';
    debugState.logs.unshift(id18(`07L0000000000${String(debugState.logs.length + 1).padStart(2, '0')}`));
    if (code.includes('syntax error')) return json(200, { compiled: false, success: false, line: 3, column: 5, compileProblem: 'Unexpected token', exceptionMessage: null, exceptionStackTrace: null });
    return json(200, { compiled: true, success: true, line: -1, column: -1, compileProblem: null, exceptionMessage: null, exceptionStackTrace: null });
  }
  if (method === 'POST' && p === `${BASE}/tooling/runTestsAsynchronous`) {
    const jobId = id18(`7070000000000${String(testState.runs.length + 1).padStart(2, '0')}`);
    testState.runs.unshift({ jobId, body: JSON.parse(body || '{}') });
    testState.polls = 0;
    return json(200, jobId);
  }
  if (method === 'POST' && p === `${BASE}/tooling/sobjects/DebugLevel`) return json(201, { id: '7dl000000000001AAA', success: true, errors: [] });
  if (method === 'POST' && p === `${BASE}/tooling/sobjects/TraceFlag`) {
    debugState.traceUntil = JSON.parse(body || '{}').ExpirationDate;
    return json(201, { id: '7tf000000000001AAA', success: true, errors: [] });
  }
  if (method === 'PATCH' && p.startsWith(`${BASE}/tooling/sobjects/TraceFlag/`)) {
    debugState.traceUntil = JSON.parse(body || '{}').ExpirationDate;
    return json(204, undefined);
  }
  if (method === 'DELETE' && p === `${BASE}/composite/sobjects`) {
    const ids = (url.searchParams.get('ids') || '').split(',');
    debugState.logs = debugState.logs.filter((id) => !ids.includes(id));
    return json(200, ids.map((id) => ({ id, success: true, errors: [] })));
  }
  return json(404, [{ errorCode: 'NOT_FOUND', message: 'The requested resource does not exist' }]);
}
