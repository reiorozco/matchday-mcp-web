<script lang="ts">
	import { onMount } from 'svelte';

	type Props = { createdAt: number };
	let { createdAt }: Props = $props();

	// `now === 0` sentinel means "not mounted yet" — renders empty text so
	// server (which never sees a real turn anyway) and initial hydration
	// stay in sync. Actual value fills in on mount.
	let now = $state(0);
	let tickTimer: ReturnType<typeof setInterval> | null = null;

	function pad(n: number): string {
		return n.toString().padStart(2, '0');
	}

	function formatAbsolute(ts: number): string {
		const d = new Date(ts);
		return (
			`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
			`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
		);
	}

	function formatRelative(ts: number, ref: number): string {
		const diff = Math.max(0, Math.floor((ref - ts) / 1000));
		if (diff < 5) return 'just now';
		if (diff < 60) return `${diff}s ago`;
		const min = Math.floor(diff / 60);
		if (min < 60) return `${min}m ago`;
		// 1h+ old → absolute local HH:mm (relative gets vague, absolute reads better)
		const d = new Date(ts);
		return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
	}

	const iso = $derived(new Date(createdAt).toISOString());
	const absolute = $derived(formatAbsolute(createdAt));
	const display = $derived(now === 0 ? '' : formatRelative(createdAt, now));

	onMount(() => {
		now = Date.now();
		// 30s tick — cheap, catches "just now" → "1m ago" transitions without
		// jittery per-second updates. Older-than-1h stays static (HH:mm).
		tickTimer = setInterval(() => {
			now = Date.now();
		}, 30_000);
		return () => {
			if (tickTimer) clearInterval(tickTimer);
		};
	});
</script>

<time datetime={iso} title={absolute} class="font-mono text-[10px] text-muted">
	{display}
</time>
