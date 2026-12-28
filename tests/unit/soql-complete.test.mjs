import test from 'node:test';
import assert from 'node:assert/strict';
import { soqlSuggestions, analyzeSoql } from '../../extension/lib/soql-complete.js';

const f = (name, type = 'string', extra = {}) => ({ name, label: name, type, referenceTo: [], relationshipName: null, picklistValues: [], ...extra });
const DESCRIBES = {
  Account: {
    name: 'Account',
    fields: [f('Id', 'id'), f('Name'), f('Segment__c', 'picklist', { picklistValues: [{ value: "Children's", label: "Children's", active: true }] }), f('Industry', 'picklist', { picklistValues: [{ value: 'Technology', label: 'Technology', active: true }, { value: 'Old', label: 'Old', active: false }] }),
      f('OwnerId', 'reference', { referenceTo: ['User'], relationshipName: 'Owner' }), f('IsActive__c', 'boolean'), f('CreatedDate', 'datetime')],
    childRelationships: [{ childSObject: 'Contact', relationshipName: 'Contacts' }]
  },
  User: { name: 'User', fields: [f('Id', 'id'), f('Name'), f('Email', 'email'), f('ManagerId', 'reference', { referenceTo: ['User'], relationshipName: 'Manager' })], childRelationships: [] },
  Contact: { name: 'Contact', fields: [f('Id', 'id'), f('Email', 'email'), f('LastName')], childRelationships: [] }
};
const deps = {
  describe: async (name) => { const d = Object.values(DESCRIBES).find((x) => x.name.toLowerCase() === name.toLowerCase()); if (!d) throw new Error('nf'); return d; },
  describeGlobal: async () => ({ sobjects: [{ name: 'Account', label: 'Account' }, { name: 'AccountHistory', label: 'Account History' }, { name: 'Contact', label: 'Contact' }, { name: 'bill__c', label: 'Payable Invoice', custom: true }] })
};
const at = (text) => { const caret = text.indexOf('|'); return [text.replace('|', ''), caret]; };
const labels = async (text) => { const [t, c] = at(text); return (await soqlSuggestions(t, c, deps)).items.map((i) => i.label); };

test('objects after FROM, ranked by prefix then label match', async () => {
  assert.deepEqual((await labels('SELECT Id FROM Acc|')).slice(0, 2), ['Account', 'AccountHistory']);
  assert.ok((await labels('SELECT Id FROM pay|')).includes('bill__c'), 'matches by label');
});

test('fields in SELECT with FROM after the caret', async () => {
  const items = await labels('SELECT Id, Na| FROM Account');
  assert.equal(items[0], 'Name');
  assert.deepEqual((await labels('SELECT | FROM Account')).slice(0, 2), ['Id', 'Name']);
});

test('relationship paths resolve through lookups', async () => {
  assert.ok((await labels('SELECT Owner.| FROM Account')).includes('Email'));
  assert.ok((await labels('SELECT Owner.Manager.Em| FROM Account')).includes('Email'));
  assert.ok((await labels('SELECT Own| FROM Account')).includes('Owner.'));
});

test('child sub-query fields and relationship names', async () => {
  assert.ok((await labels('SELECT Id, (SELECT La| FROM Contacts) FROM Account')).includes('LastName'));
  assert.deepEqual(await labels('SELECT Id, (SELECT Id FROM Con|) FROM Account'), ['Contacts']);
});

test('WHERE fields, picklist values, boolean and date literals', async () => {
  assert.equal((await labels('SELECT Id FROM Account WHERE Indu|'))[0], 'Industry');
  assert.deepEqual(await labels("SELECT Id FROM Account WHERE Industry = '|"), ['Technology']);
  assert.deepEqual(await labels("SELECT Id FROM Account WHERE Industry IN ('Technology', '|"), ['Technology']);
  assert.deepEqual(await labels('SELECT Id FROM Account WHERE IsActive__c = |'), ['FALSE', 'TRUE']);
  assert.ok((await labels('SELECT Id FROM Account WHERE CreatedDate > LAST|')).includes('LAST_N_DAYS:7'));
});

test('replace range covers the word around the caret and keywords appear', async () => {
  const [t, c] = at('SELECT Na|me FROM Account');
  const result = await soqlSuggestions(t, c, deps);
  assert.equal(t.slice(result.from, result.to), 'Name');
  assert.ok((await labels('SELECT Id FROM Account ORDER BY Name D|')).includes('DESC'));
  assert.equal(analyzeSoql('SELECT Id FROM Account WHERE ', 29).clause, 'WHERE');
});

test('unknown object gives no crash', async () => {
  assert.deepEqual(await labels('SELECT Na| FROM Nope__c'), ['NULLS FIRST', 'NULLS LAST'].filter(() => false));
});

test('picklist values with an apostrophe are escaped when inserted', async () => {
  const [text, caret] = at('SELECT Id FROM Account WHERE Segment__c = |');
  const item = (await soqlSuggestions(text, caret, deps)).items.find((entry) => entry.label === "Children's");
  assert.equal(item.insert, "'Children\\'s'");
});
