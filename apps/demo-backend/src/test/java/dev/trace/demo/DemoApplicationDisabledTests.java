package dev.trace.demo;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = "TRACE_ENABLED=false")
public class DemoApplicationDisabledTests {

    @Autowired
    private TestRestTemplate restTemplate;

    @Autowired
    private dev.trace.runtime.TraceEvidenceStore evidenceStore;

    @Test
    public void testGetUser_success() {
        ResponseEntity<UserResponse> response = restTemplate.getForEntity("/api/users/me", UserResponse.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody().getUsername()).isEqualTo("mhm123");
        assertThat(evidenceStore.getEvidence()).isEmpty();
    }

    @Test
    public void testTraceEndpoint_notExposed() {
        ResponseEntity<String> response = restTemplate.getForEntity("/__trace/backend/evidence", String.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }
}
