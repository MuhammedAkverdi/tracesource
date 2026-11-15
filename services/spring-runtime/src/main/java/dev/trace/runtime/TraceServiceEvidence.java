package dev.trace.runtime;

public class TraceServiceEvidence {
    private String eventType;
    private String correlationId;
    private String canonicalServiceIdentity;
    private String serviceEvidenceId;

    public TraceServiceEvidence() {
    }

    public TraceServiceEvidence(
            String eventType,
            String correlationId,
            String canonicalServiceIdentity,
            String serviceEvidenceId) {
        this.eventType = eventType;
        this.correlationId = correlationId;
        this.canonicalServiceIdentity = canonicalServiceIdentity;
        this.serviceEvidenceId = serviceEvidenceId;
    }

    public String getEventType() { return eventType; }
    public void setEventType(String eventType) { this.eventType = eventType; }
    public String getCorrelationId() { return correlationId; }
    public void setCorrelationId(String correlationId) { this.correlationId = correlationId; }
    public String getCanonicalServiceIdentity() { return canonicalServiceIdentity; }
    public void setCanonicalServiceIdentity(String canonicalServiceIdentity) { this.canonicalServiceIdentity = canonicalServiceIdentity; }
    public String getServiceEvidenceId() { return serviceEvidenceId; }
    public void setServiceEvidenceId(String serviceEvidenceId) { this.serviceEvidenceId = serviceEvidenceId; }
}
