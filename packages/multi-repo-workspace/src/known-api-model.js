// Versioned, deliberately bounded source contract; never runtime evidence.
export const KNOWN_API_MODEL_VERSION = 'trace-known-api/1';
const dapper = new Set(['Execute','Query','QueryAsync','ExecuteAsync',
  ...['QueryFirstOrDefault','QueryFirst','QuerySingleOrDefault','QuerySingle','ExecuteScalar'].flatMap(n=>[n,n+'Async'])]);
export function knownDapperCall(call, facts, snapshot, {hasDapperBinary=false,projectAllowed=false}={}) {
  if (!projectAllowed || hasDapperBinary || !dapper.has(call.name) || !facts?.effectiveDapperImport || facts.invalidArguments ||
      !snapshot.declaredTypes || snapshot.declaredTypes.some(n=>['IDbConnection','DbConnection','SqlConnection','SqlMapper','System','Microsoft'].includes(n)) ||
      snapshot.aliases.some(n=>['IDbConnection','DbConnection','SqlConnection','Dapper','System','Microsoft'].includes(n)) ||
      snapshot.declaredMethods.includes(call.name) || call.semantic?.target?.file ||
      !/^(?:System\.Data\.)?IDbConnection$|^(?:System\.Data\.Common\.)?DbConnection$|^(?:(?:Microsoft|System)\.Data\.SqlClient\.)?SqlConnection$/.test(call.receiverType || '')) return false;
  const receiver=call.semantic?.observedReceiver;
  if(call.semantic?.argumentErrors||call.semantic?.errorCodes?.some(code=>!['CS1061','CS1929'].includes(code)))return false;
  const connection = receiver?.type === 'System.Data.IDbConnection' && receiver.assembly === 'System.Data.Common' && receiver.kind === 'Interface' ||
    receiver?.type === 'System.Data.Common.DbConnection' && receiver.assembly === 'System.Data.Common' && receiver.kind === 'Class' ||
    /^(?:Microsoft|System)\.Data\.SqlClient\.SqlConnection$/.test(receiver?.type || '') &&
      receiver.assembly === receiver.type.slice(0, -'.SqlConnection'.length) && receiver.kind === 'Class';
  const sourceConnection=receiver?.type==null && receiver?.kind==='Error' &&
    /^(?:Microsoft|System)\.Data\.SqlClient\.SqlConnection$/.test(facts.connectionContract || '');
  if(!connection&&!sourceConnection||call.semantic?.observedTarget)return false;
  // This model covers the sql + optional parameter object overload only.
  if (call.argumentCount < 1 || call.argumentCount > 2 ||
      (call.argumentNames || []).some(n=>n && !['sql','param'].includes(n))) return false;
  const slots=(call.argumentNames||[]).map((n,i)=>n||['sql','param'][i]);
  if(new Set(slots).size!==slots.length||!slots.includes('sql'))return false;
  const arity=(call.genericArguments || []).length;
  return call.name.startsWith('ExecuteScalar') || call.name.startsWith('Query') ? arity <= 1 : arity === 0;
}

export const KNOWN_EF_MEMBERS = Object.freeze({
  DbContext: ['Add','AddAsync','AddRange','AddRangeAsync','Update','UpdateRange','Remove','RemoveRange','Attach','AttachRange','Find','FindAsync','SaveChanges','SaveChangesAsync'],
  DbSet: ['Add','AddAsync','AddRange','AddRangeAsync','Update','UpdateRange','Remove','RemoveRange','Attach','AttachRange','Find','FindAsync','Where','Select','OrderBy','OrderByDescending','ThenBy','ThenByDescending','Include','ThenInclude','AsNoTracking','AsNoTrackingWithIdentityResolution','AsTracking','AsQueryable','Skip','Take','Distinct','ToList','ToListAsync','ToArray','ToArrayAsync','First','FirstAsync','FirstOrDefault','FirstOrDefaultAsync','Single','SingleAsync','SingleOrDefault','SingleOrDefaultAsync','Any','AnyAsync','Count','CountAsync','LongCount','LongCountAsync'],
  ModelBuilder: ['Entity','ApplyConfiguration','ApplyConfigurationsFromAssembly'], EntityTypeBuilder: ['ToTable','HasKey','Property','IsRequired','HasMaxLength','HasColumnType','HasColumnName','HasPrecision','HasDefaultValue','HasDefaultValueSql','ValueGeneratedOnAdd','ValueGeneratedNever','IsConcurrencyToken','IsUnicode','Ignore','HasMany','HasOne','WithOne','WithMany','HasForeignKey']
});

export const KNOWN_DI_INFRASTRUCTURE_EXTENSIONS = Object.freeze([
  'AddControllers', 'AddControllersWithViews', 'AddMvc', 'AddMvcCore',
  'AddRazorPages', 'AddRazorComponents', 'AddServerSideBlazor',
  'AddEndpointsApiExplorer', 'AddSwaggerGen', 'AddOpenApi',
  'AddProblemDetails', 'AddRouting', 'AddCors', 'AddAntiforgery',
  'AddSession', 'AddResponseCompression', 'AddResponseCaching',
  'AddOutputCache', 'AddHsts', 'AddHttpsRedirection', 'AddHealthChecks',
  'AddSignalR', 'AddGrpc', 'AddLogging', 'AddOptions', 'Configure',
  'PostConfigure', 'AddMemoryCache', 'AddDistributedMemoryCache',
  'AddStackExchangeRedisCache', 'AddAuthentication', 'AddAuthorization',
  'AddAuthorizationCore', 'AddDataProtection', 'AddHttpContextAccessor',
  'AddHttpClient', 'AddDbContext', 'AddDbContextPool', 'AddDbContextFactory'
]);

// Client registrations have a finite application-contract surface. They are
// deliberately separate from infrastructure-only extensions.
export const KNOWN_DI_CLIENT_EXTENSIONS = Object.freeze({
  AddRefitClient: Object.freeze({ contractArgument: 0, implementationArgument: null }),
  AddHttpClient: Object.freeze({ contractArgument: 0, implementationArgument: 1 })
});
export const KNOWN_DI_HTTP_BUILDER_EXTENSIONS = Object.freeze([
  'ConfigureHttpClient', 'ConfigurePrimaryHttpMessageHandler',
  'AddHttpMessageHandler', 'SetHandlerLifetime', 'AddPolicyHandler'
]);

export function isKnownDiHttpBuilderExtension(call) {
  const target = call?.target || call?.observedTarget;
  return !!target && !target.file && KNOWN_DI_HTTP_BUILDER_EXTENSIONS.includes(target.name) &&
    (target.assembly === 'Microsoft.Extensions.Http' && target.type === 'Microsoft.Extensions.DependencyInjection.HttpClientBuilderExtensions' ||
     target.name === 'AddPolicyHandler' && target.assembly === 'Microsoft.Extensions.Http.Polly' && target.type === 'Microsoft.Extensions.DependencyInjection.PollyHttpClientBuilderExtensions') &&
    (call.receiverType || call.observedReceiver?.type) === 'Microsoft.Extensions.DependencyInjection.IHttpClientBuilder' &&
    !call.argumentErrors && !call.errorCodes?.length && !call.candidateCount;
}

export function isKnownDiInfrastructureExtension(call, { hasEfBinary = false } = {}) {
  const name = call?.target?.name || call?.name;
  if (!name || !KNOWN_DI_INFRASTRUCTURE_EXTENSIONS.includes(name)) return false;
  if (call?.target) {
    if (call.target.file) return false;
    if (name === 'AddDbContext' && hasEfBinary && call.status === 'RESOLVED' &&
        call.target.assembly === 'Microsoft.EntityFrameworkCore' &&
        call.target.type === 'Microsoft.Extensions.DependencyInjection.EntityFrameworkServiceCollectionExtensions') return true;
    return call.status === 'RESOLVED' &&
      /^(?:Microsoft\.|Swashbuckle\.AspNetCore(?:\.|$))/.test(call.target.assembly || '') &&
      /^(?:Microsoft\.|Swashbuckle\.AspNetCore(?:\.|$))/.test(call.target.type || '');
  }
  return true;
}

