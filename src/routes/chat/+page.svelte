<script lang="ts">
	import AgentChat from '#lib/components/AgentChat.svelte';

	const siteUrl = 'https://matchday-mcp-web.vercel.app';
	const title = 'Ask the agent — matchday-mcp';
	const description =
		'Live chat with matchday-agent, a LangGraph ReAct orchestrator that calls the six matchday-mcp tools and a Wikipedia RAG tool in real time.';
</script>

<svelte:head>
	<title>{title}</title>
	<meta name="description" content={description} />
	<link rel="canonical" href="{siteUrl}/chat" />
	<meta property="og:type" content="website" />
	<meta property="og:url" content="{siteUrl}/chat" />
	<meta property="og:title" content={title} />
	<meta property="og:description" content={description} />
	<meta property="og:image" content="{siteUrl}/og.png" />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={title} />
	<meta name="twitter:description" content={description} />
	<meta name="twitter:image" content="{siteUrl}/og.png" />
</svelte:head>

<div class="min-h-screen bg-bg">
	<nav class="border-b border-border">
		<div class="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
			<a
				href="/"
				class="flex items-center gap-2 font-display text-lg tracking-tight text-ink transition-opacity hover:opacity-80"
			>
				<span class="grid h-7 w-7 place-items-center rounded-full bg-ink text-bg">⚽</span>
				matchday<span class="text-muted">·mcp</span>
			</a>
			<a
				href="/"
				class="rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-muted transition-colors hover:text-ink"
				aria-label="Back to home">← Back</a
			>
		</div>
	</nav>

	<section class="border-b border-border">
		<div class="mx-auto max-w-3xl px-6 py-8 sm:py-12">
			<span
				class="inline-flex items-center gap-2 rounded-full border border-border px-3 py-1 text-xs font-medium text-muted"
			>
				<span class="relative flex h-2 w-2" aria-hidden="true">
					<span
						class="absolute inline-flex h-full w-full animate-ping rounded-full bg-win opacity-75"
					></span>
					<span class="relative inline-flex h-2 w-2 rounded-full bg-win"></span>
				</span>
				LangGraph ReAct · consumes MCP + RAG
			</span>

			<h1 class="font-display mt-4 text-5xl leading-[0.98] sm:text-6xl">Ask the agent.</h1>

			<p class="mt-3 max-w-xl text-base leading-relaxed text-muted sm:text-lg">
				A LangGraph ReAct agent on Fly.io orchestrates the six
				<a
					href="https://github.com/reiorozco/matchday-mcp"
					class="font-semibold text-primary-strong hover:underline">matchday-mcp</a
				> tools plus a Wikipedia RAG tool. You watch it plan, call, and answer in real time.
			</p>
		</div>
	</section>

	<section class="mx-auto max-w-3xl px-6 py-8 sm:py-10">
		<AgentChat />

		<p class="mt-6 text-xs text-muted">
			Session state persists across reloads via
			<code class="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px]">X-Session-Id</code>
			and Postgres checkpointer. Rate limit: 20 requests / minute. No auth in v1.
		</p>
	</section>

	<footer class="mt-8 border-t border-border bg-night text-night-muted">
		<div
			class="mx-auto flex max-w-5xl flex-col gap-4 px-6 py-8 sm:flex-row sm:items-center sm:justify-between"
		>
			<p class="text-sm">
				<span class="font-display text-night-ink">matchday·mcp</span> — agent playground
			</p>
			<p class="text-sm">
				<a href="/" class="text-night-ink hover:underline">← Playground</a> ·
				<a
					href="https://github.com/reiorozco/matchday-agent"
					class="text-night-ink hover:underline">agent repo</a
				>
			</p>
		</div>
	</footer>
</div>
