package dev.trace.indexer;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Stream;

public class Main {
    private static final Pattern EXACT_GIT_HEAD = Pattern.compile("^[a-f0-9]{40}$");

    static String escapeJson(String value) {
        if (value == null) return "";
        StringBuilder result = new StringBuilder();
        for (int i = 0; i < value.length(); i++) {
            char character = value.charAt(i);
            switch (character) {
                case '"': result.append("\\\""); break;
                case '\\': result.append("\\\\"); break;
                case '\b': result.append("\\b"); break;
                case '\f': result.append("\\f"); break;
                case '\n': result.append("\\n"); break;
                case '\r': result.append("\\r"); break;
                case '\t': result.append("\\t"); break;
                default:
                    if (character <= 0x1F) result.append(String.format("\\u%04x", (int) character));
                    else result.append(character);
            }
        }
        return result.toString();
    }

    public static void main(String[] args) {
        try {
            run(args);
        } catch (Exception error) {
            System.err.println("[ERR_JAVA_INDEXER] Java indexing failed closed.");
            System.exit(1);
        }
    }

    static void run(String[] args) throws Exception {
        boolean legacyArguments = args.length == 3 || args.length == 4;
        boolean moduleArguments = args.length >= 7 && (args.length - 4) % 3 == 0;
        if (!legacyArguments && !moduleArguments) {
            throw new IllegalArgumentException(
                "Expected project root, backend root, output JSON, optional dependency directory, and verified module triples."
            );
        }

        File projectRoot = new File(args[0]).getCanonicalFile();
        File backendRoot = new File(args[1]).getCanonicalFile();
        File outputJson = new File(args[2]).getCanonicalFile();
        if (!projectRoot.isDirectory() || !backendRoot.isDirectory()) {
            throw new IllegalArgumentException("TRACE project and backend roots must exist.");
        }
        if (!backendRoot.toPath().startsWith(projectRoot.toPath())) {
            throw new IllegalArgumentException("TRACE backend root must remain inside the project repository.");
        }

        GitIdentity initialIdentity = readGitIdentity(projectRoot);
        Map<String, String> moduleIdsByCanonicalFile = new LinkedHashMap<>();
        List<File> javaFiles = new ArrayList<>();
        if (moduleArguments) {
            List<Path> verifiedSourceRoots = new ArrayList<>();
            for (int index = 4; index < args.length; index += 3) {
                if (!"--module".equals(args[index]) || !args[index + 1].matches("^maven-module:[a-f0-9]{64}$")) {
                    throw new IllegalArgumentException("Invalid verified Maven module arguments.");
                }
                String moduleId = args[index + 1];
                Path sourceRoot = new File(args[index + 2]).getCanonicalFile().toPath();
                if (!sourceRoot.startsWith(projectRoot.toPath())) {
                    throw new IllegalArgumentException("TRACE module source root must remain inside the project repository.");
                }
                for (Path existing : verifiedSourceRoots) {
                    if (sourceRoot.startsWith(existing) || existing.startsWith(sourceRoot)) {
                        throw new IllegalArgumentException("TRACE module source roots overlap ambiguously.");
                    }
                }
                verifiedSourceRoots.add(sourceRoot);
                if (!Files.isDirectory(sourceRoot)) continue;
                try (Stream<Path> paths = Files.walk(sourceRoot)) {
                    List<File> moduleFiles = paths
                        .filter(Files::isRegularFile)
                        .filter(path -> path.toString().endsWith(".java"))
                        .sorted(Comparator.comparing(path -> path.toAbsolutePath().normalize().toString()))
                        .map(Path::toFile)
                        .toList();
                    for (File file : moduleFiles) {
                        String canonicalFile = file.getCanonicalPath();
                        if (moduleIdsByCanonicalFile.putIfAbsent(canonicalFile, moduleId) != null) {
                            throw new IllegalArgumentException("Java source belongs to multiple Maven modules.");
                        }
                        javaFiles.add(file);
                    }
                }
            }
            javaFiles.sort(Comparator.comparing(file -> {
                try { return file.getCanonicalPath(); }
                catch (Exception error) { throw new IllegalStateException(error); }
            }));
        } else {
            Path sourceRoot = backendRoot.toPath().resolve("src").resolve("main").resolve("java");
            if (!Files.isDirectory(sourceRoot)) {
                throw new IllegalArgumentException("TRACE backend Java source root is missing.");
            }
            try (Stream<Path> paths = Files.walk(sourceRoot)) {
                javaFiles = paths
                    .filter(Files::isRegularFile)
                    .filter(path -> path.toString().endsWith(".java"))
                    .sorted(Comparator.comparing(path -> path.toAbsolutePath().normalize().toString()))
                    .map(Path::toFile)
                    .toList();
            }
        }
        if (javaFiles.isEmpty()) {
            throw new IllegalArgumentException("TRACE backend contains no Java source files.");
        }

        List<File> classpathEntries = args.length >= 4
            ? dependencyJars(new File(args[3]).getCanonicalFile())
            : List.of();
        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> records = indexer.indexFiles(javaFiles, projectRoot, classpathEntries, moduleIdsByCanonicalFile);

        GitIdentity finalIdentity = readGitIdentity(projectRoot);
        if (!initialIdentity.commitHash.equals(finalIdentity.commitHash)) {
            throw new IllegalStateException("Repository identity changed during Java indexing.");
        }

        String json = toJson(initialIdentity, records);
        File parent = outputJson.getParentFile();
        if (parent != null) Files.createDirectories(parent.toPath());
        Files.writeString(outputJson.toPath(), json, StandardCharsets.UTF_8);
        System.out.println("Indexed " + records.size() + " methods.");
    }

