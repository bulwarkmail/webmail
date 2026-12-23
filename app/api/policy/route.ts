/**
 * GET /api/policy - what GET /api/admin/policy answers, outside the admin API.
 *
 * Users need the policy, and an instance may keep /api/admin to its management
 * network at the reverse proxy. The page asks here when it gets no policy there
 * (stores/policy-store.ts). Who gets what is decided by the same handler.
 */
export { GET } from '@/app/api/admin/policy/route';
