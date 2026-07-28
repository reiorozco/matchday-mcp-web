import { marked } from 'marked';
import DOMPurify from 'dompurify';

// GitHub-flavored markdown, honor \n as <br> so the agent's stream (which
// arrives newline-separated but often without blank lines between bullets)
// still renders as visually distinct lines.
marked.setOptions({ gfm: true, breaks: true });

// Strict allowlist. The agent itself is trusted, but its RAG tool returns
// Wikipedia excerpts (3rd-party content) — treat every rendered payload
// as untrusted. Everything outside this list is stripped; DOMPurify keeps
// inner text of stripped tags, so headings/tables degrade to plain text.
const ALLOWED_TAGS = ['p', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'a', 'br'];
const ALLOWED_ATTR = ['href', 'title'];

// Force safe link behavior for every anchor DOMPurify approves. Hooks are
// global to the DOMPurify instance; register once at module load.
if (typeof window !== 'undefined') {
	DOMPurify.addHook('afterSanitizeAttributes', (node) => {
		if (node.tagName === 'A') {
			node.setAttribute('target', '_blank');
			node.setAttribute('rel', 'noopener noreferrer nofollow');
		}
	});
}

/**
 * Parse markdown → sanitize with a strict allowlist. Client-only:
 * DOMPurify needs `window`. Callers must guard SSR — in this codebase
 * chat turns only exist post-mount, so the SSR path never hits this.
 */
export function renderMarkdown(text: string): string {
	if (!text) return '';
	const rawHtml = marked.parse(text, { async: false }) as string;
	return DOMPurify.sanitize(rawHtml, {
		ALLOWED_TAGS,
		ALLOWED_ATTR,
		ALLOW_DATA_ATTR: false
	}) as string;
}
