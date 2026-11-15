package dev.trace.demo;

import dev.trace.runtime.TraceEvidence;
import dev.trace.runtime.TraceEvidenceStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {"TRACE_ENABLED=true", "TRACE_ACCESS_TOKEN=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"})
public class DemoApplicationTests {

    @Autowired
    private TestRestTemplate restTemplate;

    @Autowired
    private TraceEvidenceStore evidenceStore;

    @BeforeEach
    public void setup() {
        evidenceStore.clear();
    }

    @Test
    public void testGetUser_success() {
        dev.trace.demo.service.UserService.invocationCount = 0;
        ResponseEntity<UserResponse> response = restTemplate.getForEntity("/api/users/me", UserResponse.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody().getUsername()).isEqualTo("mhm123");
        assertThat(dev.trace.demo.service.UserService.invocationCount).isEqualTo(1);

        List<TraceEvidence> evidence = evidenceStore.getEvidence();
        assertThat(evidence).hasSize(1);
        TraceEvidence ev = evidence.get(0);
        assertThat(ev.getHttpMethod()).isEqualTo("GET");
        assertThat(ev.getPathname()).isEqualTo("/api/users/me");
        assertThat(ev.getCanonicalHandlerIdentity()).isEqualTo("dev.trace.demo.UserController#getCurrentUser()");
        assertThat(ev.getHandlerEvidenceId()).isNotBlank();
        assertThat(ev.getCorrelationId()).isNotBlank();
        
        assertThat(ev.getServiceEvidences()).hasSize(1);
        dev.trace.runtime.TraceServiceEvidence svcEv = ev.getServiceEvidences().get(0);
        assertThat(svcEv.getCanonicalServiceIdentity()).isEqualTo("dev.trace.demo.service.UserService#getCurrentUser()");
        assertThat(svcEv.getCorrelationId()).isEqualTo(ev.getCorrelationId());
        
        assertThat(ev.getRepositoryEvidences()).hasSize(1);
        dev.trace.runtime.TraceRepositoryEvidence repoEv = ev.getRepositoryEvidences().get(0);
        assertThat(repoEv.getCanonicalRepositoryIdentity()).isEqualTo("dev.trace.demo.repository.UserRepository#findById(java.lang.Long)");
        assertThat(repoEv.getCorrelationId()).isEqualTo(ev.getCorrelationId());

        // Assert Context is cleared
        assertThat(dev.trace.runtime.TraceContextHolder.getCorrelationId()).isNull();
    }

    @Test
    public void testPostUser_doesNotMapToGet() {
        ResponseEntity<UserResponse> response = restTemplate.postForEntity("/api/users/me", null, UserResponse.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        
        List<TraceEvidence> evidence = evidenceStore.getEvidence();
        assertThat(evidence).hasSize(1);
        TraceEvidence ev = evidence.get(0);
        assertThat(ev.getHttpMethod()).isEqualTo("POST");
        assertThat(ev.getCanonicalHandlerIdentity()).isEqualTo("dev.trace.demo.UserController#updateCurrentUser()");
    }

    @Test
    public void testGetOtherUser_doesNotMapToMe() {
        ResponseEntity<UserResponse> response = restTemplate.getForEntity("/api/users/other", UserResponse.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        
        List<TraceEvidence> evidence = evidenceStore.getEvidence();
        assertThat(evidence).hasSize(1);
        TraceEvidence ev = evidence.get(0);
        assertThat(ev.getHttpMethod()).isEqualTo("GET");
        assertThat(ev.getCanonicalHandlerIdentity()).isEqualTo("dev.trace.demo.UserController#getOtherUser()");
    }

    @Test
    public void testTraceEndpoint_exposed() {
        org.springframework.http.HttpHeaders headers = new org.springframework.http.HttpHeaders();
        headers.set("X-Trace-Token", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
        org.springframework.http.HttpEntity<Void> entity = new org.springframework.http.HttpEntity<>(headers);
        
        ResponseEntity<dev.trace.runtime.TraceController.EvidenceResponse> response = restTemplate.exchange(
            "/__trace/backend/evidence",
            HttpMethod.GET,
            entity,
            new ParameterizedTypeReference<dev.trace.runtime.TraceController.EvidenceResponse>() {}
        );
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        
        // Test missing token
        ResponseEntity<String> failResponse = restTemplate.exchange(
            "/__trace/backend/evidence",
            HttpMethod.GET,
            null,
            String.class
        );
        assertThat(failResponse.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }
    
    @Test
    public void testException_preserved() {
        ResponseEntity<String> response = restTemplate.getForEntity("/api/users/exception", String.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
        
        List<TraceEvidence> allEvidence = evidenceStore.getEvidence();
        TraceEvidence ev = allEvidence.stream().filter(e -> "/api/users/exception".equals(e.getPathname())).findFirst().orElseThrow();
        assertThat(ev.getHttpMethod()).isEqualTo("GET");
        
        assertThat(ev.getServiceEvidences()).hasSize(1);
        dev.trace.runtime.TraceServiceEvidence svcEv = ev.getServiceEvidences().get(0);
        assertThat(svcEv.getCanonicalServiceIdentity()).isEqualTo("dev.trace.demo.service.UserService#testException()");
        
        // Assert context cleared
        assertThat(dev.trace.runtime.TraceContextHolder.getCorrelationId()).isNull();
    }
}




