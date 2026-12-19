import type { CalendarStoreSet, CalendarStore } from '@/stores/calendar/types';

/** The people on the Team view (#1878), per account. */
export function createTeamSlice(set: CalendarStoreSet, get: () => CalendarStore): Pick<CalendarStore,
  'teamMembers' | 'addTeamMember' | 'removeTeamMember'
> {
  return {
    // Not in initialState: a sign-in or an account switch keeps everyone's people.
    teamMembers: {},

    addTeamMember: (account, member) => {
      const email = member.email.trim().toLowerCase();
      const team = get().teamMembers[account] ?? [];
      if (team.some((m) => m.email === email)) return;
      set((state) => ({ teamMembers: { ...state.teamMembers, [account]: [...team, { name: member.name.trim(), email }] } }));
    },

    removeTeamMember: (account, email) => {
      const removed = email.trim().toLowerCase();
      const team = get().teamMembers[account] ?? [];
      set((state) => ({ teamMembers: { ...state.teamMembers, [account]: team.filter((m) => m.email !== removed) } }));
    },
  };
}
