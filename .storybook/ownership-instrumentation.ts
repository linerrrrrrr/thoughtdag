import type { NodePath, PluginObj, types as BabelTypes } from '@babel/core';
import inventory from '../workbench/generated/inventory.json';

// Only compiled into the workbench. Use source symbols before React Refresh or
// production minification changes them; different scenarios may share a renderer.
const modules = new Map<string, Map<string, string>>();
for (const item of inventory) {
  const symbols = modules.get(item.file) ?? new Map<string,string>();
  if (item.key === item.symbol || !symbols.has(item.symbol)) symbols.set(item.symbol, item.key);
  modules.set(item.file, symbols);
}

function componentSymbol(fn: NodePath) {
  if ((fn.isFunctionDeclaration() || fn.isFunctionExpression()) && fn.node.id) return fn.node.id.name;
  let parent = fn.parentPath;
  while (parent?.isCallExpression()) parent = parent.parentPath;
  if (parent?.isVariableDeclarator() && parent.node.id.type === 'Identifier') return parent.node.id.name;
  return undefined;
}

export function ownershipInstrumentation({ types:t }: {types:typeof BabelTypes}): PluginObj {
  return {
    name: 'workbench-component-ownership',
    visitor: {
      Program(program,state) {
        const filename = state.filename?.replaceAll('\\','/');
        if (!filename) return;
        const file = filename.slice(filename.lastIndexOf('/src/') + 1);
        const symbols = modules.get(file);
        if (!symbols) return;
        // The edge menu has no public DOM selector. Other parts have stable
        // classes or attributes, including the currently selected settings page.
        const edgeMenu = inventory.find(row => row.file === file && row.key === 'EdgeContextMenu');
        const helper = program.scope.generateUidIdentifier('workbenchOwner');
        let used = false;
        const wrap = (key:string, value:BabelTypes.Expression) => {
          used = true;
          return t.callExpression(helper, [t.stringLiteral(key), value]);
        };
        const keyOf = (fn:NodePath | null) => {
          const name = fn && componentSymbol(fn);
          return name && symbols.get(name);
        };
        program.traverse({
          JSXOpeningElement(el) {
            if (!edgeMenu?.marker || el.node.start == null || el.node.end == null) return;
            const tag = state.file.code.slice(el.node.start,el.node.end);
            if (tag.includes(edgeMenu.marker)) {
              el.node.attributes.push(t.jsxAttribute(t.jsxIdentifier('data-wb-part'),t.stringLiteral(edgeMenu.key)));
            }
          },
          JSXExpressionContainer(child) {
            const parent = child.parentPath;
            if (!parent.isJSXElement() || !t.isJSXIdentifier(parent.node.openingElement.name, {name:'EdgeLabelRenderer'})) return;
            const key = keyOf(child.getFunctionParent());
            if (key && t.isExpression(child.node.expression)) {
              // React Flow portals this child into a separate overlay container.
              child.node.expression = wrap(key, child.node.expression);
            }
          },
          // A portal keeps React context while moving its DOM into another container.
          // Its first child gets a physical root marker even if the owner also has
          // an unrelated root (typically the button which opens the portal).
          CallExpression(call) {
            if (!t.isIdentifier(call.node.callee,{name:'createPortal'})) return;
            let fn = call.getFunctionParent();
            while (fn && !keyOf(fn)) fn = fn.parentPath.getFunctionParent();
            const key = keyOf(fn);
            const body = call.node.arguments[0];
            if (key && t.isExpression(body)) call.node.arguments[0] = wrap(key,body);
          },
          ReturnStatement: {exit(ret) {
            const key = keyOf(ret.getFunctionParent());
            const value = ret.node.argument;
            if (key && value && !t.isNullLiteral(value)) ret.node.argument = wrap(key,value);
          }},
          ArrowFunctionExpression: {exit(fn) {
            const key = keyOf(fn);
            if (key && !t.isBlockStatement(fn.node.body)) fn.node.body = wrap(key,fn.node.body);
          }},
        });
        if (used) program.unshiftContainer('body',t.importDeclaration(
          [t.importSpecifier(helper,t.identifier('withWorkbenchOwner'))],
          t.stringLiteral('/workbench/page-inspector/OwnerBoundary.tsx'),
        ));
      },
    },
  };
}
