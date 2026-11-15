import { CROSS_LANGUAGE_CONTRACT_ERROR_CODES } from './errors.js';
import { fail } from './manifest.js';

function extractEndpointSignature(node) {
  if (!node || node.kind !== 'endpoint') return null;
  let httpMethod = node.metadata?.httpMethod;
  let route = node.metadata?.route;

  if (httpMethod === undefined && route === undefined && typeof node.name === 'string') {
    const parts = /^([A-Z]+) (\/\S*)$/u.exec(node.name);
    if (parts) [, httpMethod, route] = parts;
  }

  // Code identity is already established by the child authority. Contract
  // syntax normalization cannot authorize rewriting this source identity.
  // Do not collapse slashes, strip suffixes, trim or change method spelling.
  if (typeof httpMethod !== 'string' || !/^[A-Z]+$/u.test(httpMethod) ||
      typeof route !== 'string' || !route.startsWith('/') || route !== route.trim()) return null;
  return { httpMethod, path: route, signature: `${httpMethod} ${route}` };
}

// Internal pure routine: callers must first deep-verify the Polyglot envelope
// and re-read/hash/parse contracts. Only a verified calls relation to an
// endpoint proves consumption; missing relations and role metadata do not.
export function deriveCrossLanguageEvidence({ polyglot, parsedContracts, git }) {
  // Collect verified providers and consumers from child results
  // Provider: endpoint node confirmed by language adapter with routes_to relation to callable
  // Consumer: verified callable with an independently verified calls relation to the endpoint
  const providersBySignature = new Map();
  const consumersBySignature = new Map();

  for (const [lang, child] of Object.entries(polyglot.childResults)) {
    const independentlyVerified = new Set(
      child.candidates
        .filter((cand) => cand.verificationState === 'CONFIRMED' && cand.verificationReceipt)
        .map((cand) => cand.candidateKey)
    );

    const childNodesById = new Map(child.ir.nodes.map((n) => [n.id, n]));

    // Find all confirmed endpoint nodes in this language
    for (const node of child.ir.nodes) {
      if (node.kind !== 'endpoint' || node.verificationState !== 'CONFIRMED') {
        continue;
      }
      if (!independentlyVerified.has(node.metadata?.candidateKey)) {
        continue;
      }

      const sig = extractEndpointSignature(node);
      if (!sig) continue;

      // Check if this endpoint is a provider (has routes_to to a callable)
      const routesToEdges = child.ir.edges.filter(
        (e) =>
          e.kind === 'routes_to' &&
          e.from === node.id &&
          e.verificationState === 'CONFIRMED' &&
          independentlyVerified.has(e.metadata?.candidateKey)
      );

      if (routesToEdges.length > 0) {
        // A verified route relation binds this endpoint to its handler.
        for (const edge of routesToEdges) {
          const handlerCallable = childNodesById.get(edge.to);
          if (!handlerCallable || handlerCallable.kind !== 'callable' ||
              handlerCallable.verificationState !== 'CONFIRMED' ||
              !independentlyVerified.has(handlerCallable.metadata?.candidateKey)) continue;
          const providerList = providersBySignature.get(sig.signature) || [];
          providerList.push({
            languageId: lang,
            endpointNode: node,
            handlerNode: handlerCallable,
            signature: sig.signature,
            httpMethod: sig.httpMethod,
            path: sig.path
          });
          providersBySignature.set(sig.signature, providerList);
        }
      }

      // Check if this endpoint is targeted by callers in this language (consumer)
      const callerEdges = child.ir.edges.filter(
        (e) =>
          e.kind === 'calls' &&
          e.to === node.id &&
          e.verificationState === 'CONFIRMED' &&
          independentlyVerified.has(e.metadata?.candidateKey)
      );

      if (callerEdges.length > 0) {
        for (const edge of callerEdges) {
          const callerCallable = childNodesById.get(edge.from);
          if (!callerCallable || callerCallable.kind !== 'callable' ||
              callerCallable.verificationState !== 'CONFIRMED' ||
              !independentlyVerified.has(callerCallable.metadata?.candidateKey)) continue;
          const consumerList = consumersBySignature.get(sig.signature) || [];
          consumerList.push({
            languageId: lang,
            endpointNode: node,
            callerNode: callerCallable,
            signature: sig.signature,
            httpMethod: sig.httpMethod,
            path: sig.path
          });
          consumersBySignature.set(sig.signature, consumerList);
        }
      }
    }
  }

  // Cross-Language Contract Stitching
  const contractNodes = [];
  const crossLanguageEdges = [];
  const confirmedContractBindings = [];

  for (const contract of parsedContracts) {
    for (const op of contract.operations) {
      const providers = providersBySignature.get(op.signature) || [];

      // Ambiguity check: more than one provider for the exact same contract operation fails closed
      if (providers.length > 1) {
        fail(
          CROSS_LANGUAGE_CONTRACT_ERROR_CODES.AMBIGUOUS_PROVIDER,
          'Multiple providers claim the same contract operation.'
        );
      }

      if (providers.length === 0) {
        // No provider in repo for this contract operation
        continue;
      }

      const provider = providers[0];
      const consumers = consumersBySignature.get(op.signature) || [];

      // Filter consumers to cross-language consumers (language !== provider.languageId)
      const crossLanguageConsumers = consumers.filter(
        (c) => c.languageId !== provider.languageId
      );

      if (crossLanguageConsumers.length === 0) {
        // Provider exists, but no cross-language consumer
        continue;
      }

      // Create confirmed Contract Node in the contract graph
      const contractNodeId = `contract:${contract.contractId}:${op.httpMethod}:${op.path}`;
      const contractNode = {
        id: contractNodeId,
        kind: 'endpoint',
        languageId: 'contract',
        name: op.signature,
        canonicalSymbol: `contract:${contract.contractId}:${op.signature}`,
        sourceAnchor: {
          file: contract.contractFile,
          line: 1,
          column: 1,
          commitHash: git.commitHash,
          sourceSha256: contract.contractSha256
        },
        verificationState: 'CONFIRMED',
        metadata: {
          contractId: contract.contractId,
          contractFile: contract.contractFile,
          contractType: contract.contractType,
          httpMethod: op.httpMethod,
          path: op.path,
          operationId: op.operationId || null
        }
      };
      contractNodes.push(contractNode);

      // Provider implements Contract Operation edge
      const providerImplEdgeId = `edge:implements:${provider.endpointNode.id}:${contractNodeId}`;
      crossLanguageEdges.push({
        id: providerImplEdgeId,
        kind: 'implements',
        from: provider.endpointNode.id,
        to: contractNodeId,
        verificationState: 'CONFIRMED',
        evidence: {
          evidenceType: 'openapi_contract_implementation',
          contractId: contract.contractId,
          contractFile: contract.contractFile,
          contractSha256: contract.contractSha256,
          httpMethod: op.httpMethod,
          path: op.path,
          operationId: op.operationId || null,
          providerLanguage: provider.languageId
        }
      });

      // For each cross-language consumer:
      for (const consumer of crossLanguageConsumers) {
        const consumerFromId = consumer.callerNode.id;

        // Consumer calls Contract Operation edge
        const consumerCallContractEdgeId = `edge:calls:${consumerFromId}:${contractNodeId}`;
        crossLanguageEdges.push({
          id: consumerCallContractEdgeId,
          kind: 'calls',
          from: consumerFromId,
          to: contractNodeId,
          verificationState: 'CONFIRMED',
          evidence: {
            evidenceType: 'openapi_contract_consumption',
            contractId: contract.contractId,
            contractFile: contract.contractFile,
            contractSha256: contract.contractSha256,
            httpMethod: op.httpMethod,
            path: op.path,
            operationId: op.operationId || null,
            consumerLanguage: consumer.languageId
          }
        });

        // Direct Cross-Language Call Edge: verified consumer callable -> verified provider callable
        const targetToId = provider.handlerNode.id;
        const directCrossEdgeId = `edge:cross_calls:${consumerFromId}:${targetToId}`;

        crossLanguageEdges.push({
          id: directCrossEdgeId,
          kind: 'calls',
          from: consumerFromId,
          to: targetToId,
          verificationState: 'CONFIRMED',
          evidence: {
            evidenceType: 'openapi_cross_language_call',
            contractId: contract.contractId,
            contractFile: contract.contractFile,
            contractSha256: contract.contractSha256,
            httpMethod: op.httpMethod,
            path: op.path,
            operationId: op.operationId || null,
            consumerLanguage: consumer.languageId,
            providerLanguage: provider.languageId
          }
        });

        confirmedContractBindings.push({
          contractId: contract.contractId,
          operationSignature: op.signature,
          operationId: op.operationId || null,
          consumerLanguage: consumer.languageId,
          consumerFrom: consumerFromId,
          providerLanguage: provider.languageId,
          providerTo: targetToId
        });
      }
    }
  }

  // Canonical sorting of contract nodes and cross-language edges
  contractNodes.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  crossLanguageEdges.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  confirmedContractBindings.sort((a, b) =>
    (a.contractId + a.operationSignature + a.consumerFrom + a.providerTo).localeCompare(
      b.contractId + b.operationSignature + b.consumerFrom + b.providerTo,
      'en'
    )
  );

  return {
    contractNodes,
    crossLanguageEdges,
    bindings: confirmedContractBindings,
    counts: {
      contractCount: parsedContracts.length,
      contractNodeCount: contractNodes.length,
      crossLanguageEdgeCount: crossLanguageEdges.length,
      confirmedBindingCount: confirmedContractBindings.length
    }
  };
}
