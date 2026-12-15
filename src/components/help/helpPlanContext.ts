import { createContext, type Dispatch, type SetStateAction } from 'react'
import type { BlockGroup } from '../../lib/tasks'

export type SharedHelpPlan = {
  group: BlockGroup
  setGroup: Dispatch<SetStateAction<BlockGroup>>
  reset: () => void
}

export const HelpPlanContext = createContext<SharedHelpPlan | null>(null)
