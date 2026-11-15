import { useCurrentUser } from '../hooks/useCurrentUser';

/**
 * Demo user profile component.
 * Uses fake/demo data only — no real customer information.
 */
export function UserProfile() {
  const user = useCurrentUser();

  if (!user) return <section>Loading...</section>;

  return (
    <section>
      <dl>
        <dt>Kullanıcı adı</dt>
        <dd>{user.username}</dd>
        <dt>Ad</dt>
        <dd>{user.displayName}</dd>
      </dl>
    </section>
  );
}
