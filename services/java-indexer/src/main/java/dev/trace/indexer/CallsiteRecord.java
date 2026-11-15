package dev.trace.indexer;

public class CallsiteRecord {
    public String targetCanonicalIdentity;
    public long line;
    public long column;
    public String callsiteId;

    public CallsiteRecord() {}
}
