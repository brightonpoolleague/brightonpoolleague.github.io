import { describe, expect, it } from 'vitest';
import {
  AWAY_SLOT_ORDER,
  HOME_SLOT_ORDER,
  applyByeRulesToFrames,
  calculateMatchScore,
  computeLeagueTable,
  computePlayerStats,
  createEmptyFrames,
  createEmptyLineups,
  ensureValidFrames,
  ensureValidLineups,
  formatMatchDate,
  getEligiblePlayersForSlot,
  getFrameBreaker,
  getFramePlayers,
  getMatchTimeframe,
  getOrdinalSuffix,
  getScorecardApprovalWarnings,
  getSubstitutionsMade,
  isFixtureExpunged,
  isKnockoutFixture,
  isSlotSubstituted,
  isSubsLocked,
  isSubsPendingApproval,
  isSubsUnlockRequested,
  getPlayerAppearancesForTeam,
  getSeasonHalfwayDate,
  awardWalkoverToFixture,
  getFixtureWalkover,
  isWalkoverFixture,
  syncDefaultSubsequentSets,
  validatePlayerTransfer,
} from '../leagueEngine';
import { Fixture, MatchLineups, Player, Team } from '../../types/league';

const makeTeam = (overrides: Partial<Team> & { id: string; name: string }): Team => ({
  seasonId: 'winter-2026-27',
  division: 'Premier League',
  venue: 'The Cue Club',
  address: '100 Marine Parade',
  captainName: 'Captain',
  captainPin: '123456',
  ...overrides,
});

const makePlayer = (
  overrides: Partial<Player> & { id: string; teamId: string; name: string }
): Player => ({
  active: true,
  ...overrides,
});

const makeFixture = (
  overrides: Partial<Fixture> & {
    id: string;
    homeTeamId: string;
    awayTeamId: string;
  }
): Fixture => ({
  seasonId: 'winter-2026-27',
  division: 'Premier League',
  matchDate: '2026-11-02',
  weekNumber: 1,
  status: 'approved',
  lagWinner: 'home',
  homeSet1Locked: true,
  awaySet1Locked: true,
  lineups: createEmptyLineups(),
  frames: createEmptyFrames(),
  homeCaptainSigned: true,
  awayCaptainSigned: true,
  updatedAt: '2026-11-02T20:00:00Z',
  ...overrides,
});

describe('leagueEngine - Frame & Lineup Initialization', () => {
  it('generates 15 frames across 3 sets with official scorecard slot rotations', () => {
    const frames = createEmptyFrames();
    expect(frames).toHaveLength(15);

    // Set 1: Home [1,2,3,4,5] vs Away [1,2,3,4,5]
    const set1 = frames.filter((f) => f.setNumber === 1);
    expect(set1.map((f) => f.homeSlot)).toEqual([1, 2, 3, 4, 5]);
    expect(set1.map((f) => f.awaySlot)).toEqual([1, 2, 3, 4, 5]);

    // Set 2: Home [1,2,3,4,5] vs Away [3,4,5,2,1]
    const set2 = frames.filter((f) => f.setNumber === 2);
    expect(set2.map((f) => f.homeSlot)).toEqual(HOME_SLOT_ORDER[2]);
    expect(set2.map((f) => f.awaySlot)).toEqual(AWAY_SLOT_ORDER[2]);
    expect(set2.map((f) => f.awaySlot)).toEqual([3, 4, 5, 2, 1]);

    // Set 3: Home [1,2,3,4,5] vs Away [4,1,2,5,3]
    const set3 = frames.filter((f) => f.setNumber === 3);
    expect(set3.map((f) => f.homeSlot)).toEqual(HOME_SLOT_ORDER[3]);
    expect(set3.map((f) => f.awaySlot)).toEqual(AWAY_SLOT_ORDER[3]);
    expect(set3.map((f) => f.awaySlot)).toEqual([4, 1, 2, 5, 3]);
  });

  it('ensureValidFrames normalizes missing or partial frames to 15 while keeping winners and dishes', () => {
    expect(ensureValidFrames(null)).toHaveLength(15);
    expect(ensureValidFrames([])).toHaveLength(15);

    const partial = [{ frameNumber: 1, winner: 'home', dish: true }];
    const normalized = ensureValidFrames(partial);
    expect(normalized).toHaveLength(15);
    expect(normalized[0].winner).toBe('home');
    expect(normalized[0].dish).toBe(true);
    expect(normalized[1].winner).toBeNull();
    expect(normalized[1].dish).toBe(false);
  });

  it('ensureValidLineups normalizes corrupted lineups and cascades Set 1/Set 2 to Set 3', () => {
    const empty = ensureValidLineups(null);
    expect(empty.set1.home).toEqual([null, null, null, null, null]);

    const partial = ensureValidLineups({
      set1: {
        home: ['p1', 'p2', 'p3', 'p4', 'p5'],
        away: ['a1', 'a2', 'a3', 'a4', 'a5'],
      },
      set2: {
        home: ['p1', 'p6', 'p3', 'p4', 'p5'],
        away: ['a1', 'a2', 'a3', 'a4', 'a5'],
      },
    });
    // Set 3 should cascade from Set 2
    expect(partial.set3.home).toEqual(['p1', 'p6', 'p3', 'p4', 'p5']);
    expect(partial.set3.away).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
  });
});

describe('leagueEngine - Lag & Break Rotation (Rule 6)', () => {
  it('assigns odd frames to lag winner and even frames to opponent', () => {
    expect(getFrameBreaker(null, 1)).toBeNull();
    expect(getFrameBreaker('home', 1)).toBe('home');
    expect(getFrameBreaker('home', 2)).toBe('away');
    expect(getFrameBreaker('home', 15)).toBe('home');

    expect(getFrameBreaker('away', 1)).toBe('away');
    expect(getFrameBreaker('away', 2)).toBe('home');
    expect(getFrameBreaker('away', 15)).toBe('away');
  });
});

describe('leagueEngine - Section 9 BYE Rules', () => {
  it('does not auto-award BYE frames before both Set 1 lineups are locked', () => {
    const lineups = createEmptyLineups();
    lineups.set1.home = ['h1', 'h2', 'h3', 'h4', 'BYE'];
    lineups.set1.away = ['a1', 'a2', 'a3', 'a4', 'a5'];

    const frames = applyByeRulesToFrames(lineups, createEmptyFrames(), 'home', false);
    // Frame 5 (Set 1, slot 5 vs slot 5) must remain unscored while unlocked
    expect(frames[4].winner).toBeNull();
  });

  it('auto-awards frames against a BYE and awards BYE vs BYE to lag winner once Set 1 is locked', () => {
    const lineups = syncDefaultSubsequentSets({
      set1: {
        home: ['h1', 'h2', 'h3', 'h4', 'BYE'],
        away: ['a1', 'a2', 'a3', 'a4', 'BYE'],
      },
      set2: {
        home: [null, null, null, null, null],
        away: [null, null, null, null, null],
      },
      set3: {
        home: [null, null, null, null, null],
        away: [null, null, null, null, null],
      },
    });

    const frames = applyByeRulesToFrames(lineups, createEmptyFrames(), 'away', true);
    // Frame 5: Home slot 5 (BYE) vs Away slot 5 (BYE) -> awarded to lagWinner ('away')
    expect(frames[4].winner).toBe('away');
    expect(frames[4].dish).toBe(false);

    // Frame 8 (Set 2, game 3): Home slot 3 ('h3') vs Away slot 5 ('BYE') -> Home wins
    expect(frames[7].homeSlot).toBe(3);
    expect(frames[7].awaySlot).toBe(5);
    expect(frames[7].winner).toBe('home');

    // Frame 10 (Set 2, game 5): Home slot 5 ('BYE') vs Away slot 1 ('a1') -> Away wins
    expect(frames[9].homeSlot).toBe(5);
    expect(frames[9].awaySlot).toBe(1);
    expect(frames[9].winner).toBe('away');
  });
});

describe('leagueEngine - Lineup Eligibility & Substitutions (Rule 5)', () => {
  const roster: Player[] = [
    makePlayer({ id: 'p1', teamId: 't1', name: 'Player 1' }),
    makePlayer({ id: 'p2', teamId: 't1', name: 'Player 2' }),
    makePlayer({ id: 'p3', teamId: 't1', name: 'Player 3' }),
    makePlayer({ id: 'p4', teamId: 't1', name: 'Player 4' }),
    makePlayer({ id: 'p5', teamId: 't1', name: 'Player 5' }),
    makePlayer({ id: 'p6', teamId: 't1', name: 'Sub Player 6' }),
    makePlayer({ id: 'p7', teamId: 't1', name: 'Inactive Player', active: false }),
  ];

  it('prevents selecting an inactive player or a player already assigned in the same set', () => {
    const lineups = createEmptyLineups();
    lineups.set1.home = ['p1', 'p2', null, null, null];

    const options = getEligiblePlayersForSlot(roster, lineups, 1, 'home', 2);
    // Inactive player p7 is excluded completely
    expect(options.find((o) => o.player.id === 'p7')).toBeUndefined();

    // p1 is already in slot 1
    const p1Opt = options.find((o) => o.player.id === 'p1');
    expect(p1Opt?.disabledReason).toContain('Already in slot 1');

    // p3 is eligible
    const p3Opt = options.find((o) => o.player.id === 'p3');
    expect(p3Opt?.disabledReason).toBeUndefined();
  });

  it('prevents players who played in Set 1 from moving to a different slot in Set 2 (Rule 5d)', () => {
    const lineups: MatchLineups = {
      set1: {
        home: ['p1', 'p2', 'p3', 'p4', 'p5'],
        away: [null, null, null, null, null],
      },
      set2: {
        // p2 has been subbed out of Slot 2 for p6, so p2 is not currently in Set 2
        home: ['p1', 'p6', 'p3', 'p4', 'p5'],
        away: [null, null, null, null, null],
      },
      set3: {
        home: [null, null, null, null, null],
        away: [null, null, null, null, null],
      },
    };

    // Checking slot index 0 (Slot 1) in Set 2:
    const slot1Options = getEligiblePlayersForSlot(roster, lineups, 2, 'home', 0);
    // p1 played in Slot 1 in Set 1 -> allowed to stay in Slot 1
    expect(slot1Options.find((o) => o.player.id === 'p1')?.disabledReason).toBeUndefined();
    // p2 played in Slot 2 in Set 1 -> cannot move into Slot 1 in Set 2
    expect(slot1Options.find((o) => o.player.id === 'p2')?.disabledReason).toContain(
      'Played in slot 2 in Set 1'
    );
  });

  it('allows a player subbed out after Set 1 to be subbed back into Set 3 in any position, while blocking Set 2 players from changing position in Set 3', () => {
    const lineups: MatchLineups = {
      set1: {
        home: ['p1', 'p2', 'p3', 'p4', 'p5'],
        away: [null, null, null, null, null],
      },
      set2: {
        // p2 was subbed out in Set 2 for p6
        home: ['p1', 'p6', 'p3', 'p4', 'p5'],
        away: [null, null, null, null, null],
      },
      set3: {
        home: ['p1', 'p6', 'p3', 'p4', 'p5'],
        away: [null, null, null, null, null],
      },
    };

    // In Set 3, checking slot index 3 (Position 4):
    const set3Slot4Options = getEligiblePlayersForSlot(roster, lineups, 3, 'home', 3);

    // p2 played in Slot 2 in Set 1, came out in Set 2 -> allowed to return in Set 3 in Position 4 (or any position)
    expect(set3Slot4Options.find((o) => o.player.id === 'p2')?.disabledReason).toBeUndefined();

    // p1 played in Slot 1 in Set 2 -> cannot move to Position 4 in Set 3
    // If p1 was taken out of Slot 1 in Set 3, p1 still played in Slot 1 in Set 2 -> cannot move to Position 4 in Set 3
    lineups.set3.home = [null, 'p6', 'p3', 'p4', 'p5'];
    const set3Slot4AfterSub = getEligiblePlayersForSlot(roster, lineups, 3, 'home', 3);
    expect(set3Slot4AfterSub.find((o) => o.player.id === 'p1')?.disabledReason).toContain(
      'Played in slot 1 in Set 2'
    );
  });

  it('tracks substitutions and lock/approval states across sets', () => {
    const lineups = createEmptyLineups();
    lineups.set1.home = ['p1', 'p2', 'p3', 'p4', 'p5'];
    lineups.set2.home = ['p1', 'p6', 'p3', 'p4', 'p5'];
    lineups.subsLocked = { set2: { home: true }, set3: {} };
    lineups.subsUnlockRequested = { set2: { away: true }, set3: {} };
    lineups.subsPendingApproval = { set2: {}, set3: { home: true } };

    const subs = getSubstitutionsMade(lineups, 2, 'home');
    expect(subs).toEqual([{ slot: 2, inPlayerId: 'p6', outPlayerId: 'p2' }]);

    expect(isSubsLocked(lineups, 2, 'home')).toBe(true);
    expect(isSubsLocked(lineups, 1, 'home')).toBe(false);
    expect(isSlotSubstituted(lineups, 2, 'home', 1)).toBe(true);
    expect(isSlotSubstituted(lineups, 2, 'home', 0)).toBe(false);
    expect(isSubsUnlockRequested(lineups, 2, 'away')).toBe(true);
    expect(isSubsPendingApproval(lineups, 3, 'home')).toBe(true);
  });
});

