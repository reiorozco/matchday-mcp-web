import { defineEnvVars } from '@sveltejs/kit/env';

// Both stay optional, as they were under $env/dynamic/*: the API routes report a missing
// token as an upstream error, and the chat falls back to its default agent URL.
export const variables = defineEnvVars({
	FOOTBALL_DATA_TOKEN: { schema: (input) => input },
	PUBLIC_AGENT_URL: { public: true, schema: (input) => input }
});
