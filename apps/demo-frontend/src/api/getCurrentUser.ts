export interface User {
  username: string;
  displayName: string;
}

export async function getCurrentUser(): Promise<User> {
  const response = await fetch('/api/users/me', {
    method: 'GET'
  });
  return response.json();
}
