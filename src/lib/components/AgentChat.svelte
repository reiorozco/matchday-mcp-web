<script lang="ts">
	import { onMount } from 'svelte';
	import { PUBLIC_AGENT_URL } from '$app/env/public';
	import MarkdownContent from './MarkdownContent.svelte';
	import Timestamp from './Timestamp.svelte';

	const DEFAULT_AGENT_URL = 'https://matchday-agent.fly.dev';
	const AGENT_URL = (PUBLIC_AGENT_URL || DEFAULT_AGENT_URL).replace(/\/+$/, '');
	const SESSION_KEY = 'matchday-session';
	const WAKE_DELAY_MS = 5000;

	// Availability. The Fly machine scales to zero, so a cold start legitimately takes ~20 s;
	// a broken deploy, though, hangs ~45 s before a 503. Each health probe gives up after
	// HEALTH_TIMEOUT_MS, and the check keeps probing for at most HEALTH_BUDGET_MS (enough for
	// a cold start) before declaring the agent unavailable.
	const HEALTH_TIMEOUT_MS = 5000;
	const HEALTH_BUDGET_MS = 20000;
	const HEALTH_RETRY_GAP_MS = 1000;
	// Time allowed for /chat/stream to answer with headers once the agent looked healthy.
	const RESPONSE_TIMEOUT_MS = 30000;
	const UNAVAILABLE_MESSAGE =
		'The assistant is temporarily unavailable. Please try again in a few minutes.';

	// Defensive session-rotation config. Backend fix at matchday-agent@9f379de
	// (Fly image v8) auto-repairs orphan tool_calls, so this path should be cold.
	// Kept as belt-and-suspenders in case the repair itself fails.
	const CHAT_HISTORY_ROTATE_THRESHOLD = 2;
	const RESET_NOTICE_TEXT =
		'Conversation reset after repeated errors. Starting a fresh session.';
	const NOTICE_DISMISS_MS = 8000;
	const RETRY_DELAY_MS = 100;

	type SamplePrompt = { text: string; lang: 'en' | 'es' };

	const SAMPLE_PROMPTS: SamplePrompt[] = [
		{ text: 'How is Real Madrid arriving to el Clásico against Barcelona?', lang: 'en' },
		{ text: 'Which of the top 5 European leagues is most contested right now?', lang: 'en' },
		{ text: 'Compare Real Madrid vs Barcelona this season', lang: 'en' },
		{
			text: "What's coming up for Manchester City in their next Premier League match?",
			lang: 'en'
		},
		{ text: 'LaLiga weekend summary', lang: 'en' },
		{ text: 'Compará Real Madrid vs Barcelona — try it in Spanish', lang: 'es' }
	];

	type ToolCall = {
		id: string;
		tool: string;
		input: unknown;
		ok?: boolean;
		summary?: string;
	};

	type Turn = {
		id: string;
		role: 'user' | 'agent';
		text: string;
		toolCalls: ToolCall[];
		status: 'streaming' | 'done' | 'error';
		createdAt: number;
		error?: { code: string; message: string };
	};

	let sessionId = $state<string>('');
	let input = $state('');
	let turns = $state<Turn[]>([]);
	let streaming = $state(false);
	let wakingUp = $state(false);
	type AgentStatus = 'checking' | 'online' | 'offline';
	let agentStatus = $state<AgentStatus>('checking');
	let healthCheck: Promise<boolean> | null = null;
	let recheckRunning = $state(false);
	let wakeTimer: ReturnType<typeof setTimeout> | null = null;
	let feedEl: HTMLDivElement | undefined;
	let composerEl: HTMLTextAreaElement | undefined;

	// Copy-to-clipboard feedback state. Only one bubble shows "Copied" at a
	// time — clicking a different one resets. Auto-clears after 1.5s.
	let copiedTurnId = $state<string | null>(null);
	let copyTimer: ReturnType<typeof setTimeout> | null = null;

	// Defensive session rotation. Tracks CONSECUTIVE INVALID_CHAT_HISTORY errors
	// across sends. Any successful frame (token / tool_call / tool_result / final)
	// zeros the counter — one bit of forward progress means the backend recovered.
	// At threshold N, we assume the checkpoint is unrecoverable and swap in a
	// fresh session UUID rather than looping the user through more error banners.
	let invalidHistoryCount = $state(0);
	let resetNotice = $state<string | null>(null);
	let noticeTimer: ReturnType<typeof setTimeout> | null = null;
	// Non-reactive signal: the finally block sets this before firing the auto-
	// retry so the retried send() knows NOT to clear the notice it just set.
	let pendingAutoRetry = false;

	const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	async function probeHealth(): Promise<boolean> {
		try {
			const res = await fetch(`${AGENT_URL}/health`, {
				cache: 'no-store',
				signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
			});
			return res.ok;
		} catch {
			return false; // timeout, network failure or CORS rejection
		}
	}

	/**
	 * Probe /health until it answers or `budgetMs` runs out (one probe when 0). Concurrent
	 * callers share the in-flight check. Resolves to whether the agent is reachable.
	 */
	function checkAgent(budgetMs = HEALTH_BUDGET_MS): Promise<boolean> {
		if (healthCheck) return healthCheck;
		agentStatus = 'checking';
		healthCheck = (async () => {
			const deadline = Date.now() + budgetMs;
			while (true) {
				if (await probeHealth()) {
					agentStatus = 'online';
					return true;
				}
				if (Date.now() + HEALTH_RETRY_GAP_MS >= deadline) break;
				await sleep(HEALTH_RETRY_GAP_MS);
			}
			agentStatus = 'offline';
			return false;
		})().finally(() => {
			healthCheck = null;
		});
		return healthCheck;
	}

	async function recheckAgent() {
		recheckRunning = true;
		try {
			await checkAgent();
		} finally {
			recheckRunning = false;
		}
	}

	function isInvalidChatHistory(code: string, message: string): boolean {
		// LangChain surfaces orphan-tool_calls failures under a few shapes depending
		// on the provider: LangGraph's own INVALID_CHAT_HISTORY, Groq/OpenAI's
		// tool_use_failed, and the raw "AIMessages with 'tool_calls' that do not
		// have a corresponding ToolMessage" text. All share the substring
		// "tool_calls" paired with either "tool_use" or "invalid_chat_history".
		// Matching on that pair avoids false positives from unrelated errors that
		// happen to mention tool_calls (e.g. rate limits with tool-call context).
		const haystack = `${code} ${message}`.toLowerCase();
		return (
			haystack.includes('tool_calls') &&
			(haystack.includes('tool_use') || haystack.includes('invalid_chat_history'))
		);
	}

	function rotateSession(reason: string) {
		const fresh = crypto.randomUUID().toLowerCase();
		localStorage.setItem(SESSION_KEY, fresh);
		sessionId = fresh;
		turns = [];
		invalidHistoryCount = 0;
		resetNotice = reason;
		if (noticeTimer) clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => {
			resetNotice = null;
		}, NOTICE_DISMISS_MS);
	}

	function copy(turnId: string) {
		// Grab plain text from the RENDERED bubble (not the markdown source) —
		// what the user visually sees is what they expect on paste. innerText
		// respects block-level newlines; textContent is a graceful fallback.
		const container = document.querySelector<HTMLElement>(`[data-turn-id="${turnId}"]`);
		const plainText = (container?.innerText ?? container?.textContent ?? '').trim();
		if (!plainText) return;

		const flash = () => {
			copiedTurnId = turnId;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => {
				copiedTurnId = null;
			}, 1500);
		};

		if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
			navigator.clipboard.writeText(plainText).then(flash).catch(() => {
				// Secure-context requirement not met — try the legacy path.
				legacyCopy(plainText, flash);
			});
		} else {
			legacyCopy(plainText, flash);
		}
	}

	function legacyCopy(text: string, flash: () => void) {
		try {
			const ta = document.createElement('textarea');
			ta.value = text;
			ta.style.position = 'fixed';
			ta.style.top = '-1000px';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.focus();
			ta.select();
			document.execCommand('copy');
			document.body.removeChild(ta);
			flash();
		} catch {
			// Silent — no way to copy in this environment.
		}
	}

	const lastCompletedTurn = $derived(
		turns
			.filter((t) => t.role === 'agent' && (t.status === 'done' || t.status === 'error'))
			.at(-1)
	);

	function scrollFeed() {
		requestAnimationFrame(() => {
			if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;
		});
	}

	function clearWakeTimer() {
		if (wakeTimer) {
			clearTimeout(wakeTimer);
			wakeTimer = null;
		}
		wakingUp = false;
	}

	function formatInput(raw: unknown): string {
		if (!raw || typeof raw !== 'object') return '';
		const parts = Object.entries(raw as Record<string, unknown>).map(
			([k, v]) => `${k}=${JSON.stringify(v)}`
		);
		const joined = parts.join(' ');
		return joined.length > 72 ? joined.slice(0, 69) + '…' : joined;
	}

	function newConversation() {
		if (streaming) return;
		const fresh = crypto.randomUUID().toLowerCase();
		localStorage.setItem(SESSION_KEY, fresh);
		sessionId = fresh;
		turns = [];
		input = '';
		// User-driven fresh start supersedes any defensive rotation notice.
		invalidHistoryCount = 0;
		if (noticeTimer) clearTimeout(noticeTimer);
		resetNotice = null;
		composerEl?.focus();
	}

	async function send(prompt: string) {
		const text = prompt.trim();
		if (!text || streaming || !sessionId) return;

		// Fresh submission — the prior reset notice (if any) has served its
		// purpose. Let it dismiss immediately so the new stream isn't crowded.
		// EXCEPTION: if this send() IS the auto-retry that rotateSession just
		// scheduled, keep the notice visible — it's the explanation the user
		// needs for why the conversation looks brand-new.
		if (resetNotice && !pendingAutoRetry) {
			if (noticeTimer) clearTimeout(noticeTimer);
			resetNotice = null;
		}
		pendingAutoRetry = false;

		// Local to this invocation: set to true when the error branch decides
		// the counter has crossed the rotation threshold. The finally block
		// reads it to fire the rotate + auto-retry AFTER the current stream
		// has drained (avoids racing the reader loop).
		let shouldAutoRotate = false;

		const now = Date.now();
		const userTurn: Turn = {
			id: crypto.randomUUID(),
			role: 'user',
			text,
			toolCalls: [],
			status: 'done',
			createdAt: now
		};
		const agentTurn: Turn = {
			id: crypto.randomUUID(),
			role: 'agent',
			text: '',
			toolCalls: [],
			status: 'streaming',
			createdAt: now
		};
		turns = [...turns, userTurn, agentTurn];
		input = '';
		streaming = true;
		scrollFeed();

		wakeTimer = setTimeout(() => {
			wakingUp = true;
		}, WAKE_DELAY_MS);

		function patchAgent(mutate: (t: Turn) => void) {
			turns = turns.map((t) => {
				if (t.id !== agentTurn.id) return t;
				const next = { ...t, toolCalls: [...t.toolCalls] };
				mutate(next);
				return next;
			});
		}

		function markUnavailable() {
			agentStatus = 'offline';
			patchAgent((t) => {
				t.status = 'error';
				t.error = { code: 'AgentUnavailable', message: UNAVAILABLE_MESSAGE };
			});
		}

		// Response deadline: aborts only while waiting for headers; cleared once they arrive
		// so a long, healthy stream is never cut off.
		const controller = new AbortController();
		let responseTimer: ReturnType<typeof setTimeout> | null = null;

		try {
			// Known (or suspected) down: re-check before streaming. Already offline means the
			// user is explicitly retrying, so one quick probe; otherwise allow a cold start.
			if (agentStatus !== 'online') {
				const reachable = await checkAgent(agentStatus === 'offline' ? 0 : HEALTH_BUDGET_MS);
				if (!reachable) {
					markUnavailable();
					return;
				}
			}

			responseTimer = setTimeout(() => controller.abort(), RESPONSE_TIMEOUT_MS);
			const res = await fetch(`${AGENT_URL}/chat/stream`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'X-Session-Id': sessionId
				},
				body: JSON.stringify({ message: text }),
				signal: controller.signal
			});
			clearTimeout(responseTimer);
			responseTimer = null;

			if (res.status === 502 || res.status === 503 || res.status === 504) {
				markUnavailable();
				return;
			}

			if (!res.ok || !res.body) {
				const detail = await res.text().catch(() => '');
				const message =
					res.status === 429
						? 'Rate limit reached (20 requests per minute). Wait a moment and retry.'
						: detail || `Request failed (HTTP ${res.status}).`;
				patchAgent((t) => {
					t.status = 'error';
					t.error = { code: `HTTP_${res.status}`, message };
				});
				return;
			}

			const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
			let buffer = '';

			while (true) {
				const { value, done } = await reader.read();
				if (done) break;
				clearWakeTimer();
				buffer += value;

				// SSE frames are separated by a blank line. sse-starlette (agent-side)
				// emits CRLF (`\r\n\r\n`); other servers may emit LF (`\n\n`) or mixed.
				// Split defensively so we accept every spec-conformant variant.
				const frames = buffer.split(/\r?\n\r?\n/);
				buffer = frames.pop() ?? '';

				for (const frame of frames) {
					const eventLine = frame.match(/^event: (\w+)/m)?.[1];
					const dataLine = frame.match(/^data: (.*)$/m)?.[1];
					if (!eventLine || !dataLine) continue;

					let data: any;
					try {
						data = JSON.parse(dataLine);
					} catch {
						continue;
					}

					// Any forward progress zeros the chat-history counter — the
					// backend clearly recovered, so a later error should start counting
					// from 1 again, not stack onto a prior stream's failures.
					if (
						eventLine === 'token' ||
						eventLine === 'tool_call' ||
						eventLine === 'tool_result' ||
						eventLine === 'final'
					) {
						invalidHistoryCount = 0;
					}

					if (eventLine === 'token') {
						patchAgent((t) => {
							t.text += data.text;
						});
					} else if (eventLine === 'tool_call') {
						patchAgent((t) => {
							t.toolCalls.push({
								id: data.id,
								tool: data.tool,
								input: data.input
							});
						});
					} else if (eventLine === 'tool_result') {
						patchAgent((t) => {
							t.toolCalls = t.toolCalls.map((c) =>
								c.id === data.id ? { ...c, ok: data.ok, summary: data.summary } : c
							);
						});
					} else if (eventLine === 'final') {
						patchAgent((t) => {
							t.text = data.message;
							t.status = 'done';
						});
					} else if (eventLine === 'error') {
						const errCode = data.code ?? 'AgentError';
						const errMessage = data.message ?? 'The agent returned an error.';

						if (isInvalidChatHistory(errCode, errMessage)) {
							invalidHistoryCount += 1;
							if (invalidHistoryCount >= CHAT_HISTORY_ROTATE_THRESHOLD) {
								// Skip the error patch entirely — the failed bubble stays in
								// its "Thinking…" state briefly, then rotateSession clears
								// the whole conversation before the user has time to parse
								// a scary error banner. Feels like a clean reset.
								shouldAutoRotate = true;
							} else {
								patchAgent((t) => {
									t.status = 'error';
									t.error = { code: errCode, message: errMessage };
								});
							}
						} else {
							// Unrelated error kind — treat as a fresh problem, reset the
							// chat-history counter so it can't cross the threshold by
							// accident later.
							invalidHistoryCount = 0;
							patchAgent((t) => {
								t.status = 'error';
								t.error = { code: errCode, message: errMessage };
							});
						}
					}
					scrollFeed();
				}
			}

			// Stream closed without a final event — mark done if still streaming.
			// Skip when auto-rotating: we're about to wipe the whole conversation,
			// so promoting the failed bubble to a fake "done" would just flash.
			if (!shouldAutoRotate) {
				patchAgent((t) => {
					if (t.status === 'streaming') t.status = 'done';
				});
			}
		} catch (err) {
			// Network-layer failure is unrelated to orphan tool_calls — reset
			// the chat-history counter so a fresh problem doesn't consume the
			// budget for the defensive rotation.
			invalidHistoryCount = 0;
			if (controller.signal.aborted) {
				markUnavailable();
				return;
			}
			const message =
				err instanceof Error ? err.message : 'Connection lost. Check your network and retry.';
			patchAgent((t) => {
				t.status = 'error';
				t.error = { code: 'NetworkError', message };
			});
		} finally {
			if (responseTimer) clearTimeout(responseTimer);
			clearWakeTimer();
			streaming = false;
			scrollFeed();

			if (shouldAutoRotate) {
				// rotateSession clears turns + shows the notice + zeros the counter.
				// Small delay lets Svelte flush the empty-state render before the
				// retry pushes the first user/agent turn back in — smoother visual.
				rotateSession(RESET_NOTICE_TEXT);
				pendingAutoRetry = true;
				setTimeout(() => send(text), RETRY_DELAY_MS);
			}
		}
	}

	function handleSubmit(e: Event) {
		e.preventDefault();
		send(input);
	}

	function onComposerKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			send(input);
		}
	}

	function retryLast() {
		const lastUser = [...turns].reverse().find((t) => t.role === 'user');
		if (lastUser) {
			// Drop the failed agent turn so we don't stack error bubbles.
			turns = turns.slice(0, -1);
			send(lastUser.text);
		}
	}

	onMount(() => {
		const stored = localStorage.getItem(SESSION_KEY);
		if (stored) {
			sessionId = stored;
		} else {
			const fresh = crypto.randomUUID();
			localStorage.setItem(SESSION_KEY, fresh);
			sessionId = fresh;
		}
		// Health check doubles as the warm-ping: it wakes the Fly machine so the
		// cold start (~20s) is mostly paid before the user submits, and tells us
		// early when the agent is down.
		void checkAgent();
		// Focus composer immediately — power users can start typing on land.
		composerEl?.focus();
	});
