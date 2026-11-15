package dev.trace.indexer;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

public class MainTest {
    private static void runGit(Path root, String... arguments) throws Exception {
        List<String> command = new java.util.ArrayList<>();
        command.add("git");
        command.add("-C");
        command.add(root.toString());
        command.addAll(List.of(arguments));
        Process process = new ProcessBuilder(command).redirectErrorStream(true).start();
        String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, process.waitFor(), output);
    }

    private static Path createModuleSource(Path root, String module, String className) throws Exception {
        Path sourceRoot = root.resolve(module).resolve("src/main/java");
        Path source = sourceRoot.resolve("example").resolve(className + ".java");
        Files.createDirectories(source.getParent());
        Files.writeString(source,
            "package example; public class " + className + " { public void execute() {} }\n",
            StandardCharsets.UTF_8);
        return sourceRoot;
    }

    @Test
    public void testVerifiedMavenModulesBindEveryIndexRecord() throws Exception {
        Path root = Files.createTempDirectory("trace-017a-java-modules-");
        Path apiSourceRoot = createModuleSource(root, "api-module", "ApiType");
        Path serviceSourceRoot = createModuleSource(root, "service-module", "ServiceType");
        Files.writeString(root.resolve(".gitignore"), "output.json\ndeps/\n", StandardCharsets.UTF_8);
        runGit(root, "init", "-q");
        runGit(root, "config", "user.name", "TRACE Test");
        runGit(root, "config", "user.email", "trace-test@example.invalid");
        runGit(root, "add", "-A");
        runGit(root, "commit", "-q", "-m", "fixture");
        Path deps = root.resolve("deps");
        Files.createDirectories(deps);
        String apiId = "maven-module:" + "1".repeat(64);
        String serviceId = "maven-module:" + "2".repeat(64);
        Path output = root.resolve("output.json");

        Main.run(new String[] {
            root.toString(), root.toString(), output.toString(), deps.toString(),
            "--module", apiId, apiSourceRoot.toString(),
            "--module", serviceId, serviceSourceRoot.toString()
        });

        String json = Files.readString(output, StandardCharsets.UTF_8);
        assertTrue(json.contains("\"moduleId\": \"" + apiId + "\""));
        assertTrue(json.contains("\"moduleId\": \"" + serviceId + "\""));
        assertEquals(2, json.split("\\\"moduleId\\\"", -1).length - 1);
    }

    @Test
    public void testOverlappingModuleSourceRootsFailClosed() throws Exception {
        Path root = Files.createTempDirectory("trace-017a-overlap-");
        Path sourceRoot = createModuleSource(root, "module", "OwnedType");
        Files.writeString(root.resolve(".gitignore"), "deps/\noutput.json\n", StandardCharsets.UTF_8);
        runGit(root, "init", "-q");
        runGit(root, "config", "user.name", "TRACE Test");
        runGit(root, "config", "user.email", "trace-test@example.invalid");
        runGit(root, "add", "-A");
        runGit(root, "commit", "-q", "-m", "fixture");
        Path deps = root.resolve("deps");
        Files.createDirectories(deps);

        assertThrows(IllegalArgumentException.class, () -> Main.run(new String[] {
            root.toString(), root.toString(), root.resolve("output.json").toString(), deps.toString(),
            "--module", "maven-module:" + "1".repeat(64), sourceRoot.toString(),
            "--module", "maven-module:" + "2".repeat(64), sourceRoot.resolve("example").toString()
        }));
    }

    @Test
    public void testEscapeJson() throws Exception {
        assertEquals("", Main.escapeJson(null));
        assertEquals("normal", Main.escapeJson("normal"));
        assertEquals("a\\\"b", Main.escapeJson("a\"b"));
        assertEquals("a\\\\b", Main.escapeJson("a\\b"));
        assertEquals("a\\nb", Main.escapeJson("a\nb"));
        assertEquals("a\\tb", Main.escapeJson("a\tb"));
        assertEquals("a\\rb", Main.escapeJson("a\rb"));
        assertEquals("a\\bb", Main.escapeJson("a\bb"));
        assertEquals("a\\fb", Main.escapeJson("a\fb"));
        assertEquals("a\\u0000b", Main.escapeJson("a\u0000b"));
        assertEquals("a\\u001fb", Main.escapeJson("a\u001fb"));
        
        String raw = "complex\n\t\"\\string\u0001\u001f";
        String expected = "complex\\n\\t\\\"\\\\string\\u0001\\u001f";
        assertEquals(expected, Main.escapeJson(raw));
    }
}
