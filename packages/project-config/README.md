# TRACE Project Configuration Contract

This package defines the explicit, versioned, fail-closed configuration contract for TRACE projects.

## Pipeline Integration

The repository-level validation entrypoint is:

```bash
node scripts/validate-project-config.mjs
```

Supported PowerShell pipeline scripts obtain the validated normalized paths
through `scripts/trace-project-config.ps1`. The helper consumes the entrypoint's
ASCII-safe `--json-base64` output and explicitly decodes its UTF-8 JSON before
parsing. This avoids Windows PowerShell native-command code-page decoding while
preserving Unicode paths. The helper does not parse `trace.config.json` or
duplicate validation rules. The plain `--json` mode remains available for
Unicode-aware Node consumers.

It resolves the repository root from its own location and delegates all schema,
path, and Git validation to this package. It emits only a stable error code and
a generic diagnostic on failure so configuration values are not exposed.

The supported generic artifact generator, demo preparation, Java index
generation, frontend/backend start, and deployment preflight scripts call this
entrypoint before performing their operations. Generate the complete required
artifact pair with:

```powershell
./scripts/generate-trace-artifacts.ps1
```

The generator supports only the declared `vite` + `maven` strategies, requires
an exact clean Git identity, and atomically promotes `manifest.json` plus
`java-index.json` to the configured output only after complete verification.
Frontend root, backend root, and artifact output selection have no layout
fallbacks: unavailable configured paths stop the operation.

## Explicit Project Initialization

For a repository that does not already contain `trace.config.json`, supply all
project information explicitly:

```powershell
node scripts/trace-init.mjs --frontend-root "path/to/frontend" --frontend-strategy vite --backend-root "path/to/backend" --backend-strategy maven --artifacts-output-dir "path/to/trace-artifacts"
```

All five flags are required. Paths must be repository-relative and satisfy the
same canonical containment rules documented below. The initializer does not
scan the repository, infer missing values, or provide demo-layout defaults.
Supported strategies remain exactly frontend `vite` and backend `maven`.

Initialization refuses to overwrite an existing configuration. It validates
the requested object through this package, publishes the complete file without
overwrite, then calls `loadConfig()` on the created file before reporting
success. Any failure removes only the file created by that failed attempt.

The new file makes the Git worktree dirty until reviewed and committed. This is
intentional: review and commit `trace.config.json`, then run the separate
`scripts/generate-trace-artifacts.ps1` operation from a clean worktree when
CONFIRMED artifacts are required. Initialization never generates artifacts or
starts Docker.

## Semantic Rules

1. **No Auto-Detection**: TRACE never guesses framework types, indexing strategies, or path structures. Configuration must be explicit.
2. **Fail Closed**: Any ambiguous, unsupported, or incomplete configuration will result in a hard failure with a stable machine-readable error code.
3. **Repository Containment**: All configured paths are strictly validated using real filesystem resolution (`fs.realpathSync`) to guarantee they reside within the repository root. Symlinks or directory traversal attempts escaping the repository root will be blocked.
4. **Strict Schema**: The configuration schema explicitly enumerates all supported fields. Unknown fields are categorically rejected to prevent ambiguity and enforce security (preventing the accidental injection of credentials, tokens, or undocumented parameters).

## Schema Version 1.0.0

The configuration is declared in `trace.config.json` at the root of the repository.

```json
{
  "version": "1.0.0",
  "frontend": {
    "root": "apps/demo-frontend",
    "strategy": "vite"
  },
  "backend": {
    "root": "apps/demo-backend",
    "strategy": "maven"
  },
  "artifacts": {
    "outputDir": "deploy/artifacts"
  }
}
```

### Fields

- `version`: (Required, string|number) Must be `1` or `"1.0.0"`.
- `frontend`: (Required, object) Configuration for the frontend target.
  - `root`: (Required, string) Path to the frontend source root relative to the repository.
  - `strategy`: (Required, string) Build strategy for frontend instrumentation. Currently, only `vite` is supported.