export const KNOWN_PLATFORM_MEMBERS = Object.freeze({
  'System.Object': Object.freeze(['ToString','Equals','GetHashCode','GetType']),
  'Microsoft.AspNetCore.Mvc.RazorPages.PageModel': Object.freeze([
    'Page', 'RedirectToPage', 'RedirectToAction', 'Redirect', 'LocalRedirect'
  ]),
  'Microsoft.AspNetCore.Mvc.Controller': Object.freeze([
    'View', 'PartialView', 'Json', 'Ok', 'NotFound', 'HttpNotFound',
    'RedirectToAction', 'RedirectToPage', 'LocalRedirect', 'Redirect', 'RedirectToRoute', 'Content', 'File',
    'BadRequest', 'StatusCode', 'NoContent', 'Unauthorized', 'Forbid',
    'Challenge', 'Created', 'CreatedAtAction', 'CreatedAtRoute',
    'ValidationProblem', 'Problem', 'EmptyResult'
  ]),
  'Microsoft.AspNetCore.Mvc.ControllerBase': Object.freeze([
    'Ok', 'NotFound', 'HttpNotFound', 'RedirectToAction', 'RedirectToPage', 'LocalRedirect', 'Redirect',
    'RedirectToRoute', 'Content', 'File', 'BadRequest', 'StatusCode',
    'NoContent', 'Unauthorized', 'Forbid', 'Challenge', 'Created',
    'CreatedAtAction', 'CreatedAtRoute', 'ValidationProblem', 'Problem', 'EmptyResult'
  ]),
  'System.Web.Mvc.Controller': Object.freeze([
    'View', 'PartialView', 'Json', 'HttpNotFound', 'RedirectToAction',
    'Redirect', 'RedirectToRoute', 'Content', 'File', 'HttpUnauthorizedResult', 'EmptyResult'
  ]),
  'System.Web.Http.ApiController': Object.freeze([
    'Ok', 'NotFound', 'BadRequest', 'StatusCode', 'InternalServerError',
    'Redirect', 'RedirectToRoute', 'Content', 'ResponseMessage', 'Conflict', 'Unauthorized', 'Created', 'CreatedAtRoute', 'Json'
  ]),
  'Microsoft.AspNetCore.Http.Results': Object.freeze([
    'Ok', 'NotFound', 'BadRequest', 'NoContent', 'Created', 'Problem',
    'ValidationProblem', 'Json', 'Content', 'File', 'Redirect', 'StatusCode'
  ]),
  'Microsoft.AspNetCore.Http.TypedResults': Object.freeze([
    'Ok', 'NotFound', 'BadRequest', 'NoContent', 'Created', 'Problem',
    'ValidationProblem', 'Json', 'Content', 'File', 'Redirect', 'StatusCode'
  ]),
  'System.Convert': Object.freeze([
    'ToInt32', 'ToInt64', 'ToInt16', 'ToUInt16', 'ToUInt32', 'ToUInt64',
    'ToByte', 'ToSByte', 'ToChar', 'ToBoolean', 'ToDecimal', 'ToDouble',
    'ToSingle', 'ToString', 'ToDateTime', 'FromBase64String', 'ToBase64String',
    'ChangeType', 'IsDBNull'
  ]),
  'System.String': Object.freeze([
    'Format', 'Concat', 'Join', 'IsNullOrEmpty', 'IsNullOrWhiteSpace',
    'Equals', 'Compare', 'CompareOrdinal', 'Substring', 'IndexOf', 'LastIndexOf',
    'Contains', 'StartsWith', 'EndsWith', 'Trim', 'TrimStart', 'TrimEnd',
    'ToLower', 'ToUpper', 'ToLowerInvariant', 'ToUpperInvariant', 'Replace',
    'Split', 'ToCharArray', 'PadLeft', 'PadRight'
  ]),
  'System.Math': Object.freeze([
    'Max', 'Min', 'Abs', 'Round', 'Floor', 'Ceiling', 'Sqrt', 'Pow',
    'Sign', 'Clamp', 'Truncate', 'Sin', 'Cos', 'Tan', 'Log', 'Exp'
  ]),
  'System.IO.Path': Object.freeze([
    'Combine', 'GetFileName', 'GetFileNameWithoutExtension', 'GetExtension',
    'GetDirectoryName', 'GetFullPath', 'GetPathRoot', 'GetRandomFileName',
    'GetTempFileName', 'GetTempPath', 'HasExtension', 'IsPathRooted', 'Join'
  ]),
  'System.Uri': Object.freeze([
    'EscapeDataString', 'UnescapeDataString', 'EscapeUriString', 'UnescapeUriString',
    'IsWellFormedUriString', 'TryCreate'
  ]),
  'System.Text.Json.JsonSerializer': Object.freeze([
    'Serialize', 'Deserialize', 'SerializeToUtf8Bytes', 'SerializeToElement',
    'SerializeToDocument'
  ]),
  'System.Threading.Tasks.Task': Object.freeze([
    'Run', 'Yield', 'FromResult', 'FromCanceled', 'FromException', 'CompletedTask',
    'WhenAll', 'WhenAny', 'Delay'
  ]),
  'System.Threading.Tasks.TaskFactory': Object.freeze([
    'StartNew'
  ]),
  'System.Threading.Tasks.ValueTask': Object.freeze([
    'FromResult', 'CompletedTask'
  ]),
  'System.Guid': Object.freeze([
    'NewGuid', 'Parse', 'TryParse', 'ToString', 'Equals', 'Empty'
  ]),
  'System.DateTime': Object.freeze([
    'Parse', 'TryParse', 'ParseExact', 'TryParseExact', 'ToString',
    'AddDays', 'AddHours', 'AddMinutes', 'AddSeconds', 'AddMilliseconds',
    'AddMonths', 'AddYears', 'Add', 'Subtract', 'Equals', 'Compare'
  ]),
  'System.DateTimeOffset': Object.freeze([
    'Parse', 'TryParse', 'ParseExact', 'TryParseExact', 'ToString',
    'AddDays', 'AddHours', 'AddMinutes', 'AddSeconds', 'AddMilliseconds',
    'AddMonths', 'AddYears', 'Add', 'Subtract', 'Equals', 'Compare'
  ]),
  'System.TimeSpan': Object.freeze([
    'FromDays', 'FromHours', 'FromMinutes', 'FromSeconds', 'FromMilliseconds',
    'Parse', 'TryParse', 'ToString'
  ]),
  'System.Text.StringBuilder': Object.freeze([
    'Append', 'AppendLine', 'AppendFormat', 'Clear', 'ToString', 'Insert', 'Remove', 'Replace'
  ]),
  'System.Text.RegularExpressions.Regex': Object.freeze([
    'IsMatch', 'Match', 'Matches', 'Replace', 'Split', 'Escape', 'Unescape'
  ]),
  'System.Diagnostics.Stopwatch': Object.freeze([
    'StartNew', 'Start', 'Stop', 'Reset', 'Restart'
  ]),
  'System.Random': Object.freeze([
    'Next', 'NextDouble', 'NextBytes'
  ]),
  'System.IO.MemoryStream': Object.freeze([
    'ToArray', 'Seek', 'Read', 'Write', 'Flush', 'Dispose'
  ]),
  'System.Console': Object.freeze([
    'WriteLine', 'Write', 'ReadLine', 'Clear'
  ]),
  'System.Collections.Generic.List': Object.freeze([
    'Add', 'AddRange', 'Clear', 'Contains', 'IndexOf', 'Insert', 'Remove', 'RemoveAt', 'ToArray', 'Count'
  ]),
  'System.Collections.Generic.Dictionary': Object.freeze([
    'Add', 'Clear', 'ContainsKey', 'ContainsValue', 'Remove', 'TryGetValue', 'Count'
  ]),
  'System.Collections.Generic.HashSet': Object.freeze([
    'Add', 'Clear', 'Contains', 'Remove', 'Count'
  ]),
  'System.Linq.Enumerable': Object.freeze([
    'Where', 'Select', 'OrderBy', 'OrderByDescending', 'ThenBy', 'ThenByDescending',
    'GroupBy', 'Distinct', 'First', 'FirstOrDefault', 'Single', 'SingleOrDefault',
    'Last', 'LastOrDefault', 'Any', 'All', 'Count', 'LongCount', 'Sum', 'Average',
    'Min', 'Max', 'Skip', 'Take', 'ToList', 'ToArray', 'ToDictionary', 'ToHashSet'
  ]),
  'System.Int32': Object.freeze(['Parse', 'TryParse', 'ToString']),
  'System.Int64': Object.freeze(['Parse', 'TryParse', 'ToString']),
  'System.Boolean': Object.freeze(['Parse', 'TryParse', 'ToString']),
  'System.Decimal': Object.freeze(['Parse', 'TryParse', 'ToString']),
  'System.Double': Object.freeze(['Parse', 'TryParse', 'ToString']),
  'System.Single': Object.freeze(['Parse', 'TryParse', 'ToString']),
  'System.Nullable': Object.freeze(['GetUnderlyingType']),
  'System.Environment': Object.freeze(['GetEnvironmentVariable', 'ExpandEnvironmentVariables']),
  'System.Data.SqlClient.SqlConnection': Object.freeze(['Open', 'OpenAsync', 'Close', 'CloseAsync', 'Dispose', 'DisposeAsync', 'CreateCommand', 'BeginTransaction']),
  'Microsoft.Data.SqlClient.SqlConnection': Object.freeze(['Open', 'OpenAsync', 'Close', 'CloseAsync', 'Dispose', 'DisposeAsync', 'CreateCommand', 'BeginTransaction']),
  'System.Data.Common.DbConnection': Object.freeze(['Open', 'OpenAsync', 'Close', 'CloseAsync', 'Dispose', 'DisposeAsync', 'CreateCommand', 'BeginTransaction']),
  'System.Data.IDbConnection': Object.freeze(['Open', 'Close', 'Dispose', 'CreateCommand', 'BeginTransaction']),
  'System.Data.SqlClient.SqlCommand': Object.freeze(['Dispose', 'DisposeAsync', 'CreateParameter']),
  'Microsoft.Data.SqlClient.SqlCommand': Object.freeze(['Dispose', 'DisposeAsync', 'CreateParameter']),
  'System.Data.Common.DbCommand': Object.freeze(['Dispose', 'DisposeAsync', 'CreateParameter']),
  'System.Data.IDbCommand': Object.freeze(['Dispose', 'CreateParameter']),
  'System.Data.SqlClient.SqlParameterCollection': Object.freeze(['AddWithValue', 'Add', 'Clear', 'Contains', 'IndexOf', 'Remove', 'RemoveAt']),
  'Microsoft.Data.SqlClient.SqlParameterCollection': Object.freeze(['AddWithValue', 'Add', 'Clear', 'Contains', 'IndexOf', 'Remove', 'RemoveAt']),
  'System.Data.Common.DbParameterCollection': Object.freeze(['AddWithValue', 'Add', 'Clear', 'Contains', 'IndexOf', 'Remove', 'RemoveAt']),
  'System.Data.IDataParameterCollection': Object.freeze(['AddWithValue', 'Add', 'Clear', 'Contains', 'IndexOf', 'Remove', 'RemoveAt']),
  'System.Data.DataTable': Object.freeze(['Load', 'Clear', 'Dispose', 'NewRow', 'AcceptChanges', 'Clone', 'Copy', 'Select']),
  'System.Data.DataSet': Object.freeze(['Clear', 'Dispose', 'AcceptChanges', 'Clone', 'Copy', 'GetXml', 'GetXmlSchema']),
  'System.Data.SqlClient.SqlDataReader': Object.freeze(['NextResult', 'Read', 'ReadAsync', 'Close', 'Dispose', 'DisposeAsync', 'GetInt32', 'GetString', 'IsDBNull', 'IsDBNullAsync', 'GetDecimal', 'GetDateTime', 'GetValue', 'GetValues', 'GetInt64', 'GetInt16', 'GetBoolean', 'GetByte', 'GetBytes', 'GetChar', 'GetChars', 'GetGuid', 'GetDouble', 'GetFloat', 'GetOrdinal', 'GetName', 'GetDataTypeName', 'GetFieldType']),
  'Microsoft.Data.SqlClient.SqlDataReader': Object.freeze(['NextResult', 'Read', 'ReadAsync', 'Close', 'Dispose', 'DisposeAsync', 'GetInt32', 'GetString', 'IsDBNull', 'IsDBNullAsync', 'GetDecimal', 'GetDateTime', 'GetValue', 'GetValues', 'GetInt64', 'GetInt16', 'GetBoolean', 'GetByte', 'GetBytes', 'GetChar', 'GetChars', 'GetGuid', 'GetDouble', 'GetFloat', 'GetOrdinal', 'GetName', 'GetDataTypeName', 'GetFieldType']),
  'System.Data.Common.DbDataReader': Object.freeze(['NextResult', 'Read', 'ReadAsync', 'Close', 'Dispose', 'DisposeAsync', 'GetInt32', 'GetString', 'IsDBNull', 'IsDBNullAsync', 'GetDecimal', 'GetDateTime', 'GetValue', 'GetValues', 'GetInt64', 'GetInt16', 'GetBoolean', 'GetByte', 'GetBytes', 'GetChar', 'GetChars', 'GetGuid', 'GetDouble', 'GetFloat', 'GetOrdinal', 'GetName', 'GetDataTypeName', 'GetFieldType']),
  'System.Data.IDataReader': Object.freeze(['NextResult', 'Read', 'Close', 'Dispose', 'GetInt32', 'GetString', 'IsDBNull', 'GetDecimal', 'GetDateTime', 'GetValue', 'GetValues', 'GetInt64', 'GetInt16', 'GetBoolean', 'GetByte', 'GetBytes', 'GetChar', 'GetChars', 'GetGuid', 'GetDouble', 'GetFloat', 'GetOrdinal', 'GetName', 'GetDataTypeName', 'GetFieldType']),
  'System.Linq.Queryable': Object.freeze([
    'Where', 'Select', 'OrderBy', 'OrderByDescending', 'ThenBy', 'ThenByDescending',
    'GroupBy', 'Distinct', 'First', 'FirstOrDefault', 'Single', 'SingleOrDefault',
    'Last', 'LastOrDefault', 'Any', 'All', 'Count', 'LongCount', 'Sum', 'Average',
    'Min', 'Max', 'Skip', 'Take', 'ToList', 'ToArray', 'ToDictionary', 'ToHashSet'
  ]),
  'System.Data.SqlClient.SqlTransaction': Object.freeze(['Commit', 'Rollback', 'Dispose', 'CommitAsync', 'RollbackAsync', 'DisposeAsync']),
  'Microsoft.Data.SqlClient.SqlTransaction': Object.freeze(['Commit', 'Rollback', 'Dispose', 'CommitAsync', 'RollbackAsync', 'DisposeAsync']),
  'System.Data.Common.DbTransaction': Object.freeze(['Commit', 'Rollback', 'Dispose', 'CommitAsync', 'RollbackAsync', 'DisposeAsync']),
  'System.Data.IDbTransaction': Object.freeze(['Commit', 'Rollback', 'Dispose']),
  'Microsoft.EntityFrameworkCore.Infrastructure.DatabaseFacade': Object.freeze([
    'BeginTransaction', 'BeginTransactionAsync', 'CommitTransaction', 'CommitTransactionAsync',
    'RollbackTransaction', 'RollbackTransactionAsync', 'ExecuteSqlRaw', 'ExecuteSqlRawAsync',
    'ExecuteSqlInterpolated', 'ExecuteSqlInterpolatedAsync', 'ExecuteSql', 'ExecuteSqlAsync'
  ]),
  'Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction': Object.freeze([
    'Commit', 'CommitAsync', 'Rollback', 'RollbackAsync', 'Dispose', 'DisposeAsync'
  ]),
  'Microsoft.AspNetCore.Mvc.ModelBinding.ModelStateDictionary': Object.freeze([
    'AddModelError', 'Clear', 'Remove', 'TryGetValue'
  ]),
  'System.Web.Mvc.ModelStateDictionary': Object.freeze([
    'AddModelError', 'Clear', 'Remove', 'TryGetValue'
  ]),
  'System.Web.Http.ModelBinding.ModelStateDictionary': Object.freeze([
    'AddModelError', 'Clear', 'Remove', 'TryGetValue'
  ]),
  'Microsoft.AspNetCore.Mvc.IUrlHelper': Object.freeze([
    'Action', 'ActionLink', 'Content', 'IsLocalUrl', 'Link', 'RouteUrl', 'Page', 'PageLink'
  ]),
  'Microsoft.AspNetCore.Mvc.UrlHelper': Object.freeze([
    'Action', 'ActionLink', 'Content', 'IsLocalUrl', 'Link', 'RouteUrl', 'Page', 'PageLink'
  ]),
  'System.Web.Mvc.UrlHelper': Object.freeze([
    'Action', 'Content', 'Encode', 'GenerateContentUrl', 'GenerateUrl', 'HttpRouteUrl', 'IsLocalUrl', 'RouteUrl'
  ]),
  'System.Text.Encodings.Web.UrlEncoder': Object.freeze([
    'Encode'
  ]),
  'System.Text.Encodings.Web.HtmlEncoder': Object.freeze([
    'Encode'
  ])
});

