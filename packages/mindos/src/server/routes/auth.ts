import { handleAuthLogin, handleAuthLogout } from '../handlers/auth.js';
import { defineRoutes } from '../route-table.js';

/** Web password login. Public: the handler checks the password itself. */
export const authRoutes = defineRoutes([
  { id: 'auth.login', method: 'POST', path: '/api/auth', auth: 'public', handler: handleAuthLogin },
  { id: 'auth.logout', method: 'DELETE', path: '/api/auth', auth: 'public', handler: handleAuthLogout },
]);