- `backend`: (Required, object) Configuration for the backend target.
  - `root`: (Required, string) Path to the backend source root relative to the repository.
  - `strategy`: (Required, string) Strategy for indexing and build dependency resolution. Currently, only `maven` is supported.
- `artifacts`: (Required, object) Configuration for TRACE outputs.
  - `outputDir`: (Required, string) Target directory relative to the repository root where tracing artifacts (`manifest.json` and `java-index.json`) will be written. The directory must reside inside the repository. If it does not exist, its closest existing ancestor will be checked for repository containment.

### Error Codes

- `ERR_CONFIG_MISSING_FILE`: `trace.config.json` is missing from the repository root.
- `ERR_CONFIG_INVALID_JSON`: Configuration file is malformed JSON.
- `ERR_CONFIG_MISSING_FIELD`: A required field from the strict schema is missing.
- `ERR_CONFIG_INVALID_TYPE`: A field has the incorrect primitive type.
- `ERR_CONFIG_UNSUPPORTED_VERSION`: Schema version is not supported.
- `ERR_CONFIG_UNSUPPORTED_STRATEGY`: An unsupported strategy (frontend or backend) was configured.
- `ERR_CONFIG_PATH_ESCAPE`: Configured path resolves outside the repository root boundary (including via symlinks/junctions).
- `ERR_CONFIG_PATH_NOT_FOUND`: Configured path does not physically exist (except `artifacts.outputDir` which can be created).
- `ERR_CONFIG_UNKNOWN_FIELD`: A provided field is not defined in the strict schema.
- `ERR_CONFIG_GIT_UNAVAILABLE`: Git repository identity could not be established (not a git repo, no HEAD, or git CLI is missing).

## TRACE-021 Build Variants and Overlays

`buildVariants` is optional so locked TRACE-020 and MVP configurations remain
compatible. When present, it is authoritative and must explicitly select one
declared variant for every verified TRACE-020 target. TRACE never selects from
`NODE_ENV`, the shell, directory names, usernames, or other machine state.

```json
{
  "buildVariants": {
    "version": "1.0.0",
    "overlays": [
      {
        "overlayId": "payments-base",
        "targetId": "target:maven-module:com.example:payments",
        "source": "config/payments-base.trace.json"
      },
      {
        "overlayId": "payments-production",
        "targetId": "target:maven-module:com.example:payments",
        "source": "config/payments-production.trace.json",
        "relation": { "kind": "extends", "overlayId": "payments-base" }
      }
    ],
    "variants": [
      {
        "variantId": "payments-production",
        "targetId": "target:maven-module:com.example:payments",
        "kind": "trace-explicit",
        "name": "Production",
        "overlays": ["payments-production"]
      }
    ],
    "selections": [
      {
        "targetId": "target:maven-module:com.example:payments",
        "variantId": "payments-production"
      }
    ]
  }
}
```

Overlay sources support only strict JSON with the shape below. Parent overlays
are applied first; the variant's overlay list is then processed left-to-right,
and later settings have explicit precedence.

```json
{
  "version": "1.0.0",
  "settings": {
    "compiler": { "release": 21 },
    "optimization": true
  }
}
```

All configuration sources must be tracked at the exact clean Git commit and
must resolve inside the repository. Duplicate keys/IDs, ambiguity, missing or
cyclic overlays, repeated overlay application, unsupported relations, target
cross-over, and checksum drift fail closed. Generated `build-variants.json`
and per-target `resolved-configuration.json` artifacts bind the variant to the
TRACE-019 topology and TRACE-020 target-plan hashes. Keys that identify
credentials, tokens, cookies, passwords, authorization, private keys, or
connection strings retain only an `OMITTED_SENSITIVE_VALUE` structural marker;
their runtime values are never copied into TRACE evidence.
