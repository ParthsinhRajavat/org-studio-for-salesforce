import test from 'node:test';
import assert from 'node:assert/strict';
import { parseApexLog, filterEvents, summarizeLog, debugMessage, wrapWithRollback } from '../../extension/lib/apex-log.js';

const LOG = '62.0 APEX_CODE,FINEST\n09:00:00.0 (1)|EXECUTION_STARTED\n09:00:00.0 (2)|SOQL_EXECUTE_BEGIN|[1]|Aggregations:0|SELECT Id FROM Account\n09:00:00.0 (3)|USER_DEBUG|[4]|DEBUG|a|b\n09:00:00.0 (4)|USER_DEBUG|[5]|DEBUG|line one\nline two\n\n09:00:00.0 (5)|EXCEPTION_THROWN|[7]|System.NullPointerException\n09:00:00.0 (6)|DML_BEGIN|[8]|Op:Insert\n';

test('parses events, header and multi-line messages', () => {
  const { header, events } = parseApexLog(LOG);
  assert.deepEqual(header, ['62.0 APEX_CODE,FINEST']);
  assert.equal(events.length, 6);
  assert.equal(events[3].text.split('\n')[1], 'line two');
  assert.deepEqual(debugMessage(events[2]), { line: 4, level: 'DEBUG', message: 'a|b' });
});

test('filters and summary', () => {
  const { events } = parseApexLog(LOG);
  assert.equal(filterEvents(events, 'debug').length, 2);
  assert.equal(filterEvents(events, 'errors')[0].event, 'EXCEPTION_THROWN');
  assert.equal(filterEvents(events, 'all', 'line two').length, 1);
  assert.deepEqual(summarizeLog(events), { debug: 2, soql: 1, dml: 1, errors: 1, events: 6 });
});

test('rollback wrapper keeps code inside try/finally', () => {
  const wrapped = wrapWithRollback('insert a;');
  assert.equal(wrapped.split('\n')[2], 'insert a;');
  assert.match(wrapped, /Database\.rollback\(sfdwSavepoint\)/);
});