    private static List<File> dependencyJars(File dependencyDirectory) throws Exception {
        if (!dependencyDirectory.isDirectory()) {
            throw new IllegalArgumentException("Java dependency directory is missing.");
        }
        try (Stream<Path> entries = Files.list(dependencyDirectory.toPath())) {
            return entries
                .filter(Files::isRegularFile)
                .filter(path -> path.getFileName().toString().endsWith(".jar"))
                .sorted(Comparator.comparing(path -> path.toAbsolutePath().normalize().toString()))
                .map(Path::toFile)
                .toList();
        }
    }

    private static GitIdentity readGitIdentity(File projectRoot) throws Exception {
        String commitHash = runGit(projectRoot, "rev-parse", "HEAD");
        if (!EXACT_GIT_HEAD.matcher(commitHash).matches()) {
            throw new IllegalStateException("Repository HEAD is not an exact lowercase Git identity.");
        }
        String status = runGit(projectRoot, "status", "--porcelain", "--untracked-files=all");
        if (!status.isEmpty()) {
            throw new IllegalStateException("CONFIRMED Java evidence requires a clean repository.");
        }
        return new GitIdentity(commitHash);
    }

    private static String runGit(File projectRoot, String... arguments) throws Exception {
        List<String> command = new ArrayList<>();
        command.add("git");
        command.add("-C");
        command.add(projectRoot.getAbsolutePath());
        command.addAll(List.of(arguments));
        Process process = new ProcessBuilder(command).redirectErrorStream(true).start();
        byte[] output = process.getInputStream().readAllBytes();
        if (process.waitFor() != 0) {
            throw new IllegalStateException("Unable to establish repository Git identity.");
        }
        return new String(output, StandardCharsets.UTF_8).trim();
    }

    private static String toJson(GitIdentity identity, List<IndexRecord> records) {
        StringBuilder json = new StringBuilder("{\n");
        json.append("  \"git\": { \"commitHash\": \"").append(escapeJson(identity.commitHash))
            .append("\", \"isClean\": true },\n");
        json.append("  \"records\": [\n");
        for (int i = 0; i < records.size(); i++) {
            IndexRecord record = records.get(i);
            json.append("    {\n");
            json.append("      \"packageName\": \"").append(escapeJson(record.packageName)).append("\",\n");
            json.append("      \"className\": \"").append(escapeJson(record.className)).append("\",\n");
            json.append("      \"methodName\": \"").append(escapeJson(record.methodName)).append("\",\n");
            json.append("      \"parameterTypes\": \"").append(escapeJson(record.parameterTypes)).append("\",\n");
            json.append("      \"canonicalIdentity\": \"").append(escapeJson(record.canonicalIdentity)).append("\",\n");
            if (record.inheritedSynthetic) {
                json.append("      \"relativeFile\": null,\n");
                json.append("      \"line\": null,\n");
                json.append("      \"column\": null,\n");
                json.append("      \"fileSha256\": null,\n");
            } else {
                json.append("      \"relativeFile\": \"").append(escapeJson(record.relativeFile.replace("\\", "/"))).append("\",\n");
                json.append("      \"line\": ").append(record.line).append(",\n");
                json.append("      \"column\": ").append(record.column).append(",\n");
                json.append("      \"fileSha256\": \"").append(escapeJson(record.fileSha256)).append("\",\n");
            }
            json.append("      \"methodId\": \"").append(escapeJson(record.methodId)).append("\"");
            if (record.moduleId != null) {
                json.append(",\n      \"moduleId\": \"").append(escapeJson(record.moduleId)).append("\"");
            }
            if (record.entityClass != null) {
                json.append(",\n      \"entityClass\": \"").append(escapeJson(record.entityClass)).append("\"");
                if (record.tableName != null) {
                    json.append(",\n      \"tableName\": \"").append(escapeJson(record.tableName)).append("\"");
                } else {
                    json.append(",\n      \"tableName\": null");
                }
                if (record.tableSchema != null) {
                    json.append(",\n      \"tableSchema\": \"").append(escapeJson(record.tableSchema)).append("\"");
                }
                if (record.tableCatalog != null) {
                    json.append(",\n      \"tableCatalog\": \"").append(escapeJson(record.tableCatalog)).append("\"");
                }
                if (record.inheritedFrom != null) {
                    json.append(",\n      \"inheritedFrom\": \"").append(escapeJson(record.inheritedFrom)).append("\"");
                }
                if (record.inheritedSynthetic) {
                    json.append(",\n      \"inheritedSynthetic\": true");
                }
            }
            json.append(",\n      \"callsites\": [\n");
            for (int j = 0; j < record.callsites.size(); j++) {
                CallsiteRecord callsite = record.callsites.get(j);
                json.append("        {\n");
                json.append("          \"targetCanonicalIdentity\": \"")
                    .append(escapeJson(callsite.targetCanonicalIdentity)).append("\",\n");
                json.append("          \"line\": ").append(callsite.line).append(",\n");
                json.append("          \"column\": ").append(callsite.column).append(",\n");
                json.append("          \"callsiteId\": \"").append(escapeJson(callsite.callsiteId)).append("\"\n");
                json.append("        }");
                if (j < record.callsites.size() - 1) json.append(",");
                json.append("\n");
            }
            json.append("      ]\n");
            json.append("    }");
            if (i < records.size() - 1) json.append(",");
            json.append("\n");
        }
        json.append("  ]\n");
        json.append("}\n");
        return json.toString();
    }

    private static final class GitIdentity {
        private final String commitHash;

        private GitIdentity(String commitHash) {
            this.commitHash = commitHash;
        }
    }
}
