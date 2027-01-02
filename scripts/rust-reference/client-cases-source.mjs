import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { parsers } from '../../standalone/node_modules/prettier/plugins/babel.mjs';

const modules = new Map();
const sourceRoots = new Set(['test', 'before', 'after', 'beforeEach', 'afterEach']);
const providerSources = new Set(['../pi-local.js', '../pi-probe.js', '../rex-monitor.js']);

function* walk(node) {
  if (!node?.type) return;
  yield node;
  for (const [key, value] of Object.entries(node)) {
    if (['loc', 'comments', 'leadingComments', 'trailingComments', 'tokens'].includes(key)) continue;
    // A literal key such as { start: 'task' } does not invoke the imported
    // server helper. Keep computed keys and the value of shorthand properties.
    if (key === 'key' && node.type === 'ObjectProperty' && !node.computed) continue;
    if (Array.isArray(value)) {
      for (const child of value) yield* walk(child);
    } else {
      yield* walk(value);
    }
  }
}

function moduleInfo(path) {
  if (modules.has(path)) return modules.get(path);
  const source = readFileSync(path, 'utf8');
  const ast = parsers.babel.parse(source).program;
  const imports = new Map();
  const declarations = new Map();
  const hooks = [];
  for (const top of ast.body) {
    const node = top.declaration || top;
    if (node.type === 'ImportDeclaration') {
      for (const item of node.specifiers) {
        imports.set(item.local.name, {
          source: node.source.value,
          imported: item.imported?.name ?? item.local.name,
        });
      }
    }
    if (node.type === 'FunctionDeclaration') declarations.set(node.id.name, node);
    if (node.type === 'VariableDeclaration') {
      for (const definition of node.declarations) {
        if (definition.id.type === 'Identifier') declarations.set(definition.id.name, definition.init);
      }
    }
    if (node.type === 'ExpressionStatement' && node.expression.type === 'CallExpression' &&
        ['before', 'beforeEach', 'after', 'afterEach'].includes(node.expression.callee.name)) {
      hooks.push(node.expression);
    }
  }
  const info = { path, source, ast, declarations, imports, hooks };
  modules.set(path, info);
  return info;
}

function tag(evidence, kind, info, node) {
  const file = info.path.split('/standalone/').at(-1).replace(/^standalone\//, '');
  const item = `${file}:${node.loc.start.line}`;
  if (!evidence[kind]) evidence[kind] = [];
  if (!evidence[kind].includes(item)) evidence[kind].push(item);
}

function inspect(info, root, evidence, visited) {
  if (!root || visited.has(root)) return;
  visited.add(root);
  for (const node of walk(root)) {
    if (node.type === 'StringLiteral') {
      const value = node.value;
      if (/^(?:\.\.\/)?(?:server|workspace|link-client|vk)\.js$/.test(value)) tag(evidence, 'nodeCommand', info, node);
      if (/^(?:veritas|private-reviews)\.sqlite$/.test(value)) tag(evidence, 'nodeStorage', info, node);
      if (value === '../store.js' || value === 'node:sqlite') tag(evidence, 'nodeStorage', info, node);
      if (value.endsWith('/sandbox-exec')) tag(evidence, 'macSandbox', info, node);
      if (value === 'playwright') tag(evidence, 'browser', info, node);
      if (value === 'rehearse' && info.path.endsWith('/browser-work.test.js')) tag(evidence, 'browser', info, node);
      if (/^https?:\/\//.test(value) && !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?=[:/]|$)/.test(value)) {
        tag(evidence, 'nonLoopbackLiteral', info, node);
      }
    }
    if (node.type !== 'Identifier') continue;
    if (node.name === 'VERITAS_TEST_NATIVE') tag(evidence, 'nativeAware', info, node);
    if (node.name === 'VERITAS_TEST_CLI') tag(evidence, 'nativeCli', info, node);
    if (node.name === 'TEST_WEBKIT' && info.path.endsWith('.test.js')) tag(evidence, 'optionalWebKit', info, node);
    if (node.name === 'VK_ALL_TASK_LINKS') tag(evidence, 'fullTaskLinks', info, node);
    if (node.name === 'TEST_PI') tag(evidence, 'optionalPi', info, node);
    if (node.name === 'TEST_REX') tag(evidence, 'installedRex', info, node);
    const imported = info.imports.get(node.name);
    if (!imported) {
      inspect(info, info.declarations.get(node.name), evidence, visited);
      continue;
    }
    if (imported.source === './support.js') {
      if (imported.imported === 'start') tag(evidence, 'server', info, node);
      if (imported.imported === 'inviteEditor') tag(evidence, 'nodeStorage', info, node);
      if (imported.imported === 'launch') tag(evidence, 'browser', info, node);
      continue;
    }
    if (imported.source === './browser-fixture.js' || imported.source === 'playwright') tag(evidence, 'browser', info, node);
    if (imported.source === '../store.js' || imported.source === 'node:sqlite') tag(evidence, 'nodeStorage', info, node);
    if (providerSources.has(imported.source)) tag(evidence, 'referenceProvider', info, node);
    if (imported.source.startsWith('./') && imported.source.endsWith('.js')) {
      const linked = moduleInfo(resolve(dirname(info.path), imported.source));
      inspect(linked, linked.declarations.get(imported.imported), evidence, visited);
    }
  }
}

function subtestName(node, variables) {
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'Identifier' && Object.hasOwn(variables, node.name)) return variables[node.name];
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    return subtestName(node.left, variables) + subtestName(node.right, variables);
  }
  if (node.type === 'ConditionalExpression') {
    return subtestName(subtestName(node.test, variables) ? node.consequent : node.alternate, variables);
  }
  throw Error(`Unresolved subtest expression at line ${node.loc.start.line}`);
}

function subtests(callback, parentName) {
  const theme = parentName.endsWith('dark') ? 'dark' : 'light';
  const cases = [];
  const parameter = callback.params[0]?.name;
  if (!parameter) return cases;
  for (const node of walk(callback.body)) {
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' ||
        node.callee.property.name !== 'test') continue;
    const isSubtest = node.callee.object.name === parameter;
    if (!isSubtest) continue;
    const usesDark = [...walk(node.arguments[0])].some(child => child.type === 'Identifier' && child.name === 'dark');
    for (const dark of usesDark ? [false, true] : [theme === 'dark']) {
      cases.push({ name: subtestName(node.arguments[0], { theme, dark }), line: node.loc.start.line });
    }
  }
  return cases;
}

export function analyze(row) {
  const info = moduleInfo(row.file);
  const registration = [...walk(info.ast)].find(node => node.type === 'CallExpression' &&
    node.loc.start.line === row.line &&
    (sourceRoots.has(node.callee.name) || node.callee.object?.name === 'test'));
  const callback = registration?.arguments.findLast(node => node.type.endsWith('FunctionExpression'));
  if (!callback) throw Error(`Cannot inspect ${row.file}:${row.line}`);
  const evidence = {};
  const inspected = new Set();
  inspect(info, callback, evidence, inspected);
  for (const hook of info.hooks) inspect(info, hook, evidence, inspected);
  return { evidence, subtests: subtests(callback, row.name) };
}
