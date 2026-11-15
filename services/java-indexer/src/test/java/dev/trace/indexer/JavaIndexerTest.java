package dev.trace.indexer;

import org.junit.jupiter.api.Test;
import java.io.File;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

public class JavaIndexerTest {

    @Test
    public void testExactMethodAndOverload() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();
        File sourceFile = new File(tempDir, "TestController.java");
        
        String code = "package example;\n" +
                      "public class TestController {\n" +
                      "    public void test() {}\n" +
                      "    public void test(java.lang.String value) {}\n" +
                      "    public void test(long id) {}\n" +
                      "}\n";
        
        Files.write(sourceFile.toPath(), code.getBytes());
        
        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> records = indexer.indexFiles(Arrays.asList(sourceFile), tempDir);
        
        assertEquals(3, records.size());
        
        IndexRecord r1 = records.get(0);
        assertEquals("example.TestController#test()", r1.canonicalIdentity);
        assertTrue(r1.line > 0);
        assertTrue(r1.column > 0);
        assertNotNull(r1.fileSha256);
        assertEquals(r1.methodId, sha256(r1.canonicalIdentity));
        
        IndexRecord r2 = records.get(1);
        assertEquals("example.TestController#test(java.lang.String)", r2.canonicalIdentity);
        
        IndexRecord r3 = records.get(2);
        assertEquals("example.TestController#test(long)", r3.canonicalIdentity);
    }
    
    @Test
    public void testZeroMatches() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();
        File sourceFile = new File(tempDir, "TestEmpty.java");
        String code = "package example;\npublic class TestEmpty {}\n";
        Files.write(sourceFile.toPath(), code.getBytes());
        
        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> records = indexer.indexFiles(Arrays.asList(sourceFile), tempDir);
        assertEquals(0, records.size());
    }
    
    @Test
    public void testMultipleMatchesAndDeterminism() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();
        File sourceFile1 = new File(tempDir, "A.java");
        File sourceFile2 = new File(tempDir, "B.java");
        String code1 = "package example;\npublic class A {\npublic void run(){}\n}\n";
        String code2 = "package example;\npublic class B {\npublic void run(){}\n}\n";
        Files.write(sourceFile1.toPath(), code1.getBytes());
        Files.write(sourceFile2.toPath(), code2.getBytes());
        
        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> run1 = indexer.indexFiles(Arrays.asList(sourceFile1, sourceFile2), tempDir);
        assertEquals(2, run1.size()); // multiple static matches
        
        List<IndexRecord> run2 = indexer.indexFiles(Arrays.asList(sourceFile1, sourceFile2), tempDir);
        assertEquals(run1.get(0).canonicalIdentity, run2.get(0).canonicalIdentity); // deterministic
        assertEquals(run1.get(0).methodId, run2.get(0).methodId);
    }
    
    @Test
    public void testMethodInvocationResolution() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();
        File sourceFile1 = new File(tempDir, "UserService.java");
        File sourceFile2 = new File(tempDir, "UserController.java");
        
        String serviceCode = "package example;\n" +
                             "public class UserService {\n" +
                             "    public void getCurrentUser() {}\n" +
                             "}\n";
                             
        String controllerCode = "package example;\n" +
                                "public class UserController {\n" +
                                "    private UserService userService;\n" +
                                "    public void handle() {\n" +
                                "        userService.getCurrentUser();\n" +
                                "    }\n" +
                                "}\n";
                                
        Files.write(sourceFile1.toPath(), serviceCode.getBytes());
        Files.write(sourceFile2.toPath(), controllerCode.getBytes());
        
        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> records = indexer.indexFiles(Arrays.asList(sourceFile1, sourceFile2), tempDir);
        
        IndexRecord handlerRecord = records.stream()
                .filter(r -> r.methodName.equals("handle"))
                .findFirst()
                .orElseThrow();
                
        assertEquals(1, handlerRecord.callsites.size());
        CallsiteRecord call = handlerRecord.callsites.get(0);
        assertEquals("example.UserService#getCurrentUser()", call.targetCanonicalIdentity);
        assertTrue(call.line > 0);
        assertTrue(call.column > 0);
    }
    
    @Test
    public void testSameNameServiceFalsePositive() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();
        File sourceFile1 = new File(tempDir, "UserService.java");
        File sourceFile2 = new File(tempDir, "FakeUserService.java");
        File sourceFile3 = new File(tempDir, "UserController.java");
        
        String s1 = "package example;\npublic class UserService {\npublic void getCurrentUser() {}\n}\n";
        String s2 = "package example;\npublic class FakeUserService {\npublic void getCurrentUser() {}\n}\n";
        String c = "package example;\npublic class UserController {\nprivate UserService s;\npublic void handle() { s.getCurrentUser(); }\n}\n";
        
        Files.write(sourceFile1.toPath(), s1.getBytes());
        Files.write(sourceFile2.toPath(), s2.getBytes());
        Files.write(sourceFile3.toPath(), c.getBytes());
        
        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> records = indexer.indexFiles(Arrays.asList(sourceFile1, sourceFile2, sourceFile3), tempDir);
        
        IndexRecord handler = records.stream().filter(r -> r.methodName.equals("handle")).findFirst().orElseThrow();
        assertEquals(1, handler.callsites.size());
        assertEquals("example.UserService#getCurrentUser()", handler.callsites.get(0).targetCanonicalIdentity);
    }
    
    @Test
    public void testDuplicateCallsitesFailClosed() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();
        File sourceFile1 = new File(tempDir, "UserService.java");
        File sourceFile2 = new File(tempDir, "UserController.java");
        
        String s1 = "package example;\npublic class UserService {\npublic void getCurrentUser() {}\n}\n";
        String c = "package example;\npublic class UserController {\nprivate UserService s;\npublic void handle() { s.getCurrentUser(); s.getCurrentUser(); }\n}\n";
        
        Files.write(sourceFile1.toPath(), s1.getBytes());
        Files.write(sourceFile2.toPath(), c.getBytes());
        
        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> records = indexer.indexFiles(Arrays.asList(sourceFile1, sourceFile2), tempDir);
        
        IndexRecord handler = records.stream().filter(r -> r.methodName.equals("handle")).findFirst().orElseThrow();
        assertEquals(2, handler.callsites.size());
    }
    
    @Test
    public void testCompilerErrorFailsClosed() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();
        File sourceFile2 = new File(tempDir, "UserController.java");
        
        String c = "package example;\npublic class UserController {\npublic void handle() { UnknownService.getCurrentUser(); }\n}\n";
        Files.write(sourceFile2.toPath(), c.getBytes());
        
        JavaIndexer indexer = new JavaIndexer();
        assertThrows(IllegalStateException.class, () -> {
            indexer.indexFiles(Arrays.asList(sourceFile2), tempDir);
        });
    }
    
    @Test
    public void testSpringDataInheritedFindByIdAndExplicitTable() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();

        File entityFile = new File(tempDir, "User.java");
        String entityCode = "package example;\n" +
                            "import jakarta.persistence.Entity;\n" +
                            "import jakarta.persistence.Table;\n" +
                            "@Entity\n" +
                            "@Table(name = \"users\", schema = \"public\")\n" +
                            "public class User {\n" +
                            "    private Long id;\n" +
                            "}\n";

        File repoFile = new File(tempDir, "UserRepository.java");
        String repoCode = "package example;\n" +
                          "import org.springframework.data.jpa.repository.JpaRepository;\n" +
                          "public interface UserRepository extends JpaRepository<User, Long> {\n" +
                          "    User findByEmail(java.lang.String email);\n" +
                          "}\n";

        File serviceFile = new File(tempDir, "UserService.java");
        String serviceCode = "package example;\n" +
                             "public class UserService {\n" +
                             "    private UserRepository userRepository;\n" +
                             "    public void loadUser(Long id) {\n" +
                             "        userRepository.findById(id);\n" +
                             "    }\n" +
                             "    public void findUser(java.lang.String email) {\n" +
                             "        userRepository.findByEmail(email);\n" +
                             "    }\n" +
                             "}\n";

        File jpaStub = new File(tempDir, "Entity.java");
        String jpaCode = "package jakarta.persistence;\n" +
                         "public @interface Entity { String name() default \"\"; }\n";
        File tableStub = new File(tempDir, "Table.java");
        String tableCode = "package jakarta.persistence;\n" +
                           "public @interface Table { String name() default \"\"; String schema() default \"\"; String catalog() default \"\"; }\n";
        File springStub = new File(tempDir, "Repository.java");
        String springCode = "package org.springframework.data.repository;\n" +
                            "public interface Repository<T, ID> {}\n";
        File crudStub = new File(tempDir, "CrudRepository.java");
        String crudCode = "package org.springframework.data.repository;\n" +
                          "public interface CrudRepository<T, ID> extends Repository<T, ID> {\n" +
                          "    java.util.Optional<T> findById(ID id);\n" +
                          "    java.lang.Iterable<T> findAll();\n" +
                          "    <S extends T> S save(S entity);\n" +
                          "    void deleteById(ID id);\n" +
                          "    void delete(T entity);\n" +
                          "    boolean existsById(ID id);\n" +
                          "    long count();\n" +
                          "}\n";
        File listCrudStub = new File(tempDir, "ListCrudRepository.java");
        String listCrudCode = "package org.springframework.data.repository;\n" +
                              "public interface ListCrudRepository<T, ID> extends CrudRepository<T, ID> {}\n";
        File jpaRepoStub = new File(tempDir, "JpaRepository.java");
        String jpaRepoCode = "package org.springframework.data.jpa.repository;\n" +
                             "import org.springframework.data.repository.ListCrudRepository;\n" +
                             "public interface JpaRepository<T, ID> extends ListCrudRepository<T, ID> {}\n";

        Files.write(entityFile.toPath(), entityCode.getBytes());
        Files.write(repoFile.toPath(), repoCode.getBytes());
        Files.write(serviceFile.toPath(), serviceCode.getBytes());
        Files.write(jpaStub.toPath(), jpaCode.getBytes());
        Files.write(tableStub.toPath(), tableCode.getBytes());
        Files.write(springStub.toPath(), springCode.getBytes());
        Files.write(crudStub.toPath(), crudCode.getBytes());
        Files.write(listCrudStub.toPath(), listCrudCode.getBytes());
        Files.write(jpaRepoStub.toPath(), jpaRepoCode.getBytes());

        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> records = indexer.indexFiles(
            Arrays.asList(entityFile, repoFile, serviceFile, jpaStub, tableStub, springStub, crudStub, listCrudStub, jpaRepoStub),
            tempDir
        );

        // 1. Inherited findById record verification
        IndexRecord findByIdRecord = records.stream()
            .filter(r -> r.canonicalIdentity.equals("example.UserRepository#findById(java.lang.Long)"))
            .findFirst()
            .orElseThrow();
        assertEquals("example.User", findByIdRecord.entityClass);
        assertEquals("users", findByIdRecord.tableName);
        assertEquals("public", findByIdRecord.tableSchema);
        assertEquals("org.springframework.data.repository.CrudRepository", findByIdRecord.inheritedFrom);
        assertTrue(findByIdRecord.inheritedSynthetic);
        assertNull(findByIdRecord.relativeFile);
        assertNull(findByIdRecord.fileSha256);

        // 2. Explicit custom repository method verification
        IndexRecord customMethodRecord = records.stream()
            .filter(r -> r.canonicalIdentity.equals("example.UserRepository#findByEmail(java.lang.String)"))
            .findFirst()
            .orElseThrow();
        assertEquals("example.User", customMethodRecord.entityClass);
        assertEquals("users", customMethodRecord.tableName);
        assertNull(customMethodRecord.inheritedFrom);

        // 3. Service callsite verification for inherited findById
        IndexRecord loadUserMethod = records.stream()
            .filter(r -> r.canonicalIdentity.equals("example.UserService#loadUser(java.lang.Long)"))
            .findFirst()
            .orElseThrow();
        assertEquals(1, loadUserMethod.callsites.size());
        assertEquals("example.UserRepository#findById(java.lang.Long)", loadUserMethod.callsites.get(0).targetCanonicalIdentity);

        // 4. Service callsite verification for custom method
        IndexRecord findUserMethod = records.stream()
            .filter(r -> r.canonicalIdentity.equals("example.UserService#findUser(java.lang.String)"))
            .findFirst()
            .orElseThrow();
        assertEquals(1, findUserMethod.callsites.size());
        assertEquals("example.UserRepository#findByEmail(java.lang.String)", findUserMethod.callsites.get(0).targetCanonicalIdentity);
    }

    @Test
    public void testEntityWithoutTableProducesUnresolvedTableMapping() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();

        File entityFile = new File(tempDir, "Account.java");
        String entityCode = "package example;\n" +
                            "import jakarta.persistence.Entity;\n" +
                            "@Entity(name = \"accounts\")\n" +
                            "public class Account {}\n";

        File repoFile = new File(tempDir, "AccountRepository.java");
        String repoCode = "package example;\n" +
                          "import org.springframework.data.repository.CrudRepository;\n" +
                          "public interface AccountRepository extends CrudRepository<Account, String> {}\n";

        File jpaStub = new File(tempDir, "Entity.java");
        String jpaCode = "package jakarta.persistence;\n" +
                         "public @interface Entity { String name() default \"\"; }\n";
        File springStub = new File(tempDir, "Repository.java");
        String springCode = "package org.springframework.data.repository;\n" +
                            "public interface Repository<T, ID> {}\n";
        File crudStub = new File(tempDir, "CrudRepository.java");
        String crudCode = "package org.springframework.data.repository;\n" +
                          "public interface CrudRepository<T, ID> extends Repository<T, ID> {\n" +
                          "    java.util.Optional<T> findById(ID id);\n" +
                          "}\n";

        Files.write(entityFile.toPath(), entityCode.getBytes());
        Files.write(repoFile.toPath(), repoCode.getBytes());
        Files.write(jpaStub.toPath(), jpaCode.getBytes());
        Files.write(springStub.toPath(), springCode.getBytes());
        Files.write(crudStub.toPath(), crudCode.getBytes());

        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> records = indexer.indexFiles(
            Arrays.asList(entityFile, repoFile, jpaStub, springStub, crudStub),
            tempDir
        );

        IndexRecord findByIdRecord = records.stream()
            .filter(r -> r.canonicalIdentity.equals("example.AccountRepository#findById(java.lang.String)"))
            .findFirst()
            .orElseThrow();
        assertEquals("example.Account", findByIdRecord.entityClass);
        // CRITICAL FAIL-CLOSED CONTRACT: Must NOT infer table name "accounts" from @Entity(name="accounts")
        assertNull(findByIdRecord.tableName);
    }

    @Test
    public void testNonEntityGenericFailsClosed() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();

        File nonEntityFile = new File(tempDir, "NonEntityDto.java");
        String nonEntityCode = "package example;\n" +
                               "public class NonEntityDto {}\n";

        File repoFile = new File(tempDir, "DtoRepository.java");
        String repoCode = "package example;\n" +
                          "import org.springframework.data.repository.CrudRepository;\n" +
                          "public interface DtoRepository extends CrudRepository<NonEntityDto, Long> {}\n";

        File springStub = new File(tempDir, "Repository.java");
        String springCode = "package org.springframework.data.repository;\n" +
                            "public interface Repository<T, ID> {}\n";
        File crudStub = new File(tempDir, "CrudRepository.java");
        String crudCode = "package org.springframework.data.repository;\n" +
                          "public interface CrudRepository<T, ID> extends Repository<T, ID> {\n" +
                          "    java.util.Optional<T> findById(ID id);\n" +
                          "}\n";

        Files.write(nonEntityFile.toPath(), nonEntityCode.getBytes());
        Files.write(repoFile.toPath(), repoCode.getBytes());
        Files.write(springStub.toPath(), springCode.getBytes());
        Files.write(crudStub.toPath(), crudCode.getBytes());

        JavaIndexer indexer = new JavaIndexer();
        List<IndexRecord> records = indexer.indexFiles(
            Arrays.asList(nonEntityFile, repoFile, springStub, crudStub),
            tempDir
        );

        // Since NonEntityDto does NOT have @Entity, no repository CRUD records should be produced for DtoRepository
        boolean hasRepoRecords = records.stream()
            .anyMatch(r -> r.className.equals("example.DtoRepository") && r.entityClass != null);
        assertFalse(hasRepoRecords);
    }

    @Test
    public void testLookalikeAnnotationsAndRepositoryTypesFailClosed() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-lookalike-test").toFile();
        File fakeDir = new File(tempDir, "fake");
        File exampleDir = new File(tempDir, "example");
        Files.createDirectories(fakeDir.toPath());
        Files.createDirectories(exampleDir.toPath());

        File fakeEntity = new File(fakeDir, "Entity.java");
        File fakeTable = new File(fakeDir, "Table.java");
        File fakeRepository = new File(fakeDir, "CrudRepository.java");
        File entityFile = new File(exampleDir, "User.java");
        File repoFile = new File(exampleDir, "UserRepository.java");

        Files.writeString(fakeEntity.toPath(), "package fake; public @interface Entity {}\n");
        Files.writeString(fakeTable.toPath(), "package fake; public @interface Table { String name(); }\n");
        Files.writeString(fakeRepository.toPath(),
            "package fake; public interface CrudRepository<T, ID> { T findById(ID id); }\n");
        Files.writeString(entityFile.toPath(),
            "package example; @fake.Entity @fake.Table(name=\"users\") public class User {}\n");
        Files.writeString(repoFile.toPath(),
            "package example; public interface UserRepository extends fake.CrudRepository<User, Long> {}\n");

        List<IndexRecord> records = new JavaIndexer().indexFiles(
            Arrays.asList(fakeEntity, fakeTable, fakeRepository, entityFile, repoFile), tempDir);

        assertFalse(records.stream().anyMatch(r ->
            r.className.equals("example.UserRepository") && r.entityClass != null));
    }

    @Test
    public void testRawAndUnresolvedRepositoryGenericsFailClosed() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-unresolved-generics-test").toFile();
        File springDir = new File(tempDir, "org/springframework/data/repository");
        File exampleDir = new File(tempDir, "example");
        Files.createDirectories(springDir.toPath());
        Files.createDirectories(exampleDir.toPath());

        File repositoryStub = new File(springDir, "Repository.java");
        File crudStub = new File(springDir, "CrudRepository.java");
        File rawRepo = new File(exampleDir, "RawRepository.java");
        File genericRepo = new File(exampleDir, "GenericRepository.java");
        Files.writeString(repositoryStub.toPath(),
            "package org.springframework.data.repository; public interface Repository<T, ID> {}\n");
        Files.writeString(crudStub.toPath(),
            "package org.springframework.data.repository; public interface CrudRepository<T, ID> extends Repository<T, ID> { T findById(ID id); }\n");
        Files.writeString(rawRepo.toPath(),
            "package example; public interface RawRepository extends org.springframework.data.repository.CrudRepository {}\n");
        Files.writeString(genericRepo.toPath(),
            "package example; public interface GenericRepository<T> extends org.springframework.data.repository.CrudRepository<T, Long> {}\n");

        List<IndexRecord> records = new JavaIndexer().indexFiles(
            Arrays.asList(repositoryStub, crudStub, rawRepo, genericRepo), tempDir);
        assertFalse(records.stream().anyMatch(r ->
            (r.className.equals("example.RawRepository") || r.className.equals("example.GenericRepository"))
                && r.entityClass != null));
    }

    @Test
    public void testTableNameMustBeLiteralAndInheritedSourceIsNotFabricated() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-table-literal-test").toFile();
        File persistenceDir = new File(tempDir, "jakarta/persistence");
        File springDir = new File(tempDir, "org/springframework/data/repository");
        File exampleDir = new File(tempDir, "example");
        Files.createDirectories(persistenceDir.toPath());
        Files.createDirectories(springDir.toPath());
        Files.createDirectories(exampleDir.toPath());

        File entityStub = new File(persistenceDir, "Entity.java");
        File tableStub = new File(persistenceDir, "Table.java");
        File repositoryStub = new File(springDir, "Repository.java");
        File crudStub = new File(springDir, "CrudRepository.java");
        File namesFile = new File(exampleDir, "TableNames.java");
        File entityFile = new File(exampleDir, "User.java");
        File repoFile = new File(exampleDir, "UserRepository.java");

        Files.writeString(entityStub.toPath(),
            "package jakarta.persistence; public @interface Entity {}\n");
        Files.writeString(tableStub.toPath(),
            "package jakarta.persistence; public @interface Table { String name() default \"\"; }\n");
        Files.writeString(repositoryStub.toPath(),
            "package org.springframework.data.repository; public interface Repository<T, ID> {}\n");
        Files.writeString(crudStub.toPath(),
            "package org.springframework.data.repository; public interface CrudRepository<T, ID> extends Repository<T, ID> { java.util.Optional<T> findById(ID id); }\n");
        Files.writeString(namesFile.toPath(),
            "package example; public final class TableNames { public static final String USERS = \"users\"; }\n");
        Files.writeString(entityFile.toPath(),
            "package example; @jakarta.persistence.Entity @jakarta.persistence.Table(name=TableNames.USERS) public class User {}\n");
        Files.writeString(repoFile.toPath(),
            "package example; public interface UserRepository extends org.springframework.data.repository.CrudRepository<User, Long> {}\n");

        List<IndexRecord> records = new JavaIndexer().indexFiles(
            Arrays.asList(entityStub, tableStub, repositoryStub, crudStub, namesFile, entityFile, repoFile), tempDir);
        IndexRecord inherited = records.stream()
            .filter(r -> r.canonicalIdentity.equals("example.UserRepository#findById(java.lang.Long)"))
            .findFirst().orElseThrow();

        assertEquals("example.User", inherited.entityClass);
        assertNull(inherited.tableName);
        assertNull(inherited.relativeFile);
        assertNull(inherited.fileSha256);
        assertEquals(0, inherited.line);
        assertEquals(0, inherited.column);
        assertTrue(inherited.inheritedSynthetic);
    }

    @Test
    public void testIndirectGenericRepositoryUsesOnlyActualInheritedMethods() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-indirect-repo-test").toFile();
        File persistenceDir = new File(tempDir, "jakarta/persistence");
        File springDir = new File(tempDir, "org/springframework/data/repository");
        File exampleDir = new File(tempDir, "example");
        Files.createDirectories(persistenceDir.toPath());
        Files.createDirectories(springDir.toPath());
        Files.createDirectories(exampleDir.toPath());

        File entityStub = new File(persistenceDir, "Entity.java");
        File tableStub = new File(persistenceDir, "Table.java");
        File repositoryStub = new File(springDir, "Repository.java");
        File crudStub = new File(springDir, "CrudRepository.java");
        File entityFile = new File(exampleDir, "User.java");
        File baseRepoFile = new File(exampleDir, "BaseRepository.java");
        File repoFile = new File(exampleDir, "UserRepository.java");
        File serviceFile = new File(exampleDir, "UserService.java");

        Files.writeString(entityStub.toPath(),
            "package jakarta.persistence; public @interface Entity {}\n");
        Files.writeString(tableStub.toPath(),
            "package jakarta.persistence; public @interface Table { String name() default \"\"; }\n");
        Files.writeString(repositoryStub.toPath(),
            "package org.springframework.data.repository; public interface Repository<T, ID> {}\n");
        Files.writeString(crudStub.toPath(),
            "package org.springframework.data.repository; public interface CrudRepository<T, ID> extends Repository<T, ID> { java.util.Optional<T> findById(ID id); <S extends T> S save(S value); }\n");
        Files.writeString(entityFile.toPath(),
            "package example; @jakarta.persistence.Entity @jakarta.persistence.Table(name=\"users\") public class User {}\n");
        Files.writeString(baseRepoFile.toPath(),
            "package example; public interface BaseRepository<T, ID> extends org.springframework.data.repository.CrudRepository<T, ID> {}\n");
        Files.writeString(repoFile.toPath(),
            "package example; public interface UserRepository extends BaseRepository<User, Long> {}\n");
        Files.writeString(serviceFile.toPath(),
            "package example; public class UserService { UserRepository repository; void load(Long id, User user) { repository.findById(id); repository.save(user); } }\n");

        List<IndexRecord> records = new JavaIndexer().indexFiles(
            Arrays.asList(entityStub, tableStub, repositoryStub, crudStub, entityFile, baseRepoFile, repoFile, serviceFile), tempDir);

        IndexRecord service = records.stream()
            .filter(r -> r.canonicalIdentity.equals("example.UserService#load(java.lang.Long,example.User)"))
            .findFirst().orElseThrow();
        assertEquals(2, service.callsites.size());
        assertTrue(service.callsites.stream().allMatch(call -> call.targetCanonicalIdentity.startsWith("example.UserRepository#")));
        assertTrue(service.callsites.stream().allMatch(call -> records.stream().anyMatch(r ->
            r.canonicalIdentity.equals(call.targetCanonicalIdentity) && "example.User".equals(r.entityClass))));
        assertFalse(records.stream().anyMatch(r ->
            r.className.equals("example.UserRepository") && r.methodName.equals("count")));
    }

    @Test
    public void testPersistenceDeterminism() throws Exception {
        File tempDir = Files.createTempDirectory("indexer-test").toFile();

        File entityFile = new File(tempDir, "User.java");
        String entityCode = "package example;\n" +
                            "import jakarta.persistence.Entity;\n" +
                            "import jakarta.persistence.Table;\n" +
                            "@Entity\n" +
                            "@Table(name = \"users\")\n" +
                            "public class User {}\n";

        File repoFile = new File(tempDir, "UserRepository.java");
        String repoCode = "package example;\n" +
                          "import org.springframework.data.repository.CrudRepository;\n" +
                          "public interface UserRepository extends CrudRepository<User, Long> {}\n";

        File jpaStub = new File(tempDir, "Entity.java");
        String jpaCode = "package jakarta.persistence;\n" +
                         "public @interface Entity { String name() default \"\"; }\n";
        File tableStub = new File(tempDir, "Table.java");
        String tableCode = "package jakarta.persistence;\n" +
                           "public @interface Table { String name() default \"\"; String schema() default \"\"; String catalog() default \"\"; }\n";
        File springStub = new File(tempDir, "Repository.java");
        String springCode = "package org.springframework.data.repository;\n" +
                            "public interface Repository<T, ID> {}\n";
        File crudStub = new File(tempDir, "CrudRepository.java");
        String crudCode = "package org.springframework.data.repository;\n" +
                          "public interface CrudRepository<T, ID> extends Repository<T, ID> {\n" +
                          "    java.util.Optional<T> findById(ID id);\n" +
                          "    long count();\n" +
                          "}\n";

        Files.write(entityFile.toPath(), entityCode.getBytes());
        Files.write(repoFile.toPath(), repoCode.getBytes());
        Files.write(jpaStub.toPath(), jpaCode.getBytes());
        Files.write(tableStub.toPath(), tableCode.getBytes());
        Files.write(springStub.toPath(), springCode.getBytes());
        Files.write(crudStub.toPath(), crudCode.getBytes());

        JavaIndexer indexer = new JavaIndexer();
        List<File> files = Arrays.asList(entityFile, repoFile, jpaStub, tableStub, springStub, crudStub);

        List<IndexRecord> run1 = indexer.indexFiles(files, tempDir);
        List<IndexRecord> run2 = indexer.indexFiles(files, tempDir);

        assertEquals(run1.size(), run2.size());
        for (int i = 0; i < run1.size(); i++) {
            IndexRecord r1 = run1.get(i);
            IndexRecord r2 = run2.get(i);
            assertEquals(r1.canonicalIdentity, r2.canonicalIdentity);
            assertEquals(r1.entityClass, r2.entityClass);
            assertEquals(r1.tableName, r2.tableName);
            assertEquals(r1.inheritedFrom, r2.inheritedFrom);
            assertEquals(r1.inheritedSynthetic, r2.inheritedSynthetic);
            assertEquals(r1.methodId, r2.methodId);
        }
    }

    private String sha256(String input) {
        try {
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(input.getBytes(java.nio.charset.StandardCharsets.UTF_8));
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
}