describe('leagueEngine - Match Score & Points Calculation (Section 2)', () => {
  it('awards 2 points for match win plus 1 point per 3 frames won (max 7 points)', () => {
    const frames = createEmptyFrames().map((f, i) => ({
      ...f,
      winner: (i < 8 ? 'home' : 'away') as 'home' | 'away',
    }));
    const fix = makeFixture({ id: 'f1', homeTeamId: 't1', awayTeamId: 't2', frames });
    const score = calculateMatchScore(fix);

    // 8-7 result: Home gets 2 (win) + floor(8/3)=2 -> 4 pts; Away gets 0 + floor(7/3)=2 -> 2 pts
    expect(score.homeFrames).toBe(8);
    expect(score.awayFrames).toBe(7);
    expect(score.isDecided).toBe(true);
    expect(score.matchWinner).toBe('home');
    expect(score.homePoints).toBe(4);
    expect(score.awayPoints).toBe(2);
  });

  it('awards 7-0 points for a 15-0 whitewash', () => {
    const frames = createEmptyFrames().map((f) => ({ ...f, winner: 'home' as const }));
    const fix = makeFixture({ id: 'f2', homeTeamId: 't1', awayTeamId: 't2', frames });
    const score = calculateMatchScore(fix);

    expect(score.homePoints).toBe(7);
    expect(score.awayPoints).toBe(0);
  });

  it('awards 2 match-win points immediately when a team reaches 8 frames in a live league match', () => {
    // 7-3 live: neither team has reached 8 yet -> no win bonus
    const framesAt7 = createEmptyFrames().map((f, i) => ({
      ...f,
      winner: i < 7 ? ('home' as const) : i < 10 ? ('away' as const) : null,
    }));
    const scoreAt7 = calculateMatchScore(
      makeFixture({ id: 'live-7', homeTeamId: 't1', awayTeamId: 't2', status: 'live', frames: framesAt7 })
    );
    expect(scoreAt7.isDecided).toBe(false);
    expect(scoreAt7.homePoints).toBe(2); // floor(7/3) = 2, no win bonus yet
    expect(scoreAt7.awayPoints).toBe(1); // floor(3/3) = 1

    // 8-3 live: home has clinched the match -> +2 win bonus included immediately, still not finished (11/15)
    const framesAt8 = createEmptyFrames().map((f, i) => ({
      ...f,
      winner: i < 8 ? ('home' as const) : i < 11 ? ('away' as const) : null,
    }));
    const scoreAt8 = calculateMatchScore(
      makeFixture({ id: 'live-8', homeTeamId: 't1', awayTeamId: 't2', status: 'live', frames: framesAt8 })
    );
    expect(scoreAt8.completedFrames).toBe(11);
    expect(scoreAt8.isDecided).toBe(false);
    expect(scoreAt8.homePoints).toBe(4); // 2 (win) + floor(8/3)=2
    expect(scoreAt8.awayPoints).toBe(1); // 0 + floor(3/3)=1

    // 3-8 live: away has clinched the match -> +2 win bonus for away
    const framesAway8 = createEmptyFrames().map((f, i) => ({
      ...f,
      winner: i < 3 ? ('home' as const) : i < 11 ? ('away' as const) : null,
    }));
    const scoreAway8 = calculateMatchScore(
      makeFixture({ id: 'live-away-8', homeTeamId: 't1', awayTeamId: 't2', status: 'live', frames: framesAway8 })
    );
    expect(scoreAway8.isDecided).toBe(false);
    expect(scoreAway8.homePoints).toBe(1);
    expect(scoreAway8.awayPoints).toBe(4);
  });

  it('handles knockout fixtures (first to 8 frames, 0 league points)', () => {
    const frames = createEmptyFrames().map((f, i) => ({
      ...f,
      winner: i < 8 ? ('away' as const) : null,
    }));
    const fix = makeFixture({
      id: 'ko1',
      homeTeamId: 't1',
      awayTeamId: 't2',
      matchType: 'knockout',
      frames,
    });

    expect(isKnockoutFixture(fix)).toBe(true);
    const score = calculateMatchScore(fix);
    expect(score.isDecided).toBe(true);
    expect(score.matchWinner).toBe('away');
    expect(score.homePoints).toBe(0);
    expect(score.awayPoints).toBe(0);
  });
});

describe('leagueEngine - League Table & Tiebreakers (Section 8a)', () => {
  const tA = makeTeam({ id: 'tA', name: 'Alpha' });
  const tB = makeTeam({ id: 'tB', name: 'Bravo' });
  const tC = makeTeam({ id: 'tC', name: 'Charlie' });

  const makeResultFixture = (
    id: string,
    homeId: string,
    awayId: string,
    homeWins: number,
    date = '2026-11-02'
  ): Fixture => {
    const frames = createEmptyFrames().map((f, idx) => ({
      ...f,
      winner: (idx < homeWins ? 'home' : 'away') as 'home' | 'away',
    }));
    return makeFixture({
      id,
      homeTeamId: homeId,
      awayTeamId: awayId,
      matchDate: date,
      frames,
    });
  };

  it('includes the 2 match-win points on the live league table as soon as a team reaches 8 frames', () => {
    const liveFrames = createEmptyFrames().map((f, idx) => ({
      ...f,
      winner: idx < 8 ? ('home' as const) : idx < 11 ? ('away' as const) : null,
    }));
    const liveFixture = makeFixture({
      id: 'live-match-8-3',
      homeTeamId: 'tA',
      awayTeamId: 'tB',
      status: 'live',
      frames: liveFrames,
    });

    const liveTable = computeLeagueTable('Premier League', [tA, tB], [liveFixture], true);
    expect(liveTable[0].team.id).toBe('tA');
    expect(liveTable[0].framesFor).toBe(8);
    expect(liveTable[0].framesAgainst).toBe(3);
    expect(liveTable[0].points).toBe(4); // 2 (match win) + 2 (floor(8/3))
    expect(liveTable[0].played).toBe(0); // Match still in progress (11/15 frames)
    expect(liveTable[1].team.id).toBe('tB');
    expect(liveTable[1].points).toBe(1); // floor(3/3)

    // Approved-only view must still exclude the live match
    const approvedTable = computeLeagueTable('Premier League', [tA, tB], [liveFixture], false);
    expect(approvedTable.every((r) => r.points === 0)).toBe(true);
  });

  it('ranks teams by total points, then frame difference, then head-to-head', () => {
    // Both tA and tB beat tC 9-6 (5 pts each, +3 diff)
    // In H2H, tB beats tA 8-7 (tB gets 4 pts, tA gets 2 pts), and tA beats tC again to equalize points & frameDiff
    const fixtures: Fixture[] = [
      makeResultFixture('m1', 'tB', 'tA', 8, '2026-11-02'), // tB 8-7 tA
      makeResultFixture('m2', 'tA', 'tB', 8, '2026-11-09'), // tA 8-7 tB -> now equal on points (6) and diff (0)
      makeResultFixture('m3', 'tA', 'tC', 10, '2026-11-16'), // tA 10-5 tC -> tA +5 diff, +5 pts
      makeResultFixture('m4', 'tB', 'tC', 9, '2026-11-23'), // tB 9-6 tC -> tB +3 diff, +5 pts
    ];

    const table = computeLeagueTable('Premier League', [tA, tB, tC], fixtures);
    expect(table).toHaveLength(3);
    // Both tA and tB have 11 points, but tA has +5 frameDiff vs tB +3 frameDiff
    expect(table[0].team.id).toBe('tA');
    expect(table[0].points).toBe(11);
    expect(table[0].frameDiff).toBe(5);
    expect(table[1].team.id).toBe('tB');
    expect(table[1].points).toBe(11);
    expect(table[1].frameDiff).toBe(3);
    expect(table[2].team.id).toBe('tC');
  });

  it('resolves identical points and overall frame difference via head-to-head record', () => {
    // tA vs tB: tB wins 9-6 (tB: 5pts, +3; tA: 2pts, -3)
    // tA vs tC: tA wins 12-3 (tA: 6pts, +9; tC: 1pt, -9) -> tA total: 8pts, +6 diff
    // tB vs tC: tB wins 9-6 (tB: 5pts, +3) -> wait: let's make tA and tB equal on total points AND total frameDiff!
    // Match 1: tB beats tA 8-7 (tB: 4pts, +1 diff; tA: 2pts, -1 diff)
    // Match 2: tA beats tC 9-6 (tA: 5pts, +3 diff -> total 7pts, +2 diff)
    // Match 3: tC beats tB 8-7 (tB gets 2pts, -1 diff -> total 6pts)...
    // Let's use 4 teams so tA and tB have identical points and identical frameDiff, with tB winning H2H vs tA!
    const tD = makeTeam({ id: 'tD', name: 'Delta' });
    const fixtures: Fixture[] = [
      // H2H: tB beats tA 8-7 (tB: 4pts, +1; tA: 2pts, -1)
      makeResultFixture('f1', 'tB', 'tA', 8, '2026-11-02'),
      // tA beats tC 11-4 (tA: 5pts, +7 -> total: 7pts, +6 diff)
      makeResultFixture('f2', 'tA', 'tC', 11, '2026-11-09'),
      // tB loses to tD 4-11? No, tB needs 3 pts and +5 diff -> not possible in 1 match, so give tB two matches:
      // Simpler:
      // Match 1: tB beats tA 9-6 (tB: 5pts, +3; tA: 2pts, -3)
      // Match 2: tA beats tC 9-6 (tA: 5pts, +3 -> tA total: 7pts, 0 diff)
      // Match 3: tD beats tB 9-6 (tB: 2pts, -3 -> tB total: 7pts, 0 diff)
      // Now both tA and tB have 7 points and 0 frameDiff! In H2H, tB beat tA 9-6!
    ];
    const h2hFixtures: Fixture[] = [
      makeResultFixture('h1', 'tB', 'tA', 9, '2026-11-02'),
      makeResultFixture('h2', 'tA', 'tC', 9, '2026-11-09'),
      makeResultFixture('h3', 'tD', 'tB', 9, '2026-11-16'),
    ];
    void fixtures;

    const table = computeLeagueTable(
      'Premier League',
      [tA, tB, tC, tD],
      h2hFixtures
    );
    const rowA = table.find((r) => r.team.id === 'tA')!;
    const rowB = table.find((r) => r.team.id === 'tB')!;
    expect(rowA.points).toBe(7);
    expect(rowB.points).toBe(7);
    expect(rowA.frameDiff).toBe(0);
    expect(rowB.frameDiff).toBe(0);
    // tB must rank above tA due to H2H victory
    expect(table.indexOf(rowB)).toBeLessThan(table.indexOf(rowA));
  });
});

