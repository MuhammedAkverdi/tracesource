import {scriptActive} from './confidence-scripts.js';
import {renderPosition, comparePositions, scriptPhase} from './confidence-render-order.js';
import {knownExternalLibrary, externalScriptUrl} from './confidence-known-libraries.js';

// Only a library in the deterministic emitted/execution order can activate $.
export const jqueryLibrary = path => /(?:^|\/)jquery(?:-\d+(?:\.\d+)*)?(?:\.min|\.debug)?\.js(?:\?[^#]*)?$/i.test(path);
export const dataAttribute = name => 'data-' + name.replace(/[A-Z]/g, c => '-' + c.toLowerCase());

export function jqueryLoaded(scope, scripts, consumer, domReady=false) {
  let conflict=false;
  const check=node=>{if(node.arguments&&node.expression?.name?.text==='noConflict'&&['$','jQuery'].includes(node.expression.expression?.text))conflict=true;node.forEachChild(check);};
  for(const script of scripts)check(script.ast);
  if(conflict)return false;
  const loads=[];
  for(const {view} of scope.reachable)for(const block of view.scripts){
    if(!block.src||block.src.dynamic&&!knownExternalLibrary(block.src.value)||!block.javascript||!jqueryLibrary(block.src.value)||
      externalScriptUrl(block.src.value)&&knownExternalLibrary(block.src.value)!=='jquery'||
      /^[a-z][a-z0-9+.-]*:/i.test(block.src.value)&&!/^https?:\/\//i.test(block.src.value)||!scriptActive(view,block.start,scope))continue;
    loads.push({renderFile:view.file,markupStart:block.start});
  }
  loads.push(...scripts.filter(s=>(s.bundle||s.tagHelper)&&jqueryLibrary(s.file)));
  return loads.some(load=>{
    const position=renderPosition(scope,load.renderFile,load.markupStart),phase=scriptPhase(scope,load);
    if(!position||phase===null)return false;
    if(!consumer||consumer.inline)return true;
    const target=renderPosition(scope,consumer.renderFile,consumer.markupStart),targetPhase=scriptPhase(scope,consumer);
    if(!target||targetPhase===null||comparePositions(position,target)===null)return false;
    if(domReady)return true;
    if(phase!==targetPhase)return phase<targetPhase;
    const order=comparePositions(position,target);
    if(order!==0)return order<0;
    // Files emitted by a single MVC ScriptBundle preserve Include order.
    const consumerIndex=scripts.findIndex(s=>s.file===consumer.file&&s.renderFile===consumer.renderFile&&s.markupStart===consumer.markupStart);
    return !!load.bundle&&!!consumer.bundle&&consumerIndex>=0&&scripts.indexOf(load)<consumerIndex;
  });
}

// Scan every reachable script, including conditional and nested callbacks:
// source order alone cannot establish an attribute's lifetime immutability.
// Unknown receivers/keys fail closed; do not infer aliases or branch outcomes.
export function dataAttributeStable(scripts, key, ts) {
  const literal = n => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null;
  let stable = true;
  function visit(node) {
    if (!stable) return;
    if (ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : literal(node.expression.argumentExpression);
      const args = node.arguments;
      if(['setAttributeNode','setAttributeNodeNS','setNamedItem','setNamedItemNS','removeNamedItem','removeNamedItemNS'].includes(name))stable=false;
      if(name==='setAttributeNS'&&(literal(args[1])===null||literal(args[1])===key))stable=false;
      if (['data','attr','setAttribute','removeData','removeAttr','removeAttribute'].includes(name)) {
        const setter = args.length > 1 || ['removeData','removeAttr','removeAttribute'].includes(name) || args[0] && ts.isObjectLiteralExpression(args[0]);
        if (setter) {
          const normalize = name === 'data' || name === 'removeData' ? dataAttribute : value => value;
          const keys = args[0] && ts.isObjectLiteralExpression(args[0]) ? args[0].properties.map(p =>
            p.name && !ts.isComputedPropertyName(p.name) ? ts.isIdentifier(p.name) ? p.name.text : literal(p.name) : null) : [literal(args[0])];
          if (keys.some(k => k === null || normalize(k) === key)) stable = false;
        }
      }
    }
    const write = ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? node.left :
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(node.operator) ? node.operand : ts.isDeleteExpression(node) ? node.expression : null;
    if (write && (ts.isPropertyAccessExpression(write) || ts.isElementAccessExpression(write))) {
      const containsAttributes=n=>n&&(ts.isPropertyAccessExpression(n)||ts.isElementAccessExpression(n))&&
        ((ts.isPropertyAccessExpression(n)?n.name.text:literal(n.argumentExpression))==='attributes'||containsAttributes(n.expression)) ||
        n&&ts.isCallExpression(n)&&((ts.isPropertyAccessExpression(n.expression)||ts.isElementAccessExpression(n.expression))&&
          ['getAttributeNode','getAttributeNodeNS'].includes(ts.isPropertyAccessExpression(n.expression)?n.expression.name.text:literal(n.expression.argumentExpression))||containsAttributes(n.expression)) ||
        n&&ts.isParenthesizedExpression(n)&&containsAttributes(n.expression);
      if(containsAttributes(write))stable=false;
      const receiver = write.expression;
      if(ts.isPropertyAccessExpression(write)&&write.name.text==='dataset'||ts.isElementAccessExpression(write)&&literal(write.argumentExpression)==='dataset')stable=false;
      if ((ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'dataset') ||
          (ts.isElementAccessExpression(receiver) && literal(receiver.argumentExpression) === 'dataset')) {
        const name = ts.isPropertyAccessExpression(write) ? write.name.text : literal(write.argumentExpression);
        if (name === null || dataAttribute(name) === key) stable = false;
      }
    }
    if(ts.isCallExpression(node)&&(ts.isPropertyAccessExpression(node.expression)||ts.isElementAccessExpression(node.expression))&&
      ['getAttributeNode','getAttributeNodeNS'].includes(ts.isPropertyAccessExpression(node.expression)?node.expression.name.text:literal(node.expression.argumentExpression))) {
      let access=node;
      while(ts.isParenthesizedExpression(access.parent))access=access.parent;
      // An Attr object escaping a direct scalar read can be changed through an alias.
      const parent=access.parent;
      if(!((ts.isPropertyAccessExpression(parent)||ts.isElementAccessExpression(parent))&&parent.expression===access&&
        ['value','nodeValue','textContent','name','localName'].includes(ts.isPropertyAccessExpression(parent)?parent.name.text:literal(parent.argumentExpression))))stable=false;
    }
    if((ts.isPropertyAccessExpression(node)&&node.name.text==='dataset'||ts.isElementAccessExpression(node)&&literal(node.argumentExpression)==='dataset')&&
      !(ts.isPropertyAccessExpression(node.parent)&&node.parent.expression===node||ts.isElementAccessExpression(node.parent)&&node.parent.expression===node))stable=false;
    // A NamedNodeMap/Attr alias can be mutated later through .value, including
    // outside this script. A source read cannot certify that alias's lifetime.
    if((ts.isPropertyAccessExpression(node)&&node.name.text==='attributes'||ts.isElementAccessExpression(node)&&literal(node.argumentExpression)==='attributes')) {
      let access=node;
      while((ts.isPropertyAccessExpression(access.parent)||ts.isElementAccessExpression(access.parent)||ts.isParenthesizedExpression(access.parent))&&access.parent.expression===access||ts.isCallExpression(access.parent)&&access.parent.expression===access)access=access.parent;
      const scalar=ts.isPropertyAccessExpression(access)&&['value','nodeValue'].includes(access.name.text)&&access.expression!==node;
      if(!scalar&&(ts.isVariableDeclaration(access.parent)||ts.isBinaryExpression(access.parent)&&access.parent.right===access||ts.isCallExpression(access.parent)&&access.parent.arguments.includes(access)||ts.isReturnStatement(access.parent)))stable=false;
    }
    ts.forEachChild(node, visit);
  }
  for (const script of scripts) {
    if (script.unverifiedExternalScripts) return false;
    if (script.ast.getSourceFile().parseDiagnostics.length) return false;
    visit(script.ast);
  }
  return stable;
}
