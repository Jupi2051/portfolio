type CaptainCandidate = {
  id: string
  canBeCaptain: boolean
  skillLevel: number
  peakRank: { skillLevel: number }
}

type Team = { players: { player: CaptainCandidate }[]; captainId?: string | null }

/** Highest skill wins, then highest rank; anyone still tied is picked at random. */
function pickCaptainId(team: Team): string | null {
  const candidates = team.players
    .map((entry) => entry.player)
    .filter((player) => player.canBeCaptain)
  if (candidates.length === 0) return null

  const topSkill = Math.max(...candidates.map((player) => player.skillLevel))
  const mostSkilled = candidates.filter((player) => player.skillLevel === topSkill)
  const topRank = Math.max(...mostSkilled.map((player) => player.peakRank.skillLevel))
  const tied = mostSkilled.filter((player) => player.peakRank.skillLevel === topRank)

  return tied[Math.floor(Math.random() * tied.length)].id
}

/** Call once per roll: ties are random, so re-running it can change the captains. */
export function assignCaptains<T extends { teamA: Team; teamB: Team }>(split: T): T {
  return {
    ...split,
    teamA: { ...split.teamA, captainId: pickCaptainId(split.teamA) },
    teamB: { ...split.teamB, captainId: pickCaptainId(split.teamB) },
  }
}
