import { json } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { building } from '$app/env';
import { createRateLimiter } from '#lib/server/rate-limit.ts';

/**
 * Per-IP limit on the football-data proxy endpoints. Generous for a person clicking through
 * the dashboard, tight enough that one client can't drain the upstream free-tier quota.
 * In-memory and per instance: see src/lib/server/rate-limit.ts for the limitation.
 */
const API_LIMIT_PER_MINUTE = 30;
const checkApiRate = createRateLimiter({ limit: API_LIMIT_PER_MINUTE, windowMs: 60_000 });

export const handle: Handle = async ({ event, resolve }) => {
	if (!building && event.url.pathname.startsWith('/api/')) {
		let ip: string;
		try {
			ip = event.getClientAddress();
		} catch {
			ip = 'unknown';
		}
		const { limited, retryAfter } = checkApiRate(ip);
		if (limited) {
			return json(
				{ error: 'Too many requests. Try again in a minute.' },
				{ status: 429, headers: { 'Retry-After': String(retryAfter) } }
			);
		}
	}
	return resolve(event);
};
