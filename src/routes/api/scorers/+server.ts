import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getScorers, parseCompetition, parseSeason } from '#lib/server/matchday.ts';
import { fail } from '#lib/server/respond.ts';

export const GET: RequestHandler = async ({ url }) => {
	try {
		const competition = parseCompetition(url.searchParams.get('competition'));
		const season = parseSeason(url.searchParams.get('season'));
		return json(await getScorers(competition, season));
	} catch (e) {
		return fail(e);
	}
};
