import { ExecutionRole } from './execution-contract.mjs';
import { isCoolingDown } from './retry-policy.mjs';
import { selectDeveloperPool } from './developer-pool.mjs';

export function selectProfileForRole({
  role,
  poolPolicy = null,
  task = {},
  experience = {},
  runtimeAvailable = {},
  providers,
  state = {},
  taskComplexity = 'normal',
  repeatedFingerprint = false,
  solRepairFailed = false,
  boundedSolRepairExhausted = false,
  largeMultiFileRepair = false,
  repairAttempt = 0,
  allowGeminiImplementationFallback = true,
  now = Date.now()
}) {
  if (poolPolicy) return selectDeveloperPool({ role, providers, state, policy: poolPolicy,
    task: { ...task, complexity: task.complexity || ({ normal: 'MEDIUM', complex: 'HIGH' })[taskComplexity] || taskComplexity },
    experience, runtimeAvailable, now });
  const codexProfile = providers?.profiles?.['codex-primary'];
  const astraProfile = providers?.profiles?.['codex-astra'];
  const geminiProfile = providers?.profiles?.['antigravity-gemini-3.8-flash-high'];
  const opusProfile = providers?.profiles?.['antigravity-opus'];

  const codexReady = codexProfile?.available && !isCoolingDown('codex-primary', state, now);
  const astraReady = astraProfile?.available && !isCoolingDown('codex-astra', state, now);
  const geminiReady = geminiProfile?.available && !isCoolingDown('antigravity-gemini-3.8-flash-high', state, now);
  const opusReady = opusProfile?.available && !isCoolingDown('antigravity-opus', state, now);

  switch (role) {
    case ExecutionRole.IMPLEMENTER: {
      if (taskComplexity === 'complex') {
        if (!astraProfile || !astraProfile.available) {
          return {
            eligible: false,
            profile: null,
            host: null,
            reason: 'ASTRA_UNAVAILABLE',
            pauseStatus: 'FAILED_SAFE'
          };
        }
        if (isCoolingDown('codex-astra', state, now)) {
          return {
            eligible: false,
            profile: null,
            host: null,
            reason: 'ASTRA_RATE_LIMITED',
            pauseStatus: 'PAUSED_RATE_LIMIT'
          };
        }
        return {
          eligible: true,
          profile: 'codex-astra',
          host: 'codex',
          model: 'gpt-6-astra',
          resolvedSlug: 'gpt-6-astra',
          routingReason: 'COMPLEX_IMPLEMENTATION_POLICY',
          isFallback: false
        };
      }

      // Normal task: attempt 0 selects codex-primary (Sol)
      if (codexReady) {
        return {
          eligible: true,
          profile: 'codex-primary',
          host: 'codex',
          model: 'gpt-5.6-sol',
          resolvedSlug: null,
          routingReason: 'NORMAL_IMPLEMENTATION_POLICY',
          isFallback: false
        };
      }

      if (allowGeminiImplementationFallback && geminiReady) {
        return {
          eligible: true,
          profile: 'antigravity-gemini-3.8-flash-high',
          host: 'antigravity',
          resolvedSlug: geminiProfile?.resolvedSlug || 'gemini-3.8-flash-high',
          routingReason: 'GEMINI_IMPLEMENTATION_FALLBACK',
          isFallback: true,
          fallbackReason: codexProfile?.available ? 'CODEX_COOLING_DOWN' : 'CODEX_UNAVAILABLE'
        };
      }

      return {
        eligible: false,
        profile: null,
        host: null,
        reason: 'ALL_IMPLEMENTERS_UNAVAILABLE',
        pauseStatus: 'PAUSED_RATE_LIMIT'
      };
    }

    case ExecutionRole.REPAIRER: {
      let shouldEscalateToAstra = false;
      let astraReason = null;

      if (repeatedFingerprint) {
        shouldEscalateToAstra = true;
        astraReason = 'REPEATED_VERIFIER_FAILURE';
      } else if (taskComplexity === 'complex') {
        shouldEscalateToAstra = true;
        astraReason = 'COMPLEX_IMPLEMENTATION_POLICY';
      } else if (boundedSolRepairExhausted || solRepairFailed) {
        shouldEscalateToAstra = true;
        astraReason = 'BOUNDED_SOL_REPAIR_EXHAUSTED';
      } else if (largeMultiFileRepair) {
        shouldEscalateToAstra = true;
        astraReason = 'LARGE_MULTIFILE_REPAIR';
      }

      if (shouldEscalateToAstra) {
        if (!astraProfile || !astraProfile.available) {
          return {
            eligible: false,
            profile: null,
            host: null,
            reason: 'ASTRA_UNAVAILABLE',
            pauseStatus: 'FAILED_SAFE'
          };
        }
        if (isCoolingDown('codex-astra', state, now)) {
          return {
            eligible: false,
            profile: null,
            host: null,
            reason: 'ASTRA_RATE_LIMITED',
            pauseStatus: 'PAUSED_RATE_LIMIT'
          };
        }
        return {
          eligible: true,
          profile: 'codex-astra',
          host: 'codex',
          model: 'gpt-6-astra',
          resolvedSlug: 'gpt-6-astra',
          routingReason: astraReason,
          isFallback: false
        };
      }

      // Ordinary repair: first failure does not burn Astra, selects codex-primary
      if (codexReady) {
        return {
          eligible: true,
          profile: 'codex-primary',
          host: 'codex',
          model: 'gpt-5.6-sol',
          resolvedSlug: null,
          routingReason: 'ORDINARY_REPAIR_POLICY',
          isFallback: false
        };
      }

      if (allowGeminiImplementationFallback && geminiReady) {
        return {
          eligible: true,
          profile: 'antigravity-gemini-3.8-flash-high',
          host: 'antigravity',
          resolvedSlug: geminiProfile?.resolvedSlug || 'gemini-3.8-flash-high',
          routingReason: 'GEMINI_IMPLEMENTATION_FALLBACK',
          isFallback: true,
          fallbackReason: codexProfile?.available ? 'CODEX_COOLING_DOWN' : 'CODEX_UNAVAILABLE'
        };
      }

      return {
        eligible: false,
        profile: null,
        host: null,
        reason: 'ALL_IMPLEMENTERS_UNAVAILABLE',
        pauseStatus: 'PAUSED_RATE_LIMIT'
      };
    }

    case ExecutionRole.REVIEWER: {
      if (geminiReady) {
        return {
          eligible: true,
          profile: 'antigravity-gemini-3.8-flash-high',
          host: 'antigravity',
          resolvedSlug: geminiProfile?.resolvedSlug || 'gemini-3.8-flash-high',
          routingReason: 'INDEPENDENT_REVIEW_POLICY',
          isFallback: false
        };
      }
      return {
        eligible: false,
        profile: null,
        host: null,
        reason: isCoolingDown('antigravity-gemini-3.8-flash-high', state, now) ? 'REVIEWER_RATE_LIMITED' : 'REVIEWER_UNAVAILABLE',
        pauseStatus: 'PAUSED_RATE_LIMIT'
      };
    }

    case ExecutionRole.ESCALATION: {
      if (opusReady) {
        return {
          eligible: true,
          profile: 'antigravity-opus',
          host: 'antigravity',
          resolvedSlug: opusProfile?.resolvedSlug || 'claude-opus-4-6-thinking',
          routingReason: 'FINAL_ESCALATION_POLICY',
          isFallback: false
        };
      }
      return {
        eligible: false,
        profile: null,
        host: null,
        reason: isCoolingDown('antigravity-opus', state, now) ? 'OPUS_COOLING_DOWN' : 'OPUS_UNAVAILABLE',
        pauseStatus: 'PAUSED_RATE_LIMIT'
      };
    }

    default:
      return {
        eligible: false,
        profile: null,
        host: null,
        reason: `UNKNOWN_ROLE_${role}`,
        pauseStatus: 'FAILED_SAFE'
      };
  }
}
