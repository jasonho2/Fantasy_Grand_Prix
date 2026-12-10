import { query } from "@/lib/db";

// Full schedule/results for one league's season. Head-to-head records are
// derived client-side from this list rather than a separate query.
// GET /api/matchups?league=<slug>&season=2025
export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const season = Number(params.get("season"));
  const league = params.get("league");
  if (!season || !league) {
    return Response.json({ error: "season and league query params are required" }, { status: 400 });
  }

  // Scores shown here are player points only. This league gives the
  // higher seed a +1 "home field advantage" point in playoff games, which
  // ESPN bakes into its own team totals (matchups.home_points/away_points)
  // even though it was never a real player stat. Every row's score is
  // therefore overridden below with weekly_manager_points -- the sum of
  // that week's actual starter stat lines, bonus-free by construction
  // (same source the Grand Prix contests score from) -- falling back to
  // ESPN's total only if no player rows exist for that team/week. The
  // winner is still ESPN's official result.
  const rawRows = await query(
    `SELECT mu.week,
            ht.team_name AS home_team,
            at.team_name AS away_team,
            mu.home_points,
            mu.away_points,
            mu.winner,
            mu.is_bye,
            wmp.points AS home_starter_points,
            awmp.points AS away_starter_points
     FROM matchups mu
     JOIN teams ht ON ht.team_id = mu.home_team_id
     LEFT JOIN teams at ON at.team_id = mu.away_team_id
     LEFT JOIN weekly_manager_points wmp
       ON wmp.team_id = mu.home_team_id AND wmp.week = mu.week AND wmp.season = mu.season
     LEFT JOIN weekly_manager_points awmp
       ON awmp.team_id = mu.away_team_id AND awmp.week = mu.week AND awmp.season = mu.season
     WHERE mu.season = ? AND mu.league_id = (SELECT league_id FROM leagues WHERE slug = ?)
     ORDER BY mu.week`,
    [season, league]
  );

  const decidedRows = rawRows.map(({ home_starter_points, away_starter_points, ...row }) => ({
    ...row,
    home_points: home_starter_points ?? row.home_points,
    away_points: row.is_bye ? row.away_points : away_starter_points ?? row.away_points,
  }));

  // The current in-progress week (if any) never has a row in `matchups`
  // yet -- ESPN hasn't decided it -- so it lives in a separate table that
  // the pipeline fully replaces every run (see live_matchups' schema
  // comment in db.py). Points here already come from a fresh boxscore
  // pull (starter stat lines), same bonus-free source as decided weeks
  // and byes above, not ESPN's live totalPoints. is_live marks these rows
  // so the frontend can badge them and, more importantly, so nothing
  // downstream mistakes a provisional score for a final one -- winner is
  // deliberately left null/undefined here rather than guessed, since
  // Standings/Contests-style win-loss logic already treats a missing
  // winner as "not decided yet, don't count it."
  const liveRows = await query(
    `SELECT lm.week,
            ht.team_name AS home_team,
            at.team_name AS away_team,
            lm.home_points,
            lm.away_points,
            lm.is_bye
     FROM live_matchups lm
     JOIN teams ht ON ht.team_id = lm.home_team_id
     LEFT JOIN teams at ON at.team_id = lm.away_team_id
     WHERE lm.season = ? AND lm.league_id = (SELECT league_id FROM leagues WHERE slug = ?)
     ORDER BY lm.week`,
    [season, league]
  ).catch(() => []); // tolerate a not-yet-migrated DB that lacks live_matchups

  const rows = [
    ...decidedRows,
    ...liveRows.map((row) => ({ ...row, winner: null, is_live: true })),
  ];

  return Response.json({ season, rows });
}
