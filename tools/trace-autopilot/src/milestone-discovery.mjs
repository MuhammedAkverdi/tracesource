import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { AutopilotError } from './errors.mjs';

function uniqueMatch(text, pattern, label) {
  const matches = [...text.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new AutopilotError('ERR_AUTOPILOT_MILESTONE_AMBIGUOUS', `${label} must appear exactly once.`, { count: matches.length });
  }
  return { id: matches[0][1], title: matches[0][2].trim() };
}

function escapeRegularExpression(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export function discoverMilestone(config, { read = readFileSync, list = readdirSync } = {}) {
  if (!existsSync(config.paths.roadmap) || !existsSync(config.paths.projectState)) {
    throw new AutopilotError('ERR_AUTOPILOT_MILESTONE_FILES', 'Canonical milestone files are missing.');
  }
  const roadmap = read(config.paths.roadmap, 'utf8');
  const projectState = read(config.paths.projectState, 'utf8');
  const current = uniqueMatch(roadmap, /^CURRENT:\s*(TRACE-\d+)\s+[—-]\s+(.+)$/gmu, 'ROADMAP current milestone');
  const roadmapNext = uniqueMatch(roadmap, /^NEXT ELIGIBLE WORK:\s*(TRACE-\d+[A-Z]?)\s+[—-]\s+(.+)$/gmu, 'ROADMAP next milestone');
  const stateNext = uniqueMatch(projectState, /^Next milestone:\s*(TRACE-\d+[A-Z]?)\s+[—-]\s+(.+)$/gmu, 'PROJECT_STATE next milestone');
  if (roadmapNext.id !== stateNext.id || roadmapNext.title !== stateNext.title) {
    throw new AutopilotError('ERR_AUTOPILOT_MILESTONE_CONFLICT', 'Canonical milestone sources disagree.', { roadmapNext, stateNext });
  }
  const parentId = roadmapNext.id.match(/^TRACE-\d+/u)?.[0];
  if (parentId !== current.id) {
    throw new AutopilotError('ERR_AUTOPILOT_MILESTONE_CONFLICT', 'Next milestone is not a child of the current designed milestone.');
  }
  const sectionPattern = new RegExp(`^### ${escapeRegularExpression(roadmapNext.id)}\\s+[—-]\\s+.*\\r?\\nStatus:\\s+\\*\\*DESIGNED / NOT IMPLEMENTED\\*\\*$`, 'gmu');
  if ([...roadmap.matchAll(sectionPattern)].length !== 1) {
    throw new AutopilotError('ERR_AUTOPILOT_MILESTONE_STATUS', 'Next milestone is not uniquely marked DESIGNED / NOT IMPLEMENTED.');
  }
  const candidates = list(config.paths.documentationDirectory)
    .filter((name) => name.startsWith(`${parentId}-`) && name.endsWith('.md'));
  if (candidates.length !== 1) {
    throw new AutopilotError('ERR_AUTOPILOT_MILESTONE_AMBIGUOUS', 'Canonical milestone specification is ambiguous.', { candidates });
  }
  const specificationPath = join(config.paths.documentationDirectory, candidates[0]);
  const specification = read(specificationPath, 'utf8');
  if (!specification.startsWith(`# ${parentId} —`) || !/^> \*\*Status:\*\* DESIGNED \/ NOT IMPLEMENTED$/mu.test(specification)) {
    throw new AutopilotError('ERR_AUTOPILOT_MILESTONE_STATUS', 'Canonical milestone specification status is invalid.');
  }
  return {
    currentMilestone: current.id,
    nextMilestone: roadmapNext.id,
    title: roadmapNext.title,
    specification: basename(specificationPath),
    status: 'DESIGNED / NOT IMPLEMENTED'
  };
}
