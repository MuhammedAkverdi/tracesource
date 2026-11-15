# TRACE-032.4 focused cold-start acceptance

Run the harness with Linux-native Node 24, JDK 21, Git, npm, tar and gzip inside
network denial. Supply the exact original Conductor checkout and an explicitly
installed TypeScript 5.9.3 package directory as local runtime inputs:

```sh
unshare --user --map-root-user --net node tools/cold-start/check-real.mjs \
  <ORIGINAL_CONDUCTOR_ROOT> <INSTALLED_TYPESCRIPT_ROOT> \
  docs/acceptance/TRACE-0324-COLD-START.json
```

The command is run from TRACE. Its three path arguments are local orchestration
metadata and never appear in portable certification authority. The harness
discovers exact binaries from absolute PATH entries, records their versions,
then builds private tool directories. npm uses a new HOME and a new cache for
each cold run with `--offline --ignore-scripts`; no install is run. `tar` and
`gzip` are both explicit dependencies. The Java indexer has no runtime
dependencies, so JDK `javac` compiles its committed four-source subset and
`jar --date` packages the exact `distribution/jvm-artifacts.json` executable
inventory without Maven plugin or user-cache dependence.

Each run clones the current worktree's shared Git object store to its own
native temporary root, checks out the exact required commit, and verifies clean
Git. No ignored checkout data is copied. Release contracts and the acceptance
consumer are checked against committed bytes. JS public packages, the Java JAR
and the TypeScript runtime archive are generated separately for each run.
Extracted JS files are byte-checked against committed clone files; extracted JAR
payloads are byte-checked against the fresh JDK staging files. The operator then
extracts those archives to another private root and uses only
that root, Conductor, and its private tool directory. Its existing module/JAR
origin checks and source-hash reconstruction remain active.

The focused suite checks preflight, a native missing-`javac` failure, two sibling
cold roots, identical portable reports despite different source mtimes, a
stale/mismatched JAR rejection, network denial, privacy and exact Conductor Git
identity before and after. The only portable result is the acceptance JSON.

The source subset remains the 032.2/032.3 subset: Java declaration evidence and
one TSX UI_SOURCE mapping. This does not build the full Spring-runtime release,
prove Maven cold-cache availability, certify whole Conductor, or add 032.5
failure-matrix capability. The installed TypeScript package is an explicit
immutable runtime dependency; its installation provenance is outside this gate.
