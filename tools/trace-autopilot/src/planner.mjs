export function buildDryRunPlan({ milestone, git, providers, verifier }) {
  const configuredImplementation = providers.profiles['codex-primary'];
  const configuredReviewer = providers.profiles['antigravity-gemini-3.8-flash-high'];
  const implementationProfile = configuredImplementation?.available ? configuredImplementation : null;
  const reviewerProfile = configuredReviewer?.available ? configuredReviewer : null;
  return {
    mode: 'DRY_RUN',
    persistedStateChanged: false,
    providerInvoked: false,
    sourceModified: false,
    gitMutationPerformed: false,
    milestoneAdvanced: false,
    precheck: git.safe ? 'PASS' : 'FAIL',
    nextMilestone: milestone.nextMilestone,
    specification: milestone.specification,
    selectedProviderHost: implementationProfile?.host || null,
    selectedExecutionProfile: implementationProfile?.profile || null,
    selectedReviewerProfile: reviewerProfile?.profile || null,
    escalationProfile: 'antigravity-opus',
    retryBudget: {
      maxImplementationAttempts: 1,
      maxRepairAttempts: 2,
      maxReviewAttempts: 2,
      maxEscalationAttempts: 1
    },
    verifier: {
      executable: verifier.executable,
      args: verifier.args
    },
    plannedStateTransitions: [
      'PRECHECK',
      'PLANNING',
      'IMPLEMENTING',
      'VERIFYING',
      'REVIEWING',
      'CHECKPOINTING',
      'COMPLETED'
    ],
    checkpointPolicy: {
      localCommitOnly: true,
      remotePushForbidden: true,
      requireVerifierPass: true,
      requireReviewerPass: true
    },
    fallbackPolicy: {
      codexRateLimitFallbackToGemini: true,
      opusEscalationOnly: true
    },
    permissionPolicy: {
      sandboxMode: 'workspace-write',
      reviewerReadOnly: true,
      disallowedOperations: ['push', 'reset --hard', 'clean -f']
    },
    providerResolutionHealth: providers.resolutionHealth,
    futureActions: git.safe ? [
      'PRECHECK repository identity and cleanliness',
      `PLANNING read ${milestone.specification} for ${milestone.nextMilestone}`,
      'IMPLEMENTING invoke the selected account-authenticated host/profile (Phase 2 only)',
      `VERIFYING run ${verifier.executable} ${verifier.args.join(' ')}`,
      'REVIEWING request an eligible separately resolved profile (Phase 2 only)',
      'CHECKPOINTING create a local Git commit only after deterministic PASS (Phase 2 only)'
    ] : ['STOP in PRECHECK because unexplained dirty paths exist']
  };
}