const KNOWN_LINQ_MEMBERS = new Set([
  'Where', 'Select', 'SelectMany', 'OrderBy', 'OrderByDescending', 'ThenBy', 'ThenByDescending',
  'GroupBy', 'Distinct', 'First', 'FirstOrDefault', 'Single', 'SingleOrDefault',
  'Last', 'LastOrDefault', 'Any', 'All', 'Count', 'LongCount', 'Sum', 'Average',
  'Min', 'Max', 'Skip', 'Take', 'ToList', 'ToArray', 'ToDictionary', 'ToHashSet',
  'Contains', 'Aggregate', 'ElementAt', 'ElementAtOrDefault', 'DefaultIfEmpty',
  'SequenceEqual', 'Reverse', 'Zip', 'Cast', 'OfType', 'AsEnumerable', 'AsQueryable',
  'Concat', 'Union', 'Intersect', 'Except', 'Append', 'Prepend', 'Chunk',
  'ToListAsync', 'ToArrayAsync', 'FirstAsync', 'FirstOrDefaultAsync', 'SingleAsync',
  'SingleOrDefaultAsync', 'LastAsync', 'LastOrDefaultAsync', 'AnyAsync', 'AllAsync',
  'CountAsync', 'LongCountAsync', 'SumAsync', 'AverageAsync', 'MinAsync', 'MaxAsync'
]);

export const ENUMERABLE_COLLECTION_TYPES = new Set([
  'System.Collections.Generic.List',
  'System.Collections.Generic.Dictionary',
  'System.Collections.Generic.HashSet',
  'System.Collections.Generic.ICollection',
  'System.Collections.Generic.IList',
  'System.Collections.Generic.IEnumerable',
  'System.Collections.Generic.IReadOnlyList',
  'System.Collections.Generic.IReadOnlyCollection',
  'System.Collections.Generic.ISet',
  'System.Collections.Generic.Queue',
  'System.Collections.Generic.Stack',
  'System.Collections.IEnumerable',
  'System.Collections.ICollection',
  'System.Collections.IList',
  'System.Linq.IQueryable',
  'System.Linq.IOrderedEnumerable',
  'System.Linq.IOrderedQueryable',
  'System.Linq.Enumerable',
  'System.Linq.Queryable',
  'System.Array',
  'List', 'Dictionary', 'HashSet', 'IEnumerable', 'ICollection', 'IList', 'IReadOnlyList', 'IReadOnlyCollection', 'IQueryable'
]);

const ALL_CONTROLLER_MEMBERS = new Set([
  'View', 'PartialView', 'Json', 'Ok', 'NotFound', 'HttpNotFound',
  'RedirectToAction', 'Redirect', 'RedirectToRoute', 'Content', 'File',
  'BadRequest', 'StatusCode', 'NoContent', 'Unauthorized', 'Forbid',
  'Challenge', 'Created', 'CreatedAtAction', 'CreatedAtRoute',
  'ValidationProblem', 'Problem', 'EmptyResult', 'HttpUnauthorizedResult'
]);

export function isKnownPlatformMember(qualifiedType, memberName) {
  if (!qualifiedType || !memberName) return false;
  const cleanType = qualifiedType.replace(/^global::/, '').replace(/^\./, '').replace(/<.*>$/, '');
  const members = KNOWN_PLATFORM_MEMBERS[cleanType];
  if (members && members.includes(memberName)) return true;
  if ((ENUMERABLE_COLLECTION_TYPES.has(cleanType) || cleanType.endsWith('[]')) && KNOWN_LINQ_MEMBERS.has(memberName)) {
    return true;
  }
  return false;
}

export function isKnownControllerMember(memberName) {
  return ALL_CONTROLLER_MEMBERS.has(memberName);
}

