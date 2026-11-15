import { useState, useEffect } from 'react';
import { getCurrentUser, type User } from '../api/getCurrentUser';

export type { User } from '../api/getCurrentUser';

export function useCurrentUser(): User | null {
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    getCurrentUser()
      .then(setUser)
      .catch(err => console.error('Error fetching user:', err));
  }, []);

  return user;
}
