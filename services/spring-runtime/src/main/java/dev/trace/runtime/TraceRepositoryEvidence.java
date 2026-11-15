package dev.trace.runtime;

public class TraceRepositoryEvidence {
    private String eventType;
    private String correlationId;
    private String canonicalRepositoryIdentity;
    private String repositoryEvidenceId;

    public TraceRepositoryEvidence() {
    }

    public TraceRepositoryEvidence(
            String eventType,
            String correlationId,
            String canonicalRepositoryIdentity,
            String repositoryEvidenceId) {
        this.eventType = eventType;
        this.correlationId = correlationId;
        this.canonicalRepositoryIdentity = canonicalRepositoryIdentity;
        this.repositoryEvidenceId = repositoryEvidenceId;
    }

    public String getEventType() { return eventType; }
    public void setEventType(String eventType) { this.eventType = eventType; }
    public String getCorrelationId() { return correlationId; }
    public void setCorrelationId(String correlationId) { this.correlationId = correlationId; }
    public String getCanonicalRepositoryIdentity() { return canonicalRepositoryIdentity; }
    public void setCanonicalRepositoryIdentity(String canonicalRepositoryIdentity) { this.canonicalRepositoryIdentity = canonicalRepositoryIdentity; }
    public String getRepositoryEvidenceId() { return repositoryEvidenceId; }
    public void setRepositoryEvidenceId(String repositoryEvidenceId) { this.repositoryEvidenceId = repositoryEvidenceId; }
}