// Instance lookup only. LINQ's extension inventory and static utilities cannot
// win R1. null means a member is modeled, but its overload is not proven.
export function knownPlatformInstanceMember(type, call) {
  type = type?.replace(/^global::/, '').replace(/<.*>$/, '');
  if (!KNOWN_PLATFORM_MEMBERS[type]?.includes(call.name)) return false;
  const count = call.argumentCount;
  if (call.genericArguments?.length) return false;
  if (type === 'System.Object') return call.name === 'Equals' ? count === 1 : count === 0;
  // Navigation ends the current request; it does not prove a destination handler
  // or any data effects there. Source members still win in the call resolver.
  if (type === 'Microsoft.AspNetCore.Mvc.RazorPages.PageModel' ||
      ['Microsoft.AspNetCore.Mvc.Controller','Microsoft.AspNetCore.Mvc.ControllerBase'].includes(type) &&
      ['RedirectToPage','LocalRedirect'].includes(call.name)) {
    if (call.name === 'Page') return count === 0;
    const arities = { RedirectToPage:[1], RedirectToAction:[1,2], Redirect:[1], LocalRedirect:[1] };
    if (!arities[call.name]?.includes(count)) return false;
    const args = call.argumentTypes || [];
    if (args.length !== count || args.some(t => !t)) return null;
    return args.every(t => ['string','System.String'].includes(t));
  }
  if (type === 'System.String') {
    if (['Format','Concat','Join','IsNullOrEmpty','IsNullOrWhiteSpace','Compare','CompareOrdinal'].includes(call.name)) return false;
    if (/^Trim(?:Start|End)?$/.test(call.name)) {
      if (count === 0) return true;
      const args = call.argumentTypes || [];
      return args.length === count && args.every(t => ['char','System.Char','char[]','System.Char[]'].includes(t)) ? true :
        args.some(t => t && !['char','System.Char','char[]','System.Char[]'].includes(t)) ? false : null;
    }
    if (/^To(?:Lower|Upper)(?:Invariant)?$/.test(call.name)) return count === 0;
    if (call.name === 'Substring') {
      if (![1,2].includes(count)) return false;
      return call.argumentTypes?.length === count && call.argumentTypes.every(t => ['int','System.Int32'].includes(t)) ? true : null;
    }
    if (call.name === 'Replace') {
      if (count !== 2) return false;
      const args = call.argumentTypes || [];
      return args.some(t => t && !['string','System.String','char','System.Char'].includes(t)) ? false : true;
    }
  }
  if (/(?:^|\.)ModelStateDictionary$/.test(type)) {
    if (call.name === 'AddModelError') return count === 2 || count === 3;
    if (call.name === 'Clear') return count === 0;
    if (call.name === 'Remove') return count === 1;
    return null;
  }
  if (/(?:^|\.)I?UrlHelper$/.test(type)) {
    if (['Action', 'ActionLink', 'Page', 'PageLink', 'Link', 'RouteUrl', 'HttpRouteUrl', 'GenerateUrl'].includes(call.name)) return count >= 0 && count <= 6;
    if (['Content', 'IsLocalUrl', 'Encode', 'GenerateContentUrl'].includes(call.name)) return count === 1;
    return null;
  }
  if (/^System\.Text\.Encodings\.Web\.(?:Url|Html)Encoder$/.test(type)) {
    if (call.name === 'Encode') return count === 1;
    return null;
  }
  if (/Controller(?:Base)?$|ApiController$/.test(type)) {
    const arities = { View:[0,1,2], PartialView:[0,1,2], Json:[1,2,3], Ok:[0,1], NotFound:[0,1], HttpNotFound:[0,1],
      RedirectToAction:[1,2,3,4], Redirect:[1], RedirectToRoute:[1,2,3], Content:[1,2,3], File:[2,3,4,5,6],
      BadRequest:[0,1], NoContent:[0], StatusCode:[1,2], Unauthorized:[0,1], Forbid:[0,1,2], Challenge:[0,1,2],
      Conflict:[0], Created:[2], CreatedAtRoute:[3], InternalServerError:[0,1], ResponseMessage:[1] };
    if (!arities[call.name]) return null;
    if (!arities[call.name].includes(count)) return false;
    if (['View','PartialView'].includes(call.name) && count === 2 && !['string','System.String'].includes(call.argumentTypes?.[0])) return null;
    if (call.name === 'Json' && count > 1) return null;
    if (['Forbid','Challenge'].includes(call.name) && count > 0) return null;
    if (call.name === 'HttpNotFound' && count === 1 && !['string','System.String'].includes(call.argumentTypes?.[0])) return null;
    if (call.name === 'StatusCode' && !['int','System.Int32'].includes(call.argumentTypes?.[0])) return null;
    if (call.name === 'RedirectToRoute' && count > 1 && !(count === 2 && ['string','System.String'].includes(call.argumentTypes?.[0]))) return null;
    if (['RedirectToAction','Redirect','Content','File'].includes(call.name)) {
      const args = call.argumentTypes || [];
      const known = index => !!args[index];
      const string = index => ['string','System.String'].includes(args[index]);
      if (call.name === 'File') {
        if (!known(0) || !known(1)) return null;
        if (!string(1)) return false;
        if (!['string','System.String','byte[]','System.Byte[]','Stream','System.IO.Stream','FileStream','System.IO.FileStream','MemoryStream','System.IO.MemoryStream'].includes(args[0])) return null;
        if (count > 2 && !(count === 3 && string(2))) return null;
      } else if (!known(0)) return null;
      else if (!string(0)) return false;
      if (call.name === 'RedirectToAction' && count > 2) return null;
      if (call.name === 'Content' && count > 1 && !(count === 2 && string(1))) return null;
    }
    return true;
  }
  if (type === 'System.Text.StringBuilder' && call.name === 'Clear') return count === 0;
  if (type === 'System.Text.StringBuilder' && call.name === 'Append') return count >= 1 && count <= 3;
  if (type === 'System.Text.StringBuilder' && call.name === 'AppendLine') return count === 0 || count === 1;
  if (type === 'System.Text.StringBuilder' && call.name === 'AppendFormat') return count >= 1;
  if (type === 'System.Text.StringBuilder' && call.name === 'Insert') return count === 2 || count === 3;
  if (type === 'System.Text.StringBuilder' && call.name === 'Remove') return count === 2;
  if (type === 'System.Text.StringBuilder' && call.name === 'Replace') return count === 2 || count === 4;
  if (type === 'System.Text.StringBuilder' && call.name === 'ToString') {
    if (count === 0) return true;
    if (count !== 2) return false;
    return call.argumentTypes?.length === 2 && call.argumentTypes.every(t => ['int','System.Int32'].includes(t)) ? true : null;
  }
  if (['System.Guid','System.DateTime','System.DateTimeOffset','System.TimeSpan','System.Int32','System.Int64','System.Decimal','System.Double','System.Single','System.Boolean'].includes(type) && call.name === 'ToString') {
    if (count === 0) return true;
    if (count === 1) return ['string','System.String'].includes(call.argumentTypes?.[0]) ? true : call.argumentTypes?.[0] ? false : null;
    return false;
  }
  if (/(?:^|\.)(?:SqlDataReader|DbDataReader|IDataReader)$/.test(type)) {
    if (['Read','ReadAsync','Close','Dispose','DisposeAsync'].includes(call.name)) return count === 0;
    if (call.name === 'GetOrdinal') return count === 1 && ['string','System.String'].includes(call.argumentTypes?.[0]) ? true : count !== 1 ? false : null;
    if (['IsDBNull','IsDBNullAsync','GetInt32','GetInt64','GetInt16','GetString','GetDecimal','GetDateTime','GetValue','GetBoolean','GetByte','GetChar','GetGuid','GetDouble','GetFloat','GetName','GetDataTypeName','GetFieldType'].includes(call.name)) {
      return count === 1 && ['int','System.Int32'].includes(call.argumentTypes?.[0]) ? true : count !== 1 ? false : null;
    }
  }
  if (['Clear','Dispose','Close','Open','Commit','Rollback','ToArray'].includes(call.name)) return count === 0;
  return null;
}
function visibleType(name,owner,type,resolve){
  const candidates=resolve(name,owner);
  return candidates.length===1&&candidates[0]===type;
}

const EF_CORE_PKG_RE = /^(?:Microsoft\.EntityFrameworkCore(?:\.[\w.]+)?|Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore|(?:Npgsql|Pomelo|Oracle|MySql)\.EntityFrameworkCore\.[\w.]+)$/i;
const EF_CORE_VER_RE = /^[2-9]\.\d+\.\d+(?:-[\w.-]+)?$/;
const EF6_VER_RE = /^6\.\d+\.\d+(?:-[\w.-]+)?$/;
const INTERMEDIATE_EF_QUERY_OPS = new Set([
  'Where', 'Select', 'OrderBy', 'OrderByDescending', 'ThenBy', 'ThenByDescending',
  'Include', 'ThenInclude', 'AsNoTracking', 'AsNoTrackingWithIdentityResolution',
  'AsTracking', 'AsQueryable', 'Skip', 'Take', 'Distinct'
]);

