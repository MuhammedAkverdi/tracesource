import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutopilotError } from './errors.mjs';
import { ExecutionRole } from './execution-contract.mjs';

const moduleDir = dirname(fileURLToPath(import.meta.url));
const defaultSchemas = {
  [ExecutionRole.IMPLEMENTER]: resolve(moduleDir, '..', 'schemas', 'implementer-result.schema.json'),
  [ExecutionRole.REPAIRER]: resolve(moduleDir, '..', 'schemas', 'implementer-result.schema.json'),
  [ExecutionRole.REVIEWER]: resolve(moduleDir, '..', 'schemas', 'reviewer-result.schema.json'),
  [ExecutionRole.ESCALATION]: resolve(moduleDir, '..', 'schemas', 'reviewer-result.schema.json')
};

export function buildMilestoneTask({
  milestone,
  repositoryRoot,
  git,
  role = ExecutionRole.IMPLEMENTER,
  verifierCommand = 'powershell.exe -ExecutionPolicy Bypass -File run-all-tests.ps1',
  previousEvidence = null,
  schemaPath = null
}) {
  if (!milestone || !milestone.nextMilestone || !milestone.specification) {
    throw new AutopilotError('ERR_AUTOPILOT_TASK_BUILD', 'Milestone specification information is incomplete.');
  }

  const specPath = join(repositoryRoot, 'docs', milestone.specification);
  if (!existsSync(specPath)) {
    throw new AutopilotError('ERR_AUTOPILOT_TASK_BUILD', `Milestone specification not found: ${specPath}`);
  }
  const specContent = readFileSync(specPath, 'utf8');

  let agentsRules = '';
  const agentsMdPath = join(repositoryRoot, 'AGENTS.md');
  if (existsSync(agentsMdPath)) {
    agentsRules = readFileSync(agentsMdPath, 'utf8');
  }

  const resolvedSchemaPath = schemaPath || defaultSchemas[role];

  const lines = [
    `# TRACE AUTOPILOT TASK: ${milestone.nextMilestone}`,
    '',
    `## Role: ${role}`,
    `## Milestone: ${milestone.nextMilestone} - ${milestone.title || ''}`,
    `## Specification: ${milestone.specification}`,
    `## Git Baseline: Branch=${git?.branch || 'unknown'}, HEAD=${git?.head || 'unknown'}`,
    `## Canonical Verifier Command: ${verifierCommand}`,
    '',
    '## CORE PROJECT RULES (from AGENTS.md)',
    agentsRules,
    '',
    '## MILESTONE SPECIFICATION',
    specContent,
    '',
    '## SAFETY PROHIBITIONS',
    '- DO NOT push to remote repositories.',
    '- DO NOT execute destructive git operations (reset --hard, clean -f, branch -D).',
    '- DO NOT introduce secrets, API keys, or credentials.',
    '- DO NOT edit files outside this repository workspace.'
  ];

  if (role === ExecutionRole.REVIEWER) {
    lines.push(
      '',
      '## REVIEWER INSTRUCTIONS',
      '1. Review the changes made for this milestone against the specification and AGENTS.md rules.',
      '2. You are in READ-ONLY mode. Do NOT edit product files or tests.',
      '3. Verify that all acceptance criteria are satisfied with deterministic evidence.',
      '4. Check for false positives, unverified assumptions, and regressions.',
      '5. Output your assessment strictly conforming to the reviewer JSON schema with verdict: PASS, REPAIR_REQUIRED, or BLOCKED.'
    );
  } else if (role === ExecutionRole.REPAIRER) {
    lines.push(
      '',
      '## REPAIRER INSTRUCTIONS',
      'The previous implementation attempt encountered failures. Fix the identified issues.',
      previousEvidence ? `\n### Previous Evidence:\n${JSON.stringify(previousEvidence, null, 2)}` : ''
    );
  } else {
    lines.push(
      '',
      '## IMPLEMENTER INSTRUCTIONS',
      '1. Implement all acceptance criteria defined in the specification.',
      '2. Modify only permitted files needed for the milestone.',
      '3. Run the verifier command locally to verify correctness.',
      '4. Output your result strictly conforming to the implementer JSON schema.'
    );
  }

  lines.push(
    '',
    '## REQUIRED OUTPUT FORMAT',
    'You MUST end your response with a valid JSON object matching the required schema.',
    resolvedSchemaPath ? `Schema path: ${resolvedSchemaPath}` : ''
  );

  const prompt = lines.join('\n');
  const taskHash = createHash('sha256').update(prompt, 'utf8').digest('hex');

  return Object.freeze({
    milestone: milestone.nextMilestone,
    role,
    specificationPath: milestone.specification,
    schemaPath: resolvedSchemaPath,
    verifierCommand,
    gitBaseline: { branch: git?.branch || 'unknown', head: git?.head || 'unknown' },
    taskHash,
    prompt
  });
}
