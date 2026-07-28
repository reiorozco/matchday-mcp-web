<script lang="ts">
	import { onMount } from 'svelte';
	import MarkdownContent from './MarkdownContent.svelte';
	import Timestamp from './Timestamp.svelte';

	const AGENT_URL = 'https://matchday-agent.fly.dev';
	const SESSION_KEY = 'matchday-session';
	const WAKE_DELAY_MS = 5000;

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
	let wakeTimer: ReturnType<typeof setTimeout> | null = null;
	let feedEl: HTMLDivElement | undefined;
	let composerEl: HTMLTextAreaElement | undefined;

	// Copy-to-clipboard feedback state. Only one bubble shows "Copied" at a
	// time — clicking a different one resets. Auto-clears after 1.5s.
	let copiedTurnId = $state<string | null>(null);
	let copyTimer: ReturnType<typeof setTimeout> | null = null;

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
		const fresh = crypto.randomUUID();
		localStorage.setItem(SESSION_KEY, fresh);
		sessionId = fresh;
		turns = [];
		input = '';
		composerEl?.focus();
	}

	async function send(prompt: string) {
		const text = prompt.trim();
		if (!text || streaming || !sessionId) return;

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

		try {
			const res = await fetch(`${AGENT_URL}/chat/stream`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'X-Session-Id': sessionId
				},
				body: JSON.stringify({ message: text })
			});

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
						patchAgent((t) => {
							t.status = 'error';
							t.error = {
								code: data.code ?? 'AgentError',
								message: data.message ?? 'The agent returned an error.'
							};
						});
					}
					scrollFeed();
				}
			}

			// Stream closed without a final event — mark done if still streaming.
			patchAgent((t) => {
				if (t.status === 'streaming') t.status = 'done';
			});
		} catch (err) {
			const message =
				err instanceof Error ? err.message : 'Connection lost. Check your network and retry.';
			patchAgent((t) => {
				t.status = 'error';
				t.error = { code: 'NetworkError', message };
			});
		} finally {
			clearWakeTimer();
			streaming = false;
			scrollFeed();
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
		// Warm-ping the Fly machine so cold-start (~20s) is mostly paid before
		// the user submits. Fire-and-forget — CORS block or network fail is fine.
		fetch(`${AGENT_URL}/health`).catch(() => {});
		// Focus composer immediately — power users can start typing on land.
		composerEl?.focus();
	});
</script>

<div class="flex flex-col overflow-hidden rounded-2xl border border-border bg-bg">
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