function parseProjectEfKind(sources, project, filePath, snapshot) {
  if (!sources || !project || !filePath) return 'CORE';
  const projDir = project(filePath);
  const csprojEntry = [...sources].find(([f]) => f.endsWith('.csproj') && project(f) === projDir);
  if (!csprojEntry) return 'NONE';
  const csproj = csprojEntry[1].replace(/<!--[\s\S]*?-->/g, '');
  let efCore = false, ef6 = false;
  const stack = [];
  for (const [fullMatch, closing, name, attributes, selfClosing] of csproj.matchAll(/<(\/?)([\w:.-]+)\b([^<>]*?)(\/?)>/g)) {
    if (closing) {
      if (stack.pop()?.name !== name) return 'INVALID';
      continue;
    }
    const values = Object.fromEntries([...attributes.matchAll(/(\w+)\s*=\s*(["'])(.*?)\2/g)].map(m => [m[1], m[3]]));
    const conditional = Object.hasOwn(values, 'Condition') || stack.some(t => t.conditional);
    if (conditional && ['TargetFramework', 'TargetFrameworks', 'Compile', 'Import', 'Choose'].includes(name)) return 'NONE';
    if (!conditional && name === 'PackageReference') {
      const inc = (values.Include || values.Update || '').trim();
      let ver = (values.Version || '').trim();
      if (!ver && !selfClosing) {
        const afterIdx = fullMatch.index + fullMatch.length;
        const closeIdx = csproj.indexOf('</PackageReference>', afterIdx);
        if (closeIdx > afterIdx) {
          ver = (/<Version>\s*([^<>]+?)\s*<\/Version>/.exec(csproj.slice(afterIdx, closeIdx))?.[1] || '').trim();
        }
      }
      if (EF_CORE_PKG_RE.test(inc)) {
        if (ver && !EF_CORE_VER_RE.test(ver)) return 'INVALID';
        efCore = true;
      } else if (/^EntityFramework$/i.test(inc)) {
        if (ver && !EF6_VER_RE.test(ver)) return 'INVALID';
        ef6 = true;
      }
    } else if (!conditional && name === 'Reference') {
      const inc = (values.Include || '').split(',')[0].trim();
      if (/^EntityFramework(?:\.SqlServer)?$/i.test(inc)) ef6 = true;
      else if (EF_CORE_PKG_RE.test(inc)) efCore = true;
    } else if (!conditional && name === 'HintPath' && !selfClosing && stack.some(t => t.name === 'Reference' && !t.conditional)) {
      const afterIdx = fullMatch.index + fullMatch.length;
      const closeIdx = csproj.indexOf('</HintPath>', afterIdx);
      if (closeIdx > afterIdx) {
        const hint = csproj.slice(afterIdx, closeIdx).trim();
        if (/(?:^|[\\/])EntityFramework(?:\.SqlServer)?\.dll$/i.test(hint)) ef6 = true;
      }
    }
    if (!selfClosing) stack.push({ name, conditional });
  }
  if (stack.length !== 0) return 'INVALID';

  const pkgConfigEntry = [...sources].find(([f]) => (f === 'packages.config' || f.endsWith('/packages.config')) && project(f) === projDir);
  if (pkgConfigEntry) {
    const pkgXml = pkgConfigEntry[1].replace(/<!--[\s\S]*?-->/g, '');
    for (const [, attributes] of pkgXml.matchAll(/<package\b([^<>]*)\/?\s*>/g)) {
      const values = Object.fromEntries([...attributes.matchAll(/(\w+)\s*=\s*(["'])(.*?)\2/g)].map(m => [m[1], m[3]]));
      if (Object.hasOwn(values, 'Condition')) continue;
      const id = (values.id || '').trim();
      const ver = (values.version || '').trim();
      if (/^EntityFramework$/i.test(id)) {
        if (ver && !EF6_VER_RE.test(ver)) return 'INVALID';
        ef6 = true;
      } else if (EF_CORE_PKG_RE.test(id)) {
        if (ver && !EF_CORE_VER_RE.test(ver)) return 'INVALID';
        efCore = true;
      }
    }
  }

  const projImports = (snapshot?.typeImports || []).filter(t => t.file && project(t.file) === projDir);
  if (projImports.some(t => t.efImport) && projImports.some(t => t.ef6Import)) return 'MIXED';
  if (efCore && ef6) return 'MIXED';
  if (efCore) return 'CORE';
  if (ef6) return 'EF6';
  return 'NONE';
}

function hasValidMethodDeclaration(target, catalog, resolve, hierarchy, partialEfAllowed = false) {
  if (target.method.semantic?.sourceIdentity) return true;
  if (target.type.closedGenericBinding && target.method.semantic?.sourceGenericIdentity) return true;
  if ((catalog.hasEfBinary && !partialEfAllowed) || target.type.genericBinding) return false;
  if (catalog.types.filter(t => t.name === target.type.name).length !== 1) return false;
  const interfaces = (target.type.bases || []).flatMap(b => resolve(b, target.type)).filter(t => t.kind === 'InterfaceDeclaration');
  const ownerMethods = hierarchy(target.type).flatMap(t => t.methods || []);
  if (interfaces.some(iface => (iface.methods || []).some(im => !ownerMethods.some(om => om.name === im.name && om.parameterCount === im.parameterCount)))) {
    return false;
  }
  const primitiveOrFramework = /^(?:int|long|short|byte|sbyte|uint|ulong|ushort|bool|string|char|decimal|double|float|CancellationToken|System\.Threading\.CancellationToken|Guid|System\.Guid|DateTime|System\.DateTime|DateTimeOffset|System\.DateTimeOffset)$/;
  return (target.method.parameterTypes || []).every(p => p && (primitiveOrFramework.test(p) || resolve(p, target.type).length === 1));
}

// The query recipe proves direct, unconditional CRUD on one declared DbSet.
// tableOnly reuses its context/entity/mapping checks without claiming a query or
// a method effect. Navigation closure supplies the separately proven READ.
export function knownEfPath(target, databases, snapshot, {catalog,sources,project,resolve,hierarchy,isPlatformCall,hasExternalSideEffect,getGlobalUsings,mapperProjection,projectAllowed,partialEfAllowed = false,deferredCommit = false,tableOnly = false}) {
  const boundGeneric = catalog.hasEfBinary && target.type.closedGenericBinding && target.method.semantic?.sourceGenericIdentity;
  if (!projectAllowed || !tableOnly && (!hasValidMethodDeclaration(target, catalog, resolve, hierarchy, partialEfAllowed) || (catalog.hasEfBinary && !boundGeneric && !partialEfAllowed)) || !snapshot.declaredTypes ||
      snapshot.declaredTypes.some(n=>['DbContext','IdentityDbContext','DbSet','ModelBuilder','DbModelBuilder','EntityTypeBuilder','IEntityTypeConfiguration','Table','TableAttribute'].includes(n)) ||
      snapshot.declaredExtensions.some(n=>['ApplyConfigurationsFromAssembly','HasOne','HasMany','WithOne','WithMany','HasForeignKey','ToTable','Entity','Set','Add','AddAsync','AddRange','AddRangeAsync','Update','UpdateRange','Remove','RemoveRange','Attach','AttachRange','Find','FindAsync','SaveChanges','SaveChangesAsync','Where','AsTracking','AsNoTracking','Include','ThenInclude','ToList','ToListAsync','ToArray','ToArrayAsync','First','FirstAsync','FirstOrDefault','FirstOrDefaultAsync','Single','SingleAsync','SingleOrDefault','SingleOrDefaultAsync','Any','AnyAsync','Count','CountAsync','LongCount','LongCountAsync'].includes(n)) ||
      snapshot.aliases.some(n=>['Microsoft','System','DbContext','IdentityDbContext','DbSet','ModelBuilder','DbModelBuilder','EntityTypeBuilder','IEntityTypeConfiguration','Table','TableAttribute'].includes(n)) ||
      target.type.syntaxErrors || databases.length !== 1 || target.type.genericBinding && !target.type.closedGenericBinding) return null;
  const db=databases[0], entities=resolve(db.entity,db.owner);
  if(!db.setCall&&!snapshot.autoProperties.some(p=>p.file===db.owner.file&&p.type===db.owner.name&&p.name===db.property.name)&&
      !catalog.sourceContextDbSetProperties?.some(p=>p.file===db.owner.file&&p.type===db.owner.qualifiedName&&p.name===db.property.name))return null;
  if(snapshot.assignedMembers.includes(db.property.name))return null;
  if (entities.length!==1 || db.context.kind==='InterfaceDeclaration') return null;
  const callerEfKind = parseProjectEfKind(sources, project, target.type.file, snapshot);
  const contextEfKind = parseProjectEfKind(sources, project, db.context.file, snapshot);
  if (!['CORE', 'EF6'].includes(callerEfKind) || callerEfKind !== contextEfKind) return null;
  const efKind = contextEfKind;
  const entity=entities[0], contextTypes=hierarchy(db.context), effects=[];
  const hasCoreBase = contextTypes.some(t => (t.bases || []).some(b => /^(?:Microsoft\.EntityFrameworkCore\.)?DbContext$|^(?:Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore\.)?IdentityDbContext(?:<.*>)?$/.test(b.replace(/^global::/, ''))));
  const hasEf6Base = contextTypes.some(t => (t.bases || []).some(b => /^(?:System\.Data\.Entity\.)?DbContext$/.test(b.replace(/^global::/, ''))));
  const hasExplicitEf6Base = contextTypes.some(t => (t.bases || []).some(b => /^System\.Data\.Entity\.DbContext$/.test(b.replace(/^global::/, ''))));
  const hasExplicitCoreBase = contextTypes.some(t => (t.bases || []).some(b => /^Microsoft\.EntityFrameworkCore\.DbContext$|^Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore\.IdentityDbContext(?:<.*>)?$/.test(b.replace(/^global::/, ''))));
  if (efKind === 'CORE' && (!hasCoreBase || hasExplicitEf6Base)) return null;
  if (efKind === 'EF6' && (!hasEf6Base || hasExplicitCoreBase)) return null;
  // Reject unresolved intermediate context base classes in the hierarchy.
  if (contextTypes.some(t => (t.bases || []).some(b => {
    const cleanBase = b.replace(/^global::/, '');
    if (/^(?:Microsoft\.EntityFrameworkCore\.)?DbContext$|^(?:Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore\.)?IdentityDbContext(?:<.*>)?$|^(?:System\.Data\.Entity\.)?DbContext$/.test(cleanBase)) return false;
    return resolve(cleanBase, t).filter(bt => bt.kind === 'ClassDeclaration').length === 0;
  }))) return null;
  // R20 fail-closed: two DbSet properties for the same entity on the context.
  const sameEntityDbSets = contextTypes.flatMap(owner => (owner.properties || []).filter(p => {
    const m = /^(?:(?:Microsoft\.EntityFrameworkCore|System\.Data\.Entity)\.)?DbSet<\s*([^>]+)\s*>$/.exec((p.type || '').replace(/^global::/, ''));
    return m && resolve(m[1].trim(), owner).includes(entity);
  }));
  if (sameEntityDbSets.length > 1) return null;
  const viaSet = db.cachedField || db.setCall || db.viaSet;
  if(viaSet && (snapshot.declaredExtensions.includes('Set') || contextTypes.some(t=>t.methods.some(m=>m.name==='Set'))))return null;
  // A declared concrete context already identifies its model. Unrelated
  // contexts must not invalidate the pre-COV9A syntax path; base-typed context
  // inference is separately constrained by resolveContexts and constructor proof.
  if(viaSet && catalog.types.some(t=>t!==db.context&&hierarchy(t).includes(db.context)))return null;
  if(entity.kind!=='ClassDeclaration'||entity.syntaxErrors||entity.typeParameters?.length)return null;
  // A class-level exclusion invalidates both explicit and conventional table
  // claims. Attribute names in the catalog omit namespaces and the suffix.
  const notMappedAliases = new Set((snapshot.usingAliases || [])
    .filter(a => /^System\.ComponentModel\.DataAnnotations\.Schema\.NotMapped(?:Attribute)?$/.test(a.target))
    .map(a => a.alias.replace(/Attribute/g, '')));
  if ((entity.attributes || []).some(a => a.name === 'NotMapped' || notMappedAliases.has(a.name))) return null;
  if(entity.bases.some(b=>resolve(b,entity).some(t=>t.kind==='ClassDeclaration'))||catalog.types.some(t=>t!==entity&&t.bases.some(b=>resolve(b,t).includes(entity))))return null;
  // Follow only the actual override chain. A derived override without base
  // dispatch suppresses base mappings; conditional/model helper calls fail below.
  const activeModelMethods = [];
  for (const context of contextTypes) {
    const methods = context.methods.filter(m => m.name === 'OnModelCreating');
    if (methods.length > 1) return null;
    if (!methods.length) continue;
    const method = methods[0]; activeModelMethods.push({context, method});
    const bases = method.calls.filter(c => c.name === 'OnModelCreating');
    if (!bases.length) break;
    if (bases.length !== 1 || bases[0].receiver !== 'base') return null;
  }
  if(!visibleType(db.entity,db.owner,entity,resolve))return null;
  const imports=snapshot.typeImports.find(t=>t.file===db.context.file&&t.name===db.context.name);
  const globalContextUsings = getGlobalUsings?.(db.context) || [];
  const globalCallerUsings = getGlobalUsings?.(target.type) || [];
  if (efKind === 'CORE') {
    if (imports?.ef6Import || (target.type.usings || []).includes('System.Data.Entity') || (db.context.usings || []).includes('System.Data.Entity')) return null;
    const contextEfVisible = Boolean(imports?.efImport) || globalContextUsings.includes('Microsoft.EntityFrameworkCore') || globalContextUsings.includes('Microsoft.AspNetCore.Identity.EntityFrameworkCore') || hasExplicitCoreBase;
    if (!contextEfVisible || (!imports?.efImport && !globalContextUsings.includes('Microsoft.EntityFrameworkCore') && !globalContextUsings.includes('Microsoft.AspNetCore.Identity.EntityFrameworkCore') &&
        (!hasExplicitCoreBase || !db.setCall && !/^(?:Microsoft\.EntityFrameworkCore\.)?DbSet</.test(db.property.type)))) return null;
    if (!(target.type.usings || []).includes('Microsoft.EntityFrameworkCore') && !globalCallerUsings.includes('Microsoft.EntityFrameworkCore') && !contextEfVisible) return null;
    if (db.context.semantic?.bases?.some(b => b && b !== 'Microsoft.EntityFrameworkCore.DbContext' && !/^Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore\.IdentityDbContext(?:<.*>)?$/.test(b) && !contextTypes.some(ct => ct.qualifiedName === b))) return null;
    const boundProperty=db.owner.semantic?.properties?.find(p=>p.name===db.property.name)?.type;
    if(boundProperty&&!boundProperty.startsWith('Microsoft.EntityFrameworkCore.DbSet<'))return null;
  } else {
    if (imports?.efImport || (target.type.usings || []).includes('Microsoft.EntityFrameworkCore') || (db.context.usings || []).includes('Microsoft.EntityFrameworkCore')) return null;
    const contextEf6Visible = Boolean(imports?.ef6Import) || globalContextUsings.includes('System.Data.Entity') || hasExplicitEf6Base;
    if (!contextEf6Visible) return null;
    const boundProperty=db.owner.semantic?.properties?.find(p=>p.name===db.property.name)?.type;
    if(boundProperty&&!boundProperty.startsWith('System.Data.Entity.DbSet<'))return null;
  }
  const norm = s => (s || '').replace(/\s+/g, '');
  const setRoot = db.cachedField ? db.access.receiver.replace(/^this\./,'') : viaSet ? db.access.expression?.replace(/^this\./,'') : db.access.receiver.replace(/^this\./,'')+'.'+db.property.name;
  if (!setRoot) return null;
  const setRootNorm = norm(setRoot);
  const expectedContext = db.cachedField ? db.contextField : db.access.receiver.replace(/^this\./,'');
  const paramIdx = expectedContext ? (target.method.parameterNames || []).indexOf(expectedContext) : -1;
  const paramContextType = paramIdx >= 0 ? target.method.parameterTypes?.[paramIdx] : null;
  const fieldContextType = expectedContext ? (target.type.fields?.[expectedContext] || hierarchy(target.type).map(t => t.fields?.[expectedContext]).find(Boolean)) : null;
  const isLocalContext = Boolean(expectedContext && paramIdx < 0 && !fieldContextType && (target.method.localVariables || []).includes(expectedContext));
  if ((paramIdx >= 0 || isLocalContext) && snapshot.assignedMembers.includes(expectedContext)) return null;
  const declaredReceiverType = fieldContextType || paramContextType || db.access.receiverType;
  if (declaredReceiverType && /^(?:(?:System\.)?Object|object|dynamic)$/i.test(declaredReceiverType.replace(/^global::/, ''))) return null;
  if (snapshot.reassignedFields?.some(f => f.file === target.type.file && f.type === target.type.name &&
      [expectedContext, db.access.receiver.replace(/^this\./,'')].filter(Boolean).includes(f.name))) return null;
  const ignoredProps = new Set(
    (snapshot.efIgnoredProperties || [])
      .filter(ip => resolve(ip.entity, db.context).includes(entity) &&
        (contextTypes.some(ct => ct.file === ip.file && ct.name === ip.owner) ||
         contextTypes.some(ct => ct.methods.some(m => m.name === 'OnModelCreating' && m.calls.some(c => c.name === 'ApplyConfiguration' && resolve(c.constructedType, ct).some(cfg => cfg.file === ip.file && cfg.name === ip.owner))))))
      .map(ip => ip.property)
  );
  const contextNoTracking = (snapshot.noTrackingContexts || []).some(n =>
    n === '*' || contextTypes.some(ct => ct.name === n || ct.qualifiedName?.replace(/^\./, '') === n)
  );
  const rawTracked = snapshot.efTrackedWrites?.find(w => w.file === target.type.file && w.methodColumn === target.method.column);
  const trackedWrite = rawTracked && (rawTracked.op === 'DELETE' ||
      ['UPDATE', 'UPSERT'].includes(rawTracked.op) && (!contextNoTracking || rawTracked.isFind || rawTracked.asTracking) && rawTracked.properties?.length > 0 &&
      rawTracked.properties.every(prop => snapshot.entityAutoProperties?.some(p => p.file === entity.file && p.type === entity.name && p.name === prop)) &&
      rawTracked.properties.some(prop => snapshot.entityAutoProperties?.some(p => p.file === entity.file && p.type === entity.name && p.name === prop && !p.notMapped && !ignoredProps.has(prop)))) ? rawTracked : null;
  if (!tableOnly && (rawTracked && !trackedWrite || !trackedWrite && snapshot.untrackedMutations?.some(u => u.file === target.type.file && u.column === target.method.column))) return null;
  if (trackedWrite?.op === 'UPSERT' && (!entity.sourceMapperData || !resolve(trackedWrite.createdType,target.type).includes(entity) ||
      !trackedWrite.insertedProperties.every(prop => snapshot.entityAutoProperties?.some(p => p.file===entity.file&&p.type===entity.name&&p.name===prop&&!p.notMapped&&!ignoredProps.has(prop))))) return null;
  let saved=false, whereCount=0, terminalCount=0;
  const handled=new Set();
  for (const originalCall of tableOnly ? [] : target.method.calls) {
    // Roslyn's framework identity proves the optional final token. Drop it only
    // for this API recipe's arity checks; keep the original source/call identity.
    const token = originalCall.name.endsWith('Async') && originalCall.semantic?.argumentTypes?.at(-1) === 'System.Threading.CancellationToken' && !originalCall.argumentNames.some(Boolean);
    const call = token ? {...originalCall, argumentCount: originalCall.argumentCount - 1, argumentTypes: originalCall.argumentTypes.slice(0,-1), argumentNames: originalCall.argumentNames.slice(0,-1)} : originalCall;
    if (['View', 'PartialView', 'Ok', 'BadRequest', 'NotFound', 'HttpNotFound', 'NoContent', 'Json', 'Content', 'File', 'Redirect', 'RedirectToAction', 'RedirectToRoute', 'RedirectToPage', 'LocalRedirect', 'Page', 'StatusCode', 'Unauthorized', 'Forbid', 'Challenge', 'Created', 'CreatedAtAction', 'CreatedAtRoute', 'ValidationProblem', 'Problem', 'EmptyResult'].includes(call.name)) continue;
    if (call.receiver === 'Task' && call.name === 'Yield') continue;
    if ((call.receiver === 'Results' || call.receiver === 'TypedResults') && /^(?:Ok|NotFound|BadRequest|NoContent|Created|Problem|ValidationProblem|Json|Content|File|Redirect|StatusCode)$/.test(call.name)) continue;
    const receiver=(call.receiver || '').replace(/^this\./,'');
    const receiverNorm=norm(receiver);
    const queryRootClean=(call.queryRoot || '').replace(/^this\./,'');
    const queryRootNorm=norm(queryRootClean);
    const touchesEfRoot = receiverNorm === setRootNorm || receiverNorm.startsWith(setRootNorm + '.') || queryRootNorm === setRootNorm ||
      Boolean(expectedContext && (receiverNorm === expectedContext || receiverNorm.startsWith(expectedContext + '.') || queryRootNorm === expectedContext));
    if (!touchesEfRoot && isPlatformCall && !hasExternalSideEffect?.(call) && isPlatformCall(target, call)) continue;
    if (snapshot.declaredExtensions.includes(call.name)) return null;
    const facts=snapshot.calls.find(f=>f.file===target.type.file&&f.line===call.line&&f.column===call.column&&f.spanLength===call.spanLength);
    const efExtension=/^(?:AsNoTracking|AsNoTrackingWithIdentityResolution|AsTracking|Include|ThenInclude|(?:ToList|ToArray|First|FirstOrDefault|Single|SingleOrDefault|Any|Count|LongCount)Async)$/.test(call.name);
    const hasCallerEfImport = efKind === 'CORE'
      ? Boolean(target.type.usings.includes('Microsoft.EntityFrameworkCore') || facts?.efImport || globalCallerUsings.includes('Microsoft.EntityFrameworkCore'))
      : Boolean(target.type.usings.includes('System.Data.Entity') || facts?.ef6Import || globalCallerUsings.includes('System.Data.Entity'));
    const isGuardedRemoveSet=Boolean(trackedWrite?.op==='DELETE'&&viaSet&&!db.cachedField&&call.name==='Set'&&call.line===trackedWrite.removeLine);
    const allowedUncertain=Boolean(trackedWrite && (facts?.efNullGuarded || isGuardedRemoveSet));
    const selected = call.semantic?.target;
    const boundFramework = boundGeneric && call.semantic?.status === 'RESOLVED' && selected && !selected.file && selected.name === call.name && (
      selected.assembly === 'Microsoft.EntityFrameworkCore' && /^(?:Microsoft\.EntityFrameworkCore\.)(?:DbContext|DbSet<.+>|EntityFrameworkQueryableExtensions)$/.test(selected.type) ||
      selected.assembly === 'System.Linq.Queryable' && selected.type === 'System.Linq.Queryable' ||
      selected.assembly === 'System.Linq' && selected.type === 'System.Linq.Enumerable' ||
      call.name === 'AsTask' && ['System.Runtime','System.Private.CoreLib'].includes(selected.assembly) && /^System\.Threading\.Tasks\.ValueTask<.+>$/.test(selected.type));
    if (!facts || efExtension && !hasCallerEfImport ||
        facts.uncertain && !allowedUncertain || facts.invalidArguments || call.semantic?.target?.file ||
        (boundGeneric ? !boundFramework : call.semantic?.observedTarget) || call.semantic?.argumentErrors || call.argumentNames.some(Boolean)||call.semantic?.errorCodes?.some(code=>!['CS1061','CS1929'].includes(code))) return null;
    handled.add(originalCall);
    if(hierarchy(db.context).some(t=>t.methods.some(m=>m.name===call.name)))return null;
    const directSet = receiverNorm === setRootNorm;
    const isQueryLocal = !directSet && queryRootNorm === setRootNorm && /^[A-Za-z_]\w*$/.test(receiver) &&
      (target.method.localVariables || []).includes(receiver) && !snapshot.assignedMembers.includes(receiver);
    const chainedSet = !directSet && queryRootNorm === setRootNorm && (isQueryLocal ||
      target.method.calls.some(w => INTERMEDIATE_EF_QUERY_OPS.has(w.name) && norm((w.queryRoot||'').replace(/^this\./,'')) === setRootNorm && receiverNorm.startsWith(norm(w.receiver.replace(/^this\./,'')) + '.' + w.name + '(')));
    const set = directSet || chainedSet;
    if (call.name === 'ProjectTo' && set && !saved && mapperProjection?.(target, originalCall, entity)) {
      whereCount++;
      continue;
    }
    const rawContextType = call.receiverType || fieldContextType || paramContextType || (isLocalContext ? db.access.receiverType : null);
    if (rawContextType && /^(?:(?:System\.)?Object|object|dynamic)$/i.test(rawContextType.replace(/^global::/, ''))) return null;
    const context=resolve(rawContextType,target.type);
    const ownContext=Boolean(expectedContext) && receiver===expectedContext && (
      context.length===1 && context[0]===db.context ||
      viaSet && /^(?:(?:Microsoft\.EntityFrameworkCore|System\.Data\.Entity|Microsoft\.AspNetCore\.Identity\.EntityFrameworkCore)\.)?(?:Identity)?DbContext$/.test((rawContextType||'').replace(/^global::/,''))
    );
    if (viaSet && !db.cachedField && call.name === 'Set' && ownContext &&
        call.argumentCount === 0 && call.genericArguments.length === 1 && resolve(call.genericArguments[0],target.type).length === 1 &&
        resolve(call.genericArguments[0],target.type)[0] === entity) continue;
    // ValueTask.AsTask changes only the awaitable representation of FindAsync.
    if (call.name === 'AsTask' && call.argumentCount === 0 && !call.genericArguments.length &&
        target.method.calls.some(c => c.name === 'FindAsync' && c.receiver.replace(/^this\./,'') === setRoot &&
          receiver === c.expression?.replace(/^this\./,''))) continue;
    if (/^SaveChanges(?:Async)?$/.test(call.name) && ownContext && call.argumentCount===0 && !call.genericArguments.length && !saved) {
      if (['UPDATE','UPSERT'].includes(trackedWrite?.op) && call.line === trackedWrite.saveLine && call.column === trackedWrite.saveColumn &&
          effects.length === 1 && effects[0].op === 'READ' &&
          effects[0].call.line === trackedWrite.findLine && effects[0].call.column === trackedWrite.findColumn) {
        effects[0] = {call, op: 'UPDATE'};
        if (trackedWrite.op === 'UPSERT') effects.push({call,op:'INSERT'});
        saved = true;
        continue;
      }
      if (effects.some(e=>e.op!=='READ')) {saved=true;continue;}
      if (effects.length === 1 && effects[0].op === 'READ' && /^Find(?:Async)?$/.test(effects[0].call.name) &&
          (target.method.localVariables || []).length > 0 && !contextNoTracking) {
        effects[0] = {call, op: 'UPDATE'};
        saved = true;
        continue;
      }
      return null;
    }
    if (/^(?:AsTracking|AsNoTracking|AsNoTrackingWithIdentityResolution|AsQueryable|Distinct)$/.test(call.name)) {
      if (!set || call.argumentCount !== 0 || call.genericArguments.length || saved) return null;
      whereCount++;
      continue;
    }
    // R36: a null comparison on the entity parameter preserves a closed
    // Set<T>() root. This syntax fact cannot contain a second query or call;
    // all existing context, binding and extension identity gates still apply.
    const provenPredicate = facts.simplePredicate && facts.predicateProperties?.every(prop => entity.properties.some(p => p.name === prop) && !ignoredProps.has(prop) && !snapshot.entityAutoProperties?.some(p => p.file === entity.file && p.type === entity.name && p.name === prop && p.notMapped)) ||
      viaSet && !db.cachedField && target.type.closedGenericBinding && facts.entityNullPredicate;
    if (call.name === 'Where') {
      if (!set || call.argumentCount !== 1 || call.genericArguments.length || saved ||
          !provenPredicate) return null;
      whereCount++;
      continue;
    }
    if (/^(?:Select|OrderBy|OrderByDescending|ThenBy|ThenByDescending|Include|ThenInclude|Skip|Take)$/.test(call.name)) {
      if (!set || call.argumentCount !== 1 || saved) return null;
      whereCount++;
      continue;
    }
    const terminal=set && /^(?:ToList|ToArray|First|FirstOrDefault|Single|SingleOrDefault|Any|Count|LongCount)(?:Async)?$/.test(call.name);
    const predicateTerminal=terminal && /^(?:First|FirstOrDefault|Single|SingleOrDefault|Any|Count|LongCount)(?:Async)?$/.test(call.name) && call.argumentCount===1 &&
      provenPredicate;
    if (!(set&&KNOWN_EF_MEMBERS.DbSet.includes(call.name)||ownContext&&KNOWN_EF_MEMBERS.DbContext.includes(call.name)) ||
        call.argumentCount!==(terminal&&!predicateTerminal?0:1) || saved) return null;
    if(set&&call.genericArguments.length||ownContext&&call.genericArguments.length&&(call.genericArguments.length!==1||!resolve(call.genericArguments[0],target.type).includes(entity)))return null;
    if(ownContext&&/^Find/.test(call.name)&&call.genericArguments.length!==1)return null;
    if (terminal) terminalCount++;
    if (/^(?:Add|Update|Remove|Attach)/.test(call.name)) {
      if (trackedWrite?.op==='UPSERT' && call.line===trackedWrite.insertLine && call.column===trackedWrite.insertColumn && effects.length===1 && effects[0].op==='READ') continue;
      const isTrackedRemove = Boolean(trackedWrite?.op === 'DELETE' && call.name === 'Remove' &&
        call.line === trackedWrite.removeLine && call.column === trackedWrite.removeColumn &&
        call.firstIdentifier === trackedWrite.local && effects.length === 1 && effects[0].op === 'READ' &&
        effects[0].call.line === trackedWrite.findLine && effects[0].call.column === trackedWrite.findColumn);
      const isRange = /Range(?:Async)?$/.test(call.name);
      if (!isTrackedRemove) {
        const argType = call.argumentTypes?.[0];
        if (argType === 'null') return null;
        if (isRange) {
          const elemType = argType ? (/<(.+)>$/.exec(argType)?.[1]?.trim() || (argType.endsWith('[]') ? argType.slice(0, -2) : null)) : null;
          if (!set && (!elemType || resolve(elemType, target.type).length !== 1 || !resolve(elemType, target.type).includes(entity))) return null;
          if (set && elemType && (resolve(elemType, target.type).length !== 1 || !resolve(elemType, target.type).includes(entity))) return null;
        } else {
          if (!set && (resolve(argType, target.type).length !== 1 || !resolve(argType, target.type).includes(entity))) return null;
          if (set && argType && (resolve(argType, target.type).length !== 1 || !resolve(argType, target.type).includes(entity))) return null;
        }
      }
      const op = call.name.startsWith('Add')?'INSERT':(call.name.startsWith('Update')||call.name.startsWith('Attach'))?'UPDATE':'DELETE';
      if (isTrackedRemove) {
        effects[0] = {call, op: 'DELETE'};
      } else {
        effects.push({call, op});
      }
    } else effects.push({call,op:'READ'});
  }
  if (whereCount > 0 && terminalCount === 0) return null;
  if (!tableOnly && (!effects.length || effects.some(e=>e.op!=='READ')&&!saved&&!deferredCommit)) return null;
  let mappings=snapshot.tables.filter(t=>t.file===entity.file&&t.qualifiedType===entity.qualifiedName.replace(/^\./,'')&&!t.schemaDynamic&&t.table&&(t.qualified||t.schemaImport)).map(t=>({file:t.file,line:t.line,table:t.schema?t.schema+'.'+t.table:t.table,confidence:.92}));
  const fluentMappings=[];
  let modelEnrolled = !db.setCall;
  for (const {context, method} of activeModelMethods) {
    const callModelEntity = call => call.modelEntity ||
      (call.name === 'ToTable' ? method.calls.find(ec => ec.name === 'Entity' && ec.argumentCount === 1 && ec.genericArguments?.length === 1 && ec.expression?.includes(call.expression))?.genericArguments[0] : null);
    const contextEfImport = efKind === 'CORE'
      ? (context.usings.includes('Microsoft.EntityFrameworkCore') || globalContextUsings.includes('Microsoft.EntityFrameworkCore'))
      : (context.usings.includes('System.Data.Entity') || globalContextUsings.includes('System.Data.Entity'));
    if (!snapshot.efModelMethods?.some(m=>m.file===context.file&&m.column===method.column&&m.safe) ||
        !contextEfImport || method.parameterTypes.length!==1 || !/^(?:Microsoft\.EntityFrameworkCore\.)?ModelBuilder$|^(?:System\.Data\.Entity\.)?DbModelBuilder$/.test(method.parameterTypes[0]) ||
        method.calls.some(c=>![...KNOWN_EF_MEMBERS.ModelBuilder,...KNOWN_EF_MEMBERS.EntityTypeBuilder,'OnModelCreating'].includes(c.name)||c.name==='OnModelCreating'&&c.receiver!=='base'||!snapshot.calls.some(f=>f.file===context.file&&f.line===c.line&&f.column===c.column&&f.spanLength===c.spanLength&&(f.efImport||f.ef6Import||contextEfImport)&&(c.name==='Ignore'||!f.uncertain||method.calls.some(ec=>ec.name==='Entity'&&ec.argumentCount===1&&ec.genericArguments?.length===1&&ec.expression?.includes(c.expression)))&&!f.invalidArguments))) return null;
    const applications = method.calls.filter(c=>c.name==='ApplyConfiguration');
    for (const scan of method.calls.filter(c => c.name === 'ApplyConfigurationsFromAssembly')) {
      const facts = snapshot.calls.find(f => f.file === context.file && f.line === scan.line && f.column === scan.column);
      const assemblies = resolve(facts?.assemblyType, context);
      if (scan.receiver !== method.parameterNames[0] || scan.argumentCount !== 1 || scan.genericArguments.length || assemblies.length !== 1 || project(assemblies[0].file) !== project(context.file)) return null;
      for (const config of catalog.types.filter(t => project(t.file) === project(context.file) && t.bases.some(b => /(?:^|\.)IEntityTypeConfiguration</.test(b)))) {
        if (!config.sourcePublicType || config.typeParameters?.length || config.isAbstract || config.preprocessorUncertain || config.aliases?.length || config.diConstructors?.length > 1 || config.diConstructors?.some(c => c.parameters.length || !c.public)) return null;
        applications.push({receiver: method.parameterNames[0], argumentCount: 1, genericArguments: [], constructedType: config.qualifiedName});
      }
    }
    const applied = new Set();
    for(const application of applications){
      const configs=resolve(application.constructedType,context);
      if(application.receiver!==method.parameterNames[0]||application.argumentCount!==1||application.genericArguments.length||configs.length!==1)return null;
      const config=configs[0],configure=config.methods.filter(m=>m.name==='Configure');
      if (applied.has(config)) continue;
      applied.add(config);
      const substituted = catalog.semanticProjects?.some(p => p.packageBindings?.some(b => b.file === config.file && b.line <= config.line && b.endLine >= config.line));
      const configBases = substituted && config.semantic?.status === 'RESOLVED' ? config.bases.filter(b => !['object','System.Object'].includes(b)) : config.bases;
      const configured=/^(?:Microsoft\.EntityFrameworkCore\.)?IEntityTypeConfiguration<(.+)>$/.exec(configBases[0]||'');
      if(config.syntaxErrors||config.kind!=='ClassDeclaration'||configBases.length!==1||!configured||configure.length!==1)return null;
      const body=configure[0],builder=/^(?:Microsoft\.EntityFrameworkCore\.Metadata\.Builders\.)?EntityTypeBuilder<(.+)>$/.exec(body.parameterTypes[0]||'');
      const configEntities=resolve(configured[1],config),builderEntities=builder?resolve(builder[1],config):[];
      const bodyProof=snapshot.efModelMethods?.find(m=>m.file===config.file&&m.column===body.column&&m.safe);
      if(!builder||body.parameterTypes.length!==1||!config.usings.includes('Microsoft.EntityFrameworkCore')||
          !body.parameterTypes[0].startsWith('Microsoft.EntityFrameworkCore.Metadata.Builders.')&&!config.usings.includes('Microsoft.EntityFrameworkCore.Metadata.Builders')||
          configEntities.length!==1||builderEntities.length!==1||builderEntities[0]!==configEntities[0]||
          !bodyProof||!bodyProof.properties.every(p=>configEntities[0].properties.some(member=>member.name===p)))return null;
      for (const relation of bodyProof.relationships || []) {
        const navigation=configEntities[0].properties.find(p=>p.name===relation.navigation);
        const related=resolve(relation.many ? /<(.+)>$/.exec(navigation?.type||'')?.[1] : navigation?.type,config);
        if(related.length!==1||related[0].syntaxErrors||related[0].preprocessorUncertain)return null;
        const dependent=relation.many?related[0]:configEntities[0],principal=relation.many?configEntities[0]:related[0];
        const fk=dependent.properties.find(p=>p.name===relation.foreignKey),key=principal.properties.find(p=>p.name==='Id');
        if(!fk||!key||fk.type!==key.type||!snapshot.entityAutoProperties.some(p=>p.file===dependent.file&&p.type===dependent.name&&p.name===fk.name&&!p.notMapped))return null;
      }
      const tables=body.calls.filter(c=>c.name==='ToTable');
      if(tables.length>1||tables.some(c=>!c.arguments[0]||c.argumentCount===2&&!c.arguments[1]))return null;
      if(configEntities[0]===entity){
        modelEnrolled=true;
        fluentMappings.push(...tables.map(c=>({file:config.file,line:c.line,table:c.argumentCount===2?c.arguments[1]+'.'+c.arguments[0]:c.arguments[0],confidence:.92})));
      }
    }
    const calls=method.calls.filter(c=>c.name==='ToTable');
    if(method.calls.some(c=>c.name==='Entity'&&((c.argumentCount!==0&&c.argumentCount!==1)||c.genericArguments.length!==1||!/^(?:Microsoft\.EntityFrameworkCore\.)?ModelBuilder$|^(?:System\.Data\.Entity\.)?DbModelBuilder$/.test(c.receiverType||''))||c.name==='ToTable'&&c.genericArguments.length||c.name==='Ignore'&&(c.argumentCount!==1||c.genericArguments.length)))return null;
    if(method.calls.some(c=>c.name==='Entity'&&resolve(c.genericArguments[0],context).includes(entity)))modelEnrolled=true;
    if(calls.some(c=>{const me=callModelEntity(c);return !me||resolve(me,context).length!==1||!c.arguments[0]||c.argumentCount>2||c.argumentCount===2&&!c.arguments[1];}))return null;
    const matching=calls.filter(c=>resolve(callModelEntity(c),context).includes(entity));
    if(matching.some(c=>!visibleType(callModelEntity(c),context,entity,resolve)))return null;
    if(matching.length>1)return null;
    fluentMappings.push(...matching.map(c=>({file:context.file,line:c.line,table:c.argumentCount===2?c.arguments[1]+'.'+c.arguments[0]:c.arguments[0],confidence:.92})));
  }
  if(fluentMappings.length>1)return null;
  // Assembly-discovered configuration plus a contradictory attribute stays
  // outside this source recipe. Let the full EF model prove override order.
  if(activeModelMethods.some(({method})=>method.calls.some(c=>c.name==='ApplyConfigurationsFromAssembly')) &&
      fluentMappings.length && mappings.some(m=>m.table!==fluentMappings[0].table))return null;
  // An attribute on an entity alone does not enroll it in this context model.
  if(!modelEnrolled)return null;
  if(fluentMappings.length)mappings=fluentMappings;
  if(mappings.length>1)return null;
  if(mappings.length===0){
    if(db.setCall || !db.property?.name) return null;
    mappings=[{file:db.owner.file,line:db.property.line,table:db.property.name,confidence:.90,defaultTable:true}];
  }
  return {mapping:mappings[0],effects,handled};
}
