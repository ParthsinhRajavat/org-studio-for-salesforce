// Anonymous Apex: runs code with confirmation (it can change data), optional automatic rollback,
// then shows the compile/run result and the debug log of that run.

import { h, replace, button, spinner, errorBox, emptyState, keyValueTable } from '../../lib/dom.js';
import { createCodeEditor } from '../../lib/editor.js';
import { wrapWithRollback, ROLLBACK_LINE_OFFSET } from '../../lib/apex-log.js';
import { toolHeader, check } from './common.js';
import { logViewer } from './log-viewer.js';
import { currentUser, userTraceFlag, listLogs, logBody } from './debug-common.js';

const DEFAULT_CODE = "List<Account> accounts = [SELECT Id, Name FROM Account ORDER BY CreatedDate DESC LIMIT 5];\nSystem.debug('Found ' + accounts.size() + ' accounts');\nfor (Account account : accounts) {\n  System.debug(account.Name);\n}";
const MAX_URL_CODE = 12000;

export default {
  create(ctx) {
    const { client } = ctx;
    const rollback = check('Roll back all changes after the run', { checked: true, title: 'Wraps the code in a Savepoint and rolls back at the end. Turn off for code with class definitions or callouts.' });
    const editor = createCodeEditor({ value: DEFAULT_CODE, language: 'apex', onRun: () => execute(), onChange: () => syncTab(), minHeight: 220, ariaLabel: 'Anonymous Apex' });
    let lastRun = DEFAULT_CODE;
    const syncTab = () => ctx.setDirty?.(editor.value.trim() !== lastRun.trim());
    ctx.setTitle?.(ctx.tabNumber > 1 ? `anonymous-${ctx.tabNumber}.apex` : 'anonymous.apex');
    const resultHost = h('div', { class: 'stack' }, emptyState('Run code to see the result and its debug output.'));
    const executeButton = button('Execute', () => execute(), { kind: 'primary', icon: '▶', title: 'Execute (Ctrl+Enter)' });
    let running = false;

    const el = h('div', { class: 'stack' },
      toolHeader('Anonymous Apex', 'Run Apex and read its debug output'),
      h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', {}, 'Code'), h('span', { class: 'spacer' }), rollback),
        editor.el,
        h('div', { class: 'card-foot' },
          h('span', { class: 'hint' }, 'Every run asks for confirmation. Use System.debug() to print values. ', h('kbd', {}, 'Ctrl'), '+', h('kbd', {}, 'Enter'), ' run'),
          h('span', { class: 'spacer' }),
          button('Debug Logs', () => ctx.openTool('debug-logs'), { kind: 'ghost', title: 'Turn on debug logging, see all logs' }),
          executeButton)
      ),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Result')), resultHost)
    );

    async function execute() {
      const code = editor.value.trim();
      if (!code || running) return;
      const body = rollback.input.checked ? wrapWithRollback(code) : code;
      if (body.length > MAX_URL_CODE) {
        replace(resultHost, errorBox(new Error(`Code is too long for one request (${body.length} characters, max ${MAX_URL_CODE}).`)));
        return;
      }
      const note = rollback.input.checked ? 'Changes are rolled back at the end (Savepoint).' : 'NO rollback: data changes made by this code are saved.';
      if (!(await ctx.confirmWrite(`Execute Anonymous Apex\n${note}\n\n${code.slice(0, 1200)}${code.length > 1200 ? '\n…' : ''}`, 'Run Anonymous Apex'))) return;
      running = true;
      lastRun = editor.value;
      syncTab();
      executeButton.disabled = true;
      replace(resultHost, spinner('Running…'));
      try {
        const user = await currentUser(client);
        const before = await listLogs(client, { userId: user.id, limit: 1 }).catch(() => []);
        const result = await client.get(`${client.base}/tooling/executeAnonymous/?anonymousBody=${encodeURIComponent(body)}`);
        const offset = rollback.input.checked ? ROLLBACK_LINE_OFFSET : 0;
        const line = result.line > 0 ? Math.max(1, result.line - offset) : null;
        const ok = result.compiled && result.success;
        const summary = h('div', { class: ok ? 'info-box' : 'error-box' },
          h('strong', {}, ok ? '✓ Success' : result.compiled ? '✕ Runtime error' : '✕ Compile error'),
          ok ? null : keyValueTable([
            ['Line', line ? `${line}${result.column > 0 ? `, column ${result.column}` : ''}` : null],
            ['Problem', result.compileProblem || result.exceptionMessage],
            ['Stack trace', result.exceptionStackTrace ? h('pre', { class: 'mono small' }, result.exceptionStackTrace) : null]
          ]));
        replace(resultHost, summary, spinner('Looking for the debug log…'));
        const log = await findNewLog(user.id, before[0]?.Id);
        if (log) {
          const text = await logBody(client, log.Id);
          replace(resultHost, summary, logViewer(text, { fileName: `${log.Id}.log`, lineOffset: offset, onFindInCode: (line) => ctx.openTool('code-search', { query: line, mode: 'code' }) }));
        } else {
          const flag = await userTraceFlag(client, user.id).catch(() => null);
          replace(resultHost, summary, h('div', { class: 'warn-box' },
            flag?.active ? 'No debug log found for this run yet. Open Debug Logs and refresh in a few seconds.' : 'No debug log was saved because debug logging is off for you.',
            ' ',
            button(flag?.active ? 'Open Debug Logs' : 'Turn on debug logging', () => ctx.openTool('debug-logs'), { kind: 'secondary' })));
        }
      } catch (error) {
        replace(resultHost, errorBox(error));
      } finally {
        running = false;
        executeButton.disabled = false;
      }
    }

    // The log can take a moment to be saved; try a few times.
    async function findNewLog(userId, previousId) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const [latest] = await listLogs(client, { userId, limit: 1 }).catch(() => []);
        if (latest && latest.Id !== previousId) return latest;
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      return null;
    }

    return { el, show() {} };
  }
};
