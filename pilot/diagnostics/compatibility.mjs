import { DIAGNOSTIC_CODES, formatTurkishDiagnostic } from './codes.mjs';

export function evaluateArchitectureProfile(discoveryResult) {
  const { machine, repositories, gitErrors } = discoveryResult;

  let frontendProfile = {
    language: 'UNKNOWN',
    framework: 'UNKNOWN',
    confidence: 'UNKNOWN'
  };

  let backendProfile = {
    platform: 'UNKNOWN',
    targetFramework: 'UNKNOWN'
  };

  let apiContractProfile = {
    openApi: false,
    contractsCount: 0
  };

  let httpProfile = {
    httpClient: false,
    httpClientFactory: false,
    patternSupported: false
  };

  let persistenceProfile = {
    kind: 'UNKNOWN'
  };

  // Inspect discovered repositories
  for (const repo of repositories) {
    if (repo.frontend && repo.frontend.language !== 'UNKNOWN') {
      frontendProfile = {
        language: repo.frontend.language,
        framework: repo.frontend.framework,
        confidence: repo.frontend.confidence
      };
    }

    if (repo.backend && repo.backend.isDotnet) {
      backendProfile = {
        platform: 'dotnet',
        targetFramework: repo.backend.targetFramework
      };
      if (repo.backend.hasHttpClient) httpProfile.httpClient = true;
      if (repo.backend.hasHttpClientFactory) httpProfile.httpClientFactory = true;
      if (repo.backend.hasHttpClient || repo.backend.hasHttpClientFactory) {
        httpProfile.patternSupported = true;
      }
      if (repo.backend.persistence && repo.backend.persistence.kind !== 'UNKNOWN') {
        persistenceProfile = { kind: repo.backend.persistence.kind };
      }
    }

    if (repo.openApiContracts && repo.openApiContracts.some(contract => contract.supported !== false)) {
      apiContractProfile.openApi = true;
      apiContractProfile.contractsCount += repo.openApiContracts.filter(contract => contract.supported !== false).length;
    }
  }

  return {
    profileVersion: 1,
    repositoriesCount: repositories.length,
    frontend: frontendProfile,
    backend: backendProfile,
    apiContract: apiContractProfile,
    http: httpProfile,
    persistence: persistenceProfile
  };
}

