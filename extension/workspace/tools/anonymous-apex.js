// Anonymous Apex: runs code at once (no confirmation box, user decision 2026-12-28), optional automatic
// rollback, then shows the compile/run result and the debug log of that run.

import { h, replace, button, spinner, errorBox, emptyState, keyValueTable } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { wrapWithRollback, ROLLBACK_LINE_OFFSET } from '../../lib/apex-log.js';
import { toolHeader, check } from './common.js';
import { logViewer } from './log-viewer.js';
import { currentUser, debugLoggingState, enableTraceFlag, listLogs, logBody, logFileName } from './debug-common.js';

const DEFAULT_CODE = "List<Account> accounts = [SELECT Id, Name FROM Account ORDER BY CreatedDate DESC LIMIT 5];\nSystem.debug('Found ' + accounts.size() + ' accounts');\nfor (Account account : accounts) {\n  System.debug(account.Name);\n}";
// Salesforce runs Anonymous Apex as a GET, so the code travels in the URL. The limit is on the URL-encoded
// code (spaces, quotes and line breaks grow to 3 characters each), kept under Salesforce's 16,384-byte URI limit.
const MAX_ENCODED_CODE = 15500;
// How long debug logging stays on when "Open log" has to turn it on (same default as Debug Logs).
const AUTO_LOGGING_MINUTES = 30;

