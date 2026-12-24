/**
 * Fixed-window, per-key request limiter held in memory.
 *
 * Limitation: state lives in one server instance. On Vercel each warm function instance keeps
 * its own counters and a cold start resets them, so the effective limit is "per IP per
 * instance". That is enough to stop a single client from draining the football-data.org
 * quota (10 req/min) through a warm instance; a shared store (e.g. Upstash Redis or Vercel
 * Firewall rate limiting) is needed for a hard global limit.
 */

export interface RateLimitResult {
	limited: boolean;
	/** Seconds until the caller's window resets. */
	retryAfter: number;
}

export interface RateLimiterOptions {
	limit: number;
	windowMs: number;
	/** Cap on tracked keys, so a flood of distinct IPs can't grow memory without bound. */
	maxKeys?: number;
}

export function createRateLimiter({ limit, windowMs, maxKeys = 10_000 }: RateLimiterOptions) {
	const windows = new Map<string, { start: number; count: number }>();

	function prune(now: number) {
		for (const [key, w] of windows) {
			if (now - w.start >= windowMs) windows.delete(key);
		}
		// Still full of live windows: drop the oldest (Map keeps insertion order).
		while (windows.size >= maxKeys) {
			const oldest = windows.keys().next().value;
			if (oldest === undefined) break;
			windows.delete(oldest);
		}
	}

	return function check(key: string, now = Date.now()): RateLimitResult {
		let w = windows.get(key);
		if (!w || now - w.start >= windowMs) {
			if (w) windows.delete(key);
			else if (windows.size >= maxKeys) prune(now);
			w = { start: now, count: 0 };
			windows.set(key, w);
		}
		w.count += 1;
		const retryAfter = Math.max(1, Math.ceil((w.start + windowMs - now) / 1000));
		return { limited: w.count > limit, retryAfter };
	};
}
