package dev.trace.demo.entity;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

@Entity
@Table(name = "users")
public class UserEntity {

    @Id
    private Long id;
    private String username;
    private String name;

    public UserEntity() {}

    public UserEntity(Long id, String username, String name) {
        this.id = id;
        this.username = username;
        this.name = name;
    }

    public Long getId() { return id; }
    public String getUsername() { return username; }
    public String getName() { return name; }
}