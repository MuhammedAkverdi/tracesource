package dev.trace.indexer;

public class IndexRecord {
    public String packageName;
    public String className;
    public String methodName;
    public String parameterTypes;
    public String canonicalIdentity;
    public String relativeFile;
    public long line;
    public long column;
    public String fileSha256;
    public String methodId;
    // Verified Maven module identity (TRACE-017A). Null for legacy direct API callers.
    public String moduleId;
    public java.util.List<CallsiteRecord> callsites = new java.util.ArrayList<>();

    // Persistence metadata (TRACE-013A)
    public String entityClass;
    public String tableName;
    public String tableSchema;
    public String tableCatalog;
    public String inheritedFrom;
    public boolean inheritedSynthetic;

    public IndexRecord() {}
}
