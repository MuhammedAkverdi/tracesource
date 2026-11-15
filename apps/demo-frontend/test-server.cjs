const { execFileSync, spawn, spawnSync } = require('child_process');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

const projectRoot = path.resolve(__dirname, '../..');
try {
    execFileSync(
        process.execPath,
        [path.join(projectRoot, 'scripts', 'validate-project-config.mjs')],
        { cwd: projectRoot, stdio: ['ignore', 'ignore', 'inherit'] }
    );
} catch {
    console.error('TRACE project configuration unavailable.');
    process.exit(1);
}

const testToken = crypto.randomBytes(32).toString('hex');
const buildDir = path.join(projectRoot, 'build');
if (!fs.existsSync(buildDir)) fs.mkdirSync(buildDir, { recursive: true });
fs.writeFileSync(path.join(buildDir, 'trace-session-token.txt'), testToken, 'utf8');

try {
    execFileSync(
        'powershell.exe',
        [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            path.join(projectRoot, 'scripts', 'generate-trace-artifacts.ps1')
        ],
        { cwd: projectRoot, stdio: 'inherit' }
    );
} catch {
    console.error('TRACE artifact generation failed.');
    process.exit(1);
}

const powershellArguments = (scriptName, extraArguments = []) => [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(projectRoot, 'scripts', scriptName),
    ...extraArguments
];

const backendEnvironment = {
    ...process.env,
    TRACE_ENABLED: 'true',
    TRACE_ACCESS_TOKEN: testToken
};
if (process.platform === 'win32') {
    const unixDomainFallback = `-Djdk.net.unixdomain.tmpdir=${path.join(
        projectRoot,
        'apps',
        'demo-backend',
        'target',
        'trace-unavailable-unix-domain'
    )}`;
    backendEnvironment.JAVA_TOOL_OPTIONS = [process.env.JAVA_TOOL_OPTIONS, unixDomainFallback]
        .filter(Boolean)
        .join(' ');
}

const backend = spawn('powershell.exe', powershellArguments('start-backend.ps1'), {
    stdio: 'inherit',
    env: backendEnvironment,
    cwd: projectRoot,
    shell: false
});

let frontend;
const http = require('http');

function checkBackend() {
    const req = http.get('http://localhost:8080/api/users/me', (res) => {
        console.log('Backend is up!');
        frontend = spawn('powershell.exe', powershellArguments('start-frontend-trace.ps1', ['-Port', '5174']), {
            stdio: 'inherit',
            env: { ...process.env, TRACE_ENABLED: 'true', TRACE_ACCESS_TOKEN: testToken },
            cwd: projectRoot,
            shell: false
        });
    }).on('error', (err) => {
        setTimeout(checkBackend, 1000);
    });
}
checkBackend();

let stopping = false;
function stopOwnedProcessTree(child) {
    if (!child?.pid) return;
    if (process.platform === 'win32') {
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            shell: false
        });
    } else {
        child.kill('SIGTERM');
    }
}

function stop() {
    if (stopping) return;
    stopping = true;
    stopOwnedProcessTree(frontend);
    stopOwnedProcessTree(backend);
    process.exit();
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
