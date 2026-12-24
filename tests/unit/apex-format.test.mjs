import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatApex, tokenizeApex } from '../../extension/lib/apex-format.js';

const sameCode = (a, b) => {
  const values = (text) => tokenizeApex(text).map((t) => (t.type === 'soql' || t.type === 'block-comment' ? t.value.replace(/\s+/g, ' ') : t.value));
  assert.deepEqual(values(a), values(b));
};

test('indents blocks and puts braces in K&R style', () => {
  const out = formatApex('public class A\n{\npublic void run(){\nif(x){y();}else{z();}\n}\n}');
  assert.equal(out, 'public class A {\n    public void run() {\n        if (x) {\n            y();\n        } else {\n            z();\n        }\n    }\n}\n');
});

test('spaces operators, commas and for-each colon', () => {
  const out = formatApex('for(Account a:rows){Integer n=a.Count__c==null?0:1;foo(a,n);}');
  assert.equal(out, 'for (Account a : rows) {\n    Integer n = a.Count__c == null ? 0 : 1;\n    foo(a, n);\n}\n');
});

test('keeps SOQL, strings and comments untouched', () => {
  const src = "List<Account> r = [SELECT Id FROM Account WHERE Name = :name AND Type IN :types];\nString s = 'a{b}c // not a comment'; // real comment";
  const out = formatApex(src);
  assert.ok(out.includes('[SELECT Id FROM Account WHERE Name = :name AND Type IN :types]'));
  assert.ok(out.includes("'a{b}c // not a comment'; // real comment"));
  sameCode(src, out);
});

test('property accessors, empty blocks and collection initializers stay on one line', () => {
  const out = formatApex("public class A{public String name{get;set;}\npublic class B{}\nSet<String> s=new Set<String>{'a','b'};}");
  assert.equal(out, "public class A {\n    public String name { get; set; }\n    public class B {}\n    Set<String> s = new Set<String>{'a', 'b'};\n}\n");
});

test('multi-line annotation parameters do not indent the method', () => {
  const out = formatApex("public class A {\n@InvocableMethod(\nlabel='X'\n)\npublic static void run() {}\n}");
  assert.equal(out, "public class A {\n    @InvocableMethod(\n        label='X'\n    )\n    public static void run() {}\n}\n");
});

test('keeps the author line breaks with a continuation indent, and collapses extra blank lines', () => {
  const out = formatApex('void a() {\nfoo(1,\n2);\n\n\n\nbar();\n}');
  assert.equal(out, 'void a() {\n    foo(1,\n        2);\n\n    bar();\n}\n');
});

test('formatting twice gives the same result and never changes the code', () => {
  const src = "trigger T on Case (before insert) {\nswitch on x { when 'a' { do1(); } when else { do2(); } }\ntry{update rows;}catch(DmlException e){log(e);}finally{done();}\n}";
  const once = formatApex(src);
  assert.equal(formatApex(once), once);
  sameCode(src, once);
});

test('tab indentation option', () => {
  assert.equal(formatApex('class A{void b(){}}', { indent: '\t' }), 'class A {\n\tvoid b() {}\n}\n');
});
