package dev.trace.indexer;

import com.sun.source.tree.AnnotationTree;
import com.sun.source.tree.AssignmentTree;
import com.sun.source.tree.ClassTree;
import com.sun.source.tree.CompilationUnitTree;
import com.sun.source.tree.ExpressionTree;
import com.sun.source.tree.LiteralTree;
import com.sun.source.tree.MemberSelectTree;
import com.sun.source.tree.MethodInvocationTree;
import com.sun.source.tree.MethodTree;
import com.sun.source.tree.Tree;
import com.sun.source.tree.VariableTree;
import com.sun.source.util.JavacTask;
import com.sun.source.util.SourcePositions;
import com.sun.source.util.TreePath;
import com.sun.source.util.TreeScanner;
import com.sun.source.util.Trees;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.StringJoiner;
import java.util.TreeMap;
import java.util.stream.Collectors;
import javax.lang.model.element.AnnotationMirror;
import javax.lang.model.element.Element;
import javax.lang.model.element.ExecutableElement;
import javax.lang.model.element.TypeElement;
import javax.lang.model.element.VariableElement;
import javax.lang.model.type.DeclaredType;
import javax.lang.model.type.ExecutableType;
import javax.lang.model.type.TypeMirror;
import javax.lang.model.util.Elements;
import javax.lang.model.util.Types;
import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.ToolProvider;

public class JavaIndexer {

    private static final Set<String> ALLOWLISTED_CRUD_METHODS = Set.of(
        "findById",
        "findAll",
        "save",
        "deleteById",
        "delete",
        "existsById",
        "count"
    );

    public List<IndexRecord> indexFiles(List<File> files, File projectRoot) throws Exception {
        return indexFiles(files, projectRoot, Collections.emptyList());
    }

    public List<IndexRecord> indexFiles(List<File> files, File projectRoot, List<File> classpathEntries) throws Exception {
        return indexFiles(files, projectRoot, classpathEntries, Collections.emptyMap());
    }