export function evaluateCompatibility(discoveryResult, options = {}) {
  const { machine, repositories, gitErrors } = discoveryResult;
  const targetPort = options.port || 8082;
  const portAvailable = options.portAvailable !== undefined ? options.portAvailable : true;
  const extensionReady = options.extensionReady !== undefined ? options.extensionReady : true;
  const dotnetAvailable = options.dotnetAvailable !== undefined ? Boolean(options.dotnetAvailable) : Boolean(machine.dotnet?.available);
  const sdkAvailable = options.sdkAvailable !== undefined ? Boolean(options.sdkAvailable) : Boolean(machine.csharpToolchain?.available);
  // A mere SDK listing is not sufficient. The CLI compiles and pings TRACE's real engine.
  const buildProven = options.csharpBuildAvailable !== undefined ? Boolean(options.csharpBuildAvailable)
    : options.csharpToolchainAvailable !== undefined ? Boolean(options.csharpToolchainAvailable)
      : options.csharpEngineHealthy === true;
  // Portable TRACE Browser ships inside the package; external Chrome/Edge is not required.
  const browserAvailable = options.browserAvailable !== undefined ? Boolean(options.browserAvailable) : true;

  const reasons = [];
  const warnings = [];
  const information = [];
  const checks = {
    frontend: false,
    dotnetApi: false,
    openApi: false,
    httpPattern: false,
    repoAuthority: false,
    browserIntegration: false
  };

  // 1. Machine checks
  if (!machine.git.available) {
    reasons.push(DIAGNOSTIC_CODES.PILOT_GIT_NOT_FOUND);
  }
  if (!machine.node.available) {
    reasons.push(DIAGNOSTIC_CODES.PILOT_NODE_NOT_FOUND);
  }
  checks.browserIntegration = browserAvailable;

  // 2. Port check
  if (!portAvailable) {
    reasons.push(DIAGNOSTIC_CODES.PILOT_PORT_IN_USE);
  }

  // 3. Extension check
  if (!extensionReady) {
    reasons.push(DIAGNOSTIC_CODES.PILOT_EXTENSION_NOT_READY);
  }

  // 4. Git errors check
  if (gitErrors && gitErrors.length > 0) {
    for (const err of gitErrors) {
      if (!reasons.includes(err.code)) reasons.push(err.code);
    }
  }

  if (repositories.length < 1 && !reasons.some(r => r.startsWith('PILOT_REPO') || r.startsWith('PILOT_DUPLICATE'))) {
    reasons.push(DIAGNOSTIC_CODES.PILOT_REPO_NOT_FOUND);
  } else if (!gitErrors || gitErrors.length === 0) {
    checks.repoAuthority = true;
  }

  // 5. Architecture evaluation
  const profile = evaluateArchitectureProfile(discoveryResult);

  // Frontend
  if (profile.frontend.language !== 'UNKNOWN') {
    checks.frontend = true;
  }

  // Backend
  const hasDotnet = repositories.some(r => r.backend && r.backend.isDotnet);
  if (hasDotnet) {
    if (!dotnetAvailable) {
      reasons.push(DIAGNOSTIC_CODES.PILOT_DOTNET_NOT_FOUND);
    } else if (!sdkAvailable) {
      const sdkReason = options.sdkReason || machine.csharpToolchain?.reason;
      reasons.push(sdkReason === DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_UNAVAILABLE
        ? DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_UNAVAILABLE : DIAGNOSTIC_CODES.PILOT_DOTNET_SDK_NOT_FOUND);
    } else if (!buildProven) {
      const allowed = [DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_TIMEOUT, DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_TEMP_UNAVAILABLE];
      reasons.push(allowed.includes(options.csharpBuildReason) ? options.csharpBuildReason : DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_UNAVAILABLE);
    } else {
      checks.dotnetApi = true;
    }
  }

  // OpenAPI
  if (profile.apiContract.openApi) {
    checks.openApi = true;
  } else {
    information.push('OPENAPI_NOT_PRESENT');
    if (repositories.some(repo => repo.openApiContracts?.some(contract => contract.supported === false))) {
      warnings.push('PILOT_OPENAPI_FORMAT_UNSUPPORTED');
    }
  }

  // HTTP consumer pattern
  // If simulated or discovered unsupported http pattern
  if (options.unsupportedHttpPattern) {
    reasons.push(DIAGNOSTIC_CODES.PILOT_HTTP_PATTERN_UNSUPPORTED);
    checks.httpPattern = false;
  } else if (profile.http.patternSupported || profile.http.httpClient || profile.http.httpClientFactory) {
    checks.httpPattern = true;
  } else {
    // If backend has HTTP calls but unsupported
    if (options.hasHttpCallsWithoutSupportedPattern) {
      reasons.push(DIAGNOSTIC_CODES.PILOT_HTTP_PATTERN_UNSUPPORTED);
      checks.httpPattern = false;
    } else {
      // Default to true if not flagged otherwise or standard supported layout
      checks.httpPattern = true;
    }
  }

  const isReady = reasons.length === 0;
  const finalCode = isReady ? DIAGNOSTIC_CODES.PILOT_READY : reasons[0];

  return {
    status: isReady ? 'PILOT_READY' : 'PILOT_BLOCKED',
    code: finalCode,
    reasons,
    warnings,
    information,
    capabilities: { openApi: { available: checks.openApi, optional: true } },
    checks,
    profile,
    turkishSummary: formatTurkishSummary(checks, isReady, finalCode)
  };
}

export function formatTurkishSummary(checks, isReady, code) {
  const symbol = (ok) => (ok ? '✓' : '!');
  const lines = [
    `TRACE Pilot Durumu`,
    ``,
    `Frontend                ${symbol(checks.frontend)}`,
    `C# analiz / derleme      ${symbol(checks.dotnetApi)}`,
    `OpenAPI                  ${checks.openApi ? '✓ Optional / mevcut' : '-- Optional / bulunamadı'}`,
    `HTTP consumer authority  ${symbol(checks.httpPattern)}`,
    `Repository authority     ${symbol(checks.repoAuthority)}`,
    `Browser integration      ${symbol(checks.browserIntegration)}`,
    ``,
    isReady ? 'PILOT_READY' : 'PILOT_BLOCKED'
  ];

  if (isReady && !checks.openApi) {
    lines.push('', 'OPENAPI_NOT_PRESENT', 'OpenAPI sözleşmesi bulunamadı veya desteklenen kanıt formatında değil.',
      'OpenAPI bu pilot için zorunlu değildir.',
      'TRACE kanıt zincirinde CONTRACT adımını atlayacak ve yalnızca',
      'deterministik olarak doğrulayabildiği bağlantıları gösterecektir.');
  }

  if (!isReady) {
    if (code === DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_UNAVAILABLE) {
      lines.push(
        '',
        'C# analiz motoru yerel .NET SDK ile derlenip çalıştırılamadı.'
      );
    }
    lines.push(``, `${code}`, ``, `TRACE bu yapıyı tahmin ederek eşleştirmeyecektir.`);
  }

  return lines.join('\n');
}
