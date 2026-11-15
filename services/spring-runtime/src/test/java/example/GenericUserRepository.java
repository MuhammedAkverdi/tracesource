package example;

import org.springframework.data.repository.CrudRepository;

public interface GenericUserRepository extends CrudRepository<UserEntity, Long> {
}
