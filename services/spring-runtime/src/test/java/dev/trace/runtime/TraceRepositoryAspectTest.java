package dev.trace.runtime;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import example.AuditRepository;
import example.GenericUserRepository;
import example.UnresolvedMethodRepository;
import example.UserEntity;
import example.UserRepository;
import jakarta.persistence.EntityManager;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.lang.reflect.TypeVariable;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import org.aopalliance.intercept.MethodInterceptor;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.reflect.MethodSignature;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.aop.ProxyMethodInvocation;
import org.springframework.aop.aspectj.MethodInvocationProceedingJoinPoint;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.EnableAspectJAutoProxy;
import org.springframework.context.annotation.Import;
import org.springframework.data.jpa.repository.support.JpaEntityInformation;
import org.springframework.data.jpa.repository.support.JpaRepositoryImplementation;
import org.springframework.data.jpa.repository.support.SimpleJpaRepository;
import org.springframework.data.repository.CrudRepository;
import org.springframework.data.repository.core.EntityInformation;
import org.springframework.data.repository.core.RepositoryInformation;
import org.springframework.data.repository.core.RepositoryMetadata;
import org.springframework.data.repository.core.support.RepositoryFactorySupport;
import org.springframework.test.context.support.TestPropertySourceUtils;

class TraceRepositoryAspectTest {
    private static final String CORRELATION_ID = "trace-013b-correlation";
    private static final String PRIVACY_SENTINEL = "TRACE_013B_PRIVATE_VALUE_7f3c9a";

    private TraceEvidenceStore evidenceStore;

    @BeforeEach
    void setUp() {
        evidenceStore = new TraceEvidenceStore();
    }

    @AfterEach
    void tearDown() {
        TraceContextHolder.clear();
    }

    @Test
    void realSpringDataProxyResolvesInheritedCrudIdentity() {
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);
        UserEntity entity = new UserEntity(PRIVACY_SENTINEL);
        JpaProxyFixture fixture = new JpaProxyFixture(new TraceRepositoryAspect(evidenceStore, true), entity);

        Optional<UserEntity> result = fixture.repository.findById(42L);

        assertThat(result).containsSame(entity);
        assertSupportedJpaInvocation(fixture.observation);
        assertThat(fixture.observation.signatureMethod.getDeclaringClass()).isEqualTo(CrudRepository.class);
        assertThat(fixture.observation.signatureMethod.getGenericParameterTypes()[0].getTypeName()).isEqualTo("ID");
        assertThat(fixture.observation.proxyInterfaces).contains(UserRepository.class);
        assertThat(fixture.observation.repositoryMetadataInterface).isEqualTo(UserRepository.class);
        assertThat(fixture.observation.proceedCalls.get()).isEqualTo(1);

