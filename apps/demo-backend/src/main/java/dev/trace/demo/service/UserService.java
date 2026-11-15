package dev.trace.demo.service;

import dev.trace.demo.UserResponse;
import dev.trace.demo.repository.UserRepository;
import org.springframework.stereotype.Service;

@Service
public class UserService {

    public static int invocationCount = 0;
    private final UserRepository userRepository;

    public UserService(UserRepository userRepository) {
        this.userRepository = userRepository;
    }
    
    public UserResponse getCurrentUser() {
        invocationCount++;
        userRepository.findById(1L);
        return new UserResponse("mhm123", "Demo Kullanıcı");
    }
    
    public UserResponse getCurrentUser(String tenant) {
        return new UserResponse("tenant-" + tenant, "Tenant User");
    }
    
    public void testException() {
        throw new RuntimeException("Test Exception");
    }
}