    public List<IndexRecord> indexFiles(
        List<File> files,
        File projectRoot,
        List<File> classpathEntries,
        Map<String, String> moduleIdsByCanonicalFile
    ) throws Exception {
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        if (compiler == null) {
            throw new IllegalStateException("Java compiler unavailable. Ensure JDK is installed.");
        }
        StandardJavaFileManager fileManager = compiler.getStandardFileManager(null, null, StandardCharsets.UTF_8);
        Iterable<? extends JavaFileObject> compilationUnits = fileManager.getJavaFileObjectsFromFiles(files);

        List<String> options = new ArrayList<>();
        options.add("-proc:none"); // Disable annotation processing
        if (!classpathEntries.isEmpty()) {
            options.add("-classpath");
            options.add(classpathEntries.stream()
                .map(File::getAbsolutePath)
                .collect(Collectors.joining(File.pathSeparator)));
        }

        DiagnosticCollector<JavaFileObject> diagnostics = new DiagnosticCollector<>();
        JavacTask task = (JavacTask) compiler.getTask(null, fileManager, diagnostics, options, null, compilationUnits);
        Iterable<? extends CompilationUnitTree> trees = task.parse();
        task.analyze(); // This allows type resolution

        List<Diagnostic<? extends JavaFileObject>> errors = diagnostics.getDiagnostics().stream()
            .filter(d -> d.getKind() == Diagnostic.Kind.ERROR)
            .collect(Collectors.toList());

        if (!errors.isEmpty()) {
            String detail = errors.stream()
                .map(d -> d.getSource() != null ? d.getSource().getName() + ":" + d.getLineNumber() + ":" + d.getColumnNumber() + ": " + d.getMessage(Locale.ROOT) : d.getMessage(Locale.ROOT))
                .collect(Collectors.joining(System.lineSeparator()));
            throw new IllegalStateException("Java compiler errors during indexing:\n" + detail);
        }

        Trees treesApi = Trees.instance(task);
        Types typesApi = task.getTypes();
        Elements elementsApi = task.getElements();
        SourcePositions sourcePositions = treesApi.getSourcePositions();

        // Pass 1: Collect Entity and Table metadata across all compilation units
        Map<String, EntityMetadata> entityMap = new HashMap<>();
        Map<String, RepoInfo> repoMap = new HashMap<>();

        for (CompilationUnitTree compUnit : trees) {
            new TreeScanner<Void, Void>() {
                @Override
                public Void visitClass(ClassTree node, Void aVoid) {
                    Element el = treesApi.getElement(treesApi.getPath(compUnit, node));
                    if (el instanceof TypeElement) {
                        TypeElement typeEl = (TypeElement) el;
                        EntityMetadata entityMeta = extractEntityMetadata(typeEl, treesApi);
                        if (entityMeta != null) {
                            entityMap.put(entityMeta.className, entityMeta);
                        }
                        RepoInfo repoInfo = inspectRepository(typeEl, typesApi);
                        if (repoInfo != null) {
                            repoMap.put(repoInfo.repoClassName, repoInfo);
                        }
                    }
                    return super.visitClass(node, aVoid);
                }
            }.scan(compUnit, null);
        }

        List<IndexRecord> records = new ArrayList<>();

        // Pass 2: Index methods, callsites, and repository inherited/explicit methods
        for (CompilationUnitTree compUnit : trees) {
            JavaFileObject sourceFile = compUnit.getSourceFile();
            File f = new File(sourceFile.getName());
            String relativePath = projectRoot.toURI().relativize(f.toURI()).getPath();
            String moduleId = moduleIdsByCanonicalFile.get(f.getCanonicalPath());
            if (!moduleIdsByCanonicalFile.isEmpty() && moduleId == null) {
                throw new IllegalStateException("Java source file has no verified Maven module identity.");
            }

            byte[] fileBytes = Files.readAllBytes(f.toPath());
            String fileContent = new String(fileBytes, StandardCharsets.UTF_8);
            String fileSha256 = sha256(fileContent);

            TreeScanner<Void, Void> scanner = new TreeScanner<Void, Void>() {
                private String currentPackage = "";
                private String currentClass = "";
                private IndexRecord currentMethodRecord = null;
                private Set<String> explicitlyDeclaredMethods = new HashSet<>();

                @Override
                public Void visitCompilationUnit(CompilationUnitTree node, Void aVoid) {
                    if (node.getPackageName() != null) {
                        currentPackage = node.getPackageName().toString();
                    }
                    return super.visitCompilationUnit(node, aVoid);
                }

                @Override
                public Void visitClass(ClassTree node, Void aVoid) {
                    String prevClass = currentClass;
                    Set<String> prevDeclared = explicitlyDeclaredMethods;
                    explicitlyDeclaredMethods = new HashSet<>();

                    if (currentClass.isEmpty()) {
                        currentClass = currentPackage.isEmpty() ? node.getSimpleName().toString() : currentPackage + "." + node.getSimpleName().toString();
                    } else {
                        currentClass = currentClass + "$" + node.getSimpleName().toString();
                    }

                    Element el = treesApi.getElement(treesApi.getPath(compUnit, node));
                    TypeElement typeEl = el instanceof TypeElement ? (TypeElement) el : null;
                    RepoInfo repoInfo = repoMap.get(currentClass);

                    super.visitClass(node, aVoid);

                    // If this class is a confirmed Spring Data repository, add inherited CRUD methods
                    if (repoInfo != null && typeEl != null) {
                        EntityMetadata entityMeta = entityMap.get(repoInfo.entityClassName);
                        if (entityMeta == null && task.getElements() != null) {
                            TypeElement entityTypeEl = task.getElements().getTypeElement(repoInfo.entityClassName);
                            if (entityTypeEl != null) {
                                entityMeta = extractEntityMetadata(entityTypeEl, treesApi);
                            }
                        }
                        if (entityMeta != null && entityMeta.isEntity) {
                            addInheritedCrudRecords(
                                typeEl,
                                repoInfo,
                                entityMeta,
                                typesApi,
                                elementsApi,
                                explicitlyDeclaredMethods,
                                records,
                                moduleId
                            );
                        }
                    }

                    currentClass = prevClass;
                    explicitlyDeclaredMethods = prevDeclared;
                    return null;
                }

                @Override
                public Void visitMethod(MethodTree node, Void aVoid) {
                    if (currentClass.isEmpty() || "<init>".equals(node.getName().toString())) {
                        return super.visitMethod(node, aVoid);
                    }

                    IndexRecord record = new IndexRecord();
                    record.packageName = currentPackage;
                    record.className = currentClass;
                    record.methodName = node.getName().toString();
                    record.relativeFile = relativePath;
                    record.fileSha256 = fileSha256;
                    record.moduleId = moduleId;

                    long startPos = sourcePositions.getStartPosition(compUnit, node);
                    LineMap lineMap = new LineMap(fileContent);
                    record.line = lineMap.getLine(startPos);
                    record.column = lineMap.getColumn(startPos);

                    StringJoiner params = new StringJoiner(",", "(", ")");
                    for (VariableTree param : node.getParameters()) {
                        TypeMirror type = treesApi.getTypeMirror(treesApi.getPath(compUnit, param));
                        String typeStr = "";
                        if (type != null && type.getKind() != javax.lang.model.type.TypeKind.ERROR) {
                            typeStr = normalizeTypeName(type.toString());
                        } else {
                            typeStr = normalizeTypeName(param.getType().toString());
                        }
                        params.add(typeStr);
                    }
                    record.parameterTypes = params.toString();
                    record.canonicalIdentity = currentClass + "#" + record.methodName + record.parameterTypes;
                    record.methodId = sha256(record.canonicalIdentity);

                    explicitlyDeclaredMethods.add(record.methodName + record.parameterTypes);

                    // Check if current class is a confirmed Spring Data repository
                    RepoInfo repoInfo = repoMap.get(currentClass);
                    if (repoInfo != null) {
                        EntityMetadata entityMeta = entityMap.get(repoInfo.entityClassName);
                        if (entityMeta == null && task.getElements() != null) {
                            TypeElement entityTypeEl = task.getElements().getTypeElement(repoInfo.entityClassName);
                            if (entityTypeEl != null) {
                                entityMeta = extractEntityMetadata(entityTypeEl, treesApi);
                            }
                        }
                        if (entityMeta != null && entityMeta.isEntity) {
                            record.entityClass = entityMeta.className;
                            record.tableName = entityMeta.tableName;
                            record.tableSchema = entityMeta.tableSchema;
                            record.tableCatalog = entityMeta.tableCatalog;
                            record.inheritedFrom = null; // Explicitly declared on consumer repository interface
                        }
                    }

                    records.add(record);

                    IndexRecord prevRecord = currentMethodRecord;
                    currentMethodRecord = record;
                    super.visitMethod(node, aVoid);
                    currentMethodRecord = prevRecord;
                    return null;
                }

                @Override
                public Void visitMethodInvocation(MethodInvocationTree node, Void aVoid) {
                    if (currentMethodRecord != null) {
                        Element el = treesApi.getElement(treesApi.getPath(compUnit, node));
                        if (el instanceof ExecutableElement) {
                            ExecutableElement methodEl = (ExecutableElement) el;
                            TypeElement classEl = (TypeElement) methodEl.getEnclosingElement();
                            String targetClass = classEl.getQualifiedName().toString();
                            String targetMethod = methodEl.getSimpleName().toString();

                            ExpressionTree select = node.getMethodSelect();
                            if (select instanceof MemberSelectTree) {
                                ExpressionTree expr = ((MemberSelectTree) select).getExpression();
                                TypeMirror receiverType = treesApi.getTypeMirror(treesApi.getPath(compUnit, expr));
                                if (receiverType instanceof DeclaredType) {
                                    TypeElement receiverEl = (TypeElement) ((DeclaredType) receiverType).asElement();
                                    String receiverClassName = receiverEl.getQualifiedName().toString();
                                    RepoInfo repoInfo = repoMap.get(receiverClassName);
                                    if (repoInfo == null) {
                                        repoInfo = inspectRepository(receiverEl, typesApi);
                                    }
                                    if (repoInfo != null) {
                                        targetClass = receiverClassName;
                                        try {
                                            ExecutableType memberType = (ExecutableType) typesApi.asMemberOf((DeclaredType) receiverType, methodEl);
                                            StringJoiner targetParams = new StringJoiner(",", "(", ")");
                                            for (TypeMirror paramType : memberType.getParameterTypes()) {
                                                targetParams.add(normalizeTypeName(paramType.toString()));
                                            }
                                            addCallsite(node, targetClass + "#" + targetMethod + targetParams.toString(), fileContent, compUnit, sourcePositions);
                                            return super.visitMethodInvocation(node, aVoid);
                                        } catch (Exception ignored) {
                                            // Fall through to standard parameter extraction
                                        }
                                    }
                                }
                            }

                            StringJoiner targetParams = new StringJoiner(",", "(", ")");
                            for (VariableElement param : methodEl.getParameters()) {
                                String typeStr = normalizeTypeName(param.asType().toString());
                                targetParams.add(typeStr);
                            }

                            addCallsite(node, targetClass + "#" + targetMethod + targetParams.toString(), fileContent, compUnit, sourcePositions);
                        }
                    }
                    return super.visitMethodInvocation(node, aVoid);
                }

                private void addCallsite(MethodInvocationTree node, String targetCanonicalIdentity, String fileContent, CompilationUnitTree compUnit, SourcePositions sourcePositions) {
                    CallsiteRecord call = new CallsiteRecord();
                    call.targetCanonicalIdentity = targetCanonicalIdentity;

                    long startPos = sourcePositions.getStartPosition(compUnit, node);
                    LineMap lineMap = new LineMap(fileContent);
                    call.line = lineMap.getLine(startPos);
                    call.column = lineMap.getColumn(startPos);

                    String rawId = currentMethodRecord.canonicalIdentity + "->" + call.targetCanonicalIdentity + "@" + call.line + ":" + call.column;
                    call.callsiteId = sha256(rawId);

                    currentMethodRecord.callsites.add(call);
                }
            };

            scanner.scan(compUnit, null);
        }

        fileManager.close();
        return records;
    }

