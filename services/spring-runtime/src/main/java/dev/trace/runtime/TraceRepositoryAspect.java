package dev.trace.runtime;

import java.lang.reflect.GenericArrayType;
import java.lang.reflect.Method;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Type;
import java.lang.reflect.TypeVariable;
import java.lang.reflect.WildcardType;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Queue;
import java.util.Set;
import java.util.StringJoiner;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.Around;
import org.aspectj.lang.annotation.Aspect;
import org.aspectj.lang.reflect.MethodSignature;
import org.springframework.aop.framework.AopProxyUtils;

@Aspect
public class TraceRepositoryAspect {
    private static final Set<String> SUPPORTED_BASE_INTERFACES = Set.of(
        "org.springframework.data.repository.Repository",
        "org.springframework.data.repository.CrudRepository",
        "org.springframework.data.repository.ListCrudRepository",
        "org.springframework.data.jpa.repository.JpaRepository"
    );
    private static final String SUPPORTED_JPA_IMPLEMENTATION =
        "org.springframework.data.jpa.repository.support.JpaRepositoryImplementation";

    private final TraceEvidenceStore evidenceStore;
    private final boolean traceEnabled;

    public TraceRepositoryAspect(TraceEvidenceStore evidenceStore, boolean traceEnabled) {
        this.evidenceStore = evidenceStore;
        this.traceEnabled = traceEnabled;
    }

    @Around("this(org.springframework.data.repository.Repository)")
    public Object traceRepositoryMethod(ProceedingJoinPoint joinPoint) throws Throwable {
        if (traceEnabled) {
            String correlationId = TraceContextHolder.getCorrelationId();
            if (correlationId != null) {
                try {
                    recordEvidence(joinPoint, correlationId);
                } catch (RuntimeException ignored) {
                    // Instrumentation uncertainty must not alter application behavior or emit evidence.
                }
            }
        }
        return joinPoint.proceed();
    }

    private void recordEvidence(ProceedingJoinPoint joinPoint, String correlationId) {
        if (!(joinPoint.getSignature() instanceof MethodSignature signature)) return;
        Object repositoryProxy = joinPoint.getThis();
        if (repositoryProxy == null) return;
        Object repositoryTarget = joinPoint.getTarget();
        if (!isSupportedJpaTarget(repositoryTarget)) return;

        Method method = signature.getMethod();
        Optional<Class<?>> consumer = resolveUniqueConsumerRepository(
            repositoryProxy.getClass(), method.getDeclaringClass());
        if (consumer.isEmpty()) return;

        Optional<String> identity = buildCanonicalIdentity(consumer.get(), method);
        if (identity.isEmpty()) return;

        String canonicalIdentity = identity.get();
        evidenceStore.addRepositoryEvidence(correlationId, new TraceRepositoryEvidence(
            "REPOSITORY_EXECUTION",
            correlationId,
            canonicalIdentity,
            sha256(canonicalIdentity)
        ));
    }

    private boolean isSupportedJpaTarget(Object target) {
        if (target == null) return false;
        Class<?> targetClass = AopProxyUtils.ultimateTargetClass(target);
        Queue<Class<?>> pending = new ArrayDeque<>();
        Set<Class<?>> visited = new HashSet<>();
        pending.add(targetClass);
        while (!pending.isEmpty()) {
            Class<?> current = pending.remove();
            if (!visited.add(current)) continue;
            if (SUPPORTED_JPA_IMPLEMENTATION.equals(current.getName())) return true;
            for (Class<?> implemented : current.getInterfaces()) pending.add(implemented);
            Class<?> superclass = current.getSuperclass();
            if (superclass != null) pending.add(superclass);
        }
        return false;
    }

    private Optional<Class<?>> resolveUniqueConsumerRepository(Class<?> targetClass, Class<?> signatureClass) {
        Set<Class<?>> repositoryInterfaces = new LinkedHashSet<>();
        collectInterfaces(targetClass, repositoryInterfaces);
        if (signatureClass.isInterface()) repositoryInterfaces.add(signatureClass);
        repositoryInterfaces.removeIf(candidate ->
            SUPPORTED_BASE_INTERFACES.contains(candidate.getName()) || !isSupportedRepository(candidate));

        List<Class<?>> leaves = new ArrayList<>();
        for (Class<?> candidate : repositoryInterfaces) {
            boolean parentOfAnotherCandidate = repositoryInterfaces.stream()
                .anyMatch(other -> candidate != other && candidate.isAssignableFrom(other));
            if (!parentOfAnotherCandidate) leaves.add(candidate);
        }
        return leaves.size() == 1 ? Optional.of(leaves.get(0)) : Optional.empty();
    }

    private void collectInterfaces(Class<?> type, Set<Class<?>> interfaces) {
        Queue<Class<?>> pending = new ArrayDeque<>();
        pending.add(type);
        while (!pending.isEmpty()) {
            Class<?> current = pending.remove();
            for (Class<?> implemented : current.getInterfaces()) {
                if (interfaces.add(implemented)) pending.add(implemented);
            }
            Class<?> superclass = current.getSuperclass();
            if (superclass != null && superclass != Object.class) pending.add(superclass);
        }
    }

