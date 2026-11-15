import { declarationText, scopedUsings } from '../../csharp-dotnet-adapter/src/confidence-declaration-facts.js';

// Certify the RPC boundary only. A generated proxy is not evidence of a
// remote database, of successful delivery, or of the remote implementation.
export function wcfBoundary(target, call, { types, sources, resolve, hierarchy, project }) {
  const { type, method } = target;
  // Keyword scalars have language-defined identity even without a WCF
  // reference pack. A same-spelled DTO in two import scopes does not.
  const scalar = t => /^(?:bool|byte|sbyte|short|ushort|int|uint|long|ulong|float|double|decimal|char|string)$/.test(t);
  if (call.receiver !== 'base.Channel' || type.minimalApi || type.syntaxErrors || type.preprocessorUncertain || type.metadataOnly || !Array.isArray(type.aliases) || type.aliases.length ||
      method.isStatic || method.genericArity || method.calls.length !== 1 ||
      !method.parameterTypes.every(scalar) || method.returnType !== 'void' && !scalar(method.returnType) ||
      ['RESOLVED','AMBIGUOUS'].includes(call.semantic?.status) || call.semantic?.argumentErrors || call.semantic?.errorCodes?.length ||
      call.receiver !== 'base.Channel' || call.name !== method.name || call.genericArguments.length ||
      call.argumentCount !== method.parameterCount) return false;
  const reserved = /^(?:ClientBase|ServiceContract|OperationContract)(?:Attribute)?$/;
  if (types.some(t => reserved.test(t.name)) || [...sources].some(([f,text]) => f.endsWith('.cs') &&
      /\busing\s+(?:System|ClientBase|ServiceContract|ServiceContractAttribute|OperationContract|OperationContractAttribute)\s*=/.test(declarationText(text)))) return false;
  const framework = owner => {
    const text = sources.get(owner.file) || '';
    return !owner.aliases?.length && scopedUsings(text, owner.column).directives.some(u => !u.static && u.name === 'System.ServiceModel');
  };
  const bases = type.bases.map(b => /^(?:System\.ServiceModel\.)?ClientBase<([^<>]+)>$/.exec(b)).filter(Boolean);
  if (bases.length !== 1 || !bases[0][0].startsWith('System.ServiceModel.') && !framework(type)) return false;
  const contracts = resolve(bases[0][1], type);
  if (contracts.length !== 1) return false;
  const contract = contracts[0];
  const attribute = (owner, name) => owner.attributes.some(a => a.name === name) &&
    new RegExp('\\[(?:System\\.ServiceModel\\.)?' + name + '(?:Attribute)?\\s*(?:\\(|\\])').test(
      declarationText(sources.get(owner.file || contract.file) || '').slice(owner.column).split(/[;{]/)[0]);
  if (contract.kind !== 'InterfaceDeclaration' || contract.syntaxErrors || contract.preprocessorUncertain ||
      !framework(contract) || !attribute(contract, 'ServiceContract') ||
      !type.bases.some(b => resolve(b,type).includes(contract)) ||
      type.bases.some(b => b !== bases[0][0] && (resolve(b,type).length !== 1 || !resolve(b,type).includes(contract)))) return false;
  const operation = contract.methods.filter(m => m.name === method.name && m.parameterCount === method.parameterCount &&
    m.parameterTypes.every((p,i) => p === method.parameterTypes[i]) && m.returnType === method.returnType &&
    attribute(m, 'OperationContract'));
  if (operation.length !== 1 || operation[0].genericArity) return false;
  if (types.some(t => t !== type && t.kind !== 'InterfaceDeclaration' && hierarchy(t).some(owner =>
      owner.bases.some(b => resolve(b,owner).includes(contract))))) return false;
  const projects = [...sources].filter(([f]) => f.endsWith('.csproj') && project(f) === project(type.file));
  if (projects.length !== 1 || !/<Reference\b[^>]*\bInclude\s*=\s*["']System\.ServiceModel(?:,[^"']*)?["']/.test(projects[0][1].replace(/<!--[\s\S]*?-->/g,''))) return false;
  const expression = 'base.Channel.' + method.name + '(' + method.parameterNames.join(',') + ')';
  if (call.expression.replace(/\s+/g,'') !== expression) return false;
  const text = declarationText(sources.get(type.file) || '').slice(method.column);
  const escaped = expression.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  return new RegExp('^[^{;=]*(?:\\{\\s*' + (method.returnType === 'void' ? '' : 'return\\s+') + escaped +
    '\\s*;\\s*\\}|=>\\s*' + escaped + '\\s*;)').test(text.replace(/\s+(?=[(),.])|(?<=[(),.])\s+/g,''));
}
