package dev.trace.demo.service;

import dev.trace.demo.UserResponse;
import org.springframework.stereotype.Service;

@Service
public class FakeUserService {

    public UserResponse getCurrentUser() {
        return new UserResponse("fake123", "Fake User");
    }
}
