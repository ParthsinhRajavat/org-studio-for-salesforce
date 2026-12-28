// Apex Tests & Coverage.
// Run tab: lists the org's own test classes (found in the class code), runs the selected classes or
// single test methods (Tooling API runTestsAsynchronous, always after ctx.confirmWrite), follows the run
// and shows pass / fail with message and stack trace; recent runs can be opened again.
// Coverage tab: coverage per class and trigger, org-wide percent, and the class code with covered lines
// in green and not covered lines in red, plus which test methods cover it.
// All data comes from the org's own APIs; no outside service.

import { h, replace, button, spinner, errorBox, emptyState, dataTable, badge, formatDateTime, tabs, toast } from '../../lib/dom.js';
import { isTestClass, findTestMethods, buildRunBody, coveragePercent, coverageLevel, coverageLines, runProgress, summarizeResults } from '../../lib/apex-tests.js';
import { toolHeader, check, latestOnlyView } from './common.js';
import { numberedCode } from './code-types.js';

const POLL_MS = 3000;
// Each check costs API calls (the org has a daily limit): every 3 s for the first 2 minutes, then every 10 s.
const SLOW_POLL_MS = 10000;
const FAST_POLL_FOR_MS = 2 * 60000;
const MAX_FOLLOW_MS = 60 * 60000;
const MAX_POLL_FAILURES = 4; // consecutive failed checks before following stops
const JOB_ID = /^707[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/;
const SF_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const QUEUE_DONE = ['Completed', 'Failed', 'Aborted'];
const LEVEL_BADGE = { low: 'danger', ok: 'warn', good: 'success', none: 'neutral' };
const LEVEL_METER = { low: ' high', ok: ' mid', good: '', none: '' };

function coverageMeter(percent) {
  const level = coverageLevel(percent);
  return h('div', { class: 'row nowrap' },
    h('div', { class: `meter${LEVEL_METER[level]}`, role: 'progressbar', 'aria-valuenow': String(Math.round(percent || 0)), 'aria-valuemin': '0', 'aria-valuemax': '100' },
      h('span', { style: { width: `${Math.min(100, percent || 0)}%` } })),
    h('span', { class: 'small' }, percent === null ? '—' : `${percent}%`));
}

function outcomeBadge(outcome) {
  if (outcome === 'Pass') return badge('Pass', 'success');
  if (outcome === 'Fail' || outcome === 'CompileFail') return badge(outcome, 'danger');
  return badge(outcome || '—', 'neutral');
}

export default {
  async create(ctx) {
    const { client } = ctx;
    let disposed = false;
    let pollTimer = null;
    let running = null;            // { jobId, started } while a run is followed
    let failuresOnly = false;
    let testClasses = [];          // [{ Id, Name, methods }]
    const selected = new Map();    // classId -> null (all methods) | Set of method names
    let coverageRows = [];
    let coverageLoaded = false;
    let coverageStale = false;
    let lowOnly = false;

    // ---------- Run tab ----------
    const classHost = h('div', { class: 'stack' }, spinner('Finding test classes…'));
    const methodHost = h('div', { class: 'stack' }, emptyState('Click a test class to pick single test methods.'));
    const runHost = h('div', { class: 'stack' });
    const runView = latestOnlyView(runHost);
    const historyHost = h('div', { class: 'stack' });
    const runButton = button('Run selected', () => runSelected(), { kind: 'primary', disabled: true });

    const classTable = dataTable({
      columns: [
        {
          key: 'pick', label: '✓', width: '36px', sortValue: (row) => (selected.has(row.Id) ? 0 : 1),
          render: (row) => h('input', { type: 'checkbox', checked: selected.has(row.Id), 'aria-label': `Select ${row.Name}`, onChange: (event) => toggleClass(row, event.target.checked) })
        },
        { key: 'Name', label: 'Test class', render: (row) => h('span', { class: 'mono' }, row.Name) },
        { key: 'count', label: 'Tests', sortValue: (row) => row.methods.length, render: (row) => String(row.methods.length) },
        { key: 'picked', label: 'Will run', sortValue: (row) => pickedText(row), render: (row) => h('span', { class: 'small muted' }, pickedText(row)) }
      ],
      rows: [],
      onRowClick: (row) => showMethods(row),
      filterPlaceholder: 'Filter test classes…',
      emptyText: 'No test classes match.',
      toolbar: [
        button('Select all shown', () => {
          for (const row of classTable.getVisibleRows()) selected.set(row.Id, null);
          refreshClasses();
        }, { kind: 'ghost' }),
        button('Clear', () => {
          selected.clear();
          refreshClasses();
          replace(methodHost, emptyState('Click a test class to pick single test methods.'));
        }, { kind: 'ghost' })
      ]
    });

    function pickedText(row) {
      if (!selected.has(row.Id)) return '';
      const methods = selected.get(row.Id);
      return methods ? `${methods.size} of ${row.methods.length}` : 'all';
    }

    function toggleClass(row, on) {
      if (on) selected.set(row.Id, null);
      else selected.delete(row.Id);
      refreshClasses();
      if (methodHost.dataset.classId === row.Id) showMethods(row);
    }

    function refreshClasses() {
      classTable.setRows(testClasses);
      const count = selected.size;
      runButton.textContent = count ? `Run ${count} test class${count === 1 ? '' : 'es'}` : 'Run selected';
      runButton.disabled = !count || Boolean(running);
    }

    function showMethods(row) {
      methodHost.dataset.classId = row.Id;
      const current = selected.has(row.Id) ? selected.get(row.Id) : new Set();
      const isOn = (name) => current === null || current.has(name);
      const boxes = row.methods.map((name) => check(name, {
        checked: isOn(name),
        onChange: () => {
          const picked = boxes.filter((box) => box.input.checked).map((box) => box.textContent);
          if (!picked.length) selected.delete(row.Id);
          else selected.set(row.Id, picked.length === row.methods.length ? null : new Set(picked));
          refreshClasses();
        }
      }));
      const setAll = (on) => {
        boxes.forEach((box) => { box.input.checked = on; });
        toggleClass(row, on);
      };
      replace(methodHost, h('div', { class: 'panel stack' },
        h('div', { class: 'row' },
          h('h2', { class: 'mono' }, row.Name),
          h('span', { class: 'spacer' }),
          button('All', () => setAll(true), { kind: 'ghost' }),
          button('None', () => setAll(false), { kind: 'ghost' })),
        h('div', { class: 'muted small' }, 'Tick single test methods to run only those.'),
        h('div', { class: 'stack' }, boxes)));
    }

    async function loadTestClasses() {
      replace(classHost, spinner('Finding test classes…'));
      try {
        // Test classes are found by @isTest in their code: Salesforce has no "is test" field on ApexClass.
        // Only the org's own classes (no namespace): installed package tests cannot be read.
        const result = await client.queryAllPages('SELECT Id, Name, Body, LengthWithoutComments FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name', { maxRecords: 20000 });
        if (disposed) return;
        testClasses = result.records
          .filter((record) => record.Body && record.Body !== '(hidden)' && isTestClass(record.Body))
          .map((record) => ({ Id: record.Id, Name: record.Name, methods: findTestMethods(record.Body) }))
          .filter((record) => record.methods.length);
        const known = new Set(testClasses.map((row) => row.Id));
        for (const id of [...selected.keys()]) if (!known.has(id)) selected.delete(id);
        replace(classHost, testClasses.length ? classTable : emptyState('No test classes found in this org’s own code.'));
        refreshClasses();
      } catch (error) {
        replace(classHost, errorBox(error));
      }
    }

    async function runSelected() {
      if (running) return;
      const selection = testClasses.filter((row) => selected.has(row.Id)).map((row) => ({
        classId: row.Id, name: row.Name, methods: selected.get(row.Id) ? [...selected.get(row.Id)] : null
      }));
      let body;
      try {
        body = buildRunBody(selection);
      } catch (error) {
        toast(error.message, 'warn');
        return;
      }
      const lines = selection.slice(0, 15).map((entry) => `  ${entry.name}${entry.methods ? ` (${entry.methods.join(', ')})` : ' (all tests)'}`);
      if (selection.length > 15) lines.push(`  … and ${selection.length - 15} more`);
      const ok = await ctx.confirmWrite(
        `Run Apex tests in this org\n${lines.join('\n')}\n\nTests run as you. Salesforce rolls back the data that tests create.\nThe org's code coverage numbers are updated by this run.`,
        'Run Apex tests');
      if (!ok || disposed) return;
      const draw = runView.start();
      draw(spinner('Starting test run…'));
      running = { jobId: null, started: Date.now() };
      refreshClasses();
      try {
        const answer = await client.request('POST', `${client.base}/tooling/runTestsAsynchronous/`, { body, confirmed: true });
        const jobId = String(answer ?? '').replace(/"/g, '').trim();
        if (!JOB_ID.test(jobId)) throw new Error(`Salesforce did not return a test run Id (answer: ${String(answer).slice(0, 200)}).`);
        follow(jobId, draw);
      } catch (error) {
        draw(errorBox(error));
        running = null;
        refreshClasses();
      }
    }

    function stopFollowing() {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
      running = null;
      if (!disposed) refreshClasses();
    }

    // Follows one run (new, or opened from Recent runs) until every class is done.
    function follow(jobId, draw, { fromHistory = false } = {}) {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
      const run = { jobId, started: Date.now() };
      running = run;
      refreshClasses();
      // A short network or session blip must not end following: retry a few times before giving up.
      let failures = 0;
      // Results (with messages and stack traces) are read again only when more classes have finished.
      let results = { records: [] };
      let resultsForDone = -1;
      const nextDelay = () => (Date.now() - run.started < FAST_POLL_FOR_MS ? POLL_MS : SLOW_POLL_MS);
      const tick = async () => {
        pollTimer = null;
        if (disposed || running !== run) return;
        // Browser tab in the background: no API calls; look again later.
        if (document.hidden && Date.now() - run.started <= MAX_FOLLOW_MS) {
          pollTimer = setTimeout(tick, nextDelay());
          return;
        }
        try {
          const queue = await client.queryAllPages(`SELECT Id, ApexClassId, ApexClass.Name, Status, ExtendedStatus FROM ApexTestQueueItem WHERE ParentJobId = '${jobId}'`, { maxRecords: 5000 });
          if (disposed || running !== run) return;
          const progress = runProgress(queue.records);
          if (progress.done !== resultsForDone || progress.finished || !queue.records.length) {
            results = await client.queryAllPages(`SELECT Id, ApexClassId, ApexClass.Name, MethodName, Outcome, Message, StackTrace, RunTime FROM ApexTestResult WHERE AsyncApexJobId = '${jobId}' ORDER BY ApexClass.Name, MethodName`, { maxRecords: 20000 });
            resultsForDone = progress.done;
            if (disposed || running !== run) return;
          }
          // Old runs may have no queue rows left; then the saved results are all there is.
          const nothingQueued = !queue.records.length && (results.records.length || fromHistory);
          const timedOut = Date.now() - run.started > MAX_FOLLOW_MS;
          const finished = progress.finished || nothingQueued || timedOut;
          const shown = draw(renderRun(jobId, queue.records, results.records, { finished, timedOut, progress }));
          if (!shown || finished) {
            stopFollowing();
            if (finished && !fromHistory) {
              coverageStale = true;
              loadHistory();
            }
            return;
          }
          failures = 0;
          pollTimer = setTimeout(tick, nextDelay());
        } catch (error) {
          if (disposed || running !== run) return;
          failures += 1;
          if (failures < MAX_POLL_FAILURES && Date.now() - run.started <= MAX_FOLLOW_MS) {
            pollTimer = setTimeout(tick, POLL_MS * 2);
            return;
          }
          // The run goes on in Salesforce; the user can pick up following again.
          draw(h('div', { class: 'stack' }, errorBox(error),
            h('div', { class: 'row' },
              h('span', { class: 'muted small' }, 'The test run continues in Salesforce; only following it stopped.'),
              button('Follow again', () => follow(jobId, draw, { fromHistory }), { kind: 'secondary' }))));
          stopFollowing();
        }
      };
      tick();
    }

    function renderRun(jobId, queueItems, results, { finished, timedOut, progress }) {
      const summary = summarizeResults(results);
      const classErrors = queueItems.filter((item) => item.Status === 'Failed' && item.ExtendedStatus);
      const pending = queueItems.filter((item) => !QUEUE_DONE.includes(item.Status));
      const aborted = queueItems.some((item) => item.Status === 'Aborted');
      let status;
      if (!finished) status = badge(`Running: ${progress.done} of ${progress.total} classes done`, 'info');
      else if (timedOut) status = badge('Still running after 60 min, stopped following', 'warn');
      else if (summary.fail || classErrors.length) status = badge('Failed', 'danger');
      else if (aborted) status = badge('Aborted', 'warn');
      else status = badge(summary.total ? 'All passed' : 'No results', summary.total ? 'success' : 'neutral');

      const detail = h('div', { class: 'stack' });
      const visible = () => (failuresOnly ? results.filter((row) => row.Outcome !== 'Pass') : results);
      const table = dataTable({
        columns: [
          { key: 'class', label: 'Test class', sortValue: (row) => row.ApexClass?.Name || '', render: (row) => h('span', { class: 'mono' }, row.ApexClass?.Name || row.ApexClassId) },
          { key: 'MethodName', label: 'Method', render: (row) => h('span', { class: 'mono' }, row.MethodName) },
          { key: 'Outcome', label: 'Result', render: (row) => outcomeBadge(row.Outcome) },
          { key: 'RunTime', label: 'Time (ms)', sortValue: (row) => Number(row.RunTime) || 0 },
          { key: 'Message', label: 'Message', render: (row) => h('span', { class: 'small' }, String(row.Message || '').slice(0, 160)) }
        ],
        rows: visible(),
        onRowClick: (row) => replace(detail, h('div', { class: 'panel stack' },
          h('div', { class: 'row' }, h('h2', { class: 'mono' }, `${row.ApexClass?.Name || ''}.${row.MethodName}`), outcomeBadge(row.Outcome)),
          row.Message ? h('pre', { class: 'test-stack' }, row.Message) : h('span', { class: 'muted' }, 'No message.'),
          row.StackTrace ? h('div', { class: 'stack' }, h('strong', {}, 'Stack trace'), h('pre', { class: 'test-stack' }, row.StackTrace)) : null)),
        filterPlaceholder: 'Filter results…',
        emptyText: finished ? 'No test results.' : 'Waiting for the first results…'
      });

      return h('div', { class: 'panel stack' },
        h('div', { class: 'row' },
          h('h2', {}, 'Test run'),
          status,
          h('span', { class: 'muted small' }, `${summary.pass} passed · ${summary.fail} failed${summary.other ? ` · ${summary.other} other` : ''} · ${(summary.timeMs / 1000).toFixed(1)} s · run ${jobId}`),
          h('span', { class: 'spacer' }),
          check('Failures only', { checked: failuresOnly, onChange: (on) => { failuresOnly = on; table.setRows(visible()); } }),
          !finished && pending.length ? button('Abort run', () => abortRun(jobId, pending), { kind: 'ghost' }) : null,
          finished ? button('View coverage', () => { toolTabs.select('coverage'); loadCoverage(); }, { kind: 'ghost' }) : null),
        classErrors.length ? h('div', { class: 'error-box', role: 'alert' },
          h('strong', {}, 'Classes that could not run: '),
          classErrors.map((item) => h('div', { class: 'mono small' }, `${item.ApexClass?.Name || item.ApexClassId}: ${item.ExtendedStatus}`))) : null,
        table,
        detail);
    }

    async function abortRun(jobId, pending) {
      const ids = pending.map((item) => item.Id).filter((id) => SF_ID.test(id));
      if (!ids.length) return;
      const ok = await ctx.confirmWrite(`Abort test run ${jobId}\n  Stops ${ids.length} test class${ids.length === 1 ? '' : 'es'} that have not finished.\n  ApexTestQueueItem Status = Aborted`, 'Abort test run');
      if (!ok || disposed) return;
      try {
        for (let start = 0; start < ids.length; start += 200) {
          const records = ids.slice(start, start + 200).map((id) => ({ attributes: { type: 'ApexTestQueueItem' }, id, Status: 'Aborted' }));
          const answer = await client.request('PATCH', `${client.base}/composite/sobjects`, { body: { allOrNone: false, records }, confirmed: true });
          const failed = (Array.isArray(answer) ? answer : []).filter((entry) => !entry.success);
          if (failed.length) throw new Error(failed[0].errors?.[0]?.message || 'Salesforce refused the abort.');
        }
        toast('Abort sent. Classes already running may still finish.');
      } catch (error) {
        toast(error.message, 'error', 6000);
      }
    }

    async function loadHistory() {
      replace(historyHost, spinner('Loading recent test runs…'));
      try {
        const result = await client.query('SELECT Id, AsyncApexJobId, Status, StartTime, EndTime, ClassesEnqueued, MethodsEnqueued, MethodsCompleted, MethodsFailed FROM ApexTestRunResult ORDER BY StartTime DESC LIMIT 20');
        if (disposed) return;
        replace(historyHost, h('div', { class: 'panel stack' },
          h('h2', {}, 'Recent test runs'),
          dataTable({
            columns: [
              { key: 'StartTime', label: 'Started', render: (row) => formatDateTime(row.StartTime) },
              { key: 'Status', label: 'Status' },
              { key: 'ClassesEnqueued', label: 'Classes' },
              { key: 'MethodsCompleted', label: 'Tests done', render: (row) => `${row.MethodsCompleted ?? 0} of ${row.MethodsEnqueued ?? 0}` },
              { key: 'MethodsFailed', label: 'Failed', render: (row) => (row.MethodsFailed ? h('span', { class: 'bool-false' }, String(row.MethodsFailed)) : '0') }
            ],
            rows: result.records,
            onRowClick: (row) => openHistory(row),
            filterPlaceholder: 'Filter runs…',
            emptyText: 'No test runs yet.'
          })));
      } catch (error) {
        replace(historyHost, errorBox(error));
      }
    }

    function openHistory(row) {
      if (running) {
        toast('Wait until the current run is done, or abort it.', 'warn');
        return;
      }
      if (!JOB_ID.test(row.AsyncApexJobId || '')) return;
      const draw = runView.start();
      draw(spinner('Loading test results…'));
      follow(row.AsyncApexJobId, draw, { fromHistory: true });
    }

    const runTab = () => h('div', { class: 'stack' },
      h('div', { class: 'row' },
        runButton,
        h('span', { class: 'muted small' }, 'Runs in the org after you confirm. Test data is rolled back by Salesforce.')),
      h('div', { class: 'split-list' }, classHost, methodHost),
      runHost,
      historyHost);

    // ---------- Coverage tab ----------
    const orgWide = h('span', { class: 'muted' });
    const coverageListHost = h('div', { class: 'stack' }, spinner('Loading coverage…'));
    const coverageDetail = h('div', { class: 'stack' }, emptyState('Click a class or trigger to see which lines the tests run.'));
    const coverageView = latestOnlyView(coverageDetail);
    const coverageTable = dataTable({
      columns: [
        { key: 'name', label: 'Name', render: (row) => h('span', { class: 'mono' }, row.name) },
        { key: 'type', label: 'Type' },
        { key: 'covered', label: 'Covered', sortValue: (row) => row.covered },
        { key: 'total', label: 'Lines', sortValue: (row) => row.total },
        { key: 'percent', label: 'Coverage', sortValue: (row) => (row.percent === null ? -1 : row.percent), render: (row) => coverageMeter(row.percent) }
      ],
      rows: [],
      onRowClick: (row) => openCoverage(row),
      filterPlaceholder: 'Filter classes and triggers…',
      emptyText: 'No coverage data. Run tests first.'
    });

    function showCoverageRows() {
      coverageTable.setRows(lowOnly ? coverageRows.filter((row) => coverageLevel(row.percent) === 'low') : coverageRows);
    }

    async function loadCoverage() {
      coverageStale = false;
      coverageLoaded = true;
      replace(coverageListHost, spinner('Loading coverage…'));
      try {
        const [aggregate, wide] = await Promise.all([
          client.queryAllPages('SELECT ApexClassOrTriggerId, ApexClassOrTrigger.Name, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate', { tooling: true, maxRecords: 50000 }),
          client.tooling('SELECT PercentCovered FROM ApexOrgWideCoverage').catch(() => null)
        ]);
        if (disposed) return;
        coverageRows = aggregate.records.map((record) => {
          const covered = Number(record.NumLinesCovered) || 0;
          const uncovered = Number(record.NumLinesUncovered) || 0;
          const id = record.ApexClassOrTriggerId;
          return { id, name: record.ApexClassOrTrigger?.Name || id, type: String(id).startsWith('01q') ? 'Trigger' : 'Class', covered, uncovered, total: covered + uncovered, percent: coveragePercent(covered, uncovered) };
        }).sort((a, b) => a.name.localeCompare(b.name));
        const percent = wide?.records?.[0]?.PercentCovered;
        const low = coverageRows.filter((row) => coverageLevel(row.percent) === 'low').length;
        orgWide.textContent = `${typeof percent === 'number' ? `Org-wide coverage: ${percent}%. ` : ''}${coverageRows.length} with coverage data, ${low} below 75%.`;
        replace(coverageListHost, coverageTable);
        showCoverageRows();
      } catch (error) {
        replace(coverageListHost, errorBox(error));
      }
    }

    async function openCoverage(row) {
      const draw = coverageView.start();
      if (!SF_ID.test(row.id || '')) {
        draw(errorBox(new Error('This row has no valid Id.')));
        return;
      }
      draw(spinner(`Loading ${row.name}…`));
      const isTrigger = row.id.startsWith('01q');
      try {
        const [lineResult, bodyResult, perTest] = await Promise.all([
          client.tooling(`SELECT Coverage FROM ApexCodeCoverageAggregate WHERE ApexClassOrTriggerId = '${row.id}'`),
          client.query(`SELECT Id, Body FROM ${isTrigger ? 'ApexTrigger' : 'ApexClass'} WHERE Id = '${row.id}'`),
          client.tooling(`SELECT ApexTestClassId, ApexTestClass.Name, TestMethodName, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverage WHERE ApexClassOrTriggerId = '${row.id}'`).catch((error) => ({ error }))
        ]);
        const lines = coverageLines(lineResult.records[0]?.Coverage);
        const body = bodyResult.records[0]?.Body || '';
        const hidden = !body || body === '(hidden)';
        const bands = [...lines.covered.map((line) => ({ line, kind: 'covered' })), ...lines.uncovered.map((line) => ({ line, kind: 'uncovered' }))];
        const tests = perTest.error ? [] : perTest.records;
        const testClassIds = [...new Set(tests.map((test) => test.ApexTestClassId).filter((id) => testClasses.some((cls) => cls.Id === id)))];
        draw(h('div', { class: 'panel stack' },
          h('div', { class: 'row' },
            h('h2', { class: 'mono' }, row.name),
            badge(row.percent === null ? 'No lines' : `${row.percent}%`, LEVEL_BADGE[coverageLevel(row.percent)]),
            h('span', { class: 'coverage-legend' }, h('span', { class: 'swatch covered' }), `${lines.covered.length} covered`),
            h('span', { class: 'coverage-legend' }, h('span', { class: 'swatch uncovered' }), `${lines.uncovered.length} not covered`),
            h('span', { class: 'spacer' }),
            testClassIds.length ? button(`Select its ${testClassIds.length} test class${testClassIds.length === 1 ? '' : 'es'}`, () => {
              for (const id of testClassIds) selected.set(id, null);
              refreshClasses();
              toolTabs.select('run');
            }, { kind: 'ghost', title: 'Selects the test classes that cover this code in the Run tests tab' }) : null),
          h('div', { class: 'muted small' }, 'Lines come from the last test runs. After changing the code, run the tests again.'),
          hidden ? h('div', { class: 'info-box' }, 'Code is hidden (installed package) or empty.')
            : numberedCode(body, 'apex', { bands, focus: lines.uncovered[0] || null }),
          h('h3', {}, 'Covered by'),
          perTest.error ? errorBox(perTest.error)
            : dataTable({
              columns: [
                { key: 'test', label: 'Test class', sortValue: (test) => test.ApexTestClass?.Name || '', render: (test) => h('span', { class: 'mono' }, test.ApexTestClass?.Name || test.ApexTestClassId) },
                { key: 'TestMethodName', label: 'Method', render: (test) => h('span', { class: 'mono' }, test.TestMethodName) },
                { key: 'NumLinesCovered', label: 'Lines covered', sortValue: (test) => Number(test.NumLinesCovered) || 0 }
              ],
              rows: tests,
              filterPlaceholder: 'Filter tests…',
              emptyText: 'No single test results kept for this code.'
            })));
      } catch (error) {
        draw(errorBox(error));
      }
    }

    const coverageTab = () => {
      if (!coverageLoaded) loadCoverage();
      return h('div', { class: 'stack' },
        h('div', { class: 'row' },
          orgWide,
          h('span', { class: 'spacer' }),
          check('Below 75% only', { checked: lowOnly, title: 'Production deployments need at least 75% coverage', onChange: (on) => { lowOnly = on; showCoverageRows(); } }),
          button('Refresh coverage', () => loadCoverage(), { kind: 'ghost' })),
        h('div', { class: 'split-list' }, coverageListHost, coverageDetail));
    };

    const toolTabs = tabs([
      { id: 'run', label: 'Run tests', render: runTab },
      { id: 'coverage', label: 'Coverage', render: coverageTab }
    ]);
    // Coverage changed after a run: refresh it when that tab is opened again.
    toolTabs.addEventListener('click', (event) => {
      if (event.target.closest('.tab')?.dataset.id === 'coverage' && coverageStale) loadCoverage();
    });

    const el = h('div', { class: 'stack' },
      toolHeader('Apex Tests & Coverage', 'Run tests, see results and covered lines',
        button('Reload', () => {
          loadTestClasses();
          loadHistory();
          if (coverageLoaded) loadCoverage();
        }, { kind: 'ghost', title: 'Find test classes, recent runs and coverage again' })),
      toolTabs);

    loadTestClasses();
    loadHistory();

    return {
      el,
      dispose() {
        disposed = true;
        if (pollTimer) clearTimeout(pollTimer);
        pollTimer = null;
        running = null;
      }
    };
  }
};
