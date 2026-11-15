// BANK HOTFIX 010: the one TypeScript program both pilot consumers build.
// Static evidence (multi-repo-workspace) and live build-time instrumentation
// (pilot-live-plugin) must derive trace IDs from the same snapshot bytes through
// the same program, so the ids in the running page are exactly the ids in the
// evidence. Moved here unchanged from javascript-http-evidence.js.
import { createRequire } from 'node:module';
import { instrumentSource } from './index.js';

const require = createRequire(import.meta.url);
const ts = require('typescript');

export const PILOT_FRONTEND_EXTENSIONS = /\.(?:js|jsx|ts|tsx)$/iu;

export function createPilotFrontendProgram(sourceFiles) {
  const texts = new Map([...sourceFiles].map(([file, bytes]) => [file, Buffer.from(bytes).toString('utf8')]));
  const options = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    noResolve: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    types: []
  };
  const defaultHost = ts.createCompilerHost(options, true);
  // BANK HOTFIX 010: snapshot-relative directories exist only in the snapshot. The
  // inherited disk lookup made every relative import unresolved, so no cross-module
  // handler/helper was ever provable. Resolution stays confined to snapshot files.
  const directories = new Set(['']);
  for (const file of texts.keys()) {
    const parts = file.split('/');
    for (let index = 1; index < parts.length; index++) directories.add(parts.slice(0, index).join('/'));
  }
  const host = {
    ...defaultHost,
    directoryExists: directory => /^(?:[a-z]:|\/)/iu.test(directory) ? false : directories.has(directory.replace(/\/+$/u, '')),
    realpath: file => file,
    fileExists(file) {
      return texts.has(file) || (/lib\.[a-z0-9.-]+\.d\.ts$/iu.test(file) && defaultHost.fileExists(file));
    },
    readFile(file) {
      return texts.get(file) ?? (/lib\.[a-z0-9.-]+\.d\.ts$/iu.test(file) ? defaultHost.readFile(file) : undefined);
    },
    getSourceFile(file, languageVersion) {
      if (texts.has(file)) {
        const kind = /\.tsx$/iu.test(file) ? ts.ScriptKind.TSX
          : /\.jsx$/iu.test(file) ? ts.ScriptKind.JSX
            : /\.js$/iu.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
        return ts.createSourceFile(file, texts.get(file), languageVersion, true, kind);
      }
      if (/lib\.[a-z0-9.-]+\.d\.ts$/iu.test(file)) return defaultHost.getSourceFile(file, languageVersion);
      return undefined;
    },
    getCurrentDirectory: () => '',
    getCanonicalFileName: file => file,
    useCaseSensitiveFileNames: () => true
  };
  const program = ts.createProgram([...texts.keys()].sort((a, b) => a.localeCompare(b, 'en')), options, host);
  return { ts, program, checker: program.getTypeChecker(), texts };
}

// Pilot instrumentation of one snapshot file through the shared program.
export function instrumentPilotFile(frontend, file, options = {}) {
  const sourceFile = frontend.program.getSourceFile(file);
  if (!sourceFile) return null;
  return instrumentSource(frontend.texts.get(file), file, frontend.checker, sourceFile, '', frontend.program, { ...options, pilotUiCoverage: true });
}
