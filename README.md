# Org Studio for Salesforce

Org Studio for Salesforce is a Chrome extension for Salesforce developers and admins. It puts the everyday developer tools in one browser tab: SOQL, code search, debug logs, Anonymous Apex, REST calls, schema and metadata.

It uses the Salesforce login you already have in Chrome. There is no separate login, no Connected App, no server and no tracking. Everything runs locally in your browser.

## Why use it

- **One tab instead of many**: SOQL, Apex, debug logs, tests, REST and schema without switching between Setup, the Developer Console and other tools.
- **No setup**: uses your existing Chrome login. No Connected App, no CLI, no password.
- **Private**: no server and no tracking. Your session and data never leave your browser except to your own Salesforce org.
- **Safe by default**: every change asks first, and Production orgs require typing `PRODUCTION`.
- **Free and open source** (MIT).

## Features

**Query and data**
- **SOQL Editor**: query tabs, autocomplete for objects, fields, relationships and picklist values, field list, formatting, Tooling API and deleted records, paging, history and saved queries. The Fields / History / Saved panel can be hidden with the handle on its edge to give the editor and results the full width. The query part stays in place while only the results scroll; a drag bar sets the editor height and ⤢ expands the results to the full height. Long values show on one line (click a cell to see it whole, or switch on Wrap). Query tabs, work tabs and org tabs can be dragged into any order. Clicking a record Id offers Show all data, Query record, View in Salesforce (Lightning Experience) and Copy Id. Open tabs come back for each org after you close the workspace: work tabs in the same order (with the text typed in Anonymous Apex, REST Explorer and JSON) and SOQL query tabs. Only text is kept, never results; a tool loads its data only when you open its tab. This can be switched off in Settings.
- **Results**: copy for Excel, CSV or JSON, download CSV or JSON, and filter the loaded rows.
- **Record Viewer**: open any record by Id or name, with field labels and types.

**Code**
- **Code Search**: one search bar for Apex classes, triggers, Lightning Web Components, Aura components, Visualforce pages and components, and static resources. Search by name or by any text inside the code.
- **Find a debug message**: paste a line from a debug log and Code Search finds the code that printed it, opened at the right line.
- **Apex Classes and Triggers**: code viewer with syntax highlighting and code coverage.
- **Lightning Web Components, Aura Components, Visualforce Pages and Components**: browse each type, open a bundle and switch between its files, with line numbers, copy and download.
- **Flows**: definitions, versions and a metadata summary.
- **Apex Tests and Coverage**: find the org's test classes, run whole classes or single test methods (after confirmation), see pass or fail with message and stack trace, reopen recent runs. The Coverage tab shows coverage per class and trigger, the org-wide percent, and the code with covered lines in green and not covered lines in red, plus which tests cover it.
- **Where Is This Used**: pick an Apex class, trigger, custom field, custom object, flow, component, page, custom label or static resource and see what uses it and what it uses, from Salesforce's own dependency list. Standard fields and names built at run time are not in that list; a button searches the code for them.

**Debug**
- **Debug Logs**: turn debug logging on or off for your user, then list, read, filter, download and delete logs. Logging started by the Developer Console is recognised.
- **Anonymous Apex**: run Apex with an optional automatic rollback and see the debug output of the run. Execute runs at once, without a confirmation box. "Open log" turns debug logging on for you (30 minutes) when it is off.

**API and schema**
- **REST Explorer**: send GET, POST, PATCH, PUT, DELETE and HEAD requests, with history and saved requests.
- **API Explorer**: browse the REST resources of the org and run a read-only endpoint check.
- **Objects and Fields, Describe, Record Types and Picklists, Validation Rules**.
- **Metadata Explorer**: describe, list and read metadata.
- **Profiles and Permission Sets**: system, object and field permissions, and assigned users.
- **Org Info and Limits**.

**Workspace**
- Several orgs open side by side.
- Short names (aliases) for orgs: double-click an org tab or press F2 to rename it, so similar org names are easy to tell apart.
- Editor-style tabs with a right-click menu (close, close others, close to the right or left).
- Light, dark and system themes.
- The left menu can be hidden to get more space.

**Utilities**
- JSON Formatter, SOQL Formatter and Apex Formatter. These work offline. The Apex Formatter fixes indentation, braces and spacing without changing the code itself.
- Settings, with backup and restore of your saved queries.

## Installation

Org Studio is not on the Chrome Web Store yet. Install it from this repository:

1. Download this repository (**Code > Download ZIP**) and unzip it, or clone it:
   ```
   git clone https://github.com/ParthsinhRajavat/org-studio-for-salesforce.git
   ```
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the `extension` folder.
5. Pin Org Studio from the extensions menu.

To update, download or pull the latest version, then click the reload button on the Org Studio card in `chrome://extensions`. Your settings and saved queries are kept.

## Getting started

1. Log in to a Salesforce org in Chrome as usual.
2. Open any page of that org and click the Org Studio icon.
3. Click **Open Workspace**.
4. Press `/` to search code, or pick a tool from the left menu.

To work with another org, log in to it in the same Chrome profile and click **+** in the header.

## Security and privacy

- **Login**: Org Studio uses your existing Salesforce session. The session is read by the extension's background worker only when a request is made. It is never stored, never shown, and only sent to the same org's Salesforce API.
- **Permissions**: you only see and change what your Salesforce user is allowed to.
- **Confirmations**: every create, update or delete, and an Anonymous Apex run sent from the REST Explorer, asks for confirmation first. The Anonymous Apex tool itself runs at once when you press Execute (you wrote the code), with rollback on by default. Production orgs require typing `PRODUCTION`. The background worker refuses any change that was not confirmed. Links inside API answers only run plain REST reads; anything else is filled in for you to send on purpose. Running Apex tests and aborting a test run also ask first. Code Search, Where Is This Used, describe calls and the other read tools never change data.
- **Read-only Metadata API**: only describe, list and read operations are allowed.
- **No redirects**: requests that carry your session never follow a redirect.
- **Strict page policy**: extension pages run only their own scripts (no inline or remote code, no plugins, no framing, no form posts).
- **Local data**: settings, query history, saved queries and the text of your open tabs are stored only in your browser (never query results). Authorization and Cookie header lines are never kept in history. History can be turned off.
- **Exports**: CSV and Excel copies guard against spreadsheet formulas.
- **No outside services**: no server, no analytics and no third-party code. The extension has no runtime dependencies. The only third-party files are the icons listed under Credits.

### Browser permissions

| Permission | Why it is needed |
|---|---|
| `cookies` | Read the Salesforce session of the org you are working with, at request time |
| `storage` | Save settings, history and saved queries locally |
| `activeTab` | Detect which org and record the current tab shows |
| Salesforce domains | Call the Salesforce APIs of your own orgs |

## Development

Requirements: Node.js 18 or later. There are no npm dependencies and no build step; the extension runs straight from the `extension` folder.

```
npm test            # unit tests
npm run test:e2e    # end-to-end tests in Chromium against a local mock Salesforce
```

The end-to-end tests use Playwright. Run `npx playwright install chromium` once, or set `PLAYWRIGHT_PATH` to a `playwright-core` folder. The tests never connect to a real org.

### Project structure

```
extension/
  manifest.json
  background/     service worker: the only place that reads the session and calls Salesforce
  lib/            shared modules (API client, SOQL tools, autocomplete, code search, Apex formatter, log parser, editor)
  popup/          toolbar popup
  workspace/      main workspace page
    tools/        one module per tool
tests/
  unit/           Node test runner
  e2e/            Playwright runner and mock Salesforce server
scripts/          icon generator
```

## Limitations

- Static resource contents are not included in Code Search.
- Code inside installed (managed) packages is usually locked by Salesforce and cannot be read.
- Query results are not kept after the workspace tab is closed (open tabs and their text are).
- Where Is This Used relies on Salesforce's dependency list, which returns at most 2,000 rows per lookup and does not cover standard fields and objects, dynamic references or every metadata type.
- Apex Tests lists only the org's own test classes (installed package tests cannot be read).

## Feedback

Found a bug or have an idea? Open an [issue](https://github.com/ParthsinhRajavat/org-studio-for-salesforce/issues). Pull requests are welcome.

## License

[MIT](LICENSE), except the icons in `extension/icons/salesforce/` (see Credits).

## Credits

The tool icons in `extension/icons/salesforce/` are from the [Salesforce Lightning Design System](https://www.lightningdesignsystem.com/) (`@salesforce-ux/icons` 10.18.1), copyright Salesforce, used unchanged under the [Creative Commons Attribution-NoDerivatives 4.0 License](https://creativecommons.org/licenses/by-nd/4.0/) (see `extension/icons/salesforce/LICENSE.txt`). Their background colors are the official ones from `@salesforce-ux/design-system`. This project is not made, endorsed or supported by Salesforce.