    private static void addInheritedCrudRecords(
        TypeElement repoEl,
        RepoInfo repoInfo,
        EntityMetadata entityMeta,
        Types typesApi,
        Elements elementsApi,
        Set<String> explicitlyDeclaredMethods,
        List<IndexRecord> records,
        String moduleId
    ) {
        String pkg = repoEl.getEnclosingElement() instanceof javax.lang.model.element.PackageElement
            ? ((javax.lang.model.element.PackageElement) repoEl.getEnclosingElement()).getQualifiedName().toString()
            : "";
        String className = repoInfo.repoClassName;

        Map<String, String> inheritedMethods = new TreeMap<>();
        DeclaredType consumerRepoType = repoEl.asType() instanceof DeclaredType
            ? (DeclaredType) repoEl.asType()
            : null;
        if (consumerRepoType != null) {
            for (Element member : elementsApi.getAllMembers(repoEl)) {
                if (!(member instanceof ExecutableElement)) continue;
                ExecutableElement method = (ExecutableElement) member;
                String methodName = method.getSimpleName().toString();
                Element owner = method.getEnclosingElement();
                String ownerName = owner instanceof TypeElement
                    ? ((TypeElement) owner).getQualifiedName().toString()
                    : "";
                if (!ALLOWLISTED_CRUD_METHODS.contains(methodName)
                    || !isSpringDataRepositoryInterface(ownerName)) {
                    continue;
                }
                try {
                    ExecutableType memberType = (ExecutableType) typesApi.asMemberOf(consumerRepoType, method);
                    StringJoiner params = new StringJoiner(",", "(", ")");
                    for (TypeMirror parameter : memberType.getParameterTypes()) {
                        params.add(normalizeTypeName(parameter.toString()));
                    }
                    String signature = methodName + params;
                    inheritedMethods.put(signature, ownerName);
                } catch (IllegalArgumentException ignored) {
                    // Unresolvable inherited identity is intentionally omitted.
                }
            }
        }

        for (Map.Entry<String, String> inherited : inheritedMethods.entrySet()) {
            String signature = inherited.getKey();
            if (!explicitlyDeclaredMethods.contains(signature)) {
                int paramsStart = signature.indexOf('(');
                String methodName = signature.substring(0, paramsStart);
                String params = signature.substring(paramsStart);
                IndexRecord rec = new IndexRecord();
                rec.packageName = pkg;
                rec.className = className;
                rec.methodName = methodName;
                rec.parameterTypes = params;
                rec.canonicalIdentity = className + "#" + signature;
                rec.methodId = sha256(rec.canonicalIdentity);
                rec.moduleId = moduleId;
                rec.entityClass = entityMeta.className;
                rec.tableName = entityMeta.tableName;
                rec.tableSchema = entityMeta.tableSchema;
                rec.tableCatalog = entityMeta.tableCatalog;
                rec.inheritedFrom = inherited.getValue();
                rec.inheritedSynthetic = true;
                records.add(rec);
            }
        }
    }

