import { test } from 'node:test';
import assert from 'node:assert/strict';

import { sanitizeAlias, orgIdKey, sanitizeOrgAliases, sanitizeImport, MAX_ALIAS_LENGTH, STORAGE_KEYS } from '../../extension/lib/storage.js';

test('sanitizeAlias: one plain line, trimmed, at most 30 characters', () => {
  assert.equal(sanitizeAlias('  QA   Sandbox '), 'QA Sandbox');
  assert.equal(sanitizeAlias('Client\nProd\t1'), 'Client Prod 1');
  assert.equal(sanitizeAlias('x'.repeat(50)).length, MAX_ALIAS_LENGTH);
  assert.equal(sanitizeAlias(`${'a'.repeat(29)} b`), 'a'.repeat(29), 'no trailing space after the cut');
  assert.equal(sanitizeAlias(null), '');
  assert.equal(sanitizeAlias('   '), '');
  // Text only: markup stays as typed characters (shown with textContent).
  assert.equal(sanitizeAlias('<b>Prod</b>'), '<b>Prod</b>');
});

test('orgIdKey: 15 and 18 character Org Ids give the same key; anything else is refused', () => {
  assert.equal(orgIdKey('00D000000000009'), '00D000000000009');
  assert.equal(orgIdKey('00D000000000009AAA'), '00D000000000009');
  assert.equal(orgIdKey('001000000000001AAA'), '', 'not an org');
  assert.equal(orgIdKey('00D123'), '');
  assert.equal(orgIdKey('__proto__'), '');
  assert.equal(orgIdKey(undefined), '');
});

test('sanitizeOrgAliases keeps valid Org Ids with non-empty aliases only', () => {
  const clean = sanitizeOrgAliases({
    '00D000000000009AAA': '  Trailhead  Demo ',
    '00D000000000002': 'QA',
    '00D000000000003': '   ',
    '001000000000001AAA': 'Not an org',
    __proto__: 'x'
  });
  assert.deepEqual(clean, { '00D000000000009': 'Trailhead Demo', '00D000000000002': 'QA' });
  assert.deepEqual(sanitizeOrgAliases(null), {});
  assert.deepEqual(sanitizeOrgAliases(['a']), {});
  assert.equal(Object.getPrototypeOf(sanitizeOrgAliases({ constructor: 'x' })), Object.prototype);
});

test('backup import brings aliases back, cleaned', () => {
  const imported = sanitizeImport({
    app: 'sf-dev-workspace',
    data: { [STORAGE_KEYS.orgAliases]: { '00D000000000002': 'QA\nSandbox', bad: 'x' } }
  });
  assert.deepEqual(imported[STORAGE_KEYS.orgAliases], { '00D000000000002': 'QA Sandbox' });
  const without = sanitizeImport({ app: 'sf-dev-workspace', data: {} });
  assert.equal(STORAGE_KEYS.orgAliases in without, false, 'no aliases key when the backup has none');
});
