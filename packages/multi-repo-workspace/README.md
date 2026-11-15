# `@trace/multi-repo-workspace`

Bounded real-bank pilot bridge for independently versioned Git repositories.

Each repository proves its own exact clean HEAD, tree, tracked-source inventory and
read-only source snapshot. Language adapters run separately per repository. The
portable aggregate retains `repoId`, repository commit, adapter/verifier authority
and IR digest; it never persists workstation paths.

The package also adds pilot-only, fail-closed evidence for literal .NET
`HttpClient.GetAsync/PostAsync/PutAsync/DeleteAsync` calls and genuine
`System.ComponentModel.DataAnnotations.Schema.TableAttribute` mappings. Dynamic
URIs, raw SQL, Dapper, ADO.NET, runtime-generated table names and source-defined
framework lookalikes remain unsupported.

Cross-repository bindings reuse TRACE-031 OpenAPI parsing and require one verified
consumer, one verified provider, one exact operation, identical method/path and
independent repository provenance. Missing or ambiguous evidence never produces a
`CONFIRMED` edge.

For the DevTools real-click path, UI correlation is narrower than ordinary HTTP
discovery: the clicked `data-trace-id` must belong to an element with one
compiler-resolved `onClick={handler}` binding, and that handler must reach the
verified HTTP consumer. Mere file or component co-location is never treated as
interaction evidence.