    private boolean isSupportedRepository(Class<?> candidate) {
        if (!candidate.isInterface()) return false;
        Queue<Class<?>> pending = new ArrayDeque<>();
        Set<Class<?>> visited = new HashSet<>();
        pending.add(candidate);
        while (!pending.isEmpty()) {
            Class<?> current = pending.remove();
            if (!visited.add(current)) continue;
            if (SUPPORTED_BASE_INTERFACES.contains(current.getName())) return true;
            for (Class<?> parent : current.getInterfaces()) pending.add(parent);
        }
        return false;
    }

    private Optional<String> buildCanonicalIdentity(Class<?> consumerRepository, Method method) {
        if (!method.getDeclaringClass().isAssignableFrom(consumerRepository)) return Optional.empty();
        Optional<Map<TypeVariable<?>, Type>> bindings = bindingsAt(
            consumerRepository, method.getDeclaringClass(), Map.of(), new HashSet<>());
        if (bindings.isEmpty()) return Optional.empty();

        StringJoiner parameters = new StringJoiner(",", "(", ")");
        for (Type parameterType : method.getGenericParameterTypes()) {
            Optional<Class<?>> resolved = eraseResolved(parameterType, bindings.get(), new HashSet<>());
            if (resolved.isEmpty()) return Optional.empty();
            parameters.add(resolved.get().getName());
        }
        return Optional.of(consumerRepository.getName() + "#" + method.getName() + parameters);
    }

    private Optional<Map<TypeVariable<?>, Type>> bindingsAt(
            Class<?> current,
            Class<?> target,
            Map<TypeVariable<?>, Type> bindings,
            Set<Class<?>> path) {
        if (current == target) return Optional.of(bindings);
        if (!path.add(current)) return Optional.empty();
        try {
            for (Type parentType : current.getGenericInterfaces()) {
                Class<?> parent = rawClass(parentType);
                if (parent == null || !target.isAssignableFrom(parent)) continue;
                Map<TypeVariable<?>, Type> parentBindings = new HashMap<>();
                if (parentType instanceof ParameterizedType parameterized) {
                    TypeVariable<?>[] variables = parent.getTypeParameters();
                    Type[] actualTypes = parameterized.getActualTypeArguments();
                    for (int index = 0; index < variables.length; index++) {
                        parentBindings.put(variables[index], substitute(actualTypes[index], bindings));
                    }
                }
                Optional<Map<TypeVariable<?>, Type>> result = bindingsAt(
                    parent, target, parentBindings, path);
                if (result.isPresent()) return result;
            }
            return Optional.empty();
        } finally {
            path.remove(current);
        }
    }

    private Class<?> rawClass(Type type) {
        if (type instanceof Class<?> classType) return classType;
        if (type instanceof ParameterizedType parameterized && parameterized.getRawType() instanceof Class<?> raw) return raw;
        return null;
    }

    private Type substitute(Type type, Map<TypeVariable<?>, Type> bindings) {
        Type current = type;
        Set<Type> visited = new HashSet<>();
        while (current instanceof TypeVariable<?> variable && bindings.containsKey(variable) && visited.add(current)) {
            current = bindings.get(variable);
        }
        return current;
    }

    private Optional<Class<?>> eraseResolved(
            Type type,
            Map<TypeVariable<?>, Type> bindings,
            Set<Type> visited) {
        Type resolved = substitute(type, bindings);
        if (!visited.add(resolved)) return Optional.empty();
        if (resolved instanceof Class<?> classType) return Optional.of(classType);
        if (resolved instanceof ParameterizedType parameterized) {
            return parameterized.getRawType() instanceof Class<?> raw ? Optional.of(raw) : Optional.empty();
        }
        if (resolved instanceof TypeVariable<?> variable) {
            if (!(variable.getGenericDeclaration() instanceof Method)) return Optional.empty();
            Type[] bounds = variable.getBounds();
            if (bounds.length != 1 || !(bounds[0] instanceof TypeVariable<?> repositoryVariable)
                    || !bindings.containsKey(repositoryVariable)) return Optional.empty();
            return eraseResolved(repositoryVariable, bindings, visited);
        }
        if (resolved instanceof WildcardType wildcard) {
            Type[] upperBounds = wildcard.getUpperBounds();
            return upperBounds.length == 1 ? eraseResolved(upperBounds[0], bindings, visited) : Optional.empty();
        }
        if (resolved instanceof GenericArrayType arrayType) {
            Optional<Class<?>> component = eraseResolved(arrayType.getGenericComponentType(), bindings, visited);
            return component.map(typeClass -> java.lang.reflect.Array.newInstance(typeClass, 0).getClass());
        }
        return Optional.empty();
    }

    private String sha256(String input) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder();
            for (byte value : hash) result.append(String.format("%02x", value));
            return result.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException("SHA-256 is unavailable.", error);
        }
    }
}