    private static String normalizeTypeName(String typeStr) {
        if (typeStr == null) return "";
        switch (typeStr) {
            case "String": return "java.lang.String";
            case "Long": return "java.lang.Long";
            case "Integer": return "java.lang.Integer";
            case "Boolean": return "java.lang.Boolean";
            case "Byte": return "java.lang.Byte";
            case "Short": return "java.lang.Short";
            case "Float": return "java.lang.Float";
            case "Double": return "java.lang.Double";
            case "Character": return "java.lang.Character";
            case "Object": return "java.lang.Object";
            default: return typeStr;
        }
    }

    private static EntityMetadata extractEntityMetadata(TypeElement typeEl, Trees treesApi) {
        if (typeEl == null) return null;
        String qName = typeEl.getQualifiedName().toString();
        boolean isEntity = false;
        String tableName = null;
        String tableSchema = null;
        String tableCatalog = null;

        for (AnnotationMirror am : typeEl.getAnnotationMirrors()) {
            String annotName = am.getAnnotationType().toString();
            if (annotName.equals("jakarta.persistence.Entity")
                || annotName.equals("javax.persistence.Entity")) {
                isEntity = true;
            }
        }

        if (!isEntity) return null;

        TreePath typePath = treesApi.getPath(typeEl);
        if (typePath != null && typePath.getLeaf() instanceof ClassTree) {
            ClassTree classTree = (ClassTree) typePath.getLeaf();
            for (AnnotationTree annotation : classTree.getModifiers().getAnnotations()) {
                TreePath annotationPath = new TreePath(typePath, annotation);
                Element annotationElement = treesApi.getElement(
                    new TreePath(annotationPath, annotation.getAnnotationType()));
                String annotationName = annotationElement instanceof TypeElement
                    ? ((TypeElement) annotationElement).getQualifiedName().toString()
                    : "";
                if (!annotationName.equals("jakarta.persistence.Table")
                    && !annotationName.equals("javax.persistence.Table")) {
                    continue;
                }
                for (ExpressionTree argument : annotation.getArguments()) {
                    if (!(argument instanceof AssignmentTree)) continue;
                    AssignmentTree assignment = (AssignmentTree) argument;
                    ExpressionTree value = assignment.getExpression();
                    if (!(value instanceof LiteralTree)
                        || value.getKind() != Tree.Kind.STRING_LITERAL) {
                        continue;
                    }
                    String literal = (String) ((LiteralTree) value).getValue();
                    if (literal == null || literal.isEmpty()) continue;
                    String attribute = assignment.getVariable().toString();
                    if ("name".equals(attribute)) tableName = literal;
                    else if ("schema".equals(attribute)) tableSchema = literal;
                    else if ("catalog".equals(attribute)) tableCatalog = literal;
                }
            }
        }
        if (tableName == null) {
            tableSchema = null;
            tableCatalog = null;
        }
        return new EntityMetadata(qName, true, tableName, tableSchema, tableCatalog);
    }

