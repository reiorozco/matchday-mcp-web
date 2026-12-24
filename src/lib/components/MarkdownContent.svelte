<script lang="ts">
	import { renderMarkdown } from '#lib/markdown.ts';

	type Props = { text: string };
	let { text }: Props = $props();

	const html = $derived(renderMarkdown(text));
</script>

<div class="markdown-body">{@html html}</div>

<style>
	.markdown-body :global(p) {
		margin: 0.5em 0;
	}
	.markdown-body :global(p:first-child) {
		margin-top: 0;
	}
	.markdown-body :global(p:last-child) {
		margin-bottom: 0;
	}
	.markdown-body :global(ul),
	.markdown-body :global(ol) {
		margin: 0.5em 0;
		padding-left: 1.25em;
	}
	.markdown-body :global(ul) {
		list-style: disc outside;
	}
	.markdown-body :global(ol) {
		list-style: decimal outside;
	}
	.markdown-body :global(li) {
		margin: 0.15em 0;
	}
	.markdown-body :global(li::marker) {
		color: var(--color-muted);
	}
	.markdown-body :global(strong) {
		font-weight: 700;
		color: var(--color-ink);
	}
	.markdown-body :global(em) {
		font-style: italic;
	}
	.markdown-body :global(code) {
		font-family: var(--font-mono);
		font-size: 0.875em;
		padding: 0.1em 0.35em;
		border-radius: 4px;
		background: var(--color-surface-2);
		color: var(--color-ink);
	}
	.markdown-body :global(pre) {
		margin: 0.75em 0;
		padding: 0.75em 1em;
		background: var(--color-surface-2);
		border-radius: 8px;
		overflow-x: auto;
		font-size: 0.85em;
		line-height: 1.5;
	}
	.markdown-body :global(pre code) {
		padding: 0;
		background: transparent;
		font-size: 1em;
	}
	.markdown-body :global(a) {
		color: var(--color-primary-strong);
		text-decoration: underline;
		text-decoration-thickness: 1px;
		text-underline-offset: 2px;
	}
	.markdown-body :global(a:hover) {
		color: var(--color-primary);
	}
</style>