describe('leagueEngine - Player Stats & Dish Leaderboard (Section 8b & 8c)', () => {
  it('orders players on 0 wins (0%) by fewer frames lost so 0/1 ranks above 0/3', () => {
    const t1 = makeTeam({ id: 't1', name: 'Sharks' });
    const t2 = makeTeam({ id: 't2', name: 'Jets' });
    const players: Player[] = [
      makePlayer({ id: 'h1', teamId: 't1', name: 'Alice (3-0)' }),
      makePlayer({ id: 'h2', teamId: 't1', name: 'Bob (0-3)' }),
      makePlayer({ id: 'a1', teamId: 't2', name: 'Frank (3-0)' }),
      makePlayer({ id: 'a2', teamId: 't2', name: 'Grace (0-1)' }),
    ];

    const lineups = createEmptyLineups();
    lineups.set1.home = ['h1', 'h2', null, null, null];
    lineups.set2.home = ['h1', 'h2', null, null, null];
    lineups.set3.home = ['h1', 'h2', null, null, null];
    lineups.set1.away = ['a2', 'a1', null, null, null];
    lineups.set2.away = ['a1', 'a1', 'a1', 'a1', 'a1'];
    lineups.set3.away = ['a1', 'a1', 'a1', 'a1', 'a1'];

    const frames = createEmptyFrames().map((f) => {
      if (f.frameNumber === 1) {
        // h1 beats a2 (Grace is 0-1)
        return { ...f, winner: 'home' as const };
      }
      if (f.homeSlot === 1) {
        return { ...f, winner: 'home' as const };
      }
      if (f.homeSlot === 2) {
        // Bob loses all 3 of his frames (Bob is 0-3)
        return { ...f, winner: 'away' as const };
      }
      return f;
    });

    const fix = makeFixture({
      id: 'f-zero',
      homeTeamId: 't1',
      awayTeamId: 't2',
      status: 'approved',
      lineups,
      frames,
    });

    const { averagesTable } = computePlayerStats(
      'Premier League',
      [t1, t2],
      players,
      [fix]
    );

    const graceIdx = averagesTable.findIndex((r) => r.player.id === 'a2');
    const bobIdx = averagesTable.findIndex((r) => r.player.id === 'h2');
    expect(averagesTable[graceIdx].played).toBe(1);
    expect(averagesTable[graceIdx].won).toBe(0);
    expect(averagesTable[bobIdx].played).toBe(3);
    expect(averagesTable[bobIdx].won).toBe(0);
    expect(graceIdx).toBeLessThan(bobIdx);
  });

  it('computes player averages, win percentage, dishes, and tie-breakers accurately', () => {
    const t1 = makeTeam({ id: 't1', name: 'Sharks' });
    const t2 = makeTeam({ id: 't2', name: 'Jets' });
    const players: Player[] = [
      makePlayer({ id: 'h1', teamId: 't1', name: 'Alice' }),
      makePlayer({ id: 'h2', teamId: 't1', name: 'Bob' }),
      makePlayer({ id: 'h3', teamId: 't1', name: 'Charlie' }),
      makePlayer({ id: 'h4', teamId: 't1', name: 'Dave' }),
      makePlayer({ id: 'h5', teamId: 't1', name: 'Eve' }),
      makePlayer({ id: 'a1', teamId: 't2', name: 'Frank' }),
      makePlayer({ id: 'a2', teamId: 't2', name: 'Grace' }),
      makePlayer({ id: 'a3', teamId: 't2', name: 'Heidi' }),
      makePlayer({ id: 'a4', teamId: 't2', name: 'Ivan' }),
      makePlayer({ id: 'a5', teamId: 't2', name: 'Judy' }),
    ];

    const lineups = syncDefaultSubsequentSets({
      set1: {
        home: ['h1', 'h2', 'h3', 'h4', 'h5'],
        away: ['a1', 'a2', 'a3', 'a4', 'a5'],
      },
      set2: {
        home: [null, null, null, null, null],
        away: [null, null, null, null, null],
      },
      set3: {
        home: [null, null, null, null, null],
        away: [null, null, null, null, null],
      },
    });

    const frames = createEmptyFrames().map((f) => {
      // Alice (homeSlot 1) wins all 3 of her frames with 2 dishes
      if (f.homeSlot === 1) {
        return { ...f, winner: 'home' as const, dish: f.setNumber <= 2 };
      }
      // Bob (homeSlot 2) wins all 3 of his frames with 0 dishes
      if (f.homeSlot === 2) {
        return { ...f, winner: 'home' as const, dish: false };
      }
      return { ...f, winner: 'away' as const, dish: false };
    });

    const fix = makeFixture({
      id: 'fix-stats',
      homeTeamId: 't1',
      awayTeamId: 't2',
      lineups,
      frames,
    });

    const { averagesTable, dishTable } = computePlayerStats(
      'Premier League',
      [t1, t2],
      players,
      [fix]
    );

    // Alice (h1), Bob (h2), and Judy (a5) all have 3 wins (100%).
    // Alice has 2 dishes so she ranks #1 in both tables.
    // Judy (a5) and Bob (h2) are tied on wins (3), win% (100%), dishes (0), and H2H (0),
    // so tie-breaker 8b.iv.2 ranks Judy (#2) above Bob (#3) because Jets (t2) won the match 9-6!
    expect(averagesTable[0].player.id).toBe('h1');
    expect(averagesTable[0].won).toBe(3);
    expect(averagesTable[0].winPercentage).toBe(100);
    expect(averagesTable[0].dishes).toBe(2);
    expect(averagesTable[0].matchesPlayed).toBe(1);

    expect(averagesTable[1].player.id).toBe('a5');
    expect(averagesTable[1].won).toBe(3);
    expect(averagesTable[2].player.id).toBe('h2');
    expect(averagesTable[2].won).toBe(3);

    // Only players with 1 or more dishes are included in the dish leaderboard
    expect(dishTable).toHaveLength(1);
    expect(dishTable[0].player.id).toBe('h1');
    expect(dishTable[0].dishes).toBe(2);
    expect(dishTable.every((row) => row.dishes > 0)).toBe(true);
  });
});

describe('leagueEngine - Date Helpers & Approval Warnings', () => {
  it('formats dates with accurate English ordinal suffixes', () => {
    expect(getOrdinalSuffix(1)).toBe('st');
    expect(getOrdinalSuffix(2)).toBe('nd');
    expect(getOrdinalSuffix(3)).toBe('rd');
    expect(getOrdinalSuffix(4)).toBe('th');
    expect(getOrdinalSuffix(11)).toBe('th');
    expect(getOrdinalSuffix(12)).toBe('th');
    expect(getOrdinalSuffix(13)).toBe('th');
    expect(getOrdinalSuffix(21)).toBe('st');
    expect(getOrdinalSuffix(22)).toBe('nd');
    expect(getOrdinalSuffix(23)).toBe('rd');
    expect(getOrdinalSuffix(31)).toBe('st');

    expect(formatMatchDate('2026-11-02')).toBe('2nd November 2026');
    expect(formatMatchDate('2026-10-31')).toBe('31st October 2026');
  });

  it('identifies past, today, and upcoming match timeframes', () => {
    expect(getMatchTimeframe('2020-01-01', 'scheduled')).toBe('past');
    expect(getMatchTimeframe('2099-12-31', 'scheduled')).toBe('upcoming');
    expect(getMatchTimeframe('2099-12-31', 'approved')).toBe('past');
  });

  it('flags missing frames and captain signatures in getScorecardApprovalWarnings', () => {
    const incompleteFix = makeFixture({
      id: 'warn-1',
      homeTeamId: 't1',
      awayTeamId: 't2',
      homeCaptainSigned: false,
      awayCaptainSigned: false,
    });
    const warnings = getScorecardApprovalWarnings(incompleteFix);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('Not all frames have been played (0 of 15 completed)');
    expect(warnings[1]).toContain('Neither team captain has signed');

    const completedFrames = createEmptyFrames().map((f) => ({
      ...f,
      winner: 'home' as const,
    }));
    const readyFix = makeFixture({
      id: 'ready-1',
      homeTeamId: 't1',
      awayTeamId: 't2',
      frames: completedFrames,
      homeCaptainSigned: true,
      awayCaptainSigned: true,
    });
    expect(getScorecardApprovalWarnings(readyFix)).toEqual([]);
  });

  it('maps frame player IDs accurately for each set', () => {
    const lineups = createEmptyLineups();
    lineups.set2.home = ['h1', 'h2', 'h3', 'h4', 'h5'];
    lineups.set2.away = ['a1', 'a2', 'a3', 'a4', 'a5'];
    const frames = createEmptyFrames();
    // Frame 6 is Set 2, Game 1: Home Slot 1 vs Away Slot 3
    const players = getFramePlayers(lineups, frames[5]);
    expect(players).toEqual({ homePlayerId: 'h1', awayPlayerId: 'a3' });
  });
});

