// Appended to the existing ConfidenceSemantics host. No input assembly is loaded
// or executed. Only Roslyn metadata, symbols, syntax and constant values are read.
static class EfModelAnalyzer
{
    static string Name(ITypeSymbol t) => t == null || t.TypeKind == TypeKind.Error ? null : t.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat);
    static bool Same(ITypeSymbol a, ITypeSymbol b) => a != null && b != null && Name(a) == Name(b) && a.ContainingAssembly?.Identity.Name == b.ContainingAssembly?.Identity.Name;
    static bool Ef(INamedTypeSymbol t, string metadataName) => t != null && t.OriginalDefinition.ToDisplayString() == metadataName &&
        t.ContainingAssembly.Identity.Name.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) && !t.Locations.Any(l => l.IsInSource);
    static IEnumerable<INamedTypeSymbol> Hierarchy(INamedTypeSymbol t) { for (; t != null; t = t.BaseType) yield return t; }
    static bool Context(ITypeSymbol t) => t is INamedTypeSymbol n && Hierarchy(n).Any(b => Ef(b, "Microsoft.EntityFrameworkCore.DbContext"));
    static INamedTypeSymbol SetEntity(ITypeSymbol t) => t is INamedTypeSymbol n ? Hierarchy(n).FirstOrDefault(b => Ef(b, "Microsoft.EntityFrameworkCore.DbSet<TEntity>"))?.TypeArguments[0] as INamedTypeSymbol : null;
    static INamedTypeSymbol BuilderEntity(ITypeSymbol t) => t is INamedTypeSymbol n && n.ContainingNamespace.ToDisplayString() == "Microsoft.EntityFrameworkCore.Metadata.Builders" &&
        n.ContainingAssembly.Identity.Name.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) && !n.Locations.Any(l => l.IsInSource)
        ? (n.Name == "EntityTypeBuilder" && n.TypeArguments.Length == 1 ? n.TypeArguments[0] as INamedTypeSymbol :
           (n.Name == "OwnedNavigationBuilder" && n.TypeArguments.Length == 2 ? n.TypeArguments[1] as INamedTypeSymbol : null)) : null;
    static bool EfMethod(IMethodSymbol m) => m != null && (m.ReducedFrom ?? m).ContainingAssembly.Identity.Name.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) &&
        !(m.ReducedFrom ?? m).Locations.Any(l => l.IsInSource) && (m.ReducedFrom ?? m).ContainingNamespace.ToDisplayString().StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal);
    static object At(SyntaxNode n) => new { file = n.SyntaxTree.FilePath, line = n.GetLocation().GetLineSpan().StartLinePosition.Line + 1, column = n.SpanStart };
    static bool? Boolean(ExpressionSyntax n) => n is ParenthesizedExpressionSyntax p ? Boolean(p.Expression) :
        n is PrefixUnaryExpressionSyntax u && u.IsKind(SyntaxKind.LogicalNotExpression) ? !Boolean(u.Operand) :
        n != null && n.IsKind(SyntaxKind.TrueLiteralExpression) ? true : n != null && n.IsKind(SyntaxKind.FalseLiteralExpression) ? false : (bool?)null;
    static bool DeadBranch(SyntaxNode n) => n.Ancestors().Any(a =>
        a is IfStatementSyntax i && (Boolean(i.Condition) == false && i.Statement.Span.Contains(n.Span) || Boolean(i.Condition) == true && i.Else?.Span.Contains(n.Span) == true) ||
        a is WhileStatementSyntax w && Boolean(w.Condition) == false && w.Statement.Span.Contains(n.Span) ||
        a is ConditionalExpressionSyntax c && (Boolean(c.Condition) == false && c.WhenTrue.Span.Contains(n.Span) || Boolean(c.Condition) == true && c.WhenFalse.Span.Contains(n.Span)));
    static IEnumerable<T> Own<T>(MethodDeclarationSyntax method) where T : SyntaxNode => method.DescendantNodes(n => !(n is AnonymousFunctionExpressionSyntax) && !(n is LocalFunctionStatementSyntax)).OfType<T>().Where(n => !DeadBranch(n));
    class Binding {
        public INamedTypeSymbol entity; public string table; public string schema; public int priority; public string strategy = "DEFAULT";
        public bool uncertain; public string owner; public List<string> reasons = new List<string>(); public List<object> evidence = new List<object>();
    }
    class Ctx {
        public string project; public INamedTypeSymbol symbol; public bool safe; public bool incomplete; public string schema; public bool schemaUnknown;
        public EfDllContextAnalyzer.Proof dllBase;
        public HashSet<string> dllSetConflicts = new HashSet<string>();
        public List<string> reasons = new List<string>(); public List<Binding> bindings = new List<Binding>();
        public List<(string property, INamedTypeSymbol entity, object evidence)> sets = new List<(string, INamedTypeSymbol, object)>();
    }
    class Effect {
        public Ctx context; public INamedTypeSymbol entity; public string table; public string schema; public string op; public bool uncertain;
        public double confidence = .45;
        public List<string> reasons = new List<string>(); public List<object> evidence = new List<object>();
    }
    public static object Analyze((string path, CSharpCompilation compilation, string state)[] inputs, (PortableExecutableReference reference, byte[] image)[] binaries) {
        var models = new Dictionary<SyntaxTree, SemanticModel>();
        var projects = new List<object>();
        var declared = new List<(string project, INamedTypeSymbol symbol, bool safe)>();
        var methods = new List<(string project, MethodDeclarationSyntax node, IMethodSymbol symbol, bool safe)>();
        foreach (var input in inputs) {
            if (input.compilation == null) { projects.Add(new { file = input.path, status = input.state, errors = -1, codes = Array.Empty<string>() }); continue; }
            var errors = input.compilation.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).ToArray();
            var safe = input.state == "AVAILABLE" && errors.Length == 0;
            projects.Add(new { file = input.path, status = input.state, errors = errors.Length, codes = errors.Select(d => d.Id).Distinct().OrderBy(s => s, StringComparer.Ordinal).ToArray() });
            foreach (var tree in input.compilation.SyntaxTrees.Where(t => t.FilePath != "__implicit__.cs")) {
                var model = input.compilation.GetSemanticModel(tree); models[tree] = model;
                foreach (var node in tree.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>()) {
                    var symbol = model.GetDeclaredSymbol(node); if (symbol != null && !declared.Any(d => d.project == input.path && Same(d.symbol, symbol))) declared.Add((input.path, symbol, safe));
                }
                foreach (var node in tree.GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>()) {
                    var symbol = model.GetDeclaredSymbol(node); if (symbol != null) methods.Add((input.path, node, symbol, safe));
                }
            }
        }
        SemanticModel Model(SyntaxNode n) => models.TryGetValue(n.SyntaxTree, out var m) ? m : null;
        IMethodSymbol Call(InvocationExpressionSyntax n) => Model(n)?.GetSymbolInfo(n).Symbol as IMethodSymbol;
        ITypeSymbol Type(ExpressionSyntax n) => n == null ? null : Model(n)?.GetTypeInfo(n).Type;
        string Constant(ExpressionSyntax e) { if (e == null) return null; var c = Model(e)?.GetConstantValue(e); return c.HasValue && c.Value.HasValue && c.Value.Value is string s ? s : null; }
        ExpressionSyntax Arg(InvocationExpressionSyntax n, string parameter, int position) {
            var operation = Model(n)?.GetOperation(n) as Microsoft.CodeAnalysis.Operations.IInvocationOperation;
            var bound = operation?.Arguments.FirstOrDefault(a => a.Parameter?.Name == parameter && !a.IsImplicit);
            if (bound?.Syntax is ArgumentSyntax argument) return argument.Expression;
            var named = n.ArgumentList.Arguments.FirstOrDefault(a => a.NameColon?.Name.Identifier.ValueText == parameter);
            if (named != null) return named.Expression;
            return position < n.ArgumentList.Arguments.Count && n.ArgumentList.Arguments[position].NameColon == null ? n.ArgumentList.Arguments[position].Expression : null;
        }
        var contexts = declared.Where(d => Context(d.symbol)).Select(d => new Ctx { project = d.project, symbol = d.symbol, safe = d.safe }).ToList();
        foreach (var ctx in contexts) {
            ctx.dllBase = EfDllContextAnalyzer.Inspect(ctx.symbol, inputs.Single(i => i.path == ctx.project).compilation, binaries);
            if (ctx.dllBase.present) {
                ctx.incomplete |= !ctx.dllBase.modelSafe;
                ctx.reasons.AddRange(ctx.dllBase.reasons.Where(r => r != "DLL_BASE_SAVECHANGES_SIDE_EFFECT"));
            }
            // Model/option conventions can override source table declarations.
            // Their application is not evaluated by the static path.
            var naming = new HashSet<string>();
            foreach (var option in methods.Where(m => m.project == ctx.project).SelectMany(m => m.node.DescendantNodes().OfType<InvocationExpressionSyntax>())) {
                var name = (option.Expression as MemberAccessExpressionSyntax)?.Name.Identifier.ValueText;
                if (new[] { "UseSnakeCaseNamingConvention", "UseLowerCaseNamingConvention", "UseUpperCaseNamingConvention", "UseCamelCaseNamingConvention" }.Contains(name)) {
                    naming.Add(name); ctx.incomplete = true; ctx.reasons.Add("EF_NAMING_CONVENTION_UNEVALUATED");
                }
                if (new[] { "UseModel", "ReplaceService", "UseCollation" }.Contains(name)) { ctx.incomplete = true; ctx.reasons.Add("EF_EXTERNAL_MODEL_OR_CONVENTION"); }
            }
            if (Hierarchy(ctx.symbol).Any(t => t.GetMembers("ConfigureConventions").Any(m => m.Locations.Any(l => l.IsInSource)))) { ctx.incomplete = true; ctx.reasons.Add("EF_CUSTOM_CONVENTIONS_UNEVALUATED"); }
            foreach (var t in Hierarchy(ctx.symbol)) foreach (var member in t.GetMembers()) {
                if (member.IsImplicitlyDeclared) continue;
                var entity = SetEntity(member is IPropertySymbol p ? p.Type : member is IFieldSymbol f ? f.Type : null);
                if (entity == null) continue;
                var syntax = member.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax();
                ctx.sets.Add((member.Name, entity, syntax == null ? null : At(syntax)));
            }
            foreach (var inherited in Hierarchy(ctx.symbol).Where(t => !t.Locations.Any(l => l.IsInSource)).SelectMany(t => t.GetMembers().OfType<IPropertySymbol>())) {
                var entity = SetEntity(inherited.Type);
                if (entity != null && ctx.symbol.GetMembers().OfType<IPropertySymbol>().Any(p => p.Name != inherited.Name && Same(SetEntity(p.Type), entity))) ctx.dllSetConflicts.Add(Name(entity));
            }
            Binding Ensure(INamedTypeSymbol entity) {
                var found = ctx.bindings.FirstOrDefault(b => Same(b.entity, entity));
                if (found != null) return found;
                var sets = ctx.sets.Where(s => Same(s.entity, entity)).ToArray();
                var binding = new Binding { entity = entity, table = sets.Select(s => s.property).Distinct().Count() == 1 ? sets[0].property : entity.Name, priority = 0 };
                binding.reasons.Add(sets.Length == 1 ? "EF_DBSET_CONVENTION" : "EF_ENTITY_NAME_CONVENTION");
                binding.evidence.AddRange(sets.Select(s => s.evidence).Where(e => e != null));
                foreach (var attribute in entity.GetAttributes().Where(a => a.AttributeClass?.ToDisplayString() == "System.ComponentModel.DataAnnotations.Schema.TableAttribute" && !a.AttributeClass.Locations.Any(l => l.IsInSource))) {
                    binding.table = attribute.ConstructorArguments.FirstOrDefault().Value as string;
                    binding.schema = attribute.NamedArguments.FirstOrDefault(a => a.Key == "Schema").Value.Value as string;
                    binding.priority = 1; binding.reasons.Clear(); binding.reasons.Add("EF_TABLE_ATTRIBUTE");
                    if (attribute.ApplicationSyntaxReference != null) binding.evidence.Add(At(attribute.ApplicationSyntaxReference.GetSyntax()));
                }
                ctx.bindings.Add(binding); return binding;
            }
            foreach (var set in ctx.sets) Ensure(set.entity);
            // DbContext.Set<T>() can introduce an entity without a DbSet property.
            foreach (var method in methods) foreach (var call in Own<InvocationExpressionSyntax>(method.node)) {
                var target = Call(call);
                var receiver = (call.Expression as MemberAccessExpressionSyntax)?.Expression;
                if (target?.Name == "Set" && EfMethod(target) && target.TypeArguments.Length == 1 &&
                    Hierarchy(ctx.symbol).Any(t => Same(t, receiver == null ? method.symbol.ContainingType : Type(receiver)))) {
                    var entity = target.TypeArguments[0] as INamedTypeSymbol; if (entity != null) Ensure(entity);
                }
            }
            // Include base OnModelCreating only where a bound base call exists.
            var active = new List<MethodDeclarationSyntax>(); var seen = new HashSet<MethodDeclarationSyntax>();
            void AddMethod(IMethodSymbol symbol) {
                var node = symbol?.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() as MethodDeclarationSyntax;
                if (node == null) {
                    if (symbol != null && !EfMethod(symbol)) {
                        if (!ctx.dllBase.present || !ctx.dllBase.modelSafe) ctx.incomplete = true;
                        else if (ctx.dllBase.Discovers(symbol)) {
                            foreach (var config in declared.Where(d => SymbolEqualityComparer.Default.Equals(d.symbol.ContainingAssembly, ctx.symbol.ContainingAssembly) && !d.symbol.IsAbstract && !d.symbol.IsGenericType)) {
                                foreach (var iface in config.symbol.AllInterfaces.Where(i => Ef(i, "Microsoft.EntityFrameworkCore.IEntityTypeConfiguration<TEntity>"))) {
                                    if (!config.symbol.InstanceConstructors.Any(c => c.Parameters.Length == 0)) { ctx.incomplete = true; continue; }
                                    Ensure(iface.TypeArguments[0] as INamedTypeSymbol);
                                    AddMethod(config.symbol.FindImplementationForInterfaceMember(iface.GetMembers("Configure").First()) as IMethodSymbol);
                                }
                            }
                        }
                    }
                    return;
                }
                if (!seen.Add(node)) return;
                active.Add(node);
                foreach (var call in Own<InvocationExpressionSyntax>(node)) {
                    var target = Call(call);
                    if (target?.Name == "OnModelCreating" && call.Expression is MemberAccessExpressionSyntax ma && ma.Expression is BaseExpressionSyntax) AddMethod(target);
                    if (target?.Name == "ApplyConfiguration" && EfMethod(target)) {
                        if (call.Ancestors().TakeWhile(n => n != node).Any(n => n is IfStatementSyntax || n is SwitchStatementSyntax || n is ConditionalExpressionSyntax || n is ForEachStatementSyntax || n is TryStatementSyntax)) {
                            ctx.incomplete = true; ctx.reasons.Add("EF_CONDITIONAL_CONFIGURATION");
                        }
                        var configType = Type(Arg(call, "configuration", 0)) as INamedTypeSymbol;
                        var iface = configType?.AllInterfaces.FirstOrDefault(i => Ef(i, "Microsoft.EntityFrameworkCore.IEntityTypeConfiguration<TEntity>"));
                        if (iface == null) { ctx.incomplete = true; continue; }
                        Ensure(iface.TypeArguments[0] as INamedTypeSymbol);
                        var impl = configType.FindImplementationForInterfaceMember(iface.GetMembers("Configure").First()) as IMethodSymbol;
                        AddMethod(impl);
                    }
                    if (target?.Name == "ApplyConfigurationsFromAssembly" && EfMethod(target)) {
                        ctx.incomplete = true; ctx.reasons.Add("EF_CONFIGURATION_DISCOVERY_UNEVALUATED");
                        var assemblyArg = Arg(call, "assembly", 0) as MemberAccessExpressionSyntax;
                        var typeOf = assemblyArg?.Expression as TypeOfExpressionSyntax;
                        var assembly = typeOf == null ? null : Model(typeOf)?.GetTypeInfo(typeOf.Type).Type?.ContainingAssembly.Identity.Name;
                        foreach (var config in declared.Where(d => assembly == null || d.symbol.ContainingAssembly.Identity.Name == assembly)) {
                            foreach (var iface in config.symbol.AllInterfaces.Where(i => Ef(i, "Microsoft.EntityFrameworkCore.IEntityTypeConfiguration<TEntity>"))) {
                                var entity = iface.TypeArguments[0] as INamedTypeSymbol;
                                if (entity != null) Ensure(entity);
                                AddMethod(config.symbol.FindImplementationForInterfaceMember(iface.GetMembers("Configure").First()) as IMethodSymbol);
                            }
                        }
                    }
                    if (target != null && !EfMethod(target) && target.Name != "OnModelCreating" && target.Parameters.Any(p => p.Type.Name.Contains("Builder"))) {
                        ctx.incomplete = true; ctx.reasons.Add("EF_CUSTOM_MODEL_HELPER_UNEVALUATED"); AddMethod(target);
                    }
                }
            }
            var creating = Hierarchy(ctx.symbol).SelectMany(t => t.GetMembers("OnModelCreating").OfType<IMethodSymbol>()).FirstOrDefault(m => m.Parameters.Length == 1);
            if (creating != null && !creating.IsOverride && !EfMethod(creating)) { ctx.incomplete = true; ctx.reasons.Add("EF_MODEL_OVERRIDE_UNRESOLVED"); }
            AddMethod(creating);
            if (active.Any(m => m.DescendantNodes().Any(n => n is IfStatementSyntax || n is SwitchStatementSyntax || n is ConditionalExpressionSyntax || n is ForStatementSyntax || n is ForEachStatementSyntax || n is WhileStatementSyntax || n is DoStatementSyntax || n is TryStatementSyntax))) {
                ctx.incomplete = true; ctx.reasons.Add("EF_CONDITIONAL_MODEL");
            }
            foreach (var method in active) foreach (var call in method.DescendantNodes().OfType<InvocationExpressionSyntax>()) {
                var target = Call(call); var member = call.Expression as MemberAccessExpressionSyntax;
                if (target == null) { ctx.incomplete = true; continue; }
                var conditional = call.Ancestors().TakeWhile(n => n != method).Any(n => n is IfStatementSyntax || n is SwitchStatementSyntax || n is ConditionalExpressionSyntax || n is ForStatementSyntax || n is ForEachStatementSyntax || n is WhileStatementSyntax || n is TryStatementSyntax);
                if (!EfMethod(target)) {
                    // HasTable is not an EF Core built-in. Preserve literal
                    // candidates from custom wrappers without certifying them.
                    if (target.Name == "HasTable" && member != null && BuilderEntity(Type(member.Expression)) is INamedTypeSymbol customEntity) {
                        var custom = Ensure(customEntity); var table = Constant(Arg(call, "name", 0));
                        if (table != null) { custom.table = table; custom.schema = Constant(Arg(call, "schema", 1)); custom.priority = 2; }
                        custom.uncertain = true; custom.reasons.Add("EF_CUSTOM_HAS_TABLE_UNEVALUATED"); custom.evidence.Add(At(call)); ctx.incomplete = true;
                    }
                    var provenDllModel = target.Name == "OnModelCreating" && target.IsOverride && !target.Locations.Any(l => l.IsInSource) &&
                        ctx.dllBase.present && ctx.dllBase.modelSafe && Hierarchy(ctx.symbol).Any(t => Same(t, target.ContainingType));
                    var analyzed = provenDllModel || target.DeclaringSyntaxReferences.Any(r => r.GetSyntax() is MethodDeclarationSyntax declaration && seen.Contains(declaration));
                    if (!analyzed && target.Parameters.Any(p => p.Type.Name.Contains("Builder"))) ctx.incomplete = true;
                    continue;
                }
                if (target.Name == "ApplyConfigurationsFromAssembly") { ctx.incomplete = true; ctx.reasons.Add("EF_CONFIGURATION_DISCOVERY_UNEVALUATED"); }
                if (target.Name == "Ignore" || target.Name == "Owned" || target.Name == "SharedTypeEntity") { ctx.incomplete = true; ctx.reasons.Add("EF_MODEL_SHAPE_UNEVALUATED"); }
                if (target.Name == "HasDefaultSchema") {
                    var value = Constant(Arg(call, "schema", 0));
                    if (conditional || value == null || ctx.schema != null && ctx.schema != value) ctx.schemaUnknown = true;
                    ctx.schema = value; continue;
                }
                INamedTypeSymbol entity = member == null ? null : BuilderEntity(Type(member.Expression));
                if (target.Name == "Entity" && target.IsGenericMethod) entity = target.TypeArguments[0] as INamedTypeSymbol;
                if (target.Name == "Entity" && !target.IsGenericMethod) { ctx.incomplete = true; ctx.reasons.Add("EF_DYNAMIC_ENTITY_UNRESOLVED"); }
                if (entity != null) Ensure(entity);
                if (target.Name == "OwnsOne" || target.Name == "OwnsMany") {
                    var owned = target.TypeArguments.Length > 0 ? target.TypeArguments.Last() as INamedTypeSymbol : null;
                    if (owned == null) owned = BuilderEntity(Type(call));
                    if (owned != null && entity != null) {
                        var b = Ensure(owned); b.owner = Name(entity); b.strategy = target.Name == "OwnsMany" ? "OWNED_MANY" : "OWNED_ONE";
                        b.uncertain = true; b.reasons.Add("EF_OWNED_MODEL_CANDIDATE"); b.evidence.Add(At(call));
                    } else { ctx.incomplete = true; ctx.reasons.Add("EF_OWNED_MODEL_UNRESOLVED"); }
                }
                if (entity == null) continue;
                var binding = Ensure(entity);
                if (target.Name == "ToTable" || target.Name == "HasTable") {
                    var table = Constant(Arg(call, "name", 0)); var schema = Constant(Arg(call, "schema", 1));
                    var schemaArg = Arg(call, "schema", 1);
                    var hasSchema = schemaArg != null && !(schemaArg is AnonymousFunctionExpressionSyntax);
                    var schemaConstant = schemaArg == null ? default(Optional<object>) : Model(schemaArg).GetConstantValue(schemaArg);
                    var unknown = table == null || (hasSchema && schema == null && !(schemaConstant.HasValue && schemaConstant.Value == null));
                    if (table == null) { binding.uncertain = true; binding.reasons.Add("EF_TABLE_NAME_UNRESOLVED"); continue; }
                    if (binding.priority == 2 && (binding.table != table || binding.schema != schema)) {
                        var alternative = new Binding { entity = entity, table = table, schema = schema, priority = 2, uncertain = true };
                        alternative.reasons.Add("EF_MAPPING_CONFLICT"); alternative.evidence.Add(At(call)); ctx.bindings.Add(alternative);
                        binding.uncertain = true; binding.reasons.Add("EF_MAPPING_CONFLICT");
                    } else {
                        binding.table = table; binding.schema = schema; binding.priority = 2;
                        binding.reasons.Clear(); binding.reasons.Add("EF_FLUENT_TABLE"); binding.evidence.Add(At(call));
                    }
                    binding.uncertain |= conditional || unknown;
                    if (conditional) binding.reasons.Add("EF_CONDITIONAL_MODEL");
                    if (unknown) binding.reasons.Add("EF_SCHEMA_UNRESOLVED");
                }
                if (new[] { "UseTphMappingStrategy", "UseTptMappingStrategy", "UseTpcMappingStrategy" }.Contains(target.Name)) {
                    binding.strategy = target.Name == "UseTphMappingStrategy" ? "TPH" : target.Name == "UseTptMappingStrategy" ? "TPT" : "TPC";
                    if (conditional) binding.uncertain = true;
                    binding.evidence.Add(At(call));
                }
                if (target.Name == "ToView" || target.Name == "HasNoKey" || target.Name == "ToSqlQuery" || target.Name == "SplitToTable" || target.Name == "HasBaseType" || target.Name == "Ignore") {
                    binding.uncertain = true; ctx.incomplete = true; binding.reasons.Add("EF_MODEL_SHAPE_UNEVALUATED");
                }
            }
            foreach (var convention in naming) foreach (var binding in ctx.bindings.ToArray()) {
                if (binding.table == null) continue;
                var table = binding.table;
                if (convention == "UseSnakeCaseNamingConvention") table = System.Text.RegularExpressions.Regex.Replace(System.Text.RegularExpressions.Regex.Replace(table, "([A-Z]+)([A-Z][a-z])", "$1_$2"), "([a-z0-9])([A-Z])", "$1_$2").ToLowerInvariant();
                if (convention == "UseLowerCaseNamingConvention") table = table.ToLowerInvariant();
                if (convention == "UseUpperCaseNamingConvention") table = table.ToUpperInvariant();
                if (convention == "UseCamelCaseNamingConvention") table = char.ToLowerInvariant(table[0]) + table.Substring(1);
                if (table != binding.table) {
                    var candidate = new Binding { entity = binding.entity, table = table, schema = binding.schema, priority = binding.priority, uncertain = true };
                    candidate.reasons.Add("EF_NAMING_CONVENTION_CANDIDATE"); ctx.bindings.Add(candidate);
                }
            }
            // Expand source-visible inheritance, keeping multi-table strategies
            // conservative. Unmapped derived DbSets use the root table under TPH.
            foreach (var binding in ctx.bindings.ToArray()) {
                var parent = Hierarchy(binding.entity).Skip(1).Select(t => ctx.bindings.FirstOrDefault(b => Same(b.entity, t))).FirstOrDefault(b => b != null);
                if (parent != null) {
                    binding.strategy = parent.strategy == "DEFAULT" ? (binding.priority > 0 ? "TPT" : "TPH") : parent.strategy;
                    if (binding.strategy == "TPH" && binding.priority == 0) { binding.table = parent.table; binding.schema = parent.schema; binding.priority = parent.priority; binding.reasons.Add("EF_TPH_ROOT_TABLE"); }
                    else if (binding.strategy == "TPH" && (binding.table != parent.table || binding.schema != parent.schema)) { ctx.incomplete = true; binding.uncertain = true; binding.reasons.Add("EF_INHERITANCE_MAPPING_CONFLICT"); }
                    else if (binding.strategy == "TPT") {
                        foreach (var ancestor in Hierarchy(binding.entity).Skip(1)) foreach (var ancestorBinding in ctx.bindings.Where(b => Same(b.entity, ancestor)).ToArray()) {
                            if (ctx.bindings.Any(b => Same(b.entity, binding.entity) && b.table == ancestorBinding.table && b.schema == ancestorBinding.schema)) continue;
                            var baseBinding = new Binding { entity = binding.entity, table = ancestorBinding.table, schema = ancestorBinding.schema, priority = ancestorBinding.priority, strategy = "TPT", uncertain = true };
                            baseBinding.reasons.Add("EF_TPT_BASE_TABLE"); baseBinding.evidence.AddRange(ancestorBinding.evidence); ctx.bindings.Add(baseBinding);
                        }
                        binding.uncertain = true;
                    } else if (binding.strategy != "TPH") { binding.uncertain = true; binding.reasons.Add("EF_INHERITANCE_MODEL_CANDIDATE"); }
                }
                if (binding.owner != null && binding.priority == 0) {
                    var owner = ctx.bindings.FirstOrDefault(b => Name(b.entity) == binding.owner);
                    if (owner != null && binding.strategy == "OWNED_ONE") { binding.table = owner.table; binding.schema = owner.schema; binding.reasons.Add("EF_OWNED_SHARED_TABLE"); }
                    else { binding.table = null; binding.reasons.Add("EF_OWNED_TABLE_UNRESOLVED"); }
                }
                if (binding.schema == null) binding.schema = ctx.schema;
                if (ctx.dllSetConflicts.Contains(Name(binding.entity))) { binding.uncertain = true; binding.reasons.Add("DLL_BASE_DBSET_MAPPING_CONFLICT"); }
                if (ctx.schemaUnknown || ctx.incomplete || !ctx.safe) binding.uncertain = true;
                if (ctx.schemaUnknown) binding.reasons.Add("EF_DEFAULT_SCHEMA_UNRESOLVED");
                if (ctx.incomplete) binding.reasons.Add("EF_MODEL_INCOMPLETE");
                if (!ctx.safe) binding.reasons.Add("EF_SEMANTIC_UNAVAILABLE");
            }
        }
        var mappingOutput = new List<object>();
        foreach (var ctx in contexts) foreach (var b in ctx.bindings) {
            var multiple = ctx.bindings.Count(x => Same(x.entity, b.entity)) > 1;
            var uncertain = b.uncertain || multiple || b.table == null || ctx.incomplete || !ctx.safe || ctx.schemaUnknown;
            mappingOutput.Add(new { project = ctx.project, context = Name(ctx.symbol), entity = Name(b.entity), table = b.table, schema = b.schema,
                schemaSource = b.schema == null ? "PROVIDER_DEFAULT_UNRESOLVED" : "SOURCE", strategy = b.strategy, owner = b.owner,
                status = uncertain ? "UNVERIFIED" : "RESOLVED", classification = uncertain ? "OBSERVED" : "PROVEN",
                confidence = uncertain ? .45 : b.priority > 0 ? .95 : .8,
                reasons = b.reasons.Concat(ctx.reasons).Concat(ctx.incomplete ? new[] { "EF_MODEL_INCOMPLETE" } : Array.Empty<string>()).Distinct().OrderBy(s => s, StringComparer.Ordinal).ToArray(), evidence = b.evidence.ToArray() });
        }
        var methodOutput = new List<object>();
        // Tracking defaults can be configured outside repository methods (including
        // constructors and top-level AddDbContext lambdas). Scan the source once.
        var trackingDefaultUnknown = inputs.Where(i => i.compilation != null).SelectMany(i => i.compilation.SyntaxTrees).Where(t => t.FilePath != "__implicit__.cs").SelectMany(t => t.GetRoot().DescendantNodes()).Any(n =>
            n is InvocationExpressionSyntax c && EfMethod(Call(c)) && Call(c).Name == "UseQueryTrackingBehavior" && !(c.ArgumentList.Arguments.FirstOrDefault()?.Expression?.ToString()?.EndsWith("TrackAll") == true) ||
            n is AssignmentExpressionSyntax a && a.Left is MemberAccessExpressionSyntax ma && ma.Name.Identifier.ValueText == "QueryTrackingBehavior" && !(a.Right?.ToString()?.EndsWith("TrackAll") == true));
        foreach (var item in methods) {
            if (item.node.Body == null && item.node.ExpressionBody == null) continue;
            var effects = new List<Effect>(); var reasons = new HashSet<string>(); var save = false; var unresolved = false;
            List<Ctx> ForContext(ITypeSymbol type) => contexts.Where(c => !c.symbol.IsAbstract && Hierarchy(c.symbol).Any(b => Same(b, type))).ToList();
            bool PreservesLocalRoot(ExpressionSyntax expression, ISymbol local) {
                if (expression is ParenthesizedExpressionSyntax par) return PreservesLocalRoot(par.Expression, local);
                if (expression is AwaitExpressionSyntax aw) return PreservesLocalRoot(aw.Expression, local);
                if (expression is IdentifierNameSyntax) return SymbolEqualityComparer.Default.Equals(Model(expression)?.GetSymbolInfo(expression).Symbol, local);
                if (!(expression is InvocationExpressionSyntax call)) return false;
                var target = Call(call);
                if (target == null || !new[] { "Where", "OrderBy", "OrderByDescending", "ThenBy", "ThenByDescending", "Skip", "Take", "AsEnumerable", "AsQueryable", "ToList", "ToArray", "ToListAsync", "ToArrayAsync" }.Contains(target.Name) ||
                    !(EfMethod(target) || target.ContainingType.ToDisplayString() == "System.Linq.Queryable" || target.ContainingType.ToDisplayString() == "System.Linq.Enumerable")) return false;
                var source = target.IsExtensionMethod && target.ReducedFrom == null ? call.ArgumentList.Arguments.FirstOrDefault()?.Expression : (call.Expression as MemberAccessExpressionSyntax)?.Expression;
                return source != null && PreservesLocalRoot(source, local);
            }
            List<(Ctx context, INamedTypeSymbol entity)> Roots(ExpressionSyntax expression, HashSet<ISymbol> seen = null) {
                var found = new List<(Ctx, INamedTypeSymbol)>();
                if (expression == null) return found;
                seen = seen ?? new HashSet<ISymbol>(SymbolEqualityComparer.Default);
                var model = Model(expression); if (model == null) return found;
                if (expression is AwaitExpressionSyntax aw) return Roots(aw.Expression, seen);
                if (expression is ParenthesizedExpressionSyntax par) return Roots(par.Expression, seen);
                if (expression is CastExpressionSyntax cast) return Roots(cast.Expression, seen);
                if (expression is MemberAccessExpressionSyntax member) {
                    var entity = SetEntity(Type(expression));
                    if (entity != null && Context(Type(member.Expression))) return ForContext(Type(member.Expression)).Select(c => (c, entity)).ToList();
                    found.AddRange(Roots(member.Expression, seen));
                }
                if (expression is InvocationExpressionSyntax invocation) {
                    var target = Call(invocation);
                    if (target?.Name == "Set" && EfMethod(target) && target.TypeArguments.Length == 1) {
                        var receiver = (invocation.Expression as MemberAccessExpressionSyntax)?.Expression;
                        var type = receiver == null ? item.symbol.ContainingType : Type(receiver);
                        return ForContext(type).Select(c => (c, target.TypeArguments[0] as INamedTypeSymbol)).ToList();
                    }
                    if (invocation.Expression is MemberAccessExpressionSyntax access) found.AddRange(Roots(access.Expression, seen));
                    foreach (var arg in invocation.ArgumentList.Arguments.Where(a => !(a.Expression is AnonymousFunctionExpressionSyntax))) found.AddRange(Roots(arg.Expression, seen));
                }
                if (expression is IdentifierNameSyntax) {
                    var symbol = model.GetSymbolInfo(expression).Symbol;
                    if (symbol is IPropertySymbol property && SetEntity(property.Type) is INamedTypeSymbol entity && Context(property.ContainingType)) found.AddRange(ForContext(item.symbol.ContainingType).Select(c => (c, entity)));
                    if (symbol is ILocalSymbol && seen.Add(symbol)) {
                        var decl = symbol.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() as VariableDeclaratorSyntax;
                        var writes = Own<AssignmentExpressionSyntax>(item.node).Where(a => SymbolEqualityComparer.Default.Equals(Model(a).GetSymbolInfo(a.Left).Symbol, symbol) && a.SpanStart < expression.SpanStart && !PreservesLocalRoot(a.Right, symbol)).OrderBy(a => a.SpanStart).ToArray();
                        var last = writes.LastOrDefault();
                        var conditional = last != null && !UnconditionalRelative(last, expression);
                        if (conditional) { unresolved = true; reasons.Add("EF_LOCAL_FLOW_UNRESOLVED"); }
                        if (last == null || conditional) { if (decl?.Initializer != null) found.AddRange(Roots(decl.Initializer.Value, seen)); }
                        if (last != null) found.AddRange(Roots(last.Right, seen));
                        if (decl == null && symbol.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() is ForEachStatementSyntax loop) found.AddRange(Roots(loop.Expression, seen));
                    }
                }
                return found.Where(f => f.Item2 != null).GroupBy(f => Name(f.Item1.symbol) + ":" + Name(f.Item2)).Select(g => g.First()).ToList();
            }
            void Add(IEnumerable<(Ctx context, INamedTypeSymbol entity)> roots, string op, SyntaxNode evidence, bool uncertain = false, string reason = null) {
                var allRoots = roots.ToArray(); var ambiguous = allRoots.Select(r => r.context).Distinct().Count() > 1;
                foreach (var root in allRoots) {
                    var bindings = root.context.bindings.Where(b => Same(b.entity, root.entity)).ToList();
                    // Owned graph state and TPT polymorphic reads can affect
                    // additional tables. Emit them as candidates, never omit a
                    // known relational link because the root table was found.
                    var related = root.context.bindings.Where(b => b.owner == Name(root.entity) || op == "READ" && b.strategy == "TPT" && Hierarchy(b.entity).Skip(1).Any(t => Same(t, root.entity))).ToArray();
                    foreach (var candidate in related) if (!bindings.Contains(candidate)) bindings.Add(candidate);
                    if (bindings.Count == 0) { unresolved = true; reasons.Add("EF_ENTITY_MAPPING_UNAVAILABLE"); }
                    foreach (var binding in bindings) {
                        var effect = new Effect { context = root.context, entity = binding.entity, table = binding.table, schema = binding.schema, op = op, uncertain = uncertain || ambiguous || binding.uncertain || root.context.incomplete || !root.context.safe || !item.safe || bindings.Count > 1, confidence = binding.priority > 0 ? .9 : .8 };
                        if (!Same(binding.entity, root.entity)) effect.reasons.Add("EF_RELATED_TABLE_CANDIDATE");
                        if (ambiguous) effect.reasons.Add("EF_CONTEXT_AMBIGUOUS");
                        effect.reasons.AddRange(binding.reasons); if (reason != null) effect.reasons.Add(reason); effect.evidence.Add(At(evidence)); effects.Add(effect);
                    }
                }
            }
            // Resolve storage identity, not just DbContext type: two instances of
            // the same context must never share a change tracker by inference.
            string Storage(ExpressionSyntax e, int before, HashSet<ISymbol> seen = null) {
                if (e == null) return Context(item.symbol.ContainingType) ? "this" : null;
                if (e is ThisExpressionSyntax || e is BaseExpressionSyntax) return "this";
                if (e is ParenthesizedExpressionSyntax p) return Storage(p.Expression, before, seen);
                var symbol = Model(e)?.GetSymbolInfo(e).Symbol;
                seen = seen ?? new HashSet<ISymbol>(SymbolEqualityComparer.Default);
                if (symbol is ILocalSymbol && seen.Add(symbol)) {
                    var decl = symbol.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() as VariableDeclaratorSyntax;
                    var writes = Own<AssignmentExpressionSyntax>(item.node).Where(a => a.SpanStart < before && SymbolEqualityComparer.Default.Equals(Model(a).GetSymbolInfo(a.Left).Symbol, symbol)).ToArray();
                    if (writes.Length > 0) return null;
                    if (decl?.Initializer?.Value is ObjectCreationExpressionSyntax || decl?.Initializer?.Value is ImplicitObjectCreationExpressionSyntax) return symbol.ToDisplayString() + "@" + decl.SpanStart;
                    return Storage(decl?.Initializer?.Value, before, seen);
                }
                if (symbol is IFieldSymbol || symbol is IParameterSymbol) {
                    if (Own<AssignmentExpressionSyntax>(item.node).Any(a => a.SpanStart < before && SymbolEqualityComparer.Default.Equals(Model(a).GetSymbolInfo(a.Left).Symbol, symbol))) return null;
                    var owner = e is MemberAccessExpressionSyntax ma ? Storage(ma.Expression, before, seen) : "this";
                    return owner == null ? null : symbol.ToDisplayString() + "@" + owner;
                }
                // Arbitrary getters/factory calls can return different instances.
                return null;
            }
            ExpressionSyntax Receiver(InvocationExpressionSyntax call) => (call.Expression as MemberAccessExpressionSyntax)?.Expression;
            bool UnconditionalRelative(SyntaxNode node, SyntaxNode after) => !node.Ancestors().TakeWhile(n => n != item.node).Any(n =>
                (n is IfStatementSyntax || n is SwitchStatementSyntax || n is SwitchExpressionSyntax || n is ConditionalExpressionSyntax || n is ForEachStatementSyntax || n is ForStatementSyntax || n is WhileStatementSyntax || n is DoStatementSyntax || n is TryStatementSyntax) && !n.Span.Contains(after.Span));
            bool ContextSave(IMethodSymbol m) {
                if (m == null || !new[] { "SaveChanges", "SaveChangesAsync" }.Contains(m.Name)) return false;
                if (EfMethod(m)) return true;
                if (m.Locations.Any(l => l.IsInSource)) return false;
                for (var b = m.OverriddenMethod; b != null; b = b.OverriddenMethod) if (EfMethod(b)) return true;
                return false;
            }
            var saves = Own<InvocationExpressionSyntax>(item.node).Where(c => ContextSave(Call(c)) && new[] { "SaveChanges", "SaveChangesAsync" }.Contains(Call(c).Name)).ToArray();
            var pendingWrites = new List<(string storage, SyntaxNode node)>();
            bool Saved(string storage, SyntaxNode write) => storage != null && saves.Any(s => s.SpanStart > write.SpanStart && Storage(Receiver(s), s.SpanStart) == storage && UnconditionalRelative(s, write) &&
                !Own<StatementSyntax>(item.node).Any(n => n.SpanStart > write.SpanStart && n.SpanStart < s.SpanStart &&
                    (n is ReturnStatementSyntax || n is ThrowStatementSyntax || n is BreakStatementSyntax || n is ContinueStatementSyntax || n is GotoStatementSyntax || n is YieldStatementSyntax)));
            // Provenance is intentionally narrower than Roots: only bound query
            // operators and the latest unconditional local definition may retain
            // a tracked entity. Detached/projection/unknown call paths do not.
            (ExpressionSyntax context, bool tracked, bool explicitTrack) Tracked(ExpressionSyntax e, int before, HashSet<ISymbol> seen = null) {
                if (e == null) return (null, false, false);
                seen = seen ?? new HashSet<ISymbol>(SymbolEqualityComparer.Default);
                if (e is AwaitExpressionSyntax aw) return Tracked(aw.Expression, before, seen);
                if (e is ParenthesizedExpressionSyntax p) return Tracked(p.Expression, before, seen);
                if (e is IdentifierNameSyntax) {
                    var symbol = Model(e)?.GetSymbolInfo(e).Symbol;
                    if (symbol is ILocalSymbol && seen.Add(symbol)) {
                        var decl = symbol.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() as VariableDeclaratorSyntax;
                        var writes = Own<AssignmentExpressionSyntax>(item.node).Where(a => a.SpanStart < before && SymbolEqualityComparer.Default.Equals(Model(a).GetSymbolInfo(a.Left).Symbol, symbol)).OrderBy(a => a.SpanStart).ToArray();
                        if (writes.Length > 0) {
                            var last = writes.Last();
                            if (!UnconditionalRelative(last, e)) return (null, false, false);
                            return Tracked(last.Right, last.SpanStart, seen);
                        }
                        if (decl?.Initializer != null && decl.SpanStart < before) return Tracked(decl.Initializer.Value, decl.SpanStart, seen);
                    }
                if (symbol is ILocalSymbol local && local.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() is ForEachStatementSyntax loop) return Tracked(loop.Expression, loop.SpanStart, seen);
                }
                if (e is MemberAccessExpressionSyntax member && SetEntity(Type(e)) != null && Context(Type(member.Expression))) return (member.Expression, true, false);
                if (e is InvocationExpressionSyntax call) {
                    var target = Call(call); var receiver = Receiver(call);
                    if (EfMethod(target) && target.Name == "Set") return (receiver, true, false);
                    var permitted = new[] { "Find", "FindAsync", "First", "FirstAsync", "FirstOrDefault", "FirstOrDefaultAsync", "Single", "SingleAsync", "SingleOrDefault", "SingleOrDefaultAsync", "Where", "ToList", "ToListAsync", "ToArray", "ToArrayAsync", "AsTracking", "AsNoTracking", "AsNoTrackingWithIdentityResolution", "OrderBy", "OrderByDescending", "ThenBy", "Take", "Skip" };
                    if (target != null && permitted.Contains(target.Name) && (EfMethod(target) || target.ContainingType.ToDisplayString() == "System.Linq.Queryable" || target.ContainingType.ToDisplayString() == "System.Linq.Enumerable")) {
                        var source = Tracked(receiver, before, seen);
                        if (target.Name.StartsWith("AsNoTracking", StringComparison.Ordinal)) return (source.context, false, false);
                        if (target.Name == "AsTracking" || target.Name == "Find" || target.Name == "FindAsync") return (source.context, source.context != null, source.context != null);
                        return source;
                    }
                }
                return (null, false, false);
            }
            foreach (var call in Own<InvocationExpressionSyntax>(item.node)) {
                var target = Call(call); var name = target?.Name ?? (call.Expression as MemberAccessExpressionSyntax)?.Name.Identifier.ValueText;
                if (name == null) continue;
                var access = call.Expression as MemberAccessExpressionSyntax; var receiver = access?.Expression;
                if (ContextSave(target)) {
                    save = true;
                    foreach (var context in ForContext(Type(receiver))) {
                        if (!context.dllBase.writeSafe) { unresolved = true; reasons.UnionWith(context.dllBase.reasons); }
                        else if (context.dllBase.present) reasons.UnionWith(context.dllBase.reasons);
                    }
                    continue;
                }
                if (EfMethod(target) && new[] { "Attach", "AttachRange", "Entry", "Clear", "AcceptAllChanges" }.Contains(name)) { unresolved = true; reasons.Add("EF_TRACKER_OPERATION_UNEVALUATED"); continue; }
                if (EfMethod(target) && (name.StartsWith("ExecuteSql", StringComparison.Ordinal) || name.StartsWith("FromSql", StringComparison.Ordinal))) {
                    var sql = Arg(call, "sql", 0); var text = Constant(sql);
                    if (text == null) { unresolved = true; reasons.Add("EF_SQL_DYNAMIC_UNRESOLVED"); continue; }
                    var parsed = ParseSql(text);
                    var sqlReceiver = target.ReducedFrom == null && target.IsExtensionMethod ? call.ArgumentList.Arguments.FirstOrDefault()?.Expression : receiver;
                    var ctxs = ForContext(sqlReceiver is MemberAccessExpressionSyntax db ? Type(db.Expression) : Type(sqlReceiver));
                    if (ctxs.Count == 0) ctxs = Roots(sqlReceiver).Select(r => r.context).Distinct().ToList();
                    if (ctxs.Count != 1) reasons.Add("EF_SQL_CONTEXT_UNRESOLVED");
                    foreach (var p in parsed.tables) {
                        var effect = new Effect { table = p.table, schema = p.schema, op = p.op, context = ctxs.Count == 1 ? ctxs[0] : null, uncertain = true };
                        effect.reasons.Add("EF_SQL_TABLE_CANDIDATE"); effect.evidence.Add(At(call)); effects.Add(effect);
                    }
                    if (!parsed.complete || parsed.tables.Count == 0) { unresolved = true; reasons.Add("EF_SQL_UNSUPPORTED"); }
                    continue;
                }
                if (saves.Length > 0 && target != null && !EfMethod(target) &&
                    (Context(Type(receiver)) || call.ArgumentList.Arguments.Any(a => Context(Type(a.Expression)) || contexts.Any(c => c.bindings.Any(b => Same(b.entity, Type(a.Expression))))) ||
                     Same(target.ContainingType, item.symbol.ContainingType) && target.ContainingType.GetMembers().OfType<IFieldSymbol>().Any(f => Context(f.Type)))) {
                    unresolved = true; reasons.Add("EF_TRACKER_CALL_SCOPE_UNKNOWN");
                }
                var roots = Roots(receiver);
                if (roots.Count == 0 && EfMethod(target) && target.IsExtensionMethod) roots = call.ArgumentList.Arguments.SelectMany(a => Roots(a.Expression)).ToList();
                var queryBound = target?.ContainingType?.ToDisplayString() == "System.Linq.Queryable" || target?.ContainingType?.ToDisplayString() == "System.Linq.Enumerable";
                if ((EfMethod(target) || queryBound) && roots.Count == 0 && SetEntity(Type(receiver)) != null) { unresolved = true; reasons.Add("EF_DBSET_CONTEXT_UNRESOLVED"); }
                if (EfMethod(target) && name == "Set") {
                    var outer = call.Parent is MemberAccessExpressionSyntax setAccess && setAccess.Parent is InvocationExpressionSyntax setCall ? Call(setCall)?.Name : null;
                    if (!new[] { "Add", "AddAsync", "AddRange", "AddRangeAsync", "Update", "UpdateRange", "Remove", "RemoveRange", "Attach", "AttachRange", "FromSql", "FromSqlRaw", "FromSqlInterpolated", "ExecuteUpdate", "ExecuteUpdateAsync", "ExecuteDelete", "ExecuteDeleteAsync" }.Contains(outer)) Add(Roots(call), "READ", call, false, "EF_QUERY_ROOT");
                }
                if (EfMethod(target) && (name == "Add" || name == "AddAsync" || name == "AddRange" || name == "AddRangeAsync" || name == "Update" || name == "UpdateRange" || name == "Remove" || name == "RemoveRange" || name == "ExecuteUpdate" || name == "ExecuteUpdateAsync" || name == "ExecuteDelete" || name == "ExecuteDeleteAsync")) {
                    var op = name.StartsWith("Add", StringComparison.Ordinal) ? "INSERT" : name.StartsWith("Remove", StringComparison.Ordinal) || name.StartsWith("ExecuteDelete", StringComparison.Ordinal) ? "DELETE" : "UPDATE";
                    if (roots.Count == 0 && Context(Type(receiver))) {
                        foreach (var arg in call.ArgumentList.Arguments) {
                            var argumentType = Type(arg.Expression);
                            var entity = (argumentType is IArrayTypeSymbol array ? array.ElementType : argumentType) as INamedTypeSymbol;
                            if (entity != null && !ForContext(Type(receiver)).Any(c => c.bindings.Any(b => Same(b.entity, entity)))) {
                                entity = entity.AllInterfaces.Concat(new[] { entity }).FirstOrDefault(t => t.OriginalDefinition.ToDisplayString() == "System.Collections.Generic.IEnumerable<T>")?.TypeArguments[0] as INamedTypeSymbol;
                            }
                            if (entity != null) roots.AddRange(ForContext(Type(receiver)).Select(c => (c, entity)));
                        }
                    }
                    if (roots.Count == 0) { unresolved = true; reasons.Add("EF_WRITE_ENTITY_UNRESOLVED"); }
                    if (!name.StartsWith("Execute", StringComparison.Ordinal)) {
                        var context = Context(Type(receiver)) ? receiver : Tracked(receiver, call.SpanStart).context;
                        pendingWrites.Add((Storage(context, call.SpanStart), call));
                    }
                    Add(roots, op, call, false, name.StartsWith("Execute", StringComparison.Ordinal) ? "EF_BULK_WRITE" : "EF_CHANGE_TRACKER_INTENT"); continue;
                }
                var read = EfMethod(target) || target?.ContainingType?.ToDisplayString() == "System.Linq.Queryable" || target?.ContainingType?.ToDisplayString() == "System.Linq.Enumerable";
                if (read && roots.Count > 0) Add(roots, "READ", call, false, "EF_QUERY_SOURCE");
                if (read && (name == "Include" || name == "ThenInclude") && !call.ArgumentList.Arguments.Any(a => a.Expression is AnonymousFunctionExpressionSyntax)) { unresolved = true; reasons.Add("EF_NAVIGATION_UNEVALUATED"); }
                if (read && roots.Count > 0) foreach (var lambda in call.ArgumentList.Arguments.Select(a => a.Expression).OfType<AnonymousFunctionExpressionSyntax>()) {
                    foreach (var navigation in lambda.DescendantNodes().OfType<MemberAccessExpressionSyntax>()) {
                        var navType = Type(navigation) as INamedTypeSymbol;
                        if (navType == null) continue;
                        var targetEntity = navType.AllInterfaces.Concat(new[] { navType }).FirstOrDefault(t => t.OriginalDefinition.ToDisplayString() == "System.Collections.Generic.IEnumerable<T>")?.TypeArguments[0] as INamedTypeSymbol ?? navType;
                        var matches = roots.Where(r => r.context.bindings.Any(b => Same(b.entity, targetEntity))).Select(r => (r.context, targetEntity)).ToArray();
                        if (matches.Length > 0) Add(matches, "READ", navigation, true, "EF_NAVIGATION_TABLE_CANDIDATE");
                        else if (targetEntity.Locations.Any(l => l.IsInSource)) { unresolved = true; reasons.Add("EF_NAVIGATION_MAPPING_UNAVAILABLE"); }
                    }
                }
                if (target == null && (roots.Count > 0 || Context(Type(receiver)))) { unresolved = true; reasons.Add("EF_CALL_UNRESOLVED"); }
            }
            void Mutation(MemberAccessExpressionSyntax left, SyntaxNode mutation) {
                if (!contexts.Any(c => c.bindings.Any(b => Same(b.entity, Type(left.Expression))))) return;
                if (Model(left)?.GetSymbolInfo(left).Symbol is IPropertySymbol prop && prop.GetAttributes().Any(a => a.AttributeClass?.Name == "NotMappedAttribute" || a.AttributeClass?.ToDisplayString() == "System.ComponentModel.DataAnnotations.Schema.NotMappedAttribute")) return;
                var source = Tracked(left.Expression, mutation.SpanStart);
                if (source.context != null && !source.tracked) { reasons.Add("EF_NO_TRACKING_MUTATION_IGNORED"); return; }
                var roots = Roots(left.Expression);
                if (!source.tracked || roots.Count == 0) { if (save) { unresolved = true; reasons.Add("EF_MUTATION_SOURCE_UNRESOLVED"); } return; }
                var storage = Storage(source.context, mutation.SpanStart);
                var proven = (!trackingDefaultUnknown || source.explicitTrack) && Saved(storage, mutation);
                if (save) {
                    Add(roots, "UPDATE", mutation, !proven, proven ? "EF_TRACKED_MUTATION_SAVED" : "EF_TRACKED_MUTATION_CANDIDATE");
                    pendingWrites.Add((storage, mutation));
                }
            }
            foreach (var assignment in Own<AssignmentExpressionSyntax>(item.node)) {
                if (!(assignment.Left is MemberAccessExpressionSyntax left)) continue;
                if (saves.Length > 0 && left.Expression is MemberAccessExpressionSyntax tracker && tracker.Name.Identifier.ValueText == "ChangeTracker" && Context(Type(tracker.Expression))) {
                    unresolved = true; reasons.Add("EF_TRACKER_OPERATION_UNEVALUATED");
                }
                Mutation(left, assignment);
            }
            foreach (var unary in Own<ExpressionSyntax>(item.node).Where(n => n.IsKind(SyntaxKind.PreIncrementExpression) || n.IsKind(SyntaxKind.PostIncrementExpression) || n.IsKind(SyntaxKind.PreDecrementExpression) || n.IsKind(SyntaxKind.PostDecrementExpression))) {
                var operand = unary is PrefixUnaryExpressionSyntax prefix ? prefix.Operand : (unary as PostfixUnaryExpressionSyntax)?.Operand;
                if (operand is MemberAccessExpressionSyntax member) Mutation(member, unary);
            }
            // Query roots also cover query syntax and deferred IQueryable returns.
            foreach (var member in Own<MemberAccessExpressionSyntax>(item.node)) {
                if (SetEntity(Type(member)) == null) continue;
                if (member.Parent is MemberAccessExpressionSyntax local && local.Name.Identifier.ValueText == "Local") { unresolved = true; reasons.Add("EF_LOCAL_TRACKER_OPERATION"); continue; }
                var parentCall = member.Parent is MemberAccessExpressionSyntax ma && ma.Parent is InvocationExpressionSyntax inv ? inv : null;
                var targetName = parentCall == null ? null : Call(parentCall)?.Name;
                if (targetName != null && new[] { "Add", "AddAsync", "AddRange", "AddRangeAsync", "Update", "UpdateRange", "Remove", "RemoveRange", "Attach", "AttachRange", "ExecuteUpdate", "ExecuteUpdateAsync", "ExecuteDelete", "ExecuteDeleteAsync", "FromSql", "FromSqlRaw", "FromSqlInterpolated" }.Contains(targetName)) continue;
                Add(Roots(member), "READ", member, false, "EF_QUERY_ROOT");
            }
            if (item.node.DescendantNodes().OfType<AnonymousFunctionExpressionSyntax>().SelectMany(n => n.DescendantNodes().OfType<InvocationExpressionSyntax>()).Any(c => (EfMethod(Call(c)) || Call(c)?.ContainingType?.ToDisplayString() == "System.Linq.Queryable" || Call(c)?.ContainingType?.ToDisplayString() == "System.Linq.Enumerable") && (Context(Type((c.Expression as MemberAccessExpressionSyntax)?.Expression)) || SetEntity(Type((c.Expression as MemberAccessExpressionSyntax)?.Expression)) != null))) {
                unresolved = true; reasons.Add("EF_DEFERRED_BODY_UNEVALUATED");
            }
            // A SaveChanges with no locally accounted write cannot claim that
            // the caller's shared tracker is empty. Unknown instance/ordering
            // also remains an explicit gap rather than a missing table.
            var trackerKnown = save && pendingWrites.Count > 0 && pendingWrites.All(w => Saved(w.storage, w.node)) &&
                saves.All(s => pendingWrites.Any(w => w.node.SpanStart < s.SpanStart && w.storage != null && w.storage == Storage(Receiver(s), s.SpanStart)));
            // Mixed state transitions on one entity type may cancel or replace
            // earlier intents; retain candidates but do not certify every op.
            if (save && effects.GroupBy(e => (e.context, Name(e.entity))).Any(g => g.Where(e => e.op != "READ").Select(e => e.op).Distinct().Count() > 1)) {
                unresolved = true; reasons.Add("EF_TRACKER_STATE_TRANSITIONS_UNEVALUATED");
            }
            if (save && !trackerKnown) reasons.Add("EF_SAVE_CHANGES_TRACKER_SCOPE_UNKNOWN");
            else if (trackerKnown) reasons.Add("EF_LOCAL_TRACKER_EFFECTS_RESOLVED");
            if (effects.Count == 0 && !save && !unresolved) continue;
            var distinctTables = effects.Select(e => (e.table, e.schema)).Distinct().Count();
            var multi = distinctTables > 1;
            var grouped = effects.GroupBy(e => (project: e.context?.project, context: e.context == null ? null : Name(e.context.symbol), entity: Name(e.entity), e.table, e.schema, e.op));
            var output = grouped.Select(g => {
                var uncertain = unresolved || save && !trackerKnown || g.Any(e => e.uncertain) || g.Key.table == null;
                return new { project = g.Key.project, context = g.Key.context, entity = g.Key.entity, table = g.Key.table, schema = g.Key.schema, op = g.Key.op,
                    status = uncertain ? "UNVERIFIED" : "RESOLVED", classification = uncertain ? "OBSERVED" : "PROVEN", confidence = uncertain ? .45 : g.Min(e => e.confidence),
                    reasons = g.SelectMany(e => e.reasons).Concat(multi ? new[] { "EF_MULTIPLE_TABLES" } : Array.Empty<string>()).Distinct().OrderBy(s => s, StringComparer.Ordinal).ToArray(),
                    evidence = g.SelectMany(e => e.evidence).GroupBy(e => JsonConvert.SerializeObject(e)).Select(e => e.First()).ToArray() };
            }).OrderBy(e => e.context, StringComparer.Ordinal).ThenBy(e => e.entity, StringComparer.Ordinal).ThenBy(e => e.schema, StringComparer.Ordinal).ThenBy(e => e.table, StringComparer.Ordinal).ThenBy(e => e.op, StringComparer.Ordinal).ToArray();
            methodOutput.Add(new { project = item.project, type = Name(item.symbol.ContainingType), method = item.symbol.Name, parameterTypes = item.symbol.Parameters.Select(p => Name(p.Type)).ToArray(),
                file = item.node.SyntaxTree.FilePath, line = item.node.GetLocation().GetLineSpan().StartLinePosition.Line + 1, column = item.node.SpanStart,
                status = unresolved || save && !trackerKnown || !item.safe || output.Any(e => e.status != "RESOLVED") ? "UNVERIFIED" : "RESOLVED", saveChanges = save,
                reasons = reasons.OrderBy(s => s, StringComparer.Ordinal).ToArray(), effects = output });
        }
        return new { version = "trace-efmodel/1", execution = "STATIC_OFFLINE", projects, contexts = contexts.Select(c => new { project = c.project, name = Name(c.symbol), isAbstract = c.symbol.IsAbstract,
            dllBase = c.dllBase, baseTypes = Hierarchy(c.symbol).Skip(1).Select(Name).ToArray(), dbSets = c.sets.Select(s => new { property = s.property, entity = Name(s.entity), evidence = s.evidence }).ToArray(),
            status = c.safe && !c.incomplete && !c.schemaUnknown ? "RESOLVED" : "UNVERIFIED", reasons = c.reasons.Distinct().OrderBy(s => s, StringComparer.Ordinal).ToArray() }).ToArray(), mappings = mappingOutput, methods = methodOutput };
    }
    static (List<(string table, string schema, string op)> tables, bool complete) ParseSql(string sql) {
        // Candidate extraction only. Never emit SQL, values, comments or bodies.
        var tables = new List<(string, string, string)>();
        var stripped = System.Text.RegularExpressions.Regex.Replace(sql, @"--[^\r\n]*|/\*[\s\S]*?\*/|'(?:''|[^'])*'", " ");
        const string identifier = @"(?:\[(?:[^\]]|\]\])+\]|""(?:[^""]|"""")+""|[A-Za-z_][A-Za-z0-9_$]*)";
        var regex = new System.Text.RegularExpressions.Regex(@"\b(?<verb>FROM|JOIN|INTO|UPDATE|DELETE\s+FROM)\s+(?<first>" + identifier + @")(?:\s*\.\s*(?<second>" + identifier + @"))?", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        string Unquote(string s) => s.StartsWith("[") ? s.Substring(1, s.Length - 2).Replace("]]", "]") : s.StartsWith("\"") ? s.Substring(1, s.Length - 2).Replace("\"\"", "\"") : s;
        foreach (System.Text.RegularExpressions.Match match in regex.Matches(stripped)) {
            var verb = match.Groups["verb"].Value.ToUpperInvariant(); var second = match.Groups["second"];
            tables.Add((Unquote(second.Success ? second.Value : match.Groups["first"].Value), second.Success ? Unquote(match.Groups["first"].Value) : null,
                verb.StartsWith("DELETE", StringComparison.Ordinal) ? "DELETE" : verb == "INTO" ? "INSERT" : verb == "UPDATE" ? "UPDATE" : "READ"));
        }
        var aliases = new Dictionary<string, (string table, string schema)>(StringComparer.OrdinalIgnoreCase);
        var aliasRegex = new System.Text.RegularExpressions.Regex(@"\b(?:FROM|JOIN)\s+(?<first>" + identifier + @")(?:\s*\.\s*(?<second>" + identifier + @"))?\s+(?:AS\s+)?(?<alias>[A-Za-z_][A-Za-z0-9_]*)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        foreach (System.Text.RegularExpressions.Match match in aliasRegex.Matches(stripped)) {
            var second = match.Groups["second"]; var alias = match.Groups["alias"].Value;
            if (new[] { "WHERE", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "ON", "SET", "ORDER", "GROUP", "UNION" }.Contains(alias.ToUpperInvariant())) continue;
            aliases[alias] = (Unquote(second.Success ? second.Value : match.Groups["first"].Value), second.Success ? Unquote(match.Groups["first"].Value) : null);
        }
        for (var i = 0; i < tables.Count; i++) {
            var t = tables[i];
            if (t.Item2 == null && t.Item3 == "UPDATE" && aliases.TryGetValue(t.Item1, out var actual)) tables[i] = (actual.table, actual.schema, t.Item3);
        }
        foreach (System.Text.RegularExpressions.Match match in System.Text.RegularExpressions.Regex.Matches(stripped, @"\bDELETE\s+(?<alias>[A-Za-z_][A-Za-z0-9_]*)\s+FROM\b", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) {
            if (aliases.TryGetValue(match.Groups["alias"].Value, out var actual)) tables.Add((actual.table, actual.schema, "DELETE"));
        }
        var complete = !System.Text.RegularExpressions.Regex.IsMatch(stripped, @"\b(WITH|EXEC|EXECUTE|MERGE|CALL)\b", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        return (tables.Distinct().ToList(), complete);
    }
}
