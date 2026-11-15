import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';

const DEFAULT_WINDOWS_EXTENSIONS = Object.freeze(['.exe', '.com', '.cmd', '.bat', '.ps1']);

function getEnvironmentCaseInsensitive(env, key) {
  if (!env) return undefined;
  const upper = key.toUpperCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toUpperCase() === upper) return v;
  }
  return undefined;
}

function parsePath(env) {
  const raw = getEnvironmentCaseInsensitive(env, 'PATH') || '';
  return raw.split(';').map((p) => p.trim()).filter(Boolean);
}

function parsePathext(env) {
  const raw = getEnvironmentCaseInsensitive(env, 'PATHEXT');
  if (!raw) return DEFAULT_WINDOWS_EXTENSIONS;
  const list = raw.split(';').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!list.includes('.ps1')) list.push('.ps1');
  return list;
}

function tryRead(filePath, readFile) {
  try {
    return readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function resolveNpmTargetFromContent(content, shimDir, fileExists = existsSync) {
  if (!content) return null;
  const patterns = [
    /["']?(?:%dp0%|%~dp0%|%~dp0|\$basedir)[\\/](?<relPath>[^"'\r\n]+\.[cm]?js)["']?/iu,
    /["'](?<relPath>node_modules[\\/][^"'\r\n]+\.[cm]?js)["']/iu,
    /(?:node(?:\.exe)?|"%_prog%")\s+["']?(?:%dp0%|%~dp0%|%~dp0|\$basedir)?[\\/]?(?<relPath>[^"'\r\n]+\.[cm]?js)["']?/iu
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(content);
    if (match?.groups?.relPath) {
      const normalizedRel = match.groups.relPath.replaceAll('\\', '/');
      const target = resolve(shimDir, normalizedRel);
      if (fileExists(target)) return target;
    }
  }
  return null;
}

export function resolveCommand(commandName, {
  env = process.env,
  platform = process.platform,
  fileExists = existsSync,
  readFile = readFileSync,
  nodeExecPath = process.execPath
} = {}) {
  if (typeof commandName !== 'string' || commandName.trim() === '') {
    return {
      command: commandName,
      resolved: false,
      actualCli: null,
      executable: null,
      argsPrefix: [],
      launcherType: 'UNRESOLVED'
    };
  }

  const trimmed = commandName.trim();

  // Non-Windows resolution
  if (platform !== 'win32') {
    if (isAbsolute(trimmed) || trimmed.includes('/')) {
      if (fileExists(trimmed)) {
        return {
          command: trimmed,
          resolved: true,
          actualCli: trimmed,
          executable: trimmed,
          argsPrefix: [],
          launcherType: 'NATIVE_BINARY'
        };
      }
      return {
        command: trimmed,
        resolved: false,
        actualCli: null,
        executable: null,
        argsPrefix: [],
        launcherType: 'UNRESOLVED'
      };
    }
    const paths = (getEnvironmentCaseInsensitive(env, 'PATH') || '').split(':').map((p) => p.trim()).filter(Boolean);
    for (const dir of paths) {
      const candidate = join(dir, trimmed);
      if (fileExists(candidate)) {
        return {
          command: trimmed,
          resolved: true,
          actualCli: candidate,
          executable: candidate,
          argsPrefix: [],
          launcherType: 'NATIVE_BINARY'
        };
      }
    }
    return {
      command: trimmed,
      resolved: false,
      actualCli: null,
      executable: null,
      argsPrefix: [],
      launcherType: 'UNRESOLVED'
    };
  }

  // Windows resolution
  const pathDirs = parsePath(env);
  const pathext = parsePathext(env);

  const hasPathSep = trimmed.includes('/') || trimmed.includes('\\');
  const existingExt = extname(trimmed).toLowerCase();

  const searchInDir = (dir, baseName) => {
    // If baseName already has an extension
    if (existingExt) {
      const direct = join(dir, baseName);
      if (fileExists(direct)) return direct;
    }
    // Search in PATHEXT priority (.exe, .com, .cmd, .bat, .ps1)
    for (const ext of pathext) {
      const candidate = join(dir, `${baseName}${ext}`);
      if (fileExists(candidate)) return candidate;
    }
    // Extensionless file
    const extensionless = join(dir, baseName);
    if (fileExists(extensionless)) return extensionless;
    return null;
  };

  let foundPath = null;
  if (hasPathSep) {
    if (existingExt && fileExists(trimmed)) {
      foundPath = resolve(trimmed);
    } else {
      const baseDir = dirname(trimmed);
      const baseName = extname(trimmed) ? trimmed.slice(0, -extname(trimmed).length) : trimmed;
      foundPath = searchInDir(baseDir, baseName);
    }
  } else {
    for (const dir of pathDirs) {
      const candidate = searchInDir(dir, trimmed);
      if (candidate) {
        foundPath = candidate;
        break;
      }
    }
  }

  if (!foundPath) {
    return {
      command: trimmed,
      resolved: false,
      actualCli: null,
      executable: null,
      argsPrefix: [],
      launcherType: 'UNRESOLVED'
    };
  }

  const foundExt = extname(foundPath).toLowerCase();
  const shimDir = dirname(foundPath);

  // 1. Native Windows binaries (.exe, .com)
  if (foundExt === '.exe' || foundExt === '.com') {
    return {
      command: trimmed,
      resolved: true,
      actualCli: foundPath,
      executable: foundPath,
      argsPrefix: [],
      launcherType: 'NATIVE_BINARY'
    };
  }

  // 2. npm/batch wrappers (.cmd, .bat)
  if (foundExt === '.cmd' || foundExt === '.bat') {
    const content = tryRead(foundPath, readFile);
    const targetScript = resolveNpmTargetFromContent(content, shimDir, fileExists);
    if (targetScript) {
      return {
        command: trimmed,
        resolved: true,
        actualCli: foundPath,
        executable: nodeExecPath,
        argsPrefix: [targetScript],
        launcherType: 'NODE_ENTRYPOINT',
        targetPath: targetScript
      };
    }
    const comSpec = getEnvironmentCaseInsensitive(env, 'COMSPEC') || 'cmd.exe';
    return {
      command: trimmed,
      resolved: true,
      actualCli: foundPath,
      executable: comSpec,
      argsPrefix: ['/d', '/s', '/c', foundPath],
      launcherType: 'CMD_SCRIPT'
    };
  }

  // 3. PowerShell wrapper (.ps1)
  if (foundExt === '.ps1') {
    const content = tryRead(foundPath, readFile);
    const targetScript = resolveNpmTargetFromContent(content, shimDir, fileExists);
    if (targetScript) {
      return {
        command: trimmed,
        resolved: true,
        actualCli: foundPath,
        executable: nodeExecPath,
        argsPrefix: [targetScript],
        launcherType: 'NODE_ENTRYPOINT',
        targetPath: targetScript
      };
    }
    return {
      command: trimmed,
      resolved: true,
      actualCli: foundPath,
      executable: 'powershell.exe',
      argsPrefix: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', foundPath],
      launcherType: 'POWERSHELL_SCRIPT'
    };
  }

  // 4. Extensionless shell wrapper on Windows
  const content = tryRead(foundPath, readFile);
  const targetScript = resolveNpmTargetFromContent(content, shimDir, fileExists);
  if (targetScript) {
    return {
      command: trimmed,
      resolved: true,
      actualCli: foundPath,
      executable: nodeExecPath,
      argsPrefix: [targetScript],
      launcherType: 'NODE_ENTRYPOINT',
      targetPath: targetScript
    };
  }

  return {
    command: trimmed,
    resolved: true,
    actualCli: foundPath,
    executable: foundPath,
    argsPrefix: [],
    launcherType: 'NATIVE_BINARY'
  };
}
