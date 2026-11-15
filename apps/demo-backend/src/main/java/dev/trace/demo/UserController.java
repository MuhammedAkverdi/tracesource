package dev.trace.demo;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import dev.trace.demo.service.UserService;

@RestController
@RequestMapping("/api/users")
public class UserController {

    private final UserService userService;

    public UserController(UserService userService) {
        this.userService = userService;
    }

    @GetMapping("/me")
    public UserResponse getCurrentUser() {
        return userService.getCurrentUser();
    }

    @PostMapping("/me")
    public UserResponse updateCurrentUser() {
        return new UserResponse("mhm123", "Demo Kullanıcı");
    }

    @GetMapping("/other")
    public UserResponse getOtherUser() {
        return new UserResponse("other", "Other User");
    }

    @GetMapping("/exception")
    public void getException() {
        userService.testException();
    }
}
