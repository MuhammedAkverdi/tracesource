import { KNOWN_API_MODEL_VERSION, KNOWN_EF_MEMBERS } from '../../multi-repo-workspace/src/known-api-model.js';

// R47e projects the existing bounded recipes, not arbitrary package prefixes.
// EF member/type names: known-api-model + confidence-di-source-context.
// Diagnostics names: confidence-interposition's existing interceptor contract.
// Refit names: confidence-refit-recipe's existing attribute/registration contract.
// All names are conservative blockers, including members which are not extensions.
const ef = [...new Set([...Object.keys(KNOWN_EF_MEMBERS), ...Object.values(KNOWN_EF_MEMBERS).flat(),
  'DbContextOptions', 'DbContextOptionsBuilder', 'EntityState', 'AddDbContext', 'AddDbContextPool', 'AddDbContextFactory'])];
export const PARTIAL_IMPORT_INVENTORY = Object.freeze({
  version: KNOWN_API_MODEL_VERSION,
  // Refit's existing recipe binds attributes and generated interface contracts;
  // it does not enumerate arbitrary extension/overload candidates. Preserve the
  // original strict invocation guard for an unresolved Refit import.
  invocationNamespaces: Object.freeze(['Microsoft.EntityFrameworkCore', 'Microsoft.EntityFrameworkCore.Diagnostics']),
  namespaces: Object.freeze({
    'Microsoft.EntityFrameworkCore': Object.freeze(ef),
    'Microsoft.EntityFrameworkCore.Diagnostics': Object.freeze([...ef, 'SaveChangesInterceptor', 'ISaveChangesInterceptor',
      'SavingChanges', 'SavingChangesAsync', 'SavedChanges', 'SavedChangesAsync']),
    Refit: Object.freeze(['Refit', 'Get', 'Post', 'Put', 'Delete', 'Patch', 'Head', 'Options',
      'GetAttribute', 'PostAttribute', 'PutAttribute', 'DeleteAttribute', 'PatchAttribute', 'HeadAttribute', 'OptionsAttribute', 'AddRefitClient']),
  }),
});
