import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AutopilotError } from './errors.mjs';

const STAGE_ID_PATTERN = /^([A-Z]+-\d+)([A-Z])?$/u;

export const EMPTY_DIFF_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export function normalizeStageId(id) {
  if (typeof id !== 'string') return '';
  return id.trim().toUpperCase();
}

export function getBaseMilestoneId(id) {
  const normalized = normalizeStageId(id);
  const match = normalized.match(/^([A-Z]+-\d+)/u);
  return match ? match[1] : normalized;
}

export function isImplementationStage(id) {
  if (!id || typeof id !== 'string') return false;
  const normalized = normalizeStageId(id);
  const match = normalized.match(STAGE_ID_PATTERN);
  return Boolean(match && match[2] === 'A');
}

export function isAuditStage(id) {
  if (!id || typeof id !== 'string') return false;
  const normalized = normalizeStageId(id);
  const match = normalized.match(STAGE_ID_PATTERN);
  return Boolean(match && match[2] === 'B');
}

export function parseCanonicalRoadmap(content) {
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_ROADMAP_EMPTY', 'Roadmap content is empty.');
  }

  const stages = [];
  const lines = content.split(/\r?\n/u);
  const headingPattern = /^###\s+([A-Z]+-\d+[A-Z]?)\s*[:—–-]\s*(.*)$/u;
  const rawLinePattern = /^(?:[-*]\s+)?([A-Z]+-\d+[A-B])\b/u;

  for (const line of lines) {
    const trimmed = line.trim();
    const headingMatch = trimmed.match(headingPattern);
    if (headingMatch) {
      const rawId = headingMatch[1].toUpperCase();
      const title = (headingMatch[2] || '').trim();
      const match = rawId.match(STAGE_ID_PATTERN);
      if (match) {
        const base = match[1];
        const suffix = match[2] || null;
        if (!suffix) {
          stages.push({ id: base + 'A', milestone: base, stage: 'A', title: title + ' (Candidate)' });
          stages.push({ id: base + 'B', milestone: base, stage: 'B', title: title + ' (Audit)' });
        } else {
          stages.push({ id: rawId, milestone: base, stage: suffix, title });
        }
      }
      continue;
    }

    const rawMatch = trimmed.match(rawLinePattern);
    if (rawMatch && !trimmed.startsWith('#')) {
      const rawId = rawMatch[1].toUpperCase();
      const match = rawId.match(STAGE_ID_PATTERN);
      if (match && match[2]) {
        if (stages.length === 0 || stages[stages.length - 1].id !== rawId) {
          stages.push({ id: rawId, milestone: match[1], stage: match[2], title: rawId });
        }
      }
    }
  }

  if (stages.length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_ROADMAP_EMPTY', 'No valid stages found in roadmap content.');
  }

  return stages;
}

export function validateRoadmapSequence(stages) {
  if (!Array.isArray(stages) || stages.length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_ROADMAP_EMPTY', 'No valid stages found in roadmap content.');
  }

  for (let i = 1; i < stages.length; i++) {
    const prev = stages[i - 1];
    const curr = stages[i];

    if (prev.stage === 'A') {
      if (curr.stage !== 'B' || curr.milestone !== prev.milestone) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_CANONICAL_ORDER',
          `Invalid stage sequence: ${prev.id} must be followed by ${prev.milestone}B, found ${curr.id}.`
        );
      }
    } else if (prev.stage === 'B') {
      if (curr.stage !== 'A') {
        throw new AutopilotError(
          'ERR_AUTOPILOT_CANONICAL_ORDER',
          `Invalid stage sequence: ${prev.id} must be followed by an 'A' stage, found ${curr.id}.`
        );
      }
      const prevMatch = prev.milestone.match(/^([A-Z]+)-(\d+)$/u);
      const currMatch = curr.milestone.match(/^([A-Z]+)-(\d+)$/u);
      if (prevMatch && currMatch && prevMatch[1] === currMatch[1]) {
        const prevNum = parseInt(prevMatch[2], 10);
        const currNum = parseInt(currMatch[2], 10);
        if (currNum !== prevNum + 1) {
          throw new AutopilotError(
            'ERR_AUTOPILOT_CANONICAL_ORDER',
            `Milestone skip detected: ${prev.milestone} cannot jump to ${curr.milestone}.`
          );
        }
      }
    }
  }

  return stages;
}

export function loadRoadmap(roadmapSource) {
  let stages;
  if (Array.isArray(roadmapSource)) {
    stages = roadmapSource.map((item) => {
      if (typeof item === 'string') {
        const normalized = normalizeStageId(item);
        const match = normalized.match(STAGE_ID_PATTERN);
        if (!match) {
          throw new AutopilotError('ERR_AUTOPILOT_ROADMAP_INVALID', 'Invalid stage ID in roadmap: ' + item);
        }
        return {
          id: normalized,
          milestone: match[1],
          stage: match[2] || 'A',
          title: normalized
        };
      }
      return item;
    });
  } else if (typeof roadmapSource === 'string') {
    if (existsSync(roadmapSource)) {
      const content = readFileSync(roadmapSource, 'utf8');
      stages = parseCanonicalRoadmap(content);
    } else {
      stages = parseCanonicalRoadmap(roadmapSource);
    }
  } else {
    throw new AutopilotError('ERR_AUTOPILOT_ROADMAP_INVALID', 'Invalid roadmap source provided.');
  }

  return validateRoadmapSequence(stages);
}

