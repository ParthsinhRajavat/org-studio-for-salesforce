import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchInput, searchCode, groupHits, matchName, searchTokens } from '../../extension/lib/code-search.js';

const files = [
  { key: 'c1', type: 'class', name: 'ButtonController', path: 'ButtonController.cls', text: "public class ButtonController {\n  public void click() {\n    System.debug('User has clicked the button ' + recordId);\n  }\n}" },
  { key: 'c2', type: 'class', name: 'OtherService', path: 'OtherService.cls', text: "public class OtherService {\n  // the button is blue\n  System.debug('User ' + name + ' has clicked');\n}" },
  { key: 'l1', type: 'lwc', name: 'myButton', path: 'myButton/myButton.js', text: "handleClick() {\n  console.log('User has clicked the button');\n}" }
];

test('a pasted debug log line becomes its message plus a line hint', () => {
  const parsed = parseSearchInput('12:01:02.345 (123456)|USER_DEBUG|[3]|DEBUG|User has clicked the button 001xx000003DGb2');
  assert.equal(parsed.needle, 'User has clicked the button 001xx000003DGb2');
  assert.equal(parsed.logLine, 3);
  assert.equal(parsed.fromLog, true);
});

test('System.debug calls and quotes are stripped', () => {
  assert.equal(parseSearchInput("System.debug('Debug- User has click the button ');").needle, 'Debug- User has click the button');
  assert.equal(parseSearchInput("System.debug(LoggingLevel.ERROR, 'boom')").needle, 'boom');
  assert.equal(parseSearchInput('"hello world"').needle, 'hello world');
});

test('exact text is found first, across Apex and LWC', () => {
  const result = searchCode(files, 'User has clicked the button');
  assert.equal(result.hits[0].exact, true);
  assert.deepEqual(new Set(result.hits.filter((hit) => hit.exact).map((hit) => hit.name)), new Set(['ButtonController', 'myButton']));
});

test('a debug message with a runtime value still finds the code that printed it', () => {
  const result = searchCode(files, '12:01:02.345 (1)|USER_DEBUG|[3]|DEBUG|User has clicked the button 001xx000003DGb2');
  assert.equal(result.hits[0].name, 'ButtonController');
  assert.equal(result.hits[0].line, 3);
  assert.equal(result.hits[0].exact, false);
});

test('single words only match exactly, and groups put the best file first', () => {
  assert.equal(searchCode(files, 'blue').hits.length, 1);
  assert.deepEqual(searchTokens('a User-has x'), ['user', 'has']);
  const groups = groupHits(searchCode(files, 'clicked the button').hits);
  assert.ok(groups[0].exact);
  assert.ok(groups.every((group, i) => i === 0 || groups[i - 1].best >= group.best));
});

test('name matching ranks prefix matches higher', () => {
  assert.ok(matchName('AccountTriggerHandler', 'account') > matchName('MyAccountService', 'account'));
  assert.equal(matchName('CaseService', 'account'), 0);
  assert.ok(matchName('CaseTriggerHandler', 'case handler') > 0);
  assert.equal(matchName('Anything', ''), 1);
});

test('a label plus a big runtime value falls back to the leading label', () => {
  const code = [{ key: 'c9', type: 'class', name: 'AccountService', path: 'AccountService.cls', text: "public class AccountService {\n  System.debug('Account to update: ' + acc);\n}" }];
  const result = searchCode(code, '10:00:00.1 (2)|USER_DEBUG|[2]|DEBUG|Account to update: Account:{Id=001xx, Name=Acme Corp, Industry=Banking, Phone=123}');
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0].line, 2);
  assert.equal(result.hits[0].prefix, 'Account to update');
});

test('a pasted message with a printed record stays fast and still finds its label line', () => {
  const big = Array.from({ length: 400 }, (_, f) => ({
    key: `f${f}`, type: 'class', name: `C${f}`, path: `C${f}.cls`,
    text: Array.from({ length: 300 }, (_, l) => `    System.debug('value of item ' + x${l} + ' in loop'); // ${l}`).join('\n')
  }));
  big.push({ key: 'acc', type: 'class', name: 'AccountDump', path: 'AccountDump.cls', text: "System.debug('Qzzq record: ' + acc);" });
  const message = '12:00:00.1 (1)|USER_DEBUG|[1]|DEBUG|Qzzq record: {' + Array.from({ length: 60 }, (_, i) => `Fld${i}__c=Valx${i}`).join(', ') + '}';
  const started = Date.now();
  const result = searchCode(big, message);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
  assert.equal(groupHits(result.hits)[0]?.name, 'AccountDump', 'label part of the message found');
});
