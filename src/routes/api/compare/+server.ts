import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { compareTeams, parseSeason, parseTeamName } from '#lib/server/matchday.ts';
import { fail } from '#lib/server/respond.ts';

export const GET: RequestHandler = async ({ url }) => {
	try {
		const a = parseTeamName(url.searchParams.get('a'), 'a');
		const b = parseTeamName(url.searchParams.get('b'), 'b');
		const season = parseSeason(url.searchParams.get('season'));
		return json(await compareTeams(a, b, season));
	} catch (e) {
		return fail(e);
	}
};