</script>

<div class="flex flex-col overflow-hidden rounded-2xl border border-border bg-bg">
	{#if (agentStatus === 'offline' || recheckRunning) && !streaming}
		<div
			class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-loss/30 bg-loss/5 px-5 py-3 text-sm text-loss"
			role="status"
			aria-live="polite"
			data-testid="agent-unavailable"
		>
			<span class="h-2 w-2 shrink-0 rounded-full bg-loss" aria-hidden="true"></span>
			<span class="min-w-0 flex-1 leading-relaxed">
				{UNAVAILABLE_MESSAGE} The
				<a href="/" class="font-semibold underline underline-offset-2">live dashboard</a> still
				works.
			</span>
			<button
				type="button"
				onclick={recheckAgent}
				disabled={recheckRunning}
				class="rounded-lg border border-loss/40 px-3 py-1 text-xs font-semibold transition-colors hover:bg-loss/10 disabled:opacity-60"
			>
				{recheckRunning ? 'Checking…' : 'Check again'}
			</button>
		</div>
	{/if}
	{#if resetNotice}
		<div
			class="flex items-start gap-2 border-b border-primary/25 bg-primary-soft px-5 py-2 text-xs text-primary-strong"
			role="status"
			aria-live="polite"
			data-testid="reset-notice"
		>
			<span class="mt-0.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden="true"></span>
			<span class="leading-relaxed">{resetNotice}</span>
		</div>
	{/if}
	<div
		bind:this={feedEl}
		class="feed max-h-[65dvh] min-h-[420px] overflow-y-auto px-5 py-6"
	>
		{#if turns.length === 0}
			<div class="flex h-full flex-col items-center justify-center gap-6 py-8 text-center">
				<div class="max-w-md">
					<h3 class="font-display text-2xl">Talk to the agent.</h3>
					<p class="mt-2 text-sm leading-relaxed text-muted">
						It plans, calls MCP tools + Wikipedia RAG, and streams the answer back. English by
						default; mirrors the language you write in. Try one of these:
					</p>
				</div>
				<div class="grid w-full max-w-xl gap-2 sm:grid-cols-2">
					{#each SAMPLE_PROMPTS as p (p.text)}
						<button
							type="button"
							onclick={() => send(p.text)}
							class="group flex items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3 text-left text-sm leading-snug text-ink transition-colors hover:border-primary/40 hover:bg-primary-soft focus-visible:border-primary/60"
						>
							<span class="min-w-0">{p.text}</span>
							<span class="flex shrink-0 items-center gap-2">
								{#if p.lang === 'es'}
									<span
										class="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary-strong"
										aria-label="Spanish sample">ES</span
									>
								{/if}
								<span
									class="text-primary-strong opacity-0 transition-opacity group-hover:opacity-100"
									aria-hidden="true">→</span
								>
							</span>
						</button>
					{/each}
				</div>
			</div>
		{:else}
			<ol class="space-y-6">
				{#each turns as turn (turn.id)}
					{#if turn.role === 'user'}
						<li class="flex justify-end">
							<div class="flex max-w-[85%] flex-col items-end">
								<div
									class="rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm leading-relaxed text-white"
								>
									{turn.text}
								</div>
								<div class="mt-1 pr-1">
									<Timestamp createdAt={turn.createdAt} />
								</div>
							</div>
						</li>
					{:else}
						<li class="group/agent flex justify-start">
							<div class="w-full max-w-[92%] space-y-3">
								{#if turn.toolCalls.length > 0}
									<ul class="flex flex-wrap gap-1.5" aria-label="Tool calls">
										{#each turn.toolCalls as call (call.id)}
											<li
												class="inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary-soft px-2.5 py-1 font-mono text-[11px]"
												title={call.summary}
											>
												<span
													class="inline-block h-1.5 w-1.5 rounded-full {call.ok === true
														? 'bg-win'
														: call.ok === false
															? 'bg-loss'
															: 'animate-pulse bg-primary'}"
													aria-hidden="true"
												></span>
												<span class="font-semibold text-primary-strong">{call.tool}</span>
												{#if call.input && Object.keys(call.input as object).length > 0}
													<span class="text-muted">{formatInput(call.input)}</span>
												{/if}
												<span class="sr-only">
													{call.ok === true
														? 'completed'
														: call.ok === false
															? 'failed'
															: 'running'}
												</span>
											</li>
										{/each}
									</ul>
								{/if}

								{#if turn.status === 'error' && turn.error}
									<div
										class="rounded-xl border border-loss/30 bg-loss/5 px-4 py-3 text-sm text-loss"
									>
										<p class="font-semibold">
											<span class="font-mono text-xs uppercase tracking-wide">{turn.error.code}</span>
										</p>
										<p class="mt-1 leading-relaxed">{turn.error.message}</p>
										<button
											type="button"
											onclick={retryLast}
											disabled={streaming}
											class="mt-2 rounded-lg border border-loss/40 px-3 py-1 text-xs font-semibold text-loss transition-colors hover:bg-loss/10 disabled:opacity-50"
										>
											Retry
										</button>
									</div>
								{:else if turn.text}
									<div
										data-turn-id={turn.id}
										class="rounded-2xl rounded-bl-md border border-border bg-surface px-4 py-3 text-sm leading-relaxed text-ink {turn.status ===
										'streaming'
											? 'whitespace-pre-wrap'
											: ''}"
									>
										{#if turn.status === 'streaming'}
											{turn.text}<span
												class="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse bg-primary"
												aria-hidden="true"
											></span>
										{:else}
											<MarkdownContent text={turn.text} />
										{/if}
									</div>
								{:else if turn.status === 'streaming'}
									<div
										class="flex items-center gap-2 rounded-2xl rounded-bl-md border border-border bg-surface px-4 py-3 text-sm text-muted"
									>
										<span class="flex gap-1" aria-hidden="true">
											<span class="h-1.5 w-1.5 animate-pulse rounded-full bg-primary"></span>
											<span
												class="h-1.5 w-1.5 animate-pulse rounded-full bg-primary [animation-delay:150ms]"
											></span>
											<span
												class="h-1.5 w-1.5 animate-pulse rounded-full bg-primary [animation-delay:300ms]"
											></span>
										</span>
										<span>Thinking…</span>
									</div>
								{/if}

								{#if turn.status !== 'streaming' && (turn.text || turn.error)}
									<div class="flex items-center gap-2 pl-1">
										<Timestamp createdAt={turn.createdAt} />
										{#if turn.status === 'done' && turn.text}
											<button
												type="button"
												onclick={() => copy(turn.id)}
												aria-label={copiedTurnId === turn.id
													? 'Copied to clipboard'
													: 'Copy message'}
												title={copiedTurnId === turn.id ? 'Copied' : 'Copy'}
												class="inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent text-muted transition-all hover:border-border hover:bg-surface hover:text-ink md:opacity-0 md:group-hover/agent:opacity-100 md:group-focus-within/agent:opacity-100 {copiedTurnId ===
												turn.id
													? 'text-win md:!opacity-100'
													: ''}"
											>
												{#if copiedTurnId === turn.id}
													<svg
														viewBox="0 0 20 20"
														fill="none"
														class="h-3.5 w-3.5"
														aria-hidden="true"
													>
														<path
															d="M5 10.5l3.5 3.5L15 7"
															stroke="currentColor"
															stroke-width="2"
															stroke-linecap="round"
															stroke-linejoin="round"
														/>
													</svg>
												{:else}
													<svg
														viewBox="0 0 20 20"
														fill="none"
														class="h-3.5 w-3.5"
														aria-hidden="true"
													>
														<rect
															x="7"
															y="3"
															width="10"
															height="12"
															rx="2"
															stroke="currentColor"
															stroke-width="1.5"
														/>
														<path
															d="M13 15.5v-.25A1.25 1.25 0 0 0 11.75 14H5.5A1.5 1.5 0 0 1 4 12.5v-7A1.5 1.5 0 0 1 5.5 4H6"
															stroke="currentColor"
															stroke-width="1.5"
															stroke-linecap="round"
														/>
													</svg>
												{/if}
											</button>
										{/if}
									</div>
								{/if}
							</div>
						</li>
					{/if}
				{/each}

				{#if wakingUp}
					<li>
						<div
							class="flex items-center gap-2 rounded-xl border border-primary/25 bg-primary-soft px-3 py-2 text-xs text-primary-strong"
						>
							<span class="h-2 w-2 animate-pulse rounded-full bg-primary" aria-hidden="true"></span>
							Waking the agent — first request after idle can take up to 20&nbsp;seconds.
						</div>
					</li>
				{/if}
			</ol>
		{/if}
	</div>

	<div class="sr-only" aria-live="polite" aria-atomic="true">
		{#if lastCompletedTurn?.status === 'error'}
			Error: {lastCompletedTurn.error?.message ?? 'Something went wrong.'}
		{:else if lastCompletedTurn?.status === 'done'}
			Response ready.
		{/if}
	</div>

	<div class="border-t border-border bg-surface p-4">
		<form onsubmit={handleSubmit} class="flex flex-col gap-2 sm:flex-row sm:items-end">
			<label class="flex-1">
				<span class="sr-only">Ask the agent</span>
				<textarea
					bind:this={composerEl}
					bind:value={input}
					disabled={streaming}
					onkeydown={onComposerKeydown}
					placeholder="Ask the agent…"
					rows="2"
					class="w-full resize-none rounded-xl border border-border bg-bg px-4 py-2.5 text-sm leading-relaxed text-ink placeholder:text-muted outline-none focus:border-primary disabled:opacity-60"
				></textarea>
			</label>
			<div class="flex items-center justify-between gap-2 sm:justify-end">
				{#if turns.length > 0}
					<button
						type="button"
						onclick={newConversation}
						disabled={streaming}
						class="rounded-xl border border-border px-3 py-2.5 text-xs font-semibold text-muted transition-colors hover:text-ink disabled:opacity-50"
					>
						New conversation
					</button>
				{/if}
				<button
					type="submit"
					disabled={!input.trim() || streaming || !sessionId}
					class="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-white transition-transform duration-200 ease-out hover:-translate-y-0.5 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
				>
					{streaming ? 'Streaming…' : 'Send'}
				</button>
			</div>
		</form>
		<p class="mt-2 flex items-center gap-1.5 font-mono text-[11px] text-muted">
			{#if streaming}
				<span class="relative inline-flex h-2 w-2" aria-hidden="true">
					<span
						class="absolute inline-flex h-full w-full animate-ping rounded-full bg-win opacity-75"
					></span>
					<span class="relative inline-flex h-2 w-2 rounded-full bg-win"></span>
				</span>
				<span class="font-semibold text-win">LIVE</span>
				<span>· streaming SSE from</span>
				<span class="text-primary-strong">matchday-agent</span>
			{:else}
				<span>consumes</span>
				<span class="text-primary-strong">matchday-agent</span>
				<span>·</span>
				<span class="text-primary-strong">POST /chat/stream</span>
				<span>· SSE</span>
			{/if}
		</p>
	</div>
</div>