        TraceRepositoryEvidence repositoryEvidence = onlyRepositoryEvidence();
        assertThat(repositoryEvidence.getCanonicalRepositoryIdentity())
            .isEqualTo("example.UserRepository#findById(java.lang.Long)");
        assertThat(repositoryEvidence.getEventType()).isEqualTo("REPOSITORY_EXECUTION");
        assertThat(repositoryEvidence.getCorrelationId()).isEqualTo(CORRELATION_ID);
        assertThat(repositoryEvidence.getRepositoryEvidenceId())
            .isEqualTo("bbcfe41c45f507e5a9b68af003f21e4d64422e61634321ca0ea23f4a139c8005");
    }

    @Test
    void inheritedSaveResolvesOnlyThroughRepositoryGenericBinding() throws Throwable {
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);
        UserEntity entity = new UserEntity(PRIVACY_SENTINEL);
        Object jpaTarget = supportedJpaTarget(entity);
        Invocation invocation = invocationFor(
            repositoryProxy(UserRepository.class),
            jpaTarget,
            CrudRepository.class.getMethod("save", Object.class),
            entity
        );

        Object result = new TraceRepositoryAspect(evidenceStore, true)
            .traceRepositoryMethod(invocation.joinPoint);

        assertThat(result).isSameAs(entity);
        assertSupportedJpaTarget(jpaTarget);
        assertThat(onlyRepositoryEvidence().getCanonicalRepositoryIdentity())
            .isEqualTo("example.UserRepository#save(example.UserEntity)");
        verify(invocation.joinPoint, times(1)).proceed();
        verify(invocation.joinPoint, never()).getArgs();
    }

    @Test
    void explicitConsumerMethodPreservesReturnAndCapturesNoData() throws Exception {
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);
        UserEntity sentinel = new UserEntity(PRIVACY_SENTINEL);
        JpaProxyFixture fixture = new JpaProxyFixture(new TraceRepositoryAspect(evidenceStore, true), sentinel);

        UserEntity result = fixture.repository.explicitEcho(sentinel);

        assertThat(result).isSameAs(sentinel);
        assertSupportedJpaInvocation(fixture.observation);
        assertThat(fixture.observation.signatureMethod.getDeclaringClass()).isEqualTo(UserRepository.class);
        assertThat(fixture.observation.proceedCalls.get()).isEqualTo(1);
        TraceRepositoryEvidence repositoryEvidence = onlyRepositoryEvidence();
        assertThat(repositoryEvidence.getCanonicalRepositoryIdentity())
            .isEqualTo("example.UserRepository#explicitEcho(example.UserEntity)");
        assertThat(repositoryEvidence.getRepositoryEvidenceId())
            .isEqualTo("e14e6fa4e4bbac94ce58f00308a42171fb2e662b6274654afaeb77577ae4ebe3");
        String serializedEvidence = new ObjectMapper().writeValueAsString(evidenceStore.getEvidence());
        assertThat(serializedEvidence).doesNotContain(PRIVACY_SENTINEL);
    }

    @Test
    void productionConfigurationAndPointcutAdviseRepositoryBean() {
        try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext()) {
            TestPropertySourceUtils.addInlinedPropertiesToEnvironment(context, "TRACE_ENABLED=true");
            context.register(ProductionRepositoryContext.class);
            context.refresh();
            TraceEvidenceStore contextStore = context.getBean(TraceEvidenceStore.class);
            contextStore.addEvidence(new TraceEvidence(
                "GET", "/static-test-path", "example.Controller#handler()", "handler-evidence-id", CORRELATION_ID
            ));
            TraceContextHolder.setCorrelationId(CORRELATION_ID);

            Optional<UserEntity> result = context.getBean(UserRepository.class).findById(42L);

            assertThat(result).isPresent();
            assertThat(context.getBeansOfType(TraceRepositoryAspect.class)).hasSize(1);
            assertThat(contextStore.getEvidence().get(0).getRepositoryEvidences())
                .singleElement()
                .extracting(TraceRepositoryEvidence::getCanonicalRepositoryIdentity)
                .isEqualTo("example.UserRepository#findById(java.lang.Long)");
        }
    }

    @Test
    void realGenericNonJpaSpringDataProxyFailsAtJpaTargetGate() {
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);
        UserEntity entity = new UserEntity(PRIVACY_SENTINEL);
        Observation observation = new Observation();
        GenericUserRepository repository = genericRepositoryProxy(
            new TraceRepositoryAspect(evidenceStore, true), entity, observation);

        Optional<UserEntity> result = repository.findById(42L);

        assertThat(result).containsSame(entity);
        assertThat(observation.repositoryMetadataInterface).isEqualTo(GenericUserRepository.class);
        assertThat(observation.proxyClass).matches(Proxy::isProxyClass);
        assertThat(observation.targetClass).isNotNull();
        assertThat(JpaRepositoryImplementation.class.isAssignableFrom(observation.targetClass)).isFalse();
        assertThat(observation.proceedCalls.get()).isEqualTo(1);
        assertThat(evidenceStore.getEvidence().get(0).getRepositoryEvidences()).isEmpty();
    }

    @Test
    void disabledTracingRecordsNothingForOtherwiseValidJpaInvocation() {
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);
        JpaProxyFixture fixture = new JpaProxyFixture(
            new TraceRepositoryAspect(evidenceStore, false), new UserEntity(PRIVACY_SENTINEL));

        Optional<UserEntity> result = fixture.repository.findById(42L);

        assertThat(result).isPresent();
        assertSupportedJpaInvocation(fixture.observation);
        assertThat(fixture.observation.proceedCalls.get()).isEqualTo(1);
        assertThat(evidenceStore.getEvidence().get(0).getRepositoryEvidences()).isEmpty();
    }

    @Test
    void missingCorrelationRecordsNothingForOtherwiseValidJpaInvocation() {
        addParent(CORRELATION_ID);
        JpaProxyFixture fixture = new JpaProxyFixture(
            new TraceRepositoryAspect(evidenceStore, true), new UserEntity(PRIVACY_SENTINEL));

        Optional<UserEntity> result = fixture.repository.findById(42L);

        assertThat(result).isPresent();
        assertSupportedJpaInvocation(fixture.observation);
        assertThat(fixture.observation.proceedCalls.get()).isEqualTo(1);
        assertThat(evidenceStore.getEvidence().get(0).getRepositoryEvidences()).isEmpty();
    }

    @Test
    void missingParentReachesParentCardinalityGateAndRecordsNothing() {
        ObservingEvidenceStore observingStore = new ObservingEvidenceStore();
        evidenceStore = observingStore;
        TraceContextHolder.setCorrelationId(CORRELATION_ID);
        JpaProxyFixture fixture = new JpaProxyFixture(
            new TraceRepositoryAspect(evidenceStore, true), new UserEntity(PRIVACY_SENTINEL));

        Optional<UserEntity> result = fixture.repository.findById(42L);

        assertThat(result).isPresent();
        assertSupportedJpaInvocation(fixture.observation);
        assertThat(fixture.observation.proceedCalls.get()).isEqualTo(1);
        assertThat(evidenceStore.getEvidence()).isEmpty();
        assertThat(observingStore.addRepositoryCalls.get()).isEqualTo(1);
    }

    @Test
    void duplicateParentReachesParentCardinalityGateAndRecordsNothing() {
        ObservingEvidenceStore observingStore = new ObservingEvidenceStore();
        evidenceStore = observingStore;
        addParent(CORRELATION_ID);
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);
        JpaProxyFixture fixture = new JpaProxyFixture(
            new TraceRepositoryAspect(evidenceStore, true), new UserEntity(PRIVACY_SENTINEL));

        Optional<UserEntity> result = fixture.repository.findById(42L);

        assertThat(result).isPresent();
        assertSupportedJpaInvocation(fixture.observation);
        assertThat(fixture.observation.proceedCalls.get()).isEqualTo(1);
        assertThat(evidenceStore.getEvidence())
            .allSatisfy(parent -> assertThat(parent.getRepositoryEvidences()).isEmpty());
        assertThat(observingStore.addRepositoryCalls.get()).isEqualTo(1);
    }

    @Test
    void ambiguousConsumerInterfacesPassJpaGateThenFailClosed() throws Throwable {
        ObservingEvidenceStore observingStore = new ObservingEvidenceStore();
        evidenceStore = observingStore;
        Object ambiguousProxy = Proxy.newProxyInstance(
            getClass().getClassLoader(),
            new Class<?>[] { UserRepository.class, AuditRepository.class },
            (proxy, method, arguments) -> null
        );
        Object jpaTarget = supportedJpaTarget(new UserEntity(PRIVACY_SENTINEL));
        Method method = CrudRepository.class.getMethod("findById", Object.class);
        Invocation invocation = invocationFor(ambiguousProxy, jpaTarget, method, "return-value");
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);

        Object result = new TraceRepositoryAspect(evidenceStore, true)
            .traceRepositoryMethod(invocation.joinPoint);

        assertThat(result).isEqualTo("return-value");
        assertSupportedJpaTarget(jpaTarget);
        assertThat(ambiguousProxy.getClass().getInterfaces())
            .containsExactly(UserRepository.class, AuditRepository.class);
        assertThat(method.getDeclaringClass()).isEqualTo(CrudRepository.class);
        assertThat(evidenceStore.getEvidence().get(0).getRepositoryEvidences()).isEmpty();
        assertThat(observingStore.addRepositoryCalls.get()).isZero();
        verify(invocation.joinPoint, times(1)).proceed();
        verify(invocation.joinPoint, never()).getArgs();
    }

    @Test
    void unresolvedMethodTypePassesJpaAndConsumerGatesThenFailsClosed() throws Throwable {
        ObservingEvidenceStore observingStore = new ObservingEvidenceStore();
        evidenceStore = observingStore;
        Object repositoryProxy = repositoryProxy(UnresolvedMethodRepository.class);
        Object jpaTarget = supportedJpaTarget(new UserEntity(PRIVACY_SENTINEL));
        Method method = UnresolvedMethodRepository.class.getMethod("unresolved", Object.class);
        Invocation invocation = invocationFor(repositoryProxy, jpaTarget, method, "return-value");
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);

        Object result = new TraceRepositoryAspect(evidenceStore, true)
            .traceRepositoryMethod(invocation.joinPoint);

        assertThat(result).isEqualTo("return-value");
        assertSupportedJpaTarget(jpaTarget);
        assertThat(repositoryProxy.getClass().getInterfaces())
            .containsExactly(UnresolvedMethodRepository.class);
        assertThat(method.getGenericParameterTypes()[0]).isInstanceOf(TypeVariable.class);
        assertThat(evidenceStore.getEvidence().get(0).getRepositoryEvidences()).isEmpty();
        assertThat(observingStore.addRepositoryCalls.get()).isZero();
        verify(invocation.joinPoint, times(1)).proceed();
        verify(invocation.joinPoint, never()).getArgs();
    }

    @Test
    void lookalikeInterfacePassesJpaGateThenFailsClosed() throws Throwable {
        ObservingEvidenceStore observingStore = new ObservingEvidenceStore();
        evidenceStore = observingStore;
        Object lookalike = Proxy.newProxyInstance(
            getClass().getClassLoader(),
            new Class<?>[] { LookalikeRepository.class },
            (proxy, method, arguments) -> null
        );
        Object jpaTarget = supportedJpaTarget(new UserEntity(PRIVACY_SENTINEL));
        Invocation invocation = invocationFor(
            lookalike, jpaTarget, LookalikeRepository.class.getMethod("findById", Long.class), "return-value");
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);

        new TraceRepositoryAspect(evidenceStore, true).traceRepositoryMethod(invocation.joinPoint);

        assertSupportedJpaTarget(jpaTarget);
        assertThat(evidenceStore.getEvidence().get(0).getRepositoryEvidences()).isEmpty();
        assertThat(observingStore.addRepositoryCalls.get()).isZero();
        verify(invocation.joinPoint, times(1)).proceed();
        verify(invocation.joinPoint, never()).getArgs();
    }

    @Test
    void applicationExceptionPassesThroughWithoutInspection() throws Throwable {
        IllegalStateException applicationFailure = new IllegalStateException("application-only-message");
        ProceedingJoinPoint joinPoint = mock(ProceedingJoinPoint.class);
        MethodSignature signature = mock(MethodSignature.class);
        Object jpaTarget = supportedJpaTarget(new UserEntity(PRIVACY_SENTINEL));
        when(joinPoint.getThis()).thenReturn(repositoryProxy(UserRepository.class));
        when(joinPoint.getTarget()).thenReturn(jpaTarget);
        when(joinPoint.getSignature()).thenReturn(signature);
        when(signature.getMethod()).thenReturn(CrudRepository.class.getMethod("findById", Object.class));
        when(joinPoint.proceed()).thenThrow(applicationFailure);
        when(joinPoint.getArgs()).thenThrow(new AssertionError("getArgs must never be accessed"));
        addParent(CORRELATION_ID);
        TraceContextHolder.setCorrelationId(CORRELATION_ID);

        assertThatThrownBy(() -> new TraceRepositoryAspect(evidenceStore, true).traceRepositoryMethod(joinPoint))
            .isSameAs(applicationFailure);

        assertSupportedJpaTarget(jpaTarget);
        assertThat(evidenceStore.getEvidence().get(0).getRepositoryEvidences()).hasSize(1);
        verify(joinPoint, times(1)).proceed();
        verify(joinPoint, never()).getArgs();
        String serializedEvidence = new ObjectMapper().writeValueAsString(evidenceStore.getEvidence());
        assertThat(serializedEvidence)
            .doesNotContain("application-only-message")
            .doesNotContain(PRIVACY_SENTINEL);
    }

    private TraceRepositoryEvidence onlyRepositoryEvidence() {
        assertThat(evidenceStore.getEvidence()).hasSize(1);
        assertThat(evidenceStore.getEvidence().get(0).getRepositoryEvidences()).hasSize(1);
        return evidenceStore.getEvidence().get(0).getRepositoryEvidences().get(0);
    }

    private void addParent(String correlationId) {
        evidenceStore.addEvidence(new TraceEvidence(
            "GET", "/static-test-path", "example.Controller#handler()", "handler-evidence-id", correlationId
        ));
    }

    private Invocation invocationFor(
            Object repositoryProxy, Object repositoryTarget, Method method, Object returnValue) throws Throwable {
        ProceedingJoinPoint joinPoint = mock(ProceedingJoinPoint.class);
        MethodSignature signature = mock(MethodSignature.class);
        when(joinPoint.getThis()).thenReturn(repositoryProxy);
        when(joinPoint.getTarget()).thenReturn(repositoryTarget);
        when(joinPoint.getSignature()).thenReturn(signature);
        when(signature.getMethod()).thenReturn(method);
        when(joinPoint.proceed()).thenReturn(returnValue);
        when(joinPoint.getArgs()).thenThrow(new AssertionError("getArgs must never be accessed"));
        return new Invocation(joinPoint);
    }

    private Object repositoryProxy(Class<?> repositoryInterface) {
        return Proxy.newProxyInstance(
            getClass().getClassLoader(),
            new Class<?>[] { repositoryInterface },
            (proxy, method, arguments) -> null
        );
    }

    private void assertSupportedJpaInvocation(Observation observation) {
        assertThat(observation.proxyClass).matches(Proxy::isProxyClass);
        assertThat(observation.targetClass).isEqualTo(SimpleJpaRepository.class);
        assertThat(JpaRepositoryImplementation.class.isAssignableFrom(observation.targetClass)).isTrue();
    }

    private void assertSupportedJpaTarget(Object target) {
        assertThat(target).isInstanceOf(SimpleJpaRepository.class);
        assertThat(target).isInstanceOf(JpaRepositoryImplementation.class);
    }

    private static GenericUserRepository genericRepositoryProxy(
            TraceRepositoryAspect aspect,
            UserEntity findByIdResult,
            Observation observation) {
        GenericUserRepository target = (GenericUserRepository) Proxy.newProxyInstance(
            TraceRepositoryAspectTest.class.getClassLoader(),
            new Class<?>[] { GenericUserRepository.class },
            (proxy, method, arguments) -> method.getName().equals("findById")
                ? Optional.of(findByIdResult)
                : JpaProxyFixture.defaultValue(method.getReturnType())
        );
        EntityInformation<UserEntity, Long> entityInformation = entityInformation();
        TestRepositoryFactory factory = new TestRepositoryFactory(
            target, entityInformation, target.getClass());
        addTraceAdvice(factory, aspect, observation);
        return factory.getRepository(GenericUserRepository.class);
    }

    private static void addTraceAdvice(
            TestRepositoryFactory factory,
            TraceRepositoryAspect aspect,
            Observation observation) {
        factory.addRepositoryProxyPostProcessor((proxyFactory, repositoryInformation) -> {
            observation.repositoryMetadataInterface = repositoryInformation.getRepositoryInterface();
            proxyFactory.addAdvice((MethodInterceptor) invocation -> {
                ProxyMethodInvocation proxyInvocation = (ProxyMethodInvocation) invocation;
                ProceedingJoinPoint realJoinPoint = new MethodInvocationProceedingJoinPoint(proxyInvocation);
                observation.proxyClass = realJoinPoint.getThis().getClass();
                observation.targetClass = realJoinPoint.getTarget().getClass();
                observation.signatureMethod = ((MethodSignature) realJoinPoint.getSignature()).getMethod();
                observation.proxyInterfaces = new LinkedHashSet<>(
                    Arrays.asList(observation.proxyClass.getInterfaces())
                );
                return aspect.traceRepositoryMethod(privacyGuard(realJoinPoint, observation.proceedCalls));
            });
        });
    }

    @SuppressWarnings("unchecked")
    private static JpaEntityInformation<UserEntity, Long> entityInformation() {
        return (JpaEntityInformation<UserEntity, Long>) Proxy.newProxyInstance(
            TraceRepositoryAspectTest.class.getClassLoader(),
            new Class<?>[] { JpaEntityInformation.class },
            (proxy, method, arguments) -> method.getName().equals("getJavaType")
                ? UserEntity.class
                : JpaProxyFixture.defaultValue(method.getReturnType())
        );
    }

    private static EntityManager entityManager(UserEntity findByIdResult) {
        Object providerDelegate = new Object();
        return (EntityManager) Proxy.newProxyInstance(
            TraceRepositoryAspectTest.class.getClassLoader(),
            new Class<?>[] { EntityManager.class },
            (proxy, method, arguments) -> {
                if (method.getName().equals("getDelegate")) return providerDelegate;
                if (method.getName().equals("find") && arguments != null && arguments.length == 2) {
                    return findByIdResult;
                }
                return JpaProxyFixture.defaultValue(method.getReturnType());
            }
        );
    }

    private static SimpleJpaRepository<UserEntity, Long> supportedJpaTarget(UserEntity findByIdResult) {
        return new SimpleJpaRepository<>(entityInformation(), entityManager(findByIdResult));
    }

    private static UserRepository jpaRepositoryProxy(UserEntity findByIdResult) {
        JpaEntityInformation<UserEntity, Long> entityInformation = entityInformation();
        SimpleJpaRepository<UserEntity, Long> target = new SimpleJpaRepository<>(
            entityInformation, entityManager(findByIdResult));
        return new TestRepositoryFactory(target, entityInformation, SimpleJpaRepository.class)
            .getRepository(UserRepository.class);
    }

    private static ProceedingJoinPoint privacyGuard(
            ProceedingJoinPoint delegate,
            AtomicInteger proceedCalls) {
        return (ProceedingJoinPoint) Proxy.newProxyInstance(
            TraceRepositoryAspectTest.class.getClassLoader(),
            new Class<?>[] { ProceedingJoinPoint.class },
            (proxy, method, arguments) -> {
                if (method.getName().equals("getArgs")) {
                    throw new AssertionError("Production repository instrumentation called getArgs().");
                }
                if (method.getName().equals("proceed")) {
                    proceedCalls.incrementAndGet();
                }
                try {
                    return method.invoke(delegate, arguments);
                } catch (InvocationTargetException error) {
                    throw error.getCause();
                }
            }
        );
    }

    private interface LookalikeRepository {
        Object findById(Long id);
    }

    private record Invocation(ProceedingJoinPoint joinPoint) {
    }

    private static final class Observation {
        private Class<?> proxyClass;
        private Class<?> targetClass;
        private Method signatureMethod;
        private Set<Class<?>> proxyInterfaces = Set.of();
        private Class<?> repositoryMetadataInterface;
        private final AtomicInteger proceedCalls = new AtomicInteger();
    }

    private static final class ObservingEvidenceStore extends TraceEvidenceStore {
        private final AtomicInteger addRepositoryCalls = new AtomicInteger();

        @Override
        public synchronized boolean addRepositoryEvidence(
                String correlationId, TraceRepositoryEvidence repositoryEvidence) {
            addRepositoryCalls.incrementAndGet();
            return super.addRepositoryEvidence(correlationId, repositoryEvidence);
        }
    }

    private static final class JpaProxyFixture {
        private final Observation observation = new Observation();
        private final UserRepository repository;

        private JpaProxyFixture(TraceRepositoryAspect aspect, UserEntity findByIdResult) {
            repository = jpaRepositoryProxyWithAdvice(aspect, findByIdResult, observation);
        }

        private static Object defaultValue(Class<?> type) {
            if (!type.isPrimitive()) return null;
            if (type == boolean.class) return false;
            if (type == char.class) return '\0';
            if (type == byte.class) return (byte) 0;
            if (type == short.class) return (short) 0;
            if (type == int.class) return 0;
            if (type == long.class) return 0L;
            if (type == float.class) return 0.0f;
            if (type == double.class) return 0.0d;
            return null;
        }
    }

    private static final class TestRepositoryFactory extends RepositoryFactorySupport {
        private final Object target;
        private final EntityInformation<?, ?> entityInformation;
        private final Class<?> repositoryBaseClass;

        private TestRepositoryFactory(
                Object target,
                EntityInformation<?, ?> entityInformation,
                Class<?> repositoryBaseClass) {
            this.target = target;
            this.entityInformation = entityInformation;
            this.repositoryBaseClass = repositoryBaseClass;
        }

        @Override
        @SuppressWarnings("unchecked")
        public <T, ID> EntityInformation<T, ID> getEntityInformation(Class<T> domainClass) {
            return (EntityInformation<T, ID>) entityInformation;
        }

        @Override
        protected Object getTargetRepository(RepositoryInformation information) {
            return target;
        }

        @Override
        protected Class<?> getRepositoryBaseClass(RepositoryMetadata metadata) {
            return repositoryBaseClass;
        }
    }

    private static UserRepository jpaRepositoryProxyWithAdvice(
            TraceRepositoryAspect aspect,
            UserEntity findByIdResult,
            Observation observation) {
        JpaEntityInformation<UserEntity, Long> entityInformation = entityInformation();
        SimpleJpaRepository<UserEntity, Long> target = new SimpleJpaRepository<>(
            entityInformation, entityManager(findByIdResult));
        TestRepositoryFactory factory = new TestRepositoryFactory(
            target, entityInformation, SimpleJpaRepository.class);
        addTraceAdvice(factory, aspect, observation);
        return factory.getRepository(UserRepository.class);
    }

    @Configuration(proxyBeanMethods = false)
    @EnableAspectJAutoProxy
    @Import(TraceRepositoryConfiguration.class)
    static class ProductionRepositoryContext {
        @Bean
        TraceEvidenceStore traceEvidenceStore() {
            return new TraceEvidenceStore();
        }

        @Bean
        UserRepository userRepository() {
            return jpaRepositoryProxy(new UserEntity(PRIVACY_SENTINEL));
        }
    }
}