describe('leagueEngine - Player Transfer Rules (Rules 4a, 4b, 4c and 5b)', () => {
  it('determines the halfway point of the season by date (Rule 4c)', () => {
    const f1 = makeFixture({
      id: 'fix-1',
      homeTeamId: 't1',
      awayTeamId: 't2',
      matchDate: '2026-09-01',
    });
    const f2 = makeFixture({
      id: 'fix-2',
      homeTeamId: 't1',
      awayTeamId: 't2',
      matchDate: '2026-10-01',
    });
    const f3 = makeFixture({
      id: 'fix-3',
      homeTeamId: 't1',
      awayTeamId: 't2',
      matchDate: '2026-10-31',
    });

    // Start 2026-09-01, End 2026-10-31 (60 days). Midpoint is 2026-10-01.
    const result = getSeasonHalfwayDate([f1, f2, f3], '2026-09-20');
    expect(result.startDate).toBe('2026-09-01');
    expect(result.endDate).toBe('2026-10-31');
    expect(result.halfwayDate).toBe('2026-10-01');
    expect(result.isPastHalfway).toBe(false);

    // On halfway date -> not past halfway (first half)
    expect(getSeasonHalfwayDate([f1, f2, f3], '2026-10-01').isPastHalfway).toBe(false);

    // After halfway date -> past halfway
    expect(getSeasonHalfwayDate([f1, f2, f3], '2026-10-02').isPastHalfway).toBe(true);

    // Empty fixtures
    expect(getSeasonHalfwayDate([])).toEqual({
      startDate: null,
      endDate: null,
      halfwayDate: null,
      isPastHalfway: false,
    });
  });

  it('accurately counts player appearances for a specific team', () => {
    const lineups1 = createEmptyLineups();
    lineups1.set1.home = ['p1', 'p2', 'p3', 'p4', 'p5'];
    lineups1.set1.away = ['a1', 'a2', 'a3', 'a4', 'a5'];
    const f1 = makeFixture({
      id: 'app-fix-1',
      homeTeamId: 'team-a',
      awayTeamId: 'team-b',
      status: 'approved',
      lineups: lineups1,
    });

    const lineups2 = createEmptyLineups();
    lineups2.set1.home = ['x1', 'x2', 'x3', 'x4', 'x5'];
    lineups2.set1.away = ['p1', 'y2', 'y3', 'y4', 'y5'];
    const f2 = makeFixture({
      id: 'app-fix-2',
      homeTeamId: 'team-c',
      awayTeamId: 'team-a',
      status: 'approved',
      lineups: lineups2,
    });

    // Match where player did not appear for team-a
    const lineups3 = createEmptyLineups();
    lineups3.set1.home = ['z1', 'z2', 'z3', 'z4', 'z5'];
    lineups3.set1.away = ['a1', 'a2', 'a3', 'a4', 'a5'];
    const f3 = makeFixture({
      id: 'app-fix-3',
      homeTeamId: 'team-a',
      awayTeamId: 'team-d',
      status: 'approved',
      lineups: lineups3,
    });

    // p1 made 2 appearances for team-a (once home, once away)
    expect(getPlayerAppearancesForTeam('p1', 'team-a', [f1, f2, f3])).toBe(2);
    // p1 made 0 appearances for team-b
    expect(getPlayerAppearancesForTeam('p1', 'team-b', [f1, f2, f3])).toBe(0);
    // Unregistered player made 0 appearances
    expect(getPlayerAppearancesForTeam('ghost', 'team-a', [f1, f2, f3])).toBe(0);
  });

  it('enforces transfer rules 4a and 4b based on appearances and season date', () => {
    const teamA = makeTeam({ id: 'team-a', name: 'The Crown' });
    const teamB = makeTeam({ id: 'team-b', name: 'The Lion' });
    const pWithApps = makePlayer({ id: 'p-apps', teamId: 'team-a', name: 'Dave Miller' });
    const pZeroApps = makePlayer({ id: 'p-zero', teamId: 'team-a', name: 'New Signee' });

    const lineups = createEmptyLineups();
    lineups.set1.home = ['p-apps', 'h2', 'h3', 'h4', 'h5'];
    lineups.set1.away = ['a1', 'a2', 'a3', 'a4', 'a5'];

    const fEarly = makeFixture({
      id: 'fix-early',
      homeTeamId: 'team-a',
      awayTeamId: 'team-c',
      matchDate: '2026-09-01',
      status: 'approved',
      lineups,
    });
    const fLate = makeFixture({
      id: 'fix-late',
      homeTeamId: 'team-a',
      awayTeamId: 'team-c',
      matchDate: '2026-11-30',
      status: 'scheduled',
    });

    const fixtures = [fEarly, fLate];
    // Start 2026-09-01, End 2026-11-30. Midpoint is approx 2026-10-16.

    // 1. Same team transfer -> rejected
    const sameTeam = validatePlayerTransfer(pWithApps, teamA, teamA, fixtures);
    expect(sameTeam.allowed).toBe(false);

    // 2. Rule 4a: Player with 0 appearances can transfer at ANY time (even in second half of season)
    const zeroAppsLate = validatePlayerTransfer(pZeroApps, teamA, teamB, fixtures, '2026-11-20');
    expect(zeroAppsLate.allowed).toBe(true);
    expect(zeroAppsLate.rule).toBe('4a');
    expect(zeroAppsLate.appearances).toBe(0);

    // 3. Rule 4b: Player with >= 1 appearance can transfer during the first half of the season
    const appsEarly = validatePlayerTransfer(pWithApps, teamA, teamB, fixtures, '2026-09-15');
    expect(appsEarly.allowed).toBe(true);
    expect(appsEarly.rule).toBe('4b');
    expect(appsEarly.appearances).toBe(1);

    // 4. Rule 4b: Player with >= 1 appearance is BLOCKED after the halfway date
    const appsLate = validatePlayerTransfer(pWithApps, teamA, teamB, fixtures, '2026-11-01');
    expect(appsLate.allowed).toBe(false);
    expect(appsLate.rule).toBe('4b');
    expect(appsLate.appearances).toBe(1);
    expect(appsLate.isPastHalfway).toBe(true);
    expect(appsLate.message).toContain('Transfer restricted under Rule 4b');
  });

  it('combines individual statistics when moving teams within the same division and attributes results to each team', () => {
    const teamA = makeTeam({ id: 'team-a', name: 'The Crown', division: 'Premier League' });
    const teamB = makeTeam({ id: 'team-b', name: 'The Lion', division: 'Premier League' });

    // Dave played for Team A initially, then transferred to Team B
    const dave = makePlayer({ id: 'dave', teamId: 'team-b', name: 'Dave Miller' });
    const charlie = makePlayer({ id: 'charlie', teamId: 'team-c', name: 'Charlie Opponent' });
    const teamC = makeTeam({ id: 'team-c', name: 'Castle Lagers', division: 'Premier League' });

    // Fixture 1: Dave played 3 frames for Team A, winning all 3 with 1 dish
    const lineups1 = createEmptyLineups();
    lineups1.set1.home = ['dave', 'h2', 'h3', 'h4', 'h5'];
    lineups1.set1.away = ['charlie', 'a2', 'a3', 'a4', 'a5'];
    lineups1.set2.home = ['dave', 'h2', 'h3', 'h4', 'h5'];
    lineups1.set2.away = ['a3', 'a4', 'a5', 'a2', 'charlie'];
    lineups1.set3.home = ['dave', 'h2', 'h3', 'h4', 'h5'];
    lineups1.set3.away = ['a4', 'charlie', 'a2', 'a5', 'a3'];

    const frames1 = createEmptyFrames().map((f, idx) => {
      if (idx === 0) return { ...f, winner: 'home' as const, dish: true }; // Dave vs Charlie (Set 1)
      if (idx === 5) return { ...f, winner: 'home' as const, dish: false }; // Dave vs Charlie (Set 2)
      if (idx === 10) return { ...f, winner: 'home' as const, dish: false }; // Dave vs Charlie (Set 3)
      return { ...f, winner: 'away' as const };
    });

    const f1 = makeFixture({
      id: 'fix-1',
      homeTeamId: 'team-a',
      awayTeamId: 'team-c',
      division: 'Premier League',
      status: 'approved',
      lineups: lineups1,
      frames: frames1,
    });

    // Fixture 2: Dave now plays for Team B, plays 2 frames, winning 1 and losing 1
    const lineups2 = createEmptyLineups();
    lineups2.set1.home = ['dave', 'b2', 'b3', 'b4', 'b5'];
    lineups2.set1.away = ['charlie', 'a2', 'a3', 'a4', 'a5'];
    lineups2.set2.home = ['dave', 'b2', 'b3', 'b4', 'b5'];
    lineups2.set2.away = ['a3', 'a4', 'a5', 'a2', 'charlie'];

    const frames2 = createEmptyFrames().map((f, idx) => {
      if (idx === 0) return { ...f, winner: 'home' as const }; // Dave win
      if (idx === 5) return { ...f, winner: 'away' as const }; // Dave loss
      return { ...f, winner: 'away' as const };
    });

    const f2 = makeFixture({
      id: 'fix-2',
      homeTeamId: 'team-b',
      awayTeamId: 'team-c',
      division: 'Premier League',
      status: 'approved',
      lineups: lineups2,
      frames: frames2,
    });

    const { averagesTable, dishTable } = computePlayerStats(
      'Premier League',
      [teamA, teamB, teamC],
      [dave, charlie],
      [f1, f2]
    );

    const daveStats = averagesTable.find((r) => r.player.id === 'dave');
    expect(daveStats).toBeDefined();

    // 1. Dave's individual stats are preserved across both teams:
    // 3 wins for Team A + 1 win for Team B = 4 wins
    // 0 losses for Team A + 1 loss for Team B = 1 loss
    // Total played = 5 frames, Win % = 80.0%, 1 dish
    expect(daveStats?.played).toBe(5);
    expect(daveStats?.won).toBe(4);
    expect(daveStats?.lost).toBe(1);
    expect(daveStats?.winPercentage).toBe(80);
    expect(daveStats?.dishes).toBe(1);

    // 2. Dish leaderboard preserves Dave's dish
    expect(dishTable.some((r) => r.player.id === 'dave' && r.dishes === 1)).toBe(true);

    // 3. Current team is Team B, and former teams tracks Team A
    expect(daveStats?.team.id).toBe('team-b');
    expect(daveStats?.formerTeams?.map((t) => t.id)).toContain('team-a');

    // 4. Rule 5b: Matches played for Team A do NOT count towards the 4-match requirement for Team B
    // Dave only played 1 match for Team B (f2), so matchesPlayed for Cup eligibility is 1, NOT 2!
    expect(daveStats?.matchesPlayed).toBe(1);

    // 5. Team A's results remain attributed to Team A in League Table
    const table = computeLeagueTable('Premier League', [teamA, teamB, teamC], [f1, f2]);
    const teamARow = table.find((r) => r.team.id === 'team-a');
    const teamBRow = table.find((r) => r.team.id === 'team-b');

    // Team A won 3 frames in f1 (from Dave's wins), so Team A has 3 framesFor
    expect(teamARow?.framesFor).toBe(3);
    // Team B won 1 frame in f2 (from Dave's win), so Team B has 1 frameFor
    expect(teamBRow?.framesFor).toBe(1);
  });
  it('keeps old statistics in the previous division when transferring across divisions', () => {
    const teamDiv1 = makeTeam({ id: 'team-d1', name: 'Div 1 Rovers', division: 'Division 1' });
    const teamPrem = makeTeam({ id: 'team-prem', name: 'Premier Stars', division: 'Premier League' });
    const opponentD1 = makeTeam({ id: 'opp-d1', name: 'Div 1 Opponent', division: 'Division 1' });
    const opponentPrem = makeTeam({ id: 'opp-prem', name: 'Premier Opponent', division: 'Premier League' });

    // Player Dave played for Div 1 Rovers, then transferred across divisions to Premier Stars
    const dave = makePlayer({ id: 'dave-cross', teamId: 'team-prem', name: 'Dave Cross' });
    const pD1 = makePlayer({ id: 'p-d1', teamId: 'opp-d1', name: 'Player D1' });
    const pPrem = makePlayer({ id: 'p-prem', teamId: 'opp-prem', name: 'Player Prem' });

    // Fixture in Division 1 where Dave played for teamDiv1
    const lineupsD1 = createEmptyLineups();
    lineupsD1.set1.home = ['dave-cross', 'h2', 'h3', 'h4', 'h5'];
    lineupsD1.set1.away = ['p-d1', 'a2', 'a3', 'a4', 'a5'];
    const framesD1 = createEmptyFrames().map((f, idx) => {
      if (idx === 0) return { ...f, winner: 'home' as const, dish: true };
      return { ...f, winner: 'away' as const };
    });
    const fixD1 = makeFixture({
      id: 'fix-div1',
      homeTeamId: 'team-d1',
      awayTeamId: 'opp-d1',
      division: 'Division 1',
      status: 'approved',
      lineups: lineupsD1,
      frames: framesD1,
    });

    // Fixture in Premier League where Dave plays for teamPrem
    const lineupsPrem = createEmptyLineups();
    lineupsPrem.set1.home = ['dave-cross', 'b2', 'b3', 'b4', 'b5'];
    lineupsPrem.set1.away = ['p-prem', 'a2', 'a3', 'a4', 'a5'];
    const framesPrem = createEmptyFrames().map((f, idx) => {
      if (idx === 0) return { ...f, winner: 'home' as const };
      return { ...f, winner: 'away' as const };
    });
    const fixPrem = makeFixture({
      id: 'fix-prem',
      homeTeamId: 'team-prem',
      awayTeamId: 'opp-prem',
      division: 'Premier League',
      status: 'approved',
      lineups: lineupsPrem,
      frames: framesPrem,
    });

    // 1. In Premier League Player Stats:
    // Stats are NOT counted across divisions — only Premier League frames count for Premier Stars
    const { averagesTable: premAverages, dishTable: premDishes } = computePlayerStats(
      'Premier League',
      [teamDiv1, teamPrem, opponentD1, opponentPrem],
      [dave, pD1, pPrem],
      [fixD1, fixPrem]
    );

    const davePremStats = premAverages.find((r) => r.player.id === 'dave-cross');
    expect(davePremStats).toBeDefined();
    expect(davePremStats?.played).toBe(1);
    expect(davePremStats?.won).toBe(1);
    expect(davePremStats?.dishes).toBe(0); // Dave's dish was in Division 1, not Premier League
    expect(davePremStats?.team.id).toBe('team-prem');
    expect(davePremStats?.matchesPlayed).toBe(1);
    expect(premDishes.some((r) => r.player.id === 'dave-cross')).toBe(false);

    // 2. In Division 1 Player Stats:
    // Old stats stay in that division under the team they played for (Div 1 Rovers)
    const { averagesTable: d1Averages, dishTable: d1Dishes } = computePlayerStats(
      'Division 1',
      [teamDiv1, teamPrem, opponentD1, opponentPrem],
      [dave, pD1, pPrem],
      [fixD1, fixPrem]
    );

    const daveD1Stats = d1Averages.find((r) => r.player.id === 'dave-cross');
    expect(daveD1Stats).toBeDefined();
    expect(daveD1Stats?.played).toBe(1);
    expect(daveD1Stats?.won).toBe(1);
    expect(daveD1Stats?.dishes).toBe(1);
    expect(daveD1Stats?.team.id).toBe('team-d1'); // Attributed to the team he played for in Division 1
    expect(d1Dishes.some((r) => r.player.id === 'dave-cross' && r.dishes === 1)).toBe(true);
  });

  it('maintains 100% accurate league tables and team statistics before, during, and after player transfers', () => {
    const teamA = makeTeam({ id: 'team-a', name: 'The Crown', division: 'Premier League' });
    const teamB = makeTeam({ id: 'team-b', name: 'The Lion', division: 'Premier League' });
    const teamC = makeTeam({ id: 'team-c', name: 'Castle Lagers', division: 'Premier League' });
    const teamD = makeTeam({ id: 'team-d', name: 'Sea View', division: 'Premier League' });
    const allTeams = [teamA, teamB, teamC, teamD];

    // Player Dave initially plays for Team A
    let dave = makePlayer({ id: 'dave', teamId: 'team-a', name: 'Dave Miller' });
    const playerC = makePlayer({ id: 'p-c', teamId: 'team-c', name: 'Chris Cue' });
    const playerD = makePlayer({ id: 'p-d', teamId: 'team-d', name: 'Dan Double' });

    // Week 1 Match 1: Team A beats Team C (9 - 6)
    // Dave plays 3 frames for Team A, winning all 3
    const lineups1 = createEmptyLineups();
    lineups1.set1.home = ['dave', 'h2', 'h3', 'h4', 'h5'];
    lineups1.set1.away = ['p-c', 'c2', 'c3', 'c4', 'c5'];
    lineups1.set2.home = ['dave', 'h2', 'h3', 'h4', 'h5'];
    lineups1.set2.away = ['c3', 'c4', 'c5', 'c2', 'p-c'];
    lineups1.set3.home = ['dave', 'h2', 'h3', 'h4', 'h5'];
    lineups1.set3.away = ['c4', 'p-c', 'c2', 'c5', 'c3'];

    // 9 home wins, 6 away wins
    const frames1 = createEmptyFrames().map((f, idx) => ({
      ...f,
      winner: idx < 9 ? ('home' as const) : ('away' as const),
    }));

    const f1 = makeFixture({
      id: 'fix-1',
      homeTeamId: 'team-a',
      awayTeamId: 'team-c',
      division: 'Premier League',
      matchDate: '2026-11-02',
      weekNumber: 1,
      status: 'approved',
      lineups: lineups1,
      frames: frames1,
    });

    // Week 1 Match 2: Team B loses to Team D (7 - 8)
    const lineups2 = createEmptyLineups();
    const frames2 = createEmptyFrames().map((f, idx) => ({
      ...f,
      winner: idx < 7 ? ('home' as const) : ('away' as const),
    }));

    const f2 = makeFixture({
      id: 'fix-2',
      homeTeamId: 'team-b',
      awayTeamId: 'team-d',
      division: 'Premier League',
      matchDate: '2026-11-02',
      weekNumber: 1,
      status: 'approved',
      lineups: lineups2,
      frames: frames2,
    });

    // Baseline: Table & Player Stats before transfer
    const { averagesTable: statsBefore } = computePlayerStats('Premier League', allTeams, [dave, playerC, playerD], [f1, f2]);
    const daveStatsBefore = statsBefore.find((r) => r.player.id === 'dave')!;
    expect(daveStatsBefore.played).toBe(3);
    expect(daveStatsBefore.won).toBe(2);
    expect(daveStatsBefore.lost).toBe(1);
    expect(daveStatsBefore.team.id).toBe('team-a');

    const tableBefore = computeLeagueTable('Premier League', allTeams, [f1, f2]);
    const rowABefore = tableBefore.find((r) => r.team.id === 'team-a')!;
    const rowBBefore = tableBefore.find((r) => r.team.id === 'team-b')!;
    const rowCBefore = tableBefore.find((r) => r.team.id === 'team-c')!;
    const rowDBefore = tableBefore.find((r) => r.team.id === 'team-d')!;

    // League points formula (Rule 2): 2 pts for match win + 1 bonus pt per 3 frames won
    // Team A: 2 win pts + 3 bonus pts (9 frames) = 5 pts
    // Team B: 0 win pts + 2 bonus pts (7 frames) = 2 pts
    // Team C: 0 win pts + 2 bonus pts (6 frames) = 2 pts
    // Team D: 2 win pts + 2 bonus pts (8 frames) = 4 pts
    expect(rowABefore).toMatchObject({ played: 1, won: 1, lost: 0, points: 5, framesFor: 9, framesAgainst: 6, frameDiff: 3, form: ['W'] });
    expect(rowBBefore).toMatchObject({ played: 1, won: 0, lost: 1, points: 2, framesFor: 7, framesAgainst: 8, frameDiff: -1, form: ['L'] });
    expect(rowCBefore).toMatchObject({ played: 1, won: 0, lost: 1, points: 2, framesFor: 6, framesAgainst: 9, frameDiff: -3, form: ['L'] });
    expect(rowDBefore).toMatchObject({ played: 1, won: 1, lost: 0, points: 4, framesFor: 8, framesAgainst: 7, frameDiff: 1, form: ['W'] });

    // === ACTION: Dave transfers to Team B ===
    dave = { ...dave, teamId: 'team-b' };

    // Standings immediately after transfer (no new matches played yet):
    // Verifies that transferring a player does not alter past team points or frame scores
    const tableImmediate = computeLeagueTable('Premier League', allTeams, [f1, f2]);
    const rowAImmediate = tableImmediate.find((r) => r.team.id === 'team-a')!;
    const rowBImmediate = tableImmediate.find((r) => r.team.id === 'team-b')!;

    expect(rowAImmediate).toEqual(rowABefore);
    expect(rowBImmediate).toEqual(rowBBefore);

    // Week 2 Match: Team B plays Team C (with Dave in Team B\'s lineup)
    // Team B wins 10 - 5 (with Dave winning his frames)
    const lineups3 = createEmptyLineups();
    lineups3.set1.home = ['dave', 'b2', 'b3', 'b4', 'b5'];
    lineups3.set1.away = ['p-c', 'c2', 'c3', 'c4', 'c5'];
    const frames3 = createEmptyFrames().map((f, idx) => ({
      ...f,
      winner: idx < 10 ? ('home' as const) : ('away' as const),
    }));

    const f3 = makeFixture({
      id: 'fix-3',
      homeTeamId: 'team-b',
      awayTeamId: 'team-c',
      division: 'Premier League',
      matchDate: '2026-11-09',
      weekNumber: 2,
      status: 'approved',
      lineups: lineups3,
      frames: frames3,
    });

    const tableAfter = computeLeagueTable('Premier League', allTeams, [f1, f2, f3]);
    const rowAAfter = tableAfter.find((r) => r.team.id === 'team-a')!;
    const rowBAfter = tableAfter.find((r) => r.team.id === 'team-b')!;
    const rowCAfter = tableAfter.find((r) => r.team.id === 'team-c')!;

    // Team A remains completely unchanged from Week 1 (1 played, 1 won, 5 pts, 9-6 frames)
    expect(rowAAfter).toMatchObject({
      played: 1,
      won: 1,
      lost: 0,
      points: 5,
      framesFor: 9,
      framesAgainst: 6,
      frameDiff: 3,
      form: ['W'],
    });

    // Team B has gained 1 win and 5 pts in Week 2 (total: 2 played, 1 won, 1 lost, 7 pts, 17-13 frames, diff +4)
    expect(rowBAfter).toMatchObject({
      played: 2,
      won: 1,
      lost: 1,
      points: 7,
      framesFor: 17,
      framesAgainst: 13,
      frameDiff: 4,
      form: ['L', 'W'],
    });

    // Team C has played 2, lost 2, 3 pts (2 in Week 1 + 1 in Week 2), 11-19 frames, diff -8
    expect(rowCAfter).toMatchObject({
      played: 2,
      won: 0,
      lost: 2,
      points: 3,
      framesFor: 11,
      framesAgainst: 19,
      frameDiff: -8,
      form: ['L', 'L'],
    });
  });
});

