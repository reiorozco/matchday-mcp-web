import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getTeam, parseSeason, parseTeamName } from '#lib/server/matchday.ts';
import { fail } from '#lib/server/respond.ts';

export const GET: RequestHandler = async ({ url }) => {
	try {
		const name = parseTeamName(url.searchParams.get('name'), 'name');
		const season = parseSeason(url.searchParams.get('season'));
		return json(await getTeam(name, season));
	} catch (e) {
		return fail(e);
	}
};
