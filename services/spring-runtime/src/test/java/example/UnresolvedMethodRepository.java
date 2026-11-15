package example;

import org.springframework.data.jpa.repository.JpaRepository;

public interface UnresolvedMethodRepository extends JpaRepository<UserEntity, Long> {
    <T> T unresolved(T value);
}