    private static boolean isSpringDataRepositoryInterface(String qName) {
        return qName.equals("org.springframework.data.jpa.repository.JpaRepository")
            || qName.equals("org.springframework.data.repository.ListCrudRepository")
            || qName.equals("org.springframework.data.repository.CrudRepository")
            || qName.equals("org.springframework.data.repository.Repository");
    }

    private static RepoInfo inspectRepository(TypeElement typeEl, Types typesApi) {
        if (typeEl == null) return null;
        String repoClassName = typeEl.getQualifiedName().toString();
        if (!(typeEl.asType() instanceof DeclaredType)) return null;
        List<RepoInfo> candidates = new ArrayList<>();
        collectSpringDataRepoInfo(
            (DeclaredType) typeEl.asType(), repoClassName, typesApi, new HashSet<>(), 0, candidates);
        if (candidates.isEmpty()) return null;
        candidates.sort((left, right) -> {
            int depthComparison = Integer.compare(left.depth, right.depth);
            return depthComparison != 0
                ? depthComparison
                : left.inheritedFrom.compareTo(right.inheritedFrom);
        });
        RepoInfo selected = candidates.get(0);
        for (RepoInfo candidate : candidates) {
            if (!candidate.entityClassName.equals(selected.entityClassName)
                || !candidate.idTypeName.equals(selected.idTypeName)) {
                return null;
            }
        }
        return selected;
    }

