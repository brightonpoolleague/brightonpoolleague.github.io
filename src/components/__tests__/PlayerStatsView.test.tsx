import { render, screen, fireEvent, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PlayerStatsView } from '../PlayerStatsView';
import { Fixture, Player, Team } from '../../types/league';
import { createEmptyFrames, createEmptyLineups } from '../../utils/leagueEngine';
import { PRIMARY_SPONSOR } from '../../data/sponsors';

const mockUseLeague = vi.fn();
vi.mock('../../context/LeagueContext', () => ({
  useLeague: () => mockUseLeague(),
}));

describe('PlayerStatsView Sponsor Branding & Player Stats Modal', () => {
  const teamA: Team = {
    id: 'team-a',
    seasonId: 'winter-2026-27',
    division: 'Premier League',
    name: 'Alpha Hawks',
    venue: 'Hawks Nest',
    address: '10 Marine Parade',
    captainName: 'Alice',
    captainPin: '111111',
  };

  const teamB: Team = {
    id: 'team-b',
    seasonId: 'winter-2026-27',
    division: 'Premier League',
    name: 'Beta Sharks',
    venue: 'Sharks Bar',
    address: '20 Kings Road',
    captainName: 'Bob',
    captainPin: '222222',
  };

  const playerA: Player = {
    id: 'p-1',
    teamId: 'team-a',
    name: 'Jimmy White',
    active: true,
  };

  const playerB: Player = {
    id: 'p-2',
    teamId: 'team-b',
    name: 'Steve Davis',
    active: true,
  };

  const lineups = createEmptyLineups();
  lineups.set1.home = ['p-1', null, null, null, null];
  lineups.set1.away = ['p-2', null, null, null, null];
  lineups.set2.home = ['p-1', null, null, null, null];
  lineups.set2.away = ['p-2', 'p-2', 'p-2', 'p-2', 'p-2'];

  const frames = createEmptyFrames();
  // Frame 1 (Set 1, Game 1: homeSlot 1 vs awaySlot 1): Jimmy White wins with a Dish
  frames[0] = {
    ...frames[0],
    winner: 'home',
    dish: true,
  };
  // Frame 6 (Set 2, Game 1: homeSlot 1 vs awaySlot 1): Jimmy White loses (no dish)
  frames[5] = {
    ...frames[5],
    winner: 'away',
    dish: false,
  };

  const fixture1: Fixture = {
    id: 'fix-1',
    seasonId: 'winter-2026-27',
    division: 'Premier League',
    matchDate: '2026-10-12',
    weekNumber: 1,
    homeTeamId: 'team-a',
    awayTeamId: 'team-b',
    status: 'approved',
    frames,
    lineups,
    lagWinner: 'home',
    homeSet1Locked: true,
    awaySet1Locked: true,
    homeCaptainSigned: true,
    awayCaptainSigned: true,
    updatedAt: '2026-10-12T22:00:00Z',
  };

  it('renders sponsor badge and sponsor banner on player stats averages view', () => {
    mockUseLeague.mockReturnValue({
      seasonName: 'Winter 2026/27',
      divisions: ['Premier League'],
      teams: [teamA, teamB],
      players: [playerA, playerB],
      fixtures: [fixture1],
      session: { role: 'spectator', authenticated: false },
    });

    render(<PlayerStatsView />);

    expect(screen.getByText('Sponsored by')).toBeInTheDocument();
    expect(screen.getByText(PRIMARY_SPONSOR.role!)).toBeInTheDocument();
    expect(screen.getByText(PRIMARY_SPONSOR.tagline!)).toBeInTheDocument();
    const logos = screen.getAllByAltText(PRIMARY_SPONSOR.name);
    expect(logos.length).toBeGreaterThanOrEqual(2);
  });

  it('maintains sponsor branding when switching to dish leaderboard', () => {
    mockUseLeague.mockReturnValue({
      seasonName: 'Winter 2026/27',
      divisions: ['Premier League'],
      teams: [teamA, teamB],
      players: [playerA, playerB],
      fixtures: [fixture1],
      session: { role: 'spectator', authenticated: false },
    });

    render(<PlayerStatsView />);

    const dishBtn = screen.getByRole('button', { name: /Dish Leaderboard/i });
    fireEvent.click(dishBtn);

    expect(screen.getByRole('heading', { name: /Dish Leaderboard/i })).toBeInTheDocument();
    expect(screen.getByText('Sponsored by')).toBeInTheDocument();
    expect(screen.getByText(PRIMARY_SPONSOR.role!)).toBeInTheDocument();
    expect(screen.getByText(PRIMARY_SPONSOR.tagline!)).toBeInTheDocument();
  });

  it('opens a modal showing frames won, lost, opponent played and dish status when clicking a player name', () => {
    mockUseLeague.mockReturnValue({
      seasonName: 'Winter 2026/27',
      divisions: ['Premier League'],
      teams: [teamA, teamB],
      players: [playerA, playerB],
      fixtures: [fixture1],
      session: { role: 'spectator', authenticated: false },
    });

    render(<PlayerStatsView />);

    const playerBtn = screen.getByRole('button', { name: 'Jimmy White' });
    fireEvent.click(playerBtn);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText('Jimmy White')).toBeInTheDocument();
    expect(within(dialog).getByText('Alpha Hawks')).toBeInTheDocument();

    // Shows opponent name and team for the frames played
    expect(within(dialog).getAllByText('vs Steve Davis')).toHaveLength(2);
    expect(within(dialog).getAllByText('Beta Sharks')).toHaveLength(2);

    // Shows Won / Lost badges and Dish / No Dish indicators
    expect(within(dialog).getAllByText('Won').length).toBeGreaterThanOrEqual(2);
    expect(within(dialog).getAllByText('Lost').length).toBeGreaterThanOrEqual(2);
    expect(within(dialog).getByText('Dish')).toBeInTheDocument();
    expect(within(dialog).queryByText('No Dish')).not.toBeInTheDocument();

    // Filter pills work inside the modal
    fireEvent.click(within(dialog).getByRole('button', { name: /Dishes\s*1/i }));
    expect(within(dialog).getAllByText('vs Steve Davis')).toHaveLength(1);
    expect(within(dialog).queryByText('No Dish')).not.toBeInTheDocument();

    // Close modal and open Steve Davis (who lost Frame 1 when Jimmy White dished) to verify Dish still shows on lost frames
    fireEvent.click(within(dialog).getByRole('button', { name: /Close player stats modal/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Steve Davis' }));
    const steveDialog = screen.getByRole('dialog');
    expect(within(steveDialog).getByText('Dish')).toBeInTheDocument();

    // Verify Print button calls window.print()
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: /^Print$/i }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it('preserves each player actual leaderboard position when filtering by search in averages and dish leaderboards', () => {
    const playerC: Player = {
      id: 'p-3',
      teamId: 'team-a',
      name: 'Ronnie O Sullivan',
      active: true,
    };
    const playerD: Player = {
      id: 'p-4',
      teamId: 'team-b',
      name: 'John Higgins',
      active: true,
    };
    const playerE: Player = {
      id: 'p-5',
      teamId: 'team-a',
      name: 'Stephen Hendry',
      active: true,
    };
    const playerF: Player = {
      id: 'p-6',
      teamId: 'team-b',
      name: 'Mark Williams',
      active: true,
    };
    const playerG: Player = {
      id: 'p-7',
      teamId: 'team-b',
      name: 'Mark Selby',
      active: true,
    };
    const playerH: Player = {
      id: 'p-8',
      teamId: 'team-a',
      name: 'Alex Higgins',
      active: true,
    };

    const multiLineups = createEmptyLineups();
    multiLineups.set1.home = ['p-1', 'p-3', 'p-5', 'p-8', null];
    multiLineups.set1.away = ['p-2', 'p-4', 'p-6', 'p-7', null];
    multiLineups.set2.home = ['p-1', 'p-3', 'p-5', 'p-8', null];
    multiLineups.set2.away = ['p-2', 'p-4', 'p-6', 'p-7', null];
    multiLineups.set3.home = ['p-1', 'p-3', 'p-5', 'p-8', null];
    multiLineups.set3.away = ['p-2', 'p-4', 'p-6', 'p-7', null];

    const multiFrames = createEmptyFrames();
    // AWAY_SLOT_ORDER: Set 1 [1,2,3,4,5], Set 2 [3,4,5,2,1], Set 3 [4,1,2,5,3]
    // p-1 (H1): beats A1(p-2), A3(p-6), A4(p-7) with 3 dishes -> 3W 0L 3D (#1)
    multiFrames[0] = { ...multiFrames[0], winner: 'home', dish: true };
    multiFrames[5] = { ...multiFrames[5], winner: 'home', dish: true };
    multiFrames[10] = { ...multiFrames[10], winner: 'home', dish: true };
    // p-3 (H2): beats A2(p-4), A4(p-7) with 2 dishes -> 2W 0L 2D (#2)
    multiFrames[1] = { ...multiFrames[1], winner: 'home', dish: true };
    multiFrames[6] = { ...multiFrames[6], winner: 'home', dish: true };
    // p-5 (H3): beats A3(p-6), A2(p-4) without dishes -> 2W 0L 0D (#3)
    multiFrames[2] = { ...multiFrames[2], winner: 'home', dish: false };
    multiFrames[12] = { ...multiFrames[12], winner: 'home', dish: false };
    // p-8 (H4 Alex Higgins): beats A4(p-7) with 1 dish -> 1W 0L 1D (#4 averages, #3 dishes)
    multiFrames[3] = { ...multiFrames[3], winner: 'home', dish: true };

    const multiFixture: Fixture = {
      ...fixture1,
      id: 'fix-multi',
      lineups: multiLineups,
      frames: multiFrames,
    };

    mockUseLeague.mockReturnValue({
      seasonName: 'Winter 2026/27',
      divisions: ['Premier League'],
      teams: [teamA, teamB],
      players: [playerA, playerB, playerC, playerD, playerE, playerF, playerG, playerH],
      fixtures: [multiFixture],
      session: { role: 'spectator', authenticated: false },
    });

    render(<PlayerStatsView />);

    // Unfiltered averages order:
    // #1 Jimmy White (3W 0L, 3D)
    // #2 Ronnie O Sullivan (2W 0L, 2D)
    // #3 Stephen Hendry (2W 0L, 0D)
    // #4 Alex Higgins (1W 0L, 1D)
    // #5 Steve Davis (0W 1L)
    // #6 John Higgins (0W 2L)
    // #7 Mark Williams (0W 2L)
    // #8 Mark Selby (0W 3L)
    const searchInput = screen.getByPlaceholderText(/Search player or team/i);

    // Multi-match search ("Higgins") must preserve #4 and #6 rather than renumbering to #1 and #2
    fireEvent.change(searchInput, { target: { value: 'Higgins' } });
    const alexRow = screen.getByRole('button', { name: 'Alex Higgins' }).closest('tr');
    const johnRow = screen.getByRole('button', { name: 'John Higgins' }).closest('tr');
    expect(alexRow).not.toBeNull();
    expect(johnRow).not.toBeNull();
    expect(alexRow!.querySelector('td')!.textContent?.trim()).toBe('4');
    expect(johnRow!.querySelector('td')!.textContent?.trim()).toBe('6');

    // Opening modal from filtered result must also show Rank #4
    fireEvent.click(screen.getByRole('button', { name: 'Alex Higgins' }));
    const alexDialog = screen.getByRole('dialog');
    expect(within(alexDialog).getByText('#4')).toBeInTheDocument();
    fireEvent.click(within(alexDialog).getByRole('button', { name: /Close player stats modal/i }));

    // Switch to Dish Leaderboard (Jimmy White #1 with 3D, Ronnie O Sullivan #2 with 2D, Alex Higgins #3 with 1D)
    fireEvent.click(screen.getByRole('button', { name: /Dish Leaderboard/i }));
    const alexDishRow = screen.getByRole('button', { name: 'Alex Higgins' }).closest('tr');
    expect(alexDishRow).not.toBeNull();
    expect(alexDishRow!.querySelector('td')!.textContent?.trim()).toBe('3');
  });
});