describe('leagueEngine - Walkovers (Rule 8)', () => {
  it('awards a 15–0 walkover win with maximum 7 points to the non-offending team (Rule 8b)', () => {
    const homeTeam = makeTeam({ id: 'team-home', name: 'The Crown', division: 'Premier League' });
    const awayTeam = makeTeam({ id: 'team-away', name: 'The Lion', division: 'Premier League' });

    const fixture = makeFixture({
      id: 'fix-wo-1',
      homeTeamId: 'team-home',
      awayTeamId: 'team-away',
      division: 'Premier League',
      status: 'scheduled',
    });

    const p1 = makePlayer({ id: 'p1', teamId: 'team-home', name: 'Player 1' });
    const p2 = makePlayer({ id: 'p2', teamId: 'team-home', name: 'Player 2' });
    const p3 = makePlayer({ id: 'p3', teamId: 'team-home', name: 'Player 3' });
    const p4 = makePlayer({ id: 'p4', teamId: 'team-home', name: 'Player 4' });
    const p5 = makePlayer({ id: 'p5', teamId: 'team-home', name: 'Player 5' });

    // Admin selects the first 5 players, auto-filling Sets 1, 2 and 3 (3 frames each = 15 frames)
    const winningPlayerIds = [
      p1.id, p2.id, p3.id, p4.id, p5.id, // Set 1
      p1.id, p2.id, p3.id, p4.id, p5.id, // Set 2
      p1.id, p2.id, p3.id, p4.id, p5.id, // Set 3
    ];

    const walkoverFix = awardWalkoverToFixture(
      fixture,
      'home',
      winningPlayerIds,
      'Away team unable to field a squad'
    );

    expect(isWalkoverFixture(walkoverFix)).toBe(true);
    const wo = getFixtureWalkover(walkoverFix);
    expect(wo?.awardedTo).toBe('home');
    expect(wo?.defaultingTeamId).toBe('team-away');
    expect(wo?.reason).toBe('Away team unable to field a squad');

    // Verify 15 frames won by home team with 0 dishes
    expect(walkoverFix.frames).toHaveLength(15);
    expect(walkoverFix.frames.every((f) => f.winner === 'home')).toBe(true);
    expect(walkoverFix.frames.every((f) => f.dish === false)).toBe(true);

    // Verify status is approved and signed by both
    expect(walkoverFix.status).toBe('approved');
    expect(walkoverFix.homeCaptainSigned).toBe(true);
    expect(walkoverFix.awayCaptainSigned).toBe(true);
    expect(walkoverFix.homeSet1Locked).toBe(true);
    expect(walkoverFix.awaySet1Locked).toBe(true);

    // Score calculation: 15 frames won = 2 win points + 5 bonus points = 7 points
    const score = calculateMatchScore(walkoverFix);
    expect(score.homeFrames).toBe(15);
    expect(score.awayFrames).toBe(0);
    expect(score.homePoints).toBe(7);
    expect(score.awayPoints).toBe(0);
    expect(score.matchWinner).toBe('home');

    // League table verification (Rule 8b & 8d)
    const table = computeLeagueTable('Premier League', [homeTeam, awayTeam], [walkoverFix]);
    const homeRow = table.find((r) => r.team.id === 'team-home')!;
    const awayRow = table.find((r) => r.team.id === 'team-away')!;

    expect(homeRow).toMatchObject({
      played: 1,
      won: 1,
      lost: 0,
      points: 7,
      framesFor: 15,
      framesAgainst: 0,
      frameDiff: 15,
      form: ['W'],
    });

    expect(awayRow).toMatchObject({
      played: 1,
      won: 0,
      lost: 1,
      points: 0,
      framesFor: 0,
      framesAgainst: 15,
      frameDiff: -15,
      form: ['L'],
    });
  });

  it('allocates the 15 frame wins to winning squad players and does not penalise defaulting players (Rule 8c & 8d)', () => {
    const homeTeam = makeTeam({ id: 'team-home', name: 'The Crown', division: 'Premier League' });
    const awayTeam = makeTeam({ id: 'team-away', name: 'The Lion', division: 'Premier League' });

    const fixture = makeFixture({
      id: 'fix-wo-2',
      homeTeamId: 'team-home',
      awayTeamId: 'team-away',
      division: 'Premier League',
      status: 'scheduled',
    });

    // 5 players on winning home team
    const h1 = makePlayer({ id: 'h1', teamId: 'team-home', name: 'Home One' });
    const h2 = makePlayer({ id: 'h2', teamId: 'team-home', name: 'Home Two' });
    const h3 = makePlayer({ id: 'h3', teamId: 'team-home', name: 'Home Three' });
    const h4 = makePlayer({ id: 'h4', teamId: 'team-home', name: 'Home Four' });
    const h5 = makePlayer({ id: 'h5', teamId: 'team-home', name: 'Home Five' });

    // 2 players on defaulting away team
    const a1 = makePlayer({ id: 'a1', teamId: 'team-away', name: 'Away One' });
    const a2 = makePlayer({ id: 'a2', teamId: 'team-away', name: 'Away Two' });

    const allPlayers = [h1, h2, h3, h4, h5, a1, a2];

    const winningPlayerIds = [
      h1.id, h2.id, h3.id, h4.id, h5.id, // Set 1 (1 frame each)
      h1.id, h2.id, h3.id, h4.id, h5.id, // Set 2 (1 frame each)
      h1.id, h2.id, h3.id, h4.id, h5.id, // Set 3 (1 frame each)
    ];

    const walkoverFix = awardWalkoverToFixture(
      fixture,
      'home',
      winningPlayerIds,
      'Away conceded'
    );

    const { averagesTable } = computePlayerStats(
      'Premier League',
      [homeTeam, awayTeam],
      allPlayers,
      [walkoverFix]
    );

    // Rule 8c: Each of the 5 winning squad players receives 3 played, 3 won (100% win rate)
    [h1, h2, h3, h4, h5].forEach((player) => {
      const stats = averagesTable.find((r) => r.player.id === player.id)!;
      expect(stats).toBeDefined();
      expect(stats.played).toBe(3);
      expect(stats.won).toBe(3);
      expect(stats.lost).toBe(0);
      expect(stats.winPercentage).toBe(100);
      expect(stats.dishes).toBe(0);
      // Cup eligibility (Rule 5b): 1 match played towards minimum 4
      expect(stats.matchesPlayed).toBe(1);
    });

    // Rule 8d: Defaulting players did NOT participate, so they have 0 played and 0 losses (excluded from averagesTable)
    [a1, a2].forEach((player) => {
      const stats = averagesTable.find((r) => r.player.id === player.id);
      expect(stats).toBeUndefined();
    });
  });

  it('supports walkovers awarded to away teams', () => {
    const homeTeam = makeTeam({ id: 'team-home', name: 'The Crown', division: 'Premier League' });
    const awayTeam = makeTeam({ id: 'team-away', name: 'The Lion', division: 'Premier League' });

    const fixture = makeFixture({
      id: 'fix-wo-away',
      homeTeamId: 'team-home',
      awayTeamId: 'team-away',
      division: 'Premier League',
      status: 'scheduled',
    });

    const a1 = makePlayer({ id: 'a1', teamId: 'team-away', name: 'Away One' });
    const a2 = makePlayer({ id: 'a2', teamId: 'team-away', name: 'Away Two' });
    const a3 = makePlayer({ id: 'a3', teamId: 'team-away', name: 'Away Three' });
    const a4 = makePlayer({ id: 'a4', teamId: 'team-away', name: 'Away Four' });
    const a5 = makePlayer({ id: 'a5', teamId: 'team-away', name: 'Away Five' });
    const winningPlayerIds = [a1.id, a2.id, a3.id, a4.id, a5.id, a1.id, a2.id, a3.id, a4.id, a5.id, a1.id, a2.id, a3.id, a4.id, a5.id];

    const walkoverFix = awardWalkoverToFixture(fixture, 'away', winningPlayerIds, 'Home team forfeited');

    const score = calculateMatchScore(walkoverFix);
    expect(score.awayFrames).toBe(15);
    expect(score.homeFrames).toBe(0);
    expect(score.awayPoints).toBe(7);
    expect(score.homePoints).toBe(0);
    expect(score.matchWinner).toBe('away');

    const table = computeLeagueTable('Premier League', [homeTeam, awayTeam], [walkoverFix]);
    const awayRow = table.find((r) => r.team.id === 'team-away')!;
    const homeRow = table.find((r) => r.team.id === 'team-home')!;

    expect(awayRow.points).toBe(7);
    expect(awayRow.framesFor).toBe(15);
    expect(homeRow.points).toBe(0);
    expect(homeRow.framesAgainst).toBe(15);
  });

  it('awards walkovers in knockout fixtures correctly', () => {
    const koFixture = makeFixture({
      id: 'fix-ko-wo',
      homeTeamId: 'team-home',
      awayTeamId: 'team-away',
      matchType: 'knockout',
      competitionName: 'Division 1 Cup',
      round: 'Semi-Final',
      knockoutFormat: 'first_to_8',
      status: 'scheduled',
    });

    const h1 = makePlayer({ id: 'h1', teamId: 'team-home', name: 'Home One' });
    const h2 = makePlayer({ id: 'h2', teamId: 'team-home', name: 'Home Two' });
    const h3 = makePlayer({ id: 'h3', teamId: 'team-home', name: 'Home Three' });
    const h4 = makePlayer({ id: 'h4', teamId: 'team-home', name: 'Home Four' });
    const h5 = makePlayer({ id: 'h5', teamId: 'team-home', name: 'Home Five' });
    const winningPlayerIds = [h1.id, h2.id, h3.id, h4.id, h5.id, h1.id, h2.id, h3.id, h4.id, h5.id, h1.id, h2.id, h3.id, h4.id, h5.id];

    const walkoverFix = awardWalkoverToFixture(koFixture, 'home', winningPlayerIds, 'Opponent forfeited semi-final');

    const score = calculateMatchScore(walkoverFix);
    expect(score.isKnockout).toBe(true);
    expect(score.homeFrames).toBe(15);
    expect(score.awayFrames).toBe(0);
    expect(score.homePoints).toBe(0); // Knockout fixtures award 0 league points
    expect(score.isDecided).toBe(true);
    expect(score.matchWinner).toBe('home');
  });

  it('rejects awarding walkover to a fixture that is already live, submitted or approved', () => {
    const liveFix = makeFixture({ id: 'f-live', homeTeamId: 'team-h', awayTeamId: 'team-a', status: 'live' });
    const submittedFix = makeFixture({ id: 'f-sub', homeTeamId: 'team-h', awayTeamId: 'team-a', status: 'submitted' });
    const approvedFix = makeFixture({ id: 'f-app', homeTeamId: 'team-h', awayTeamId: 'team-a', status: 'approved' });
    const valid5 = ['p1', 'p2', 'p3', 'p4', 'p5', 'p1', 'p2', 'p3', 'p4', 'p5', 'p1', 'p2', 'p3', 'p4', 'p5'];

    expect(() => awardWalkoverToFixture(liveFix, 'home', valid5)).toThrow(/scheduled fixtures that have not yet been played/i);
    expect(() => awardWalkoverToFixture(submittedFix, 'home', valid5)).toThrow(/scheduled fixtures that have not yet been played/i);
    expect(() => awardWalkoverToFixture(approvedFix, 'home', valid5)).toThrow(/scheduled fixtures that have not yet been played/i);
  });

  it('rejects awarding walkover if fewer than 5 starting players are selected or if duplicates exist', () => {
    const schedFix = makeFixture({ id: 'f-sched', homeTeamId: 'team-h', awayTeamId: 'team-a', status: 'scheduled' });

    // Fewer than 5 players selected
    expect(() =>
      awardWalkoverToFixture(schedFix, 'home', ['p1', 'p2', null, null, null])
    ).toThrow(/requires 5 starting players/i);

    // 5 players with duplicates
    expect(() =>
      awardWalkoverToFixture(schedFix, 'home', ['p1', 'p1', 'p2', 'p3', 'p4'])
    ).toThrow(/must be distinct squad players/i);
  });

  it('rejects awarding walkover if substitutions in Set 2 or Set 3 change player order', () => {
    const schedFix = makeFixture({ id: 'f-sched', homeTeamId: 'team-h', awayTeamId: 'team-a', status: 'scheduled' });

    // Set 1: p1, p2, p3, p4, p5
    // Set 2 has p2 in slot 1 and p1 in slot 2 (shuffled order!)
    const invalidSet2 = [
      'p1', 'p2', 'p3', 'p4', 'p5',
      'p2', 'p1', 'p3', 'p4', 'p5',
      'p1', 'p2', 'p3', 'p4', 'p5',
    ];

    expect(() =>
      awardWalkoverToFixture(schedFix, 'home', invalidSet2)
    ).toThrow(/cannot change positions/i);

    // Set 3 has p1 in slot 2 (p1 played in slot 1 in Set 2)
    const invalidSet3 = [
      'p1', 'p2', 'p3', 'p4', 'p5',
      'p1', 'p2', 'p3', 'p4', 'p5',
      'p6', 'p1', 'p3', 'p4', 'p5',
    ];

    expect(() =>
      awardWalkoverToFixture(schedFix, 'home', invalidSet3)
    ).toThrow(/cannot change positions/i);

    // However, if p1 was subbed out in Set 2 (replaced by p6), p1 CAN return in Set 3 in a different position (e.g. slot 2)
    const validSet3ReturnDifferentPos = [
      'p1', 'p2', 'p3', 'p4', 'p5',
      'p6', 'p2', 'p3', 'p4', 'p5',
      'p6', 'p1', 'p3', 'p4', 'p5',
    ];

    expect(() =>
      awardWalkoverToFixture(schedFix, 'home', validSet3ReturnDifferentPos)
    ).not.toThrow();
  });

  it('syncDefaultSubsequentSets preserves the walkover property', () => {
    const lineups = createEmptyLineups();
    lineups.set1.home = ['p1', 'p2', 'p3', 'p4', 'p5'];
    lineups.walkover = {
      awardedTo: 'home',
      defaultingTeamId: 'team-away',
      awardedAt: new Date().toISOString(),
    };

    const synced = syncDefaultSubsequentSets(lineups);
    expect(synced.walkover).toBeDefined();
    expect(synced.walkover?.awardedTo).toBe('home');
    expect(synced.walkover?.defaultingTeamId).toBe('team-away');
  });

  it('accurately calculates player stats when walkover includes substitutes and returning players', () => {
    const homeTeam = makeTeam({ id: 'team-home', name: 'The Crown', division: 'Premier League' });
    const awayTeam = makeTeam({ id: 'team-away', name: 'The Lion', division: 'Premier League' });

    const fixture = makeFixture({
      id: 'fix-wo-subs',
      homeTeamId: 'team-home',
      awayTeamId: 'team-away',
      division: 'Premier League',
      status: 'scheduled',
    });

    const h1 = makePlayer({ id: 'h1', teamId: 'team-home', name: 'Harry One' });
    const h2 = makePlayer({ id: 'h2', teamId: 'team-home', name: 'Harry Two' });
    const h3 = makePlayer({ id: 'h3', teamId: 'team-home', name: 'Harry Three' });
    const h4 = makePlayer({ id: 'h4', teamId: 'team-home', name: 'Harry Four' });
    const h5 = makePlayer({ id: 'h5', teamId: 'team-home', name: 'Harry Five' });
    const hSub = makePlayer({ id: 'h-sub', teamId: 'team-home', name: 'Harry Sub' });
    const a1 = makePlayer({ id: 'a1', teamId: 'team-away', name: 'Andy Defaulter' });

    // Set 1: h1..h5
    // Set 2: h-sub replaces h1 in slot 1
    // Set 3: h1 returns to slot 1
    const winningPlayerIds = [
      h1.id, h2.id, h3.id, h4.id, h5.id,
      hSub.id, h2.id, h3.id, h4.id, h5.id,
      h1.id, h2.id, h3.id, h4.id, h5.id,
    ];

    const walkoverFix = awardWalkoverToFixture(fixture, 'home', winningPlayerIds, 'Walkover with sub');

    const { averagesTable } = computePlayerStats(
      'Premier League',
      [homeTeam, awayTeam],
      [h1, h2, h3, h4, h5, hSub, a1],
      [walkoverFix]
    );

    // h1 played in Set 1 and Set 3 (2 frames, 2 wins, 1 match)
    const h1Stats = averagesTable.find((r) => r.player.id === 'h1')!;
    expect(h1Stats).toBeDefined();
    expect(h1Stats.played).toBe(2);
    expect(h1Stats.won).toBe(2);
    expect(h1Stats.lost).toBe(0);
    expect(h1Stats.winPercentage).toBe(100);
    expect(h1Stats.matchesPlayed).toBe(1);

    // hSub played in Set 2 only (1 frame, 1 win, 1 match)
    const hSubStats = averagesTable.find((r) => r.player.id === 'h-sub')!;
    expect(hSubStats).toBeDefined();
    expect(hSubStats.played).toBe(1);
    expect(hSubStats.won).toBe(1);
    expect(hSubStats.lost).toBe(0);
    expect(hSubStats.winPercentage).toBe(100);
    expect(hSubStats.matchesPlayed).toBe(1);

    // h2..h5 played in all 3 sets (3 frames each)
    [h2, h3, h4, h5].forEach((p) => {
      const pStats = averagesTable.find((r) => r.player.id === p.id)!;
      expect(pStats).toBeDefined();
      expect(pStats.played).toBe(3);
      expect(pStats.won).toBe(3);
      expect(pStats.lost).toBe(0);
      expect(pStats.winPercentage).toBe(100);
      expect(pStats.matchesPlayed).toBe(1);
    });

    // Defaulting players receive 0 appearances and 0 losses
    expect(averagesTable.find((r) => r.player.id === 'a1')).toBeUndefined();
  });

  it('integrates walkovers seamlessly into cumulative league tables across multiple match weeks', () => {
    const teamA = makeTeam({ id: 'team-a', name: 'Alpha Hawks', division: 'Premier League' });
    const teamB = makeTeam({ id: 'team-b', name: 'Beta Bears', division: 'Premier League' });
    const teamC = makeTeam({ id: 'team-c', name: 'Charlie Crows', division: 'Premier League' });
    const teamD = makeTeam({ id: 'team-d', name: 'Delta Dogs', division: 'Premier League' });

    const allTeams = [teamA, teamB, teamC, teamD];

    // Week 1: Regular Match - Team A beats Team B 8-7 (Team A gets 4 pts: 2 win + 2 bonus; Team B gets 2 pts: 2 bonus)
    const w1Frames = createEmptyFrames().map((f, i) => ({
      ...f,
      winner: (i < 8 ? 'home' : 'away') as 'home' | 'away',
      dish: false,
    }));
    const fixW1 = makeFixture({
      id: 'fix-w1-a-b',
      homeTeamId: 'team-a',
      awayTeamId: 'team-b',
      division: 'Premier League',
      status: 'approved',
      frames: w1Frames,
      matchDate: '2026-10-12',
    });

    // Week 2 Match 1: Walkover - Team A awarded 15-0 walkover against Team C (Team A gets 7 pts; Team C gets 0 pts)
    const schedFixW2 = makeFixture({
      id: 'fix-w2-a-c',
      homeTeamId: 'team-a',
      awayTeamId: 'team-c',
      division: 'Premier League',
      status: 'scheduled',
      matchDate: '2026-10-19',
    });
    const fixW2Walkover = awardWalkoverToFixture(
      schedFixW2,
      'home',
      ['p1', 'p2', 'p3', 'p4', 'p5', 'p1', 'p2', 'p3', 'p4', 'p5', 'p1', 'p2', 'p3', 'p4', 'p5'],
      'Team C defaulted'
    );

    // Week 2 Match 2: Regular Match - Team B beats Team D 10-5 (Team B gets 5 pts: 2 win + 3 bonus; Team D gets 1 pt: 1 bonus)
    const w2FramesBD = createEmptyFrames().map((f, i) => ({
      ...f,
      winner: (i < 10 ? 'home' : 'away') as 'home' | 'away',
      dish: false,
    }));
    const fixW2BD = makeFixture({
      id: 'fix-w2-b-d',
      homeTeamId: 'team-b',
      awayTeamId: 'team-d',
      division: 'Premier League',
      status: 'approved',
      frames: w2FramesBD,
      matchDate: '2026-10-19',
    });

    const table = computeLeagueTable('Premier League', allTeams, [fixW1, fixW2Walkover, fixW2BD]);

    // Table should have all 4 teams ranked:
    // 1st: Team A: Played 2, Won 2, Lost 0, Points 11 (4 + 7), Frames For 23 (8 + 15), Frames Against 7 (7 + 0), Diff +16
    const rowA = table[0];
    expect(rowA.team.id).toBe('team-a');
    expect(rowA.played).toBe(2);
    expect(rowA.won).toBe(2);
    expect(rowA.lost).toBe(0);
    expect(rowA.points).toBe(11);
    expect(rowA.framesFor).toBe(23);
    expect(rowA.framesAgainst).toBe(7);
    expect(rowA.frameDiff).toBe(16);
    expect(rowA.form).toEqual(['W', 'W']);

    // 2nd: Team B: Played 2, Won 1, Lost 1, Points 7 (2 + 5), Frames For 17 (7 + 10), Frames Against 13 (8 + 5), Diff +4
    const rowB = table[1];
    expect(rowB.team.id).toBe('team-b');
    expect(rowB.played).toBe(2);
    expect(rowB.won).toBe(1);
    expect(rowB.lost).toBe(1);
    expect(rowB.points).toBe(7);
    expect(rowB.framesFor).toBe(17);
    expect(rowB.framesAgainst).toBe(13);
    expect(rowB.frameDiff).toBe(4);
    expect(rowB.form).toEqual(['L', 'W']);

    // 3rd: Team D: Played 1, Won 0, Lost 1, Points 1, Frames For 5, Frames Against 10, Diff -5
    const rowD = table[2];
    expect(rowD.team.id).toBe('team-d');
    expect(rowD.played).toBe(1);
    expect(rowD.won).toBe(0);
    expect(rowD.lost).toBe(1);
    expect(rowD.points).toBe(1);
    expect(rowD.framesFor).toBe(5);
    expect(rowD.framesAgainst).toBe(10);
    expect(rowD.frameDiff).toBe(-5);
    expect(rowD.form).toEqual(['L']);

    // 4th: Team C: Played 1, Won 0, Lost 1 (via walkover), Points 0, Frames For 0, Frames Against 15, Diff -15
    const rowC = table[3];
    expect(rowC.team.id).toBe('team-c');
    expect(rowC.played).toBe(1);
    expect(rowC.won).toBe(0);
    expect(rowC.lost).toBe(1);
    expect(rowC.points).toBe(0);
    expect(rowC.framesFor).toBe(0);
    expect(rowC.framesAgainst).toBe(15);
    expect(rowC.frameDiff).toBe(-15);
    expect(rowC.form).toEqual(['L']);
  });

  it('accumulates individual player averages across regular and walkover fixtures combined', () => {
    const teamA = makeTeam({ id: 'team-a', name: 'Alpha Hawks', division: 'Premier League' });
    const teamB = makeTeam({ id: 'team-b', name: 'Beta Bears', division: 'Premier League' });
    const teamC = makeTeam({ id: 'team-c', name: 'Charlie Crows', division: 'Premier League' });

    const p1 = makePlayer({ id: 'p1', teamId: 'team-a', name: 'Paul Premier' });
    const allPlayers = [p1];

    // Fixture 1: Regular Match where p1 plays in frames 1, 6 and 11, winning 2 and losing 1
    const lineups1 = createEmptyLineups();
    lineups1.set1.home = [p1.id, 'p2', 'p3', 'p4', 'p5'];
    lineups1.set2.home = [p1.id, 'p2', 'p3', 'p4', 'p5'];
    lineups1.set3.home = [p1.id, 'p2', 'p3', 'p4', 'p5'];

    const frames1 = createEmptyFrames().map((f) => {
      // p1 plays frame 1 (homeSlot 1, set 1), frame 6 (set 2, slot 1), frame 11 (set 3, slot 1)
      if (f.frameNumber === 1) return { ...f, winner: 'home' as const, dish: true };
      if (f.frameNumber === 6) return { ...f, winner: 'home' as const, dish: false };
      if (f.frameNumber === 11) return { ...f, winner: 'away' as const, dish: false };
      return { ...f, winner: 'home' as const, dish: false };
    });

    const fix1 = makeFixture({
      id: 'fix-1-reg',
      homeTeamId: 'team-a',
      awayTeamId: 'team-b',
      division: 'Premier League',
      status: 'approved',
      lineups: lineups1,
      frames: frames1,
      matchDate: '2026-10-12',
    });

    // Fixture 2: Walkover Match where p1 is assigned 3 frames (winning all 3)
    const schedFix2 = makeFixture({
      id: 'fix-2-wo',
      homeTeamId: 'team-a',
      awayTeamId: 'team-c',
      division: 'Premier League',
      status: 'scheduled',
      matchDate: '2026-10-19',
    });
    const fix2Walkover = awardWalkoverToFixture(
      schedFix2,
      'home',
      [p1.id, 'p2', 'p3', 'p4', 'p5', p1.id, 'p2', 'p3', 'p4', 'p5', p1.id, 'p2', 'p3', 'p4', 'p5'],
      'Walkover'
    );

    const { averagesTable, dishTable } = computePlayerStats(
      'Premier League',
      [teamA, teamB, teamC],
      allPlayers,
      [fix1, fix2Walkover]
    );

    const p1Stats = averagesTable.find((r) => r.player.id === 'p1')!;
    expect(p1Stats).toBeDefined();

    // Regular match: 3 played (2 won, 1 lost, 1 dish)
    // Walkover: 3 played (3 won, 0 lost, 0 dish)
    // Combined totals: 6 played, 5 won, 1 lost, 1 dish, 2 matches played, 83.33% win rate
    expect(p1Stats.played).toBe(6);
    expect(p1Stats.won).toBe(5);
    expect(p1Stats.lost).toBe(1);
    expect(p1Stats.dishes).toBe(1);
    expect(p1Stats.matchesPlayed).toBe(2);
    expect(p1Stats.winPercentage).toBeCloseTo(83.33, 1);

    // Verify dish table reflects the single dish from the regular match (walkovers award 0 dishes)
    const dishEntry = dishTable.find((r) => r.player.id === 'p1')!;
    expect(dishEntry).toBeDefined();
    expect(dishEntry.dishes).toBe(1);
  });

  describe('Rule 7: Folded Teams (expunging results and case-by-case review)', () => {
    const teamA = makeTeam({ id: 'team-a', name: 'Team A' });
    const teamB = makeTeam({ id: 'team-b', name: 'Team B' });
    const teamC = makeTeam({ id: 'team-c', name: 'Team C' });

    const pA1 = makePlayer({ id: 'pa1', teamId: 'team-a', name: 'Player A1' });
    const pB1 = makePlayer({ id: 'pb1', teamId: 'team-b', name: 'Player B1' });

    const buildPlayedMatch = (params: {
      id: string;
      matchDate: string;
      homeTeamId: string;
      awayTeamId: string;
      homeFramesWon: number;
      awayFramesWon: number;
      homePlayerId?: string;
      awayPlayerId?: string;
      dishFrames?: number[];
    }): Fixture => {
      const lineups = createEmptyLineups();
      lineups.set1.home = [params.homePlayerId || 'p-h1', 'p-h2', 'p-h3', 'p-h4', 'p-h5'];
      lineups.set2.home = [params.homePlayerId || 'p-h1', 'p-h2', 'p-h3', 'p-h4', 'p-h5'];
      lineups.set3.home = [params.homePlayerId || 'p-h1', 'p-h2', 'p-h3', 'p-h4', 'p-h5'];
      lineups.set1.away = [params.awayPlayerId || 'p-a1', 'p-a2', 'p-a3', 'p-a4', 'p-a5'];
      lineups.set2.away = [params.awayPlayerId || 'p-a1', 'p-a2', 'p-a3', 'p-a4', 'p-a5'];
      lineups.set3.away = [params.awayPlayerId || 'p-a1', 'p-a2', 'p-a3', 'p-a4', 'p-a5'];

      const frames = createEmptyFrames().map((f, idx) => {
        const isHomeWin = idx < params.homeFramesWon;
        const isDish = params.dishFrames?.includes(f.frameNumber) ?? false;
        return {
          ...f,
          winner: (isHomeWin ? 'home' : 'away') as 'home' | 'away',
          dish: isDish,
        };
      });

      return makeFixture({
        id: params.id,
        matchDate: params.matchDate,
        homeTeamId: params.homeTeamId,
        awayTeamId: params.awayTeamId,
        division: 'Premier League',
        status: 'approved',
        lineups,
        frames,
      });
    };

    // Season runs from 2026-10-01 to 2026-12-01 (halfway date = 2026-11-01)
    const fix1FirstHalf = buildPlayedMatch({
      id: 'fix-1',
      matchDate: '2026-10-15',
      homeTeamId: 'team-a',
      awayTeamId: 'team-b',
      homeFramesWon: 10,
      awayFramesWon: 5,
      homePlayerId: 'pa1',
      awayPlayerId: 'pb1',
      dishFrames: [1],
    });

    const fix2SecondHalf = buildPlayedMatch({
      id: 'fix-2',
      matchDate: '2026-11-15',
      homeTeamId: 'team-b',
      awayTeamId: 'team-a',
      homeFramesWon: 9,
      awayFramesWon: 6,
      homePlayerId: 'pb1',
      awayPlayerId: 'pa1',
    });

    const fix3BetweenOthers = buildPlayedMatch({
      id: 'fix-3',
      matchDate: '2026-10-20',
      homeTeamId: 'team-b',
      awayTeamId: 'team-c',
      homeFramesWon: 8,
      awayFramesWon: 7,
      homePlayerId: 'pb1',
    });

    const divisionFixtures = [fix1FirstHalf, fix2SecondHalf, fix3BetweenOthers];
    const halfwayDate = '2026-11-01';

    it('identifies unexpunged fixtures when neither team has folded', () => {
      const teamsById = { 'team-a': teamA, 'team-b': teamB, 'team-c': teamC };
      const res = isFixtureExpunged(fix1FirstHalf, teamsById, halfwayDate);
      expect(res.isExpunged).toBe(false);
      expect(res.isCancelled).toBe(false);
    });

    it('does not expunge or cancel knockout cup fixtures when a team folds', () => {
      const foldedTeamA: Team = {
        ...teamA,
        isFolded: true,
        foldedDate: '2026-10-25',
      };
      const teamsById = { 'team-a': foldedTeamA, 'team-b': teamB, 'team-c': teamC };
      const knockoutFix: Fixture = {
        ...fix1FirstHalf,
        id: 'cup-fixture-1',
        matchType: 'knockout',
      };
      const res = isFixtureExpunged(knockoutFix, teamsById, halfwayDate);
      expect(res.isExpunged).toBe(false);
      expect(res.isCancelled).toBe(false);
    });

    it('marks scheduled unplayed fixtures as cancelled rather than expunged', () => {
      const foldedTeamA: Team = {
        ...teamA,
        isFolded: true,
        foldedDate: '2026-10-25',
      };
      const teamsById = { 'team-a': foldedTeamA, 'team-b': teamB, 'team-c': teamC };
      const scheduledFix = makeFixture({
        id: 'fix-scheduled',
        matchDate: '2026-11-20',
        homeTeamId: 'team-a',
        awayTeamId: 'team-b',
        status: 'scheduled',
      });
      const res = isFixtureExpunged(scheduledFix, teamsById, halfwayDate);
      expect(res.isExpunged).toBe(false);
      expect(res.isCancelled).toBe(true);
      expect(res.foldedTeamName).toBe('Team A');
    });

    it('expunges all results if a team folds in the first half of the season (Rule 7a)', () => {
      const foldedTeamA: Team = {
        ...teamA,
        isFolded: true,
        foldedDate: '2026-10-25', // before halfwayDate (2026-11-01)
      };
      const teamsById = { 'team-a': foldedTeamA, 'team-b': teamB, 'team-c': teamC };

      // Both first-half and second-half matches involving team A must be expunged
      const res1 = isFixtureExpunged(fix1FirstHalf, teamsById, halfwayDate);
      expect(res1.isExpunged).toBe(true);
      expect(res1.isCancelled).toBe(false);
      expect(res1.reason).toBe('rule_7a');
      expect(res1.foldedTeamName).toBe('Team A');

      const res2 = isFixtureExpunged(fix2SecondHalf, teamsById, halfwayDate);
      expect(res2.isExpunged).toBe(true);
      expect(res2.isCancelled).toBe(false);
      expect(res2.reason).toBe('rule_7a');

      // Unrelated match between active teams stands
      const res3 = isFixtureExpunged(fix3BetweenOthers, teamsById, halfwayDate);
      expect(res3.isExpunged).toBe(false);
      expect(res3.isCancelled).toBe(false);

      // Verify league table under Rule 7a
      const table = computeLeagueTable('Premier League', [foldedTeamA, teamB, teamC], divisionFixtures);
      const rowA = table.find((r) => r.team.id === 'team-a')!;
      const rowB = table.find((r) => r.team.id === 'team-b')!;
      const rowC = table.find((r) => r.team.id === 'team-c')!;

      // Folded team A has all results expunged (0 played, 0 points) and is pinned to table bottom
      expect(rowA.played).toBe(0);
      expect(rowA.points).toBe(0);
      expect(table[table.length - 1].team.id).toBe('team-a');

      // Team B played Team A twice and Team C once; Team A results are expunged so only match vs Team C counts
      expect(rowB.played).toBe(1);
      expect(rowB.won).toBe(1);
      expect(rowB.points).toBe(4); // 8-7 win = 4 pts
      expect(rowC.played).toBe(1);
      expect(rowC.lost).toBe(1);
      expect(rowC.points).toBe(2); // 8-7 loss = 2 pts

      // Verify player stats under Rule 7a: frames against team A are expunged so pa1 has 0 valid frames
      const { averagesTable, dishTable } = computePlayerStats(
        'Premier League',
        [foldedTeamA, teamB, teamC],
        [pA1, pB1],
        divisionFixtures
      );
      const pa1Stats = averagesTable.find((r) => r.player.id === 'pa1');
      expect(pa1Stats).toBeUndefined(); // Omitted from averages because all played frames were expunged

      // Dish from fix1 involving folded team A must NOT appear in dish table
      const pa1Dish = dishTable.find((r) => r.player.id === 'pa1');
      expect(pa1Dish).toBeUndefined();
    });

    it('stands first-half results and expunges second-half results if a team folds in the second half (Rule 7b)', () => {
      const foldedTeamA: Team = {
        ...teamA,
        isFolded: true,
        foldedDate: '2026-11-20', // after halfwayDate (2026-11-01)
      };
      const teamsById = { 'team-a': foldedTeamA, 'team-b': teamB, 'team-c': teamC };

      // First-half fixture stands
      const res1 = isFixtureExpunged(fix1FirstHalf, teamsById, halfwayDate);
      expect(res1.isExpunged).toBe(false);
      expect(res1.isCancelled).toBe(false);

      // Second-half fixture is expunged
      const res2 = isFixtureExpunged(fix2SecondHalf, teamsById, halfwayDate);
      expect(res2.isExpunged).toBe(true);
      expect(res2.isCancelled).toBe(false);
      expect(res2.reason).toBe('rule_7b');
      expect(res2.foldedTeamName).toBe('Team A');

      // League table verification under Rule 7b
      const table = computeLeagueTable('Premier League', [foldedTeamA, teamB, teamC], divisionFixtures);
      const rowA = table.find((r) => r.team.id === 'team-a')!;
      const rowB = table.find((r) => r.team.id === 'team-b')!;

      // Team A keeps first-half match (10-5 win = 5 pts), second-half is expunged
      expect(rowA.played).toBe(1);
      expect(rowA.won).toBe(1);
      expect(rowA.points).toBe(5);
      // Folded team is still pinned below all active teams even if it has points
      expect(table[table.length - 1].team.id).toBe('team-a');

      // Team B has fix1 (lost vs A, 1 pt) and fix3 (won vs C, 4 pts) = 5 pts, fix2 vs A is expunged
      expect(rowB.played).toBe(2);
      expect(rowB.won).toBe(1);
      expect(rowB.lost).toBe(1);
      expect(rowB.points).toBe(5);

      // Active team B finishes above folded team A
      const bIndex = table.findIndex((r) => r.team.id === 'team-b');
      const aIndex = table.findIndex((r) => r.team.id === 'team-a');
      expect(bIndex).toBeLessThan(aIndex);
    });

    it('allows restoring a team on a case-by-case review (Rule 7c), reinstating all results', () => {
      const restoredTeamA: Team = {
        ...teamA,
        isFolded: false,
        foldedDate: undefined,
      };
      const teamsById = { 'team-a': restoredTeamA, 'team-b': teamB, 'team-c': teamC };

      expect(isFixtureExpunged(fix1FirstHalf, teamsById, halfwayDate).isExpunged).toBe(false);
      expect(isFixtureExpunged(fix1FirstHalf, teamsById, halfwayDate).isCancelled).toBe(false);
      expect(isFixtureExpunged(fix2SecondHalf, teamsById, halfwayDate).isExpunged).toBe(false);
      expect(isFixtureExpunged(fix2SecondHalf, teamsById, halfwayDate).isCancelled).toBe(false);

      const table = computeLeagueTable('Premier League', [restoredTeamA, teamB, teamC], divisionFixtures);
      const rowA = table.find((r) => r.team.id === 'team-a')!;
      expect(rowA.played).toBe(2);
      expect(rowA.points).toBe(7); // fix1 (5 pts) + fix2 (2 pts) = 7 pts
    });
  });
});