    private static void collectSpringDataRepoInfo(
        DeclaredType currentType,
        String originalRepoClassName,
        Types typesApi,
        Set<String> visited,
        int depth,
        List<RepoInfo> candidates
    ) {
        String visitKey = currentType.toString();
        if (!visited.add(visitKey)) return;
        for (TypeMirror supertype : typesApi.directSupertypes(currentType)) {
            if (!(supertype instanceof DeclaredType)) continue;
            DeclaredType declaredSupertype = (DeclaredType) supertype;
            TypeElement interfaceElement = (TypeElement) declaredSupertype.asElement();
            String interfaceName = interfaceElement.getQualifiedName().toString();
            if (isSpringDataRepositoryInterface(interfaceName)) {
                List<? extends TypeMirror> typeArguments = declaredSupertype.getTypeArguments();
                if (typeArguments.size() != 2 || !(typeArguments.get(0) instanceof DeclaredType)) {
                    continue;
                }
                TypeMirror idType = typeArguments.get(1);
                if (idType.getKind() == javax.lang.model.type.TypeKind.TYPEVAR
                    || idType.getKind() == javax.lang.model.type.TypeKind.WILDCARD
                    || idType.getKind() == javax.lang.model.type.TypeKind.ERROR) {
                    continue;
                }
                TypeElement entityElement = (TypeElement) ((DeclaredType) typeArguments.get(0)).asElement();
                candidates.add(new RepoInfo(
                    originalRepoClassName,
                    interfaceName,
                    entityElement.getQualifiedName().toString(),
                    idType.toString(),
                    depth + 1));
            } else {
                collectSpringDataRepoInfo(
                    declaredSupertype, originalRepoClassName, typesApi, visited, depth + 1, candidates);
            }
        }
    }

    private static String sha256(String input) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder hexString = new StringBuilder();
            for (byte b : hash) {
                String hex = Integer.toHexString(0xff & b);
                if (hex.length() == 1) hexString.append('0');
                hexString.append(hex);
            }
            return hexString.toString();
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    private static final class EntityMetadata {
        final String className;
        final boolean isEntity;
        final String tableName;
        final String tableSchema;
        final String tableCatalog;

        EntityMetadata(String className, boolean isEntity, String tableName, String tableSchema, String tableCatalog) {
            this.className = className;
            this.isEntity = isEntity;
            this.tableName = tableName;
            this.tableSchema = tableSchema;
            this.tableCatalog = tableCatalog;
        }
    }

    private static final class RepoInfo {
        final String repoClassName;
        final String inheritedFrom;
        final String entityClassName;
        final String idTypeName;
        final int depth;

        RepoInfo(String repoClassName, String inheritedFrom, String entityClassName, String idTypeName, int depth) {
            this.repoClassName = repoClassName;
            this.inheritedFrom = inheritedFrom;
            this.entityClassName = entityClassName;
            this.idTypeName = idTypeName;
            this.depth = depth;
        }
    }

    private static class LineMap {
        private final String content;

        public LineMap(String content) {
            this.content = content;
        }

        public long getLine(long position) {
            long line = 1;
            for (int i = 0; i < position && i < content.length(); i++) {
                if (content.charAt(i) == '\n') line++;
            }
            return line;
        }

        public long getColumn(long position) {
            long col = 1;
            for (int i = (int) position - 1; i >= 0; i--) {
                if (content.charAt(i) == '\n') break;
                col++;
            }
            return col;
        }
    }
}
