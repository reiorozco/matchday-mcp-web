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
// Without a DOM (SSR), DOMPurify is an inert stub: isSupported is false and
// sanitize/addHook don't exist.
if (DOMPurify.isSupported) {
	DOMPurify.addHook('afterSanitizeAttributes', (node) => {
		if (node.tagName === 'A') {
			node.setAttribute('target', '_blank');
			node.setAttribute('rel', 'noopener noreferrer nofollow');
		}
	});
}

const HTML_ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;'
};

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);
}

/**
 * Parse markdown → sanitize with a strict allowlist. Sanitizing needs a DOM,
 * so without one (SSR) this fails closed: it returns the text HTML-escaped,
 * never unsanitized markup. Chat turns only exist post-mount today, so the
 * fallback is a guard, not a rendering path.
 */
export function renderMarkdown(text: string): string {
	if (!text) return '';
	if (!DOMPurify.isSupported) return escapeHtml(text);
	const rawHtml = marked.parse(text, { async: false }) as string;
	return DOMPurify.sanitize(rawHtml, {
		ALLOWED_TAGS,
		ALLOWED_ATTR,
		ALLOW_DATA_ATTR: false
	}) as string;
}
