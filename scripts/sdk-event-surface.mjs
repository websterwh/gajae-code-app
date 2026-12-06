#!/usr/bin/env node
// Compare installed SDK declarations, independent of the app's hand-written
// field list. This is a review gate, not an attempt to infer event semantics.
import fs from 'node:fs/promises';
import path from 'node:path';

import ts from 'typescript';

const sources = [
  ['@gajae-code/coding-agent', 'dist/types/session/agent-session.d.ts', 'AgentSessionEvent'],
  ['@gajae-code/agent-core', 'dist/types/types.d.ts', 'AgentEvent'],
  ['@gajae-code/ai', 'dist/types/types.d.ts', 'AssistantMessageEvent'],
];

function tokens(source) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source);
  const values = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) values.push(scanner.getTokenText());
  return values.join(' ');
}

const declarations = {};
for (const [pkg, relative, name] of sources) {
  const file = path.join('node_modules', pkg, relative);
  const source = await fs.readFile(file, 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const declaration = ast.statements.find((node) => ts.isTypeAliasDeclaration(node) && node.name.text === name);
  if (!declaration) throw new Error('SDK event declaration not found: ' + name);
  const members = ts.isUnionTypeNode(declaration.type) ? declaration.type.types : [declaration.type];
  const events = {};
  for (const member of members) {
    const field = ts.isTypeLiteralNode(member) && member.members.find((item) =>
      ts.isPropertySignature(item) && item.name && item.name.getText(ast) === 'type');
    const key = field && field.type && ts.isLiteralTypeNode(field.type) && ts.isStringLiteral(field.type.literal)
      ? field.type.literal.text : member.getText(ast).slice(0, 100);
    if (Object.hasOwn(events, key)) throw new Error('Duplicate SDK event member: ' + name + '/' + key);
    events[key] = tokens(member.getText(ast));
  }
  declarations[name] = events;
}

const sdkVersion = JSON.parse(await fs.readFile(path.join('node_modules', '@gajae-code/coding-agent', 'package.json'), 'utf8')).version;
const snapshot = JSON.stringify({ sdkVersion, declarations }, null, 2) + '\n';
const [mode, target] = process.argv.slice(2);
if (!target || !['--snapshot', '--compare'].includes(mode)) throw new Error('Usage: sdk-event-surface.mjs --snapshot|--compare <file>');
if (mode === '--snapshot') {
  await fs.writeFile(target, snapshot);
} else {
  const baseline = JSON.parse(await fs.readFile(target, 'utf8'));
  if (!baseline.sdkVersion || !baseline.declarations) throw new Error('SDK event snapshot lacks versioned declarations.');
  let changes = 0;
  let reviewed = 0;
  for (const name of Object.keys(declarations)) {
    const previous = baseline.declarations[name] ?? {};
    const current = declarations[name];
    for (const key of new Set([...Object.keys(previous), ...Object.keys(current)])) {
      if (previous[key] === current[key]) continue;
      // Exact reviewed additive change: the adapter handles this field without
      // forwarding its opaque diagnostic. Never accept unrelated drift, or
      // extend this allowance to a different release pair.
      if (baseline.sdkVersion === '0.20.0' && sdkVersion === '0.22.3'
        && name === 'AgentSessionEvent' && key === 'auto_compaction_end'
        && typeof previous[key] === 'string' && typeof current[key] === 'string') {
        const anchor = tokens('errorMessage?: string;');
        const insertion = tokens('publicationError?: unknown;');
        if (previous[key].split(anchor).length === 2
          && current[key] === previous[key].replace(anchor, anchor + ' ' + insertion)) {
          reviewed++;
          console.log('REVIEWED AgentSessionEvent/auto_compaction_end: publicationError?: unknown');
          continue;
        }
      }
      // 0.22.4 removed this exact diagnostic; the adapter still handles
      // errorMessage/aborted, and retains the legacy warning for 0.22.3.
      if (baseline.sdkVersion === '0.22.3' && sdkVersion === '0.22.4'
        && name === 'AgentSessionEvent' && key === 'auto_compaction_end'
        && typeof previous[key] === 'string' && typeof current[key] === 'string') {
        const field = tokens('publicationError?: unknown;');
        if (previous[key].split(' ' + field).length === 2
          && current[key] === previous[key].replace(' ' + field, '')) {
          reviewed++;
          console.log('REVIEWED AgentSessionEvent/auto_compaction_end: removed publicationError');
          continue;
        }
      }
      changes++;
      console.error(name + '/' + key + ': ' + (!Object.hasOwn(previous, key) ? 'added' : !Object.hasOwn(current, key) ? 'removed' : 'payload changed'));
    }
  }
  if (changes) throw new Error(changes + ' SDK event changes require adapter review before automatic deployment.');
  console.log(reviewed ? 'SDK event declarations match, with ' + reviewed + ' reviewed change.' : 'SDK event declaration surfaces are unchanged.');
}