export function validateTarget(target, roadmapSource) {
  if (target === null || target === undefined || typeof target !== 'string' || target.trim().length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_TARGET_REQUIRED', 'An explicit run_to target is required.');
  }

  const normalized = normalizeStageId(target);
  const match = normalized.match(STAGE_ID_PATTERN);
  if (!match) {
    throw new AutopilotError('ERR_AUTOPILOT_TARGET_INVALID', 'Invalid target syntax: ' + target + '. Expected TRACE-XXX or TRACE-XXX[A-B].');
  }

  const roadmap = loadRoadmap(roadmapSource);
  const base = match[1];
  const suffix = match[2];

  if (!suffix) {
    const targetStageId = base + 'B';
    const found = roadmap.find((s) => s.id === targetStageId);
    if (!found) {
      const foundAny = roadmap.filter((s) => s.milestone === base);
      if (foundAny.length > 0) {
        return foundAny[foundAny.length - 1].id;
      }
      throw new AutopilotError('ERR_AUTOPILOT_TARGET_INVALID', 'Target milestone "' + target + '" was not found in canonical roadmap.');
    }
    return targetStageId;
  }

  const found = roadmap.find((s) => s.id === normalized);
  if (!found) {
    throw new AutopilotError('ERR_AUTOPILOT_TARGET_INVALID', 'Target stage "' + target + '" was not found in canonical roadmap.');
  }
  return normalized;
}

export function resolveLegalStagePath(currentStage, target, { roadmap: roadmapSource, includeCurrent = false } = {}) {
  const roadmap = loadRoadmap(roadmapSource);
  const targetStageId = validateTarget(target, roadmap);

  const targetIndex = roadmap.findIndex((s) => s.id === targetStageId);
  if (targetIndex === -1) {
    throw new AutopilotError('ERR_AUTOPILOT_TARGET_INVALID', 'Target stage ' + targetStageId + ' not found in roadmap.');
  }

  if (!currentStage) {
    const stages = roadmap.slice(0, targetIndex + 1).map((s) => s.id);
    return {
      alreadyReached: false,
      currentStage: null,
      targetStage: targetStageId,
      stages,
      remainingCount: stages.length
    };
  }

  const normalizedCurrent = normalizeStageId(currentStage);
  const currentIndex = roadmap.findIndex((s) => s.id === normalizedCurrent || s.milestone === normalizedCurrent);
  if (currentIndex === -1) {
    throw new AutopilotError('ERR_AUTOPILOT_CURRENT_STAGE_UNKNOWN', 'Current stage "' + currentStage + '" not found in roadmap.');
  }

  if (targetIndex < currentIndex || (!includeCurrent && targetIndex === currentIndex)) {
    return {
      alreadyReached: true,
      currentStage: normalizedCurrent,
      targetStage: targetStageId,
      stages: [],
      remainingCount: 0
    };
  }

  const startIndex = includeCurrent ? currentIndex : currentIndex + 1;
  if (startIndex > targetIndex) {
    return {
      alreadyReached: true,
      currentStage: normalizedCurrent,
      targetStage: targetStageId,
      stages: [],
      remainingCount: 0
    };
  }

  const stages = roadmap.slice(startIndex, targetIndex + 1).map((s) => s.id);

  assertStrictProgression(stages, roadmap, startIndex > 0 ? roadmap[startIndex - 1].id : null);

  return {
    alreadyReached: false,
    currentStage: normalizedCurrent,
    targetStage: targetStageId,
    stages,
    remainingCount: stages.length
  };
}

export function resolveNextLegalStage(currentStage, roadmapSource) {
  const roadmap = loadRoadmap(roadmapSource);
  if (!currentStage) {
    return roadmap.length > 0 ? roadmap[0].id : null;
  }

  const normalized = normalizeStageId(currentStage);
  const currentIndex = roadmap.findIndex((s) => s.id === normalized);
  if (currentIndex === -1) {
    const baseIndex = roadmap.findLastIndex((s) => s.milestone === normalized);
    if (baseIndex !== -1 && baseIndex + 1 < roadmap.length) {
      return roadmap[baseIndex + 1].id;
    }
    throw new AutopilotError('ERR_AUTOPILOT_CURRENT_STAGE_UNKNOWN', 'Current stage "' + currentStage + '" not found in roadmap.');
  }

  if (currentIndex + 1 >= roadmap.length) {
    return null;
  }

  return roadmap[currentIndex + 1].id;
}

export function isTargetReached(currentStage, target, roadmapSource) {
  if (!currentStage) return false;
  const roadmap = loadRoadmap(roadmapSource);
  const targetStageId = validateTarget(target, roadmap);
  const normalizedCurrent = normalizeStageId(currentStage);

  const currentIndex = roadmap.findIndex((s) => s.id === normalizedCurrent);
  const targetIndex = roadmap.findIndex((s) => s.id === targetStageId);

  if (currentIndex === -1 || targetIndex === -1) return false;
  return currentIndex >= targetIndex;
}

function assertStrictProgression(stages, fullRoadmap, previousStageId = null) {
  let prevId = previousStageId;
  for (const stageId of stages) {
    if (prevId) {
      const prevIdx = fullRoadmap.findIndex((s) => s.id === prevId);
      const curIdx = fullRoadmap.findIndex((s) => s.id === stageId);
      if (curIdx !== prevIdx + 1) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_CANONICAL_ORDER',
          'Canonical order violation: stage "' + stageId + '" does not directly follow "' + prevId + '".'
        );
      }
    }
    prevId = stageId;
  }
}