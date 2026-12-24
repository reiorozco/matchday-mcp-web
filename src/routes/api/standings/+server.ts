import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getStandings, parseCompetition, parseSeason } from '$lib/server/matchday';
import { fail } from '$lib/server/respond';

export const GET: RequestHandler = async ({ url }) => {
	try {
		const competition = parseCompetition(url.searchParams.get('competition'));
		const season = parseSeason(url.searchParams.get('season'));
		return json(await getStandings(competition, season));
	} catch (e) {
		return fail(e);
	}
};