export default {
  create(ctx) {
    const { client } = ctx;
    const rollback = check('Roll back all changes after the run', { checked: true, title: 'Wraps the code in a Savepoint and rolls back at the end. Turn off for code with class definitions or callouts.' });
    // Like "Open Log" in the Developer Console: show the run's log, turning debug logging on first when it is off.
    const openLog = check('Open log', { checked: true, title: `Show the debug log of the run. If debug logging is off for you, the run also turns it on for ${AUTO_LOGGING_MINUTES} minutes (shown in the result).` });
    const editor = createCodeEditor({ value: DEFAULT_CODE, language: 'apex', onRun: () => execute(), onChange: () => syncTab(), minHeight: 220, ariaLabel: 'Anonymous Apex' });
    let lastRun = DEFAULT_CODE;
    const syncTab = () => ctx.setDirty?.(editor.value.trim() !== lastRun.trim());
    ctx.setTitle?.(ctx.tabNumber > 1 ? `anonymous-${ctx.tabNumber}.apex` : 'anonymous.apex');
    const resultHost = h('div', { class: 'stack' }, emptyState('Run code to see the result and its debug output.'));
    const executeButton = button('Execute', () => execute(), { kind: 'primary', icon: '▶', title: 'Execute (Ctrl+Enter)' });
    let running = false;
    // Increases on every run; a log lookup stops when a newer run has started.
    let runSeq = 0;

    const el = h('div', { class: 'stack' },
      toolHeader('Anonymous Apex', 'Run Apex and read its debug output'),
      h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', {}, 'Code'), h('span', { class: 'spacer' }), openLog, rollback),
        editor.el,
        h('div', { class: 'card-foot' },
          h('span', { class: 'hint' }, 'Runs at once, no confirmation box. Use System.debug() to print values. ', h('kbd', {}, 'Ctrl'), '+', h('kbd', {}, 'Enter'), ' run'),
          h('span', { class: 'spacer' }),
          button('Debug Logs', () => ctx.openTool('debug-logs'), { kind: 'ghost', title: 'Turn on debug logging, see all logs' }),
          executeButton)
      ),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Result')), resultHost)
    );

    async function execute() {
      const code = editor.value.trim();
      if (!code || running) return;
      // Read once: toggling "Roll back" during the run must not shift the shown line numbers.
      const wrapped = rollback.input.checked;
      const body = wrapped ? wrapWithRollback(code) : code;
      const encodedLength = encodeURIComponent(body).length;
      if (encodedLength > MAX_ENCODED_CODE) {
        replace(resultHost, errorBox(new Error(`Code is too long for one request: ${encodedLength} characters once encoded for the URL (max ${MAX_ENCODED_CODE}; spaces, quotes and line breaks count 3 each). Shorten it or move the logic into a class.`)));
        return;
      }
      running = true;
      let runId = null; // set once the run starts
      executeButton.disabled = true;
      try {
        const wantLog = openLog.input.checked;
        const user = await currentUser(client);
        // Unknown logging status (query failed) counts as "on": we never turn logging on blindly.
        const logging = wantLog ? await debugLoggingState(client, user.id).catch(() => ({ active: true, flag: null })) : null;
        const enableLogging = wantLog && !logging.active;
        // No confirmation box (user decision 2026-12-28): the developer who presses Execute knows
        // what the code does. Rollback and "Open log" still work as before.
        runId = ++runSeq;
        lastRun = editor.value;
        syncTab();
        let loggingWarning = null;
        if (enableLogging) {
          replace(resultHost, spinner('Turning on debug logging…'));
          try {
            await enableTraceFlag(client, user.id, logging.flag, AUTO_LOGGING_MINUTES);
          } catch (error) {
            // The code still runs; the result explains why there is no log.
            loggingWarning = `Debug logging could not be turned on: ${error.message}`;
          }
        }
        const loggingOn = wantLog && !loggingWarning;
        replace(resultHost, spinner('Running…'));
        const before = loggingOn ? await listLogs(client, { userId: user.id, limit: 1 }).catch(() => []) : [];
        // A GET that runs code (see lib/request-guard.js); this tool sends it without a box by user decision.
        const result = await client.request('GET', `${client.base}/tooling/executeAnonymous/?anonymousBody=${encodeURIComponent(body)}`, { confirmed: true });
        const offset = wrapped ? ROLLBACK_LINE_OFFSET : 0;
        const line = result.line > 0 ? Math.max(1, result.line - offset) : null;
        const ok = result.compiled && result.success;
        const summary = h('div', { class: ok ? 'info-box' : 'error-box' },
          h('strong', {}, ok ? '✓ Success' : result.compiled ? '✕ Runtime error' : '✕ Compile error'),
          ok ? null : keyValueTable([
            ['Line', line ? `${line}${result.column > 0 ? `, column ${result.column}` : ''}` : null],
            ['Problem', result.compileProblem || result.exceptionMessage],
            ['Stack trace', result.exceptionStackTrace ? h('pre', { class: 'mono small' }, result.exceptionStackTrace) : null]
          ]));
        if (!wantLog) {
          replace(resultHost, summary);
          return;
        }
        if (loggingWarning) {
          replace(resultHost, summary, h('div', { class: 'warn-box' }, loggingWarning, ' ', button('Open Debug Logs', () => ctx.openTool('debug-logs'), { kind: 'secondary' })));
          return;
        }
        if (!result.compiled) {
          // The code never started, so Salesforce saves no debug log: show the error only.
          replace(resultHost, summary, h('div', { class: 'muted small' }, 'Compile errors stop the code before it runs, so there is no debug log. Fix the line above and run again.'));
          return;
        }
        // The result is final: allow the next run while the log is still being looked up.
        running = false;
        executeButton.disabled = false;
        replace(resultHost, summary, spinner('Looking for the debug log (up to 10 s)…'));
        const isCurrent = () => runId === runSeq;
        const log = await findNewLog(user.id, before[0]?.Id, isCurrent);
        if (!isCurrent()) return;
        if (log) {
          const text = await logBody(client, log.Id);
          if (!isCurrent()) return;
          replace(resultHost, summary, logViewer(text, { fileName: logFileName(log), lineOffset: offset, onFindInCode: (line) => ctx.openTool('code-search', { query: line, mode: 'code' }) }));
        } else {
          replace(resultHost, summary, h('div', { class: 'warn-box' },
            'No debug log found for this run yet. Open Debug Logs and refresh in a few seconds.',
            ' ',
            button('Open Debug Logs', () => ctx.openTool('debug-logs'), { kind: 'secondary' })));
        }
      } catch (error) {
        if (runId === null || runId === runSeq) replace(resultHost, errorBox(error));
      } finally {
        if (runId === null || runId === runSeq) {
          running = false;
          executeButton.disabled = false;
        }
      }
    }

    // Salesforce saves the log a moment after the run (longer on busy orgs); check for about 10 seconds.
    async function findNewLog(userId, previousId, isCurrent) {
      const waits = [0, 500, 800, 1200, 1500, 2000, 2000, 2000];
      for (const wait of waits) {
        if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
        if (!isCurrent()) return null;
        const [latest] = await listLogs(client, { userId, limit: 1 }).catch(() => []);
        if (latest && latest.Id !== previousId) return latest;
      }
      return null;
    }

    // Reopened tab: the code typed last time comes back (counts as already run: no orange dot).
    const saved = ctx.savedState;
    if (saved && typeof saved.code === 'string') {
      editor.value = saved.code;
      lastRun = saved.code;
      if (typeof saved.rollback === 'boolean') rollback.input.checked = saved.rollback;
      if (typeof saved.openLog === 'boolean') openLog.input.checked = saved.openLog;
    }

    return {
      el,
      show() {},
      // Remembered with the open tabs: the code and the two switches, never results or logs.
      getState: () => ({ code: editor.value, rollback: rollback.input.checked, openLog: openLog.input.checked })
    };
  }
};
