package dev.trace.demo;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.ResponseEntity;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "TRACE_ENABLED=true",
    "TRACE_ACCESS_TOKEN=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
})
public class BackendEvidenceSecurityTest {

    @Autowired
    private TestRestTemplate restTemplate;

    @Test
    public void testBackendRequiresToken() {
        ResponseEntity<String> response = restTemplate.getForEntity("/__trace/backend/evidence", String.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        
        HttpHeaders headers = new HttpHeaders();
        headers.set("X-Trace-Token", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
        HttpEntity<String> entity = new HttpEntity<>(null, headers);
        
        ResponseEntity<String> successResponse = restTemplate.exchange("/__trace/backend/evidence", HttpMethod.GET, entity, String.class);
        assertThat(successResponse.getStatusCode()).isEqualTo(HttpStatus.OK);
    }
}
