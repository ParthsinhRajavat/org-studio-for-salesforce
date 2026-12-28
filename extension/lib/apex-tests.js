// Apex test helpers (pure, unit tested): find test classes and test methods in Apex source,
// build the body for the Tooling API runTestsAsynchronous call, and coverage math.
// Everything here works on data Salesforce returned; nothing calls an outside service.

// Removes comments and string literals so words inside them ("@isTest" in a comment) are not counted.
// Line breaks are kept, so positions still map to the same lines.
export function stripApexNoise(source) {
  // One pass, so "//" inside a string ('https://…') is not taken for a comment and the other way round.
  return String(source || '').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'/g, (part) => {
    if (part.startsWith('/*')) return part.replace(/[^\n]/g, ' ');
    if (part.startsWith('//')) return '';
    return "''";
  });
}

// A class is a test class when @isTest stands before its first "class" keyword
// (e.g. "@isTest private class InvoiceServiceTest", "@IsTest(SeeAllData=true) public class ...").
export function isTestClass(source) {
  const code = stripApexNoise(source);
  const classAt = code.search(/\bclass\b/i);
  if (classAt < 0) return false;
  return /@istest\b/i.test(code.slice(0, classAt));
}

// Names of test methods: methods with @isTest among their annotations (also next to others such as
// @SuppressWarnings, in any order), or the old "testMethod" modifier. @TestSetup methods are not tests.
export function findTestMethods(source) {
  const code = stripApexNoise(source);
  const names = [];
  const pattern = /((?:@\w+\b(?:\s*\([^)]*\))?\s*)*)((?:\b(?:public|private|global|protected|static|testmethod|override|virtual)\b\s*)*)\bvoid\s+(\w+)\s*\(/gi;
  let match;
  while ((match = pattern.exec(code))) {
    const annotations = match[1] || '';
    const annotated = /@istest\b/i.test(annotations) && !/@testsetup\b/i.test(annotations);
    const legacy = /\btestmethod\b/i.test(match[2] || '');
    if ((annotated || legacy) && !names.includes(match[3])) names.push(match[3]);
  }
  return names;
}

// selection: [{ classId, methods: null | [names] }]; null = every test method of the class.
// Whole classes only -> { classids: 'id,id' }; any method subset -> { tests: [{ classId, testMethods? }] }.
export function buildRunBody(selection) {
  const entries = (selection || []).filter((entry) => entry && entry.classId);
  if (!entries.length) throw new Error('Select at least one test class.');
  if (entries.every((entry) => !entry.methods)) return { classids: entries.map((entry) => entry.classId).join(',') };
  return {
    tests: entries.map((entry) => (entry.methods ? { classId: entry.classId, testMethods: [...entry.methods] } : { classId: entry.classId }))
  };
}

// Percent of covered lines, rounded down to one decimal like Salesforce shows it; null when there are no lines.
export function coveragePercent(covered, uncovered) {
  const total = (Number(covered) || 0) + (Number(uncovered) || 0);
  if (!total) return null;
  return Math.floor(((Number(covered) || 0) / total) * 1000) / 10;
}

// Coloring: below 75% fails a deployment to Production, so it is shown as a problem.
export function coverageLevel(percent) {
  if (percent === null || percent === undefined) return 'none';
  if (percent < 75) return 'low';
  if (percent < 90) return 'ok';
  return 'good';
}

// Line numbers from the Coverage field ({ coveredLines: [], uncoveredLines: [] }) as two clean sorted lists.
export function coverageLines(coverage) {
  const clean = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  return { covered: clean(coverage?.coveredLines), uncovered: clean(coverage?.uncoveredLines) };
}

const QUEUE_DONE = new Set(['Completed', 'Failed', 'Aborted']);

// Run state from ApexTestQueueItem rows (one per class): finished when every class is done.
export function runProgress(queueItems) {
  const items = queueItems || [];
  const done = items.filter((item) => QUEUE_DONE.has(item.Status)).length;
  return { total: items.length, done, finished: items.length > 0 && done === items.length };
}

// Counts per outcome from ApexTestResult rows.
export function summarizeResults(results) {
  const summary = { total: 0, pass: 0, fail: 0, other: 0, timeMs: 0 };
  for (const result of results || []) {
    summary.total++;
    if (result.Outcome === 'Pass') summary.pass++;
    else if (result.Outcome === 'Fail' || result.Outcome === 'CompileFail') summary.fail++;
    else summary.other++;
    summary.timeMs += Number(result.RunTime) || 0;
  }
  return summary;
}
