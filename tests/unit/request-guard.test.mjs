import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isApexExecutePath, isApexTestRunPath, needsConfirmation, isSafeLinkPath, isAllowedMetadataBody, stripSecretHeaders
} from '../../extension/lib/request-guard.js';
import { describeMetadataBody, listMetadataBody, readMetadataBody } from '../../extension/lib/metadata-soap.js';
import { sanitizeImport } from '../../extension/lib/storage.js';
import { guardFormula, toCsv, toTsv } from '../../extension/lib/records.js';

const APEX = '/services/data/v62.0/tooling/executeAnonymous/?anonymousBody=delete%20%5BSELECT%20Id%20FROM%20Account%5D%3B';

test('Anonymous Apex GET counts as a write, also when hidden by case or encoding', () => {
  assert.equal(isApexExecutePath(APEX), true);
  assert.equal(isApexExecutePath('/services/data/v62.0/tooling/EXECUTEANONYMOUS?anonymousBody=x'), true);
  assert.equal(isApexExecutePath('/services/data/v62.0/tooling/%65xecuteAnonymous/?anonymousBody=x'), true);
  assert.equal(isApexExecutePath('/services/data/v62.0/tooling/%2565xecuteAnonymous/'), true, 'double encoded');
  assert.equal(isApexExecutePath('/services/data/v62.0/tooling/%E0%A4%A'), true, 'undecodable path is treated as a run');
  assert.equal(isApexExecutePath('/services/data/v62.0/query?q=SELECT+executeAnonymous+FROM+X'), false, 'only the path part counts');
  assert.equal(isApexExecutePath('/services/data/v62.0/sobjects/Account/describe'), false);
});

test('needsConfirmation: every non-GET and Apex runs; normal reads do not', () => {
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'post']) {
    assert.equal(needsConfirmation(method, '/services/data/v62.0/sobjects/Account'), true, method);
  }
  assert.equal(needsConfirmation('GET', '/services/data/v62.0/limits/'), false);
  assert.equal(needsConfirmation('HEAD', '/services/data/'), false);
  assert.equal(needsConfirmation('GET', APEX), true);
  assert.equal(needsConfirmation('HEAD', APEX), true);
  assert.equal(needsConfirmation(undefined, APEX), true);
});

test('Apex test runs sent as a GET need confirmation and are never followed as links', () => {
  const runs = [
    '/services/data/v62.0/tooling/runTestsAsynchronous/?classids=01p000000000001',
    '/services/data/v62.0/tooling/runTestsSynchronous/?classnames=InvoiceServiceTest',
    '/services/data/v62.0/tooling/RUNTESTSASYNCHRONOUS/',
    '/services/data/v62.0/tooling/%72unTestsSynchronous/?classnames=X'
  ];
  for (const path of runs) {
    assert.equal(isApexTestRunPath(path), true, path);
    assert.equal(needsConfirmation('GET', path), true, path);
    assert.equal(isSafeLinkPath(path), false, path);
  }
  assert.equal(isApexExecutePath(runs[0]), false, 'a test run is not Anonymous Apex (dialog title differs)');
  const reads = '/services/data/v62.0/tooling/query?q=SELECT+Id+FROM+ApexTestRunResult+WHERE+Status=\'runTestsAsynchronous\'';
  assert.equal(isApexTestRunPath(reads), false, 'only the path part counts');
  assert.equal(needsConfirmation('GET', reads), false);
});

test('links from answers are only followed for plain REST reads', () => {
  assert.equal(isSafeLinkPath('/services/data/v62.0/sobjects/Account/001000000000001AAA'), true);
  assert.equal(isSafeLinkPath('/services/oauth2/userinfo'), true);
  assert.equal(isSafeLinkPath(APEX), false);
  assert.equal(isSafeLinkPath('/services/apexrest/myService/doSomething'), false);
  assert.equal(isSafeLinkPath('/services/Soap/m/62.0'), false);
  assert.equal(isSafeLinkPath(null), false);
});

test('Metadata API: only one read operation per call', () => {
  assert.equal(isAllowedMetadataBody(describeMetadataBody('62.0')), true);
  assert.equal(isAllowedMetadataBody(listMetadataBody('62.0', 'ApexClass')), true);
  assert.equal(isAllowedMetadataBody(listMetadataBody('62.0', 'Report', 'unfiled$public')), true);
  assert.equal(isAllowedMetadataBody(readMetadataBody('CustomObject', ['Account', 'Contact'])), true);
  assert.equal(isAllowedMetadataBody(readMetadataBody('CustomObject', ['<met:deleteMetadata>'])), true, 'escaped names are only data');
  for (const bad of [
    '<met:deploy><met:ZipFile>x</met:ZipFile></met:deploy>',
    '<met:deleteMetadata><met:type>ApexClass</met:type><met:fullNames>A</met:fullNames></met:deleteMetadata>',
    '<met:updateMetadata></met:updateMetadata>',
    '<met:readMetadata></met:listMetadata>',
    '<met:readMetadata><met:type>X</met:type></met:readMetadata><met:deleteMetadata></met:deleteMetadata>',
    '<met:readMetadata></soapenv:Body><soapenv:Body><met:deploy/></met:readMetadata>',
    '<met:listMetadata><met:deleteMetadata><met:type>A</met:type></met:deleteMetadata></met:listMetadata>',
    '<met:listMetadata/>',
    '<evil/>',
    '',
    null
  ]) {
    assert.equal(isAllowedMetadataBody(bad), false, String(bad));
  }
});

test('secret headers are never kept in history or saved requests', () => {
  assert.equal(stripSecretHeaders('Accept: application/json\nAuthorization: Bearer abc\nCOOKIE: sid=1\nX-Custom: 1'), 'Accept: application/json\nX-Custom: 1');
  const clean = sanitizeImport({
    app: 'sf-dev-workspace',
    data: { 'saved.rest': [{ method: 'GET', path: '/services/data/', headers: 'authorization: Bearer stolen\nX-Trace: on' }] }
  });
  assert.equal(clean['saved.rest'][0].headers, 'X-Trace: on');
});

test('formula guard: leading spaces, line breaks and full-width signs; numbers stay', () => {
  for (const value of ['=1+1', ' =HYPERLINK("x")', '\n=1', '\t=1', '＝1+1', '＋1', '－1', '＠SUM(1)', '@SUM(1)', '+1-2', '-1+cmd']) {
    assert.equal(guardFormula(value).startsWith("'"), true, JSON.stringify(value));
  }
  for (const value of ['-5', '3.14', '-0.5', 'hello', 'a=b', '']) {
    assert.equal(guardFormula(value), value, JSON.stringify(value));
  }
  assert.equal(toCsv([{ a: ' =1' }]).split('\r\n')[1], "' =1");
  assert.equal(toTsv([{ a: '\t=1' }], ['a']).split('\n')[1], "' =1");
});